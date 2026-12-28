"""Talks to Zigbee2MQTT: asks for the network map and listens. It never sends anything else.

READ ONLY TOWARD ZIGBEE. ``Scanner._request_map`` holds the only publish of this integration, and
its topic is fixed. ``tests/test_read_only.py`` fails when any other publish appears.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
import json
import logging
import re
from typing import Any
import uuid

from homeassistant.components import mqtt
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.event import async_call_later
from homeassistant.util import dt as dt_util

from . import kinds, protocol
from .const import LATE_ANSWER_S, TRIGGER_EXTERNAL
from .health import Health

_LOGGER = logging.getLogger(__name__)

#: Zigbee2MQTT sends every device's last state when it starts, and again half a minute after Home
#: Assistant starts, each time right after its own "online". That is not a sign of life.
START_NOISE = timedelta(seconds=60)
#: NAME/set, NAME/ENDPOINT/set and NAME/set/ATTRIBUTE: someone tells a device to do something.
SET_TOPIC = re.compile(r"^(?!bridge/)(.+?)/set(?:/.+)?$")
SET_FAILED = re.compile(r"^Publish 'set' '.*?' to '(.+?)' failed: ")


class ScanRefused(HomeAssistantError):
    """No scan can start now; the message says why."""


class Scanner:
    """The connection to one Zigbee2MQTT."""

    def __init__(
        self,
        hass: HomeAssistant,
        base_topic: str,
        health: Health,
        on_change: Callable[[], None],
        on_scan: Callable[..., Awaitable[None]],
        on_failure: Callable[..., Awaitable[None]],
    ) -> None:
        self.hass = hass
        self.base = base_topic
        self._health = health
        self._on_change = on_change
        self._on_scan = on_scan
        self._on_failure = on_failure
        self._unsubs: list[CALLBACK_TYPE] = []
        self._timeout: CALLBACK_TYPE | None = None
        #: The scan that is running, ours or one started in Zigbee2MQTT's own page.
        self.running: dict[str, Any] | None = None
        self.bridge_online: bool | None = None
        self._online_since: datetime | None = None
        #: From bridge/devices: ieee to name, type, model, vendor, disabled.
        self.devices: dict[str, dict[str, Any]] = {}
        self._by_name: dict[str, str] = {}
        #: By name, as in the topic: at a start these stored messages can come before the device list.
        self._availability: dict[str, bool] = {}
        #: Whether Zigbee2MQTT watches a device, where its settings say so for that one, and for all the others.
        self._watched: dict[str, bool] = {}
        self._watches_all = True
        self.last_message: dict[str, datetime] = {}

    # ------------------------------------------------------------------ listening

    async def async_start(self) -> None:
        for topic, handler in (
            ("bridge/state", self._on_state),
            ("bridge/info", self._on_info),
            ("bridge/devices", self._on_devices),
            ("bridge/response/networkmap", self._on_answer),
            ("bridge/request/networkmap", self._on_request),
            ("bridge/logging", self._on_log),
            ("bridge/health", self._on_health),
            ("+", self._on_device_message),
            ("+/+", self._on_device_message),
            ("+/availability", self._on_availability),
            ("+/+/availability", self._on_availability),
            ("+/set", self._on_set),
            ("+/+/set", self._on_set),
            ("+/+/+/set", self._on_set),
            ("+/set/+", self._on_set),
            ("+/+/set/+", self._on_set),
        ):
            self._unsubs.append(await mqtt.async_subscribe(self.hass, f"{self.base}/{topic}", handler))

    @callback
    def async_stop(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs.clear()
        self._clear_timeout()
        self.running = None

    @callback
    def _on_state(self, msg: mqtt.ReceiveMessage) -> None:
        online = _online(msg.payload)
        if online and not msg.retain:
            self._online_since = dt_util.utcnow()
        self.bridge_online = online
        self._on_change()

    @callback
    def _on_info(self, msg: mqtt.ReceiveMessage) -> None:
        """Which devices are watched (Zigbee2MQTT's isAvailabilityEnabledForEntity). Nothing else of it is kept."""
        info = _json(msg.payload)
        config = _dict(_dict(info).get("config"))
        if not config:
            return
        self._health.resets = _dict(config.get("health")).get("reset_on_check") is True
        everywhere = _dict(config.get("device_options")).get("availability")
        if everywhere is None:
            everywhere = _dict(config.get("availability")).get("enabled", True)
        self._watches_all = everywhere is not False
        self._watched = {
            ieee: own is not False
            for key, options in _dict(config.get("devices")).items()
            if (ieee := protocol.ieee_of(key)) and (own := _dict(options).get("availability")) is not None
        }
        self._on_change()

    @callback
    def _on_devices(self, msg: mqtt.ReceiveMessage) -> None:
        devices: dict[str, dict[str, Any]] = {}
        for raw in _json(msg.payload) or []:
            if not isinstance(raw, dict) or not (ieee := protocol.ieee_of(raw.get("ieee_address"))):
                continue
            definition = raw.get("definition") if isinstance(raw.get("definition"), dict) else {}
            if raw.get("type") not in protocol.TYPES:  # Green Power devices are not on the map
                continue
            devices[ieee] = {
                "name": str(raw.get("friendly_name") or ieee)[:200],
                "type": raw["type"],
                "model": definition.get("model") or raw.get("model_id"),
                "vendor": definition.get("vendor") or raw.get("manufacturer"),
                "kind": kinds.kind_of(definition),
                "disabled": bool(raw.get("disabled")),
            }
        self.devices = devices
        self._by_name = {device["name"]: ieee for ieee, device in devices.items()}
        self._on_change()

    @callback
    def _on_availability(self, msg: mqtt.ReceiveMessage) -> None:
        name = msg.topic.removeprefix(f"{self.base}/").removesuffix("/availability")
        if msg.payload:
            before, now = self._availability.get(name), _online(msg.payload)
            self._availability[name] = now
            ieee = self._by_name.get(name)
            if before is not None and before != now and not msg.retain and ieee in self.available:
                self._health.on_availability(ieee, online=now)
        else:  # taken away: the device was removed or renamed
            self._availability.pop(name, None)
        if name in self._by_name:
            self._on_change()

    @property
    def available(self) -> dict[str, bool]:
        """Which devices Zigbee2MQTT calls online or offline, by ieee; the others it says nothing about.

        The broker keeps the last word about a device that is no longer watched. That is not news.
        """
        return {
            ieee: self._availability[name]
            for name, ieee in self._by_name.items()
            if name in self._availability and self._watched.get(ieee, self._watches_all) and not self.devices[ieee]["disabled"]
        }

    @callback
    def _on_device_message(self, msg: mqtt.ReceiveMessage) -> None:
        """Note that a device was heard. The content is not read: its linkquality is only the last hop's."""
        if msg.retain:
            return
        if (ieee := self._by_name.get(msg.topic.removeprefix(f"{self.base}/"))) is None:
            return
        now = dt_util.utcnow()
        if self._online_since is None or now - self._online_since > START_NOISE:
            self.last_message[ieee] = now
            self._health.on_message(ieee)

    @callback
    def _on_set(self, msg: mqtt.ReceiveMessage) -> None:
        """Someone gives a device a command. Only the time is noted, to see how long the answer takes."""
        if msg.retain or not (found := SET_TOPIC.match(msg.topic.removeprefix(f"{self.base}/"))):
            return
        name = found[1]
        ieee = self._by_name.get(name) or self._by_name.get(name.rpartition("/")[0])
        if ieee is not None:
            self._health.on_command(ieee)

    @callback
    def _on_health(self, msg: mqtt.ReceiveMessage) -> None:
        """Zigbee2MQTT's own count of every device's messages, some minutes apart."""
        self._health.on_report(_json(msg.payload), retained=msg.retain)

    # ------------------------------------------------------------------ scanning

    def why_not(self) -> str | None:
        """Why no scan can start now, or None."""
        if self.running:
            if self.running["trigger"] == TRIGGER_EXTERNAL:
                return "Zigbee2MQTT is already making a map that was started somewhere else"
            if self.running["late"]:
                return "Zigbee2MQTT may still be busy with the last scan, which gave no answer in time"
            return "A scan is already running"
        if not mqtt.is_connected(self.hass):
            return "Home Assistant is not connected to the MQTT broker"
        if self.bridge_online is False:
            return "Zigbee2MQTT is offline"
        return None

    async def async_scan(self, trigger: str, *, routes: bool, timeout_s: float) -> None:
        """Ask for a map. The answer arrives later, in ``on_scan`` or ``on_failure``."""
        if reason := self.why_not():
            raise ScanRefused(reason)
        run = self._begin(trigger, routes=routes, transaction=f"zmap-{uuid.uuid4().hex}")
        self._timeout = async_call_later(self.hass, timeout_s, self._on_timeout)
        try:
            await self._request_map(routes=routes, transaction=run["transaction"])
        except (HomeAssistantError, asyncio.CancelledError):
            self._finish()
            raise

    async def _request_map(self, *, routes: bool, transaction: str) -> None:
        """The only message this integration ever sends."""
        await mqtt.async_publish(
            self.hass,
            f"{self.base}/bridge/request/networkmap",
            json.dumps({"type": "raw", "routes": routes, "transaction": transaction}),
        )

    @callback
    def _begin(self, trigger: str, *, routes: bool | None, transaction: str | None) -> dict[str, Any]:
        self.running = {
            "trigger": trigger,
            "routes": routes,
            "started": dt_util.utcnow(),
            "transaction": transaction,
            "silent": [],
            "late": False,
        }
        self._on_change()
        return self.running

    @callback
    def _finish(self) -> None:
        self._clear_timeout()
        self.running = None
        self._on_change()

    @callback
    def _clear_timeout(self) -> None:
        if self._timeout:
            self._timeout()
            self._timeout = None

    @callback
    def _on_timeout(self, _now: datetime) -> None:
        """No answer in time. A late answer is still welcome; until then no second scan starts."""
        self._timeout = None
        if (run := self.running) is None:
            return
        if run["late"] or run["trigger"] == TRIGGER_EXTERNAL:
            self._finish()
            return
        run["late"] = True
        self._timeout = async_call_later(self.hass, LATE_ANSWER_S, self._on_timeout)
        self._on_change()
        self._failed(run["trigger"], "Zigbee2MQTT gave no answer in time")

    def _failed(self, trigger: str, error: str) -> None:
        self.hass.async_create_task(self._on_failure(trigger=trigger, error=error))

    @callback
    def _external(self, routes: bool | None) -> None:
        """Someone else asked for a map: hold our own scans back until it is there."""
        self._begin(TRIGGER_EXTERNAL, routes=routes, transaction=None)
        self._clear_timeout()
        self._timeout = async_call_later(self.hass, LATE_ANSWER_S, self._on_timeout)

    @callback
    def _on_request(self, msg: mqtt.ReceiveMessage) -> None:
        """A map request on the broker, ours included."""
        if self.running is None and not msg.retain:
            request = _json(msg.payload)
            self._external(bool(request.get("routes")) if isinstance(request, dict) else False)

    @callback
    def _on_log(self, msg: mqtt.ReceiveMessage) -> None:
        """Zigbee2MQTT's log: the only sign of a scan started in its own page, of silent routers and failed commands."""
        payload = msg.payload if isinstance(msg.payload, str) else ""
        if not any(words in payload for words in ("network scan", "Failed to execute LQI", "Publish 'set'")):
            return
        entry = _json(payload)
        text = entry.get("message") if isinstance(entry, dict) else None
        if not isinstance(text, str):
            return
        if failed := SET_FAILED.match(text):
            if ieee := self._by_name.get(failed[1]):
                self._health.on_failed(ieee)
            return
        if text.startswith("Starting network scan") and self.running is None:
            self._external("'true'" in text)
        elif text.startswith("Failed to execute LQI for '") and self.running:
            name = text.removeprefix("Failed to execute LQI for '").rstrip("'")
            if name not in self.running["silent"]:
                self.running["silent"].append(name)
                self._on_change()

    @callback
    def _on_answer(self, msg: mqtt.ReceiveMessage) -> None:
        if msg.retain:
            return
        answer = _json(msg.payload)
        if not isinstance(answer, dict):
            return
        run = self.running
        ours = bool(run and run["transaction"] and answer.get("transaction") == run["transaction"])
        if run and run["transaction"] and not ours:
            return  # the answer to someone else's request; ours is still on its way
        data = answer.get("data") if isinstance(answer.get("data"), dict) else {}
        trigger = run["trigger"] if run else TRIGGER_EXTERNAL
        started = run["started"] if run else None
        now = dt_util.utcnow()
        self._finish()
        if answer.get("status") != "ok":
            if run:
                self._failed(trigger, f"Zigbee2MQTT reports: {str(answer.get('error') or 'unknown error')[:300]}")
            return
        if data.get("type") != "raw":
            return  # a picture asked for by someone else
        try:
            scan = protocol.parse_networkmap(data.get("value"))
        except protocol.BadAnswer as err:
            if ours:
                self._failed(trigger, f"The answer could not be used: {err}")
            return
        self.hass.async_create_task(
            self._on_scan(
                scan=scan,
                at=now,
                duration=round((now - started).total_seconds(), 1) if started else None,
                trigger=trigger,
                routes=bool(data.get("routes")),
            )
        )


def _json(payload: Any) -> Any:
    try:
        return json.loads(payload)
    except (TypeError, ValueError):
        return None


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _online(payload: Any) -> bool:
    data = _json(payload)
    state = data.get("state") if isinstance(data, dict) else payload
    return state == "online"
