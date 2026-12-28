"""The heart: settings, schedule, storage and what the panel is told."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import datetime
import logging
from pathlib import Path
from typing import Any
import uuid

from homeassistant.components import mqtt
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import ATTR_DEVICE_CLASS, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, callback
from homeassistant.helpers import (
    area_registry as ar,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_call_later, async_track_point_in_time
from homeassistant.util import dt as dt_util
import voluptuous as vol

from . import images, protocol, rooms, settings as settings_module, shapes, transfer
from .const import (
    BEFORE_IMPORT_FILE,
    CONF_BASE_TOPIC,
    DATA_DIR,
    DB_FILE,
    DEFAULT_BASE_TOPIC,
    IMAGES_DIR,
    SIGNAL_CHANGED,
    TRIGGER_SCHEDULE,
)
from .db import Database
from .health import Health
from .health_report import health_report, mark_report
from .next_router import next_routers
from .scanner import Scanner, ScanRefused
from .schedule import next_run

_LOGGER = logging.getLogger(__name__)

type MapEntry = ConfigEntry[Hub]

#: Longest wait for a Home Assistant backup to finish before writing anyway.
BACKUP_WAIT_S = 30 * 60
#: A new device gets its name and area a moment after it joins.
PLACE_DELAY_S = 2


class Hub:
    """One Zigbee2MQTT on one home."""

    def __init__(self, hass: HomeAssistant, entry: MapEntry) -> None:
        self.hass = hass
        self.entry = entry
        self.folder = Path(hass.config.path(DATA_DIR))
        self.images = self.folder / IMAGES_DIR
        self.db = Database(self.folder / DB_FILE)
        self.settings = settings_module.current(entry.options)
        self.health = Health(hass, self.changed, self._async_save_health, self._network_now)
        self.scanner = Scanner(
            hass,
            entry.data.get(CONF_BASE_TOPIC, DEFAULT_BASE_TOPIC),
            self.health,
            self._on_scanner,
            self._async_scan_done,
            self._async_scan_failed,
        )
        self.health.kinds = lambda ieee: self.scanner.devices.get(ieee, {}).get("type")
        self._health_lock = asyncio.Lock()
        self._trimmed = ""
        #: The last good scan with its links and device rows, ready for the panel.
        self.latest: dict[str, Any] | None = None
        self._stopped = False
        self.last_failure: dict[str, Any] | None = None
        self.next_run: datetime | None = None
        self._timer: CALLBACK_TYPE | None = None
        self._listeners: list[Callable[[], None]] = []
        self._no_backup = asyncio.Event()
        self._no_backup.set()
        self._writes: set[asyncio.Future[Any]] = set()
        self._expected: dict[bool, float | None] = {}
        self._place_timer: CALLBACK_TYPE | None = None
        self._placed_for: Any = None

    # ------------------------------------------------------------------ start and stop

    async def async_start(self) -> None:
        await self.hass.async_add_executor_job(self._open)
        await self._async_load()
        self.health.async_start(
            *await self.hass.async_add_executor_job(lambda: (self.db.get_meta("gaps"), self.db.open_outage()))
        )
        await self.scanner.async_start()
        await self._async_plan()
        # A new device, or one that got another area.
        self.entry.async_on_unload(
            self.hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, self._on_registry)
        )
        self.place_soon()

    def _open(self) -> None:
        self.images.mkdir(parents=True, exist_ok=True)
        self.db.open()
        transfer.clean(self.db, self.folder)

    async def _async_load(self) -> None:
        """Read what is kept in memory: the last good scan and the last failure."""

        def load() -> tuple[Any, Any, dict[bool, float | None], Any]:
            failures = self.db.failures(1)
            return (
                self.db.latest_scan(),
                failures[0] if failures else None,
                {routes: self.db.last_duration(routes) for routes in (False, True)},
                self.db.get_meta("last_message"),
            )

        latest, self.last_failure, self._expected, heard = await self.hass.async_add_executor_job(load)
        self.latest = self._ready(latest) if latest else None
        for ieee, at in (heard or {}).items():
            if (when := dt_util.parse_datetime(at)) is not None:
                self.scanner.last_message.setdefault(ieee, when)

    @staticmethod
    def _ready(latest: dict[str, Any]) -> dict[str, Any]:
        links = protocol.links_of(latest["scan"])
        return latest | {"links": links, "rows": protocol.device_rows(latest["scan"], links)}

    async def async_stop(self) -> None:
        self._cancel_timer()
        self._stopped = True
        if self._place_timer:
            self._place_timer()
            self._place_timer = None
        self.scanner.async_stop()
        self.health.async_stop()
        counted, gaps = self.health.take(), self.health.watch.gaps
        heard = {ieee: at.isoformat(timespec="seconds") for ieee, at in self.scanner.last_message.items()}

        backup = not self._no_backup.is_set()

        def finish() -> None:
            if self.db.is_open:
                if not backup:  # it is only for show, and a stop does not wait for a backup
                    self.db.set_meta("last_message", heard)
                    self.db.set_meta("gaps", gaps)
                    self.db.add_health(*counted)
                self.db.close()

        await self.hass.async_add_executor_job(finish)

    async def async_write[T](self, job: Callable[..., T], *args: Any) -> T:
        """Run a job that changes the stored files, after a running Home Assistant backup."""
        while not self._no_backup.is_set():
            try:
                async with asyncio.timeout(BACKUP_WAIT_S):
                    await self._no_backup.wait()
            except TimeoutError:
                _LOGGER.warning("A Home Assistant backup did not report its end; writing anyway")
                self._no_backup.set()
        write = self.hass.async_add_executor_job(job, *args)
        self._writes.add(write)
        write.add_done_callback(self._writes.discard)
        return await write

    async def async_pre_backup(self) -> None:
        """Hold back new writes and wait for the ones that have begun."""
        self._no_backup.clear()
        if self._writes:
            await asyncio.wait(self._writes)

    @callback
    def async_post_backup(self) -> None:
        self._no_backup.set()

    # ------------------------------------------------------------------ listeners

    @callback
    def async_listen(self, listener: Callable[[], None]) -> CALLBACK_TYPE:
        self._listeners.append(listener)

        @callback
        def remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return remove

    @callback
    def changed(self) -> None:
        for listener in list(self._listeners):
            listener()
        async_dispatcher_send(self.hass, SIGNAL_CHANGED)

    # ------------------------------------------------------------------ settings and schedule

    async def async_change_settings(self, changes: Any) -> None:
        """Validate, store and apply; raises vol.Invalid."""
        new = settings_module.changed(self.entry.options, changes)
        schedule_changed = any(
            new[key] != self.settings[key] for key in new if key.startswith("schedule_")
        )
        self.settings = new
        self.hass.config_entries.async_update_entry(self.entry, options=new)
        if schedule_changed:
            await self.async_write(self.db.set_meta, "schedule_changed", dt_util.utcnow().isoformat())
        await self._async_trim()
        await self._async_plan()
        self.changed()
        self.place_soon()

    async def _async_trim(self) -> None:
        await self.async_write(
            self.db.trim,
            self.settings["keep_scans"],
            self.settings["keep_summary_days"],
            dt_util.now().date().isoformat(),
        )

    @callback
    def _cancel_timer(self) -> None:
        if self._timer:
            self._timer()
            self._timer = None

    async def _async_plan(self) -> None:
        """Set the timer for the next scheduled scan."""

        def anchors() -> list[str]:
            return [at for at in (self.db.get_meta("last_attempt"), self.db.get_meta("schedule_changed")) if at]

        times = [dt_util.parse_datetime(at) for at in await self.hass.async_add_executor_job(anchors)]
        last = max((at for at in times if at), default=None)
        self._cancel_timer()
        self.next_run = next_run(self.settings, dt_util.now(), last)
        if self.next_run:
            self._timer = async_track_point_in_time(self.hass, self._async_scheduled, self.next_run)

    async def _async_scheduled(self, _now: datetime) -> None:
        self._timer = None
        try:
            await self.async_scan(TRIGGER_SCHEDULE)
        except ScanRefused as err:
            await self._async_scan_failed(trigger=TRIGGER_SCHEDULE, error=f"{err}")
        await self._async_plan()
        self.changed()

    # ------------------------------------------------------------------ scans

    async def async_scan(self, trigger: str, *, routes: bool = False) -> None:
        """Start a scan; raises ScanRefused."""
        if trigger != TRIGGER_SCHEDULE and not self._no_backup.is_set():
            raise ScanRefused("A Home Assistant backup is running. Try again when it is done")
        await self.async_write(self.db.set_meta, "last_attempt", dt_util.utcnow().isoformat())
        await self.scanner.async_scan(
            trigger, routes=routes, timeout_s=self.settings["scan_timeout_min"] * 60
        )

    async def _async_scan_done(
        self, *, scan: dict[str, Any], at: datetime, duration: float | None, trigger: str, routes: bool
    ) -> None:
        def store() -> None:
            self.db.add_scan(
                scan,
                at=at,
                day=dt_util.as_local(at).date().isoformat(),
                duration=duration,
                trigger=trigger,
                routes=routes,
                weak=self.settings["lqi_weak"],
            )

        await self.async_write(store)
        await self._async_trim()
        await self._async_load()
        self.changed()

    async def _async_scan_failed(self, *, trigger: str, error: str) -> None:
        _LOGGER.warning("Zigbee network scan failed: %s", error)
        await self.async_write(self.db.add_failure, dt_util.utcnow(), trigger, error)
        await self._async_load()
        self.changed()

    @property
    def failed_since_scan(self) -> dict[str, Any] | None:
        """The last failure, when it is newer than the last good scan."""
        if self.last_failure and (self.latest is None or self.last_failure["at"] > self.latest["at"]):
            return self.last_failure
        return None

    @property
    def offline(self) -> int:
        return sum(1 for value in self.scanner.available.values() if not value)

    # ------------------------------------------------------------------ health

    def _network_now(self) -> tuple[bool | None, bool, int]:
        any_device = any(device["type"] != protocol.COORDINATOR for device in self.scanner.devices.values())
        if not self.scanner.devices:  # nothing came from the broker yet
            any_device = self.latest is not None
        return self.scanner.bridge_online, any_device, self.settings["quiet_min"]

    async def _async_save_health(self) -> None:
        async with self._health_lock:
            if self._stopped or not self._no_backup.is_set():  # what is counted during a backup stays in memory
                return

            def store(counted: tuple[Any, ...], gaps: dict[str, float]) -> None:
                if self.db.is_open:
                    self.db.add_health(*counted)
                    self.db.set_meta("gaps", gaps)
                    if trim:  # once a day, also in a home that never scans
                        self.db.trim(*trim)

            today = dt_util.now().date().isoformat()
            trim = (self.settings["keep_scans"], self.settings["keep_summary_days"], today) if today != self._trimmed else None
            self._trimmed = today
            await self.async_write(store, self.health.take(), dict(self.health.watch.gaps))

    async def async_health(self) -> dict[str, Any]:
        """Everything on the Health tab that is not in the overview."""
        await self._async_save_health()
        return await self.hass.async_add_executor_job(health_report, self.db, dt_util.now()) | {"network": self.health.status()}

    async def async_health_marks(self) -> list[dict[str, Any]]:
        return await self.hass.async_add_executor_job(mark_report, self.db, dt_util.now())

    # ------------------------------------------------------------------ devices into their rooms

    @callback
    def _on_scanner(self) -> None:
        self.changed()
        if self.scanner.devices is not self._placed_for:  # Zigbee2MQTT sent a new list
            self._placed_for = self.scanner.devices
            self.place_soon()

    @callback
    def _on_registry(self, event: Event[Any]) -> None:
        if "area_id" in event.data.get("changes", {}):
            self.changed()
        self.place_soon()

    @callback
    def place_soon(self) -> None:
        """Look for devices to put into their room, once for a burst of changes."""
        if self._place_timer is None and not self._stopped:
            self._place_timer = async_call_later(self.hass, PLACE_DELAY_S, self._async_place)

    async def _async_place(self, _now: datetime | None = None) -> None:
        self._place_timer = None
        if not self.settings["auto_place"] or self._stopped:
            return
        try:
            moved = await self._async_put_into_rooms()
        except RuntimeError:
            if self._stopped:  # unloaded meanwhile; the next start looks again
                return
            raise
        if moved:
            self.changed()

    @staticmethod
    def _room(ha_device: dr.DeviceEntry | None, chosen: str | None, areas: dict[str, str]) -> tuple[str | None, str | None]:
        """A device's room and who says so: its area in Home Assistant, else the room chosen on the page."""
        if ha_device and ha_device.area_id in areas:
            return ha_device.area_id, "home_assistant"
        return (chosen, "page") if chosen in areas else (None, None)

    async def _async_put_into_rooms(self) -> int:
        ha_devices, areas = self._ha_devices(), self.areas()
        chosen = await self.hass.async_add_executor_job(self.db.rooms)
        wanted = {
            # A name alone is only a guess.
            ieee: room
            for ieee, device in self.scanner.devices.items()
            if not device["disabled"] and (room := self._room(ha_devices.get(ieee), chosen.get(ieee), areas)[0])
        }
        if not wanted or self._stopped:
            return 0
        return await self.async_write(self.db.auto_place, wanted)

    async def async_next_routers(self, ieee: str) -> dict[str, Any]:
        """Where a battery device would probably go without its router."""
        if (latest := self.latest) is None or ieee not in latest["scan"]["nodes"]:
            return {"now": [], "next": []}
        earlier, positions = await self.hass.async_add_executor_job(
            lambda: (self.db.earlier_routers(ieee), self.db.positions())
        )
        offline = {key for key, online in self.scanner.available.items() if online is False}
        return next_routers(ieee, latest["scan"], latest["links"], earlier, positions, offline)

    # ------------------------------------------------------------------ files

    async def async_set_image(self, floor_id: str, upload: Path) -> bool:
        """Give a floor a new picture; returns whether it lies right by itself."""

        def job() -> bool:
            self.db.floor(floor_id)
            name, width, height = images.store(upload, self.images)
            try:
                old, fits = self.db.set_image(floor_id, name, width, height)
            except BaseException:
                (self.images / name).unlink(missing_ok=True)
                raise
            if old:
                (self.images / old).unlink(missing_ok=True)
            return fits

        fits = await self.async_write(job)
        self.changed()
        return fits

    async def async_delete_floor(self, floor_id: str) -> None:
        def job() -> None:
            if image := self.db.delete_floor(floor_id):
                (self.images / image).unlink(missing_ok=True)

        await self.async_write(job)

    async def async_export(self) -> Path:
        """A zip of everything, for the caller to send and delete."""
        target = self.folder / f"tmp-{uuid.uuid4().hex}.zip"
        await self.async_write(transfer.write_export, self.db, self.folder, self.settings, target)
        return target

    async def async_import(self, source: Path) -> None:
        """Replace everything with an export. The schedule stays as it is in this home."""
        if self.scanner.running:
            raise transfer.BadImport("Wait until the scan has finished")
        imported = await self.async_write(transfer.read_import, self.db, self.folder, self.settings, source)
        changes = {
            key: value
            for key, value in imported.items()
            if key in self.settings and not key.startswith("schedule_") and key != "everyone_can_view"
        }
        try:
            self.settings = settings_module.changed(self.entry.options, changes)
        except vol.Invalid:
            _LOGGER.warning("The settings in the import are not valid and were left out")
        else:
            self.hass.config_entries.async_update_entry(self.entry, options=self.settings)

        def outages() -> None:
            self.db.close_outages()
            if (now := self.health.watch.outage) is not None:
                self.db.add_health([], [], [], [(now["start"], None, now["cause"])])

        await self.async_write(outages)
        await self._async_load()
        await self._async_plan()
        self.changed()
        self.place_soon()

    async def async_undo_import(self) -> None:
        path = self.folder / BEFORE_IMPORT_FILE
        if not await self.hass.async_add_executor_job(path.is_file):
            raise transfer.BadImport("There is no import to undo")
        await self.async_import(path)

    def storage(self) -> dict[str, Any]:
        """How much room everything takes (blocking)."""
        size = sum(path.stat().st_size for path in self.images.iterdir())
        before = self.folder / BEFORE_IMPORT_FILE
        return self.db.storage() | {"image_bytes": size, "can_undo_import": before.is_file()}

    # ------------------------------------------------------------------ what the panel shows

    def areas(self) -> dict[str, str]:
        return {area.id: area.name for area in ar.async_get(self.hass).async_list_areas()}

    def _ha_devices(self) -> dict[str, dr.DeviceEntry]:
        """The Home Assistant device of each Zigbee device (Zigbee2MQTT's own identifiers)."""
        found: dict[str, dr.DeviceEntry] = {}
        registry = dr.async_get(self.hass)
        for entry in self.hass.config_entries.async_entries(mqtt.DOMAIN):
            for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
                for domain, *rest in device.identifiers:
                    if domain != mqtt.DOMAIN or not str(rest[0]).startswith("zigbee2mqtt_"):
                        continue
                    if ieee := protocol.ieee_of(str(rest[0]).rpartition("_")[2]):
                        found[ieee] = device
        return found

    def _battery(self, device_id: str, entities: er.EntityRegistry) -> float | None:
        for entity in er.async_entries_for_device(entities, device_id):
            if (entity.device_class or entity.original_device_class) != "battery" or entity.domain != "sensor":
                continue
            state = self.hass.states.get(entity.entity_id)
            if state is None or state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN):
                continue
            if state.attributes.get(ATTR_DEVICE_CLASS) == "battery":
                try:
                    return float(state.state)
                except ValueError:
                    continue
        return None

    def _last_seen(self, ieee: str, node: dict[str, Any] | None) -> int | None:
        """When a device was last heard, in milliseconds since 1970.

        Zigbee2MQTT knows it best and says it in every scan. A message counts only when it came after that:
        an earlier one can be an old state that was sent again.
        """
        message = self.scanner.last_message.get(ieee)
        heard = int(message.timestamp() * 1000) if message else None
        told = node["last_seen"] if node else None
        if told is None or message is None:
            return heard if told is None else told
        return heard if message > datetime.fromisoformat(self.latest["at"]) else told

    def devices(self, layout: dict[str, Any]) -> list[dict[str, Any]]:
        """Every device known from the last scan, from Zigbee2MQTT now, or from the plan."""
        areas = self.areas()
        ha_devices = self._ha_devices()
        entities = er.async_get(self.hass)
        nodes = self.latest["scan"]["nodes"] if self.latest else {}
        rows = self.latest["rows"] if self.latest else {}
        live = self.scanner.devices
        available = self.scanner.available
        drawn = [(shape["floor"], shape["area"], shapes.outline(shape["path"])) for shape in layout["shapes"]]

        def on_plan(ieee: str) -> str | None:
            at = layout["positions"].get(ieee)
            if at is None:
                return None
            return next((area for floor, area, room in drawn if floor == at["floor"] and shapes.inside(room, (at["x"], at["y"]))), None)

        result = []
        for ieee in dict.fromkeys([*nodes, *live, *layout["positions"]]):
            node, now, row = nodes.get(ieee), live.get(ieee), rows.get(ieee)
            if now and now["disabled"]:
                continue
            ha_device = ha_devices.get(ieee)
            facts = now or node or {"name": ieee, "type": protocol.END_DEVICE, "model": None, "vendor": None}
            name = facts["name"]
            room, room_from = self._room(ha_device, layout["rooms"].get(ieee), areas)
            seen = self._last_seen(ieee, node)
            result.append(
                {
                    "ieee": ieee,
                    "name": name,
                    "type": facts["type"],
                    "model": facts["model"],
                    "vendor": facts["vendor"],
                    "room": room,
                    "room_from": room_from,
                    # What it is, and the icon chosen instead.
                    "kind": now["kind"] if now else None,
                    "icon": layout["icons"].get(ieee),
                    "suggested": None if room else rooms.suggestion(name, areas, on_plan(ieee)),
                    "position": layout["positions"].get(ieee),
                    "online": available.get(ieee),
                    "last_seen": None if facts["type"] == protocol.COORDINATOR else seen,
                    "battery": self._battery(ha_device.id, entities) if ha_device else None,
                    "ha_device": ha_device.id if ha_device else None,
                    # In the network now? None while Zigbee2MQTT's device list is not known.
                    "joined": ieee in live if live else None,
                    "scanned": node is not None,
                    "answered": row["answered"] if row else None,
                    "best": row["best"] if row else None,
                    "links": row["links"] if row else 0,
                    # The user says that people switch it off at the wall.
                    "wall_off": ieee in layout["wall_off"],
                }
            )
        return result

    async def async_overview(self) -> dict[str, Any]:
        def read() -> dict[str, Any]:
            return {
                "floors": self.db.floors(),
                "positions": self.db.positions(),
                "rooms": self.db.rooms(),
                "icons": self.db.icons(),
                "shapes": self.db.shapes(),
                "wall_off": self.db.wall_off(),
            }

        layout = await self.hass.async_add_executor_job(read)
        latest = self.latest
        return {
            "settings": self.settings,
            "base_topic": self.scanner.base,
            "floors": layout["floors"],
            "shapes": layout["shapes"],
            "devices": self.devices(layout),
            "areas": [{"id": key, "name": name} for key, name in self.areas().items()],
            "scan": {key: latest[key] for key in ("id", "at", "duration", "trigger", "routes", "summary")}
            if latest
            else None,
            "links": latest["links"] if latest else [],
            "unknown": protocol.unknown_of(latest["scan"], self.scanner.devices) if latest else [],
            "status": self.status(),
        }

    def status(self) -> dict[str, Any]:
        """What changes from minute to minute."""
        run = self.scanner.running
        return {
            "running": {
                "trigger": run["trigger"],
                "routes": run["routes"],
                "started": run["started"].isoformat(),
                "late": run["late"],
                "silent": run["silent"],
                "expected": self._expected.get(bool(run["routes"])),
            }
            if run
            else None,
            "blocked": self.scanner.why_not(),
            "bridge_online": self.scanner.bridge_online,
            "failure": self.failed_since_scan,
            "next_run": self.next_run.isoformat() if self.next_run else None,
            "offline": self.offline,
            "network": self.health.status(),
        }
