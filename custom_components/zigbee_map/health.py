"""The health of the network: is it still heard, who talks how much, who drops out, how fast commands are.

It only listens. Everything is counted in memory and written every few minutes.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from datetime import datetime, timedelta
from itertools import pairwise
import time
from typing import Any

from homeassistant.components import mqtt
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.util import dt as dt_util

from . import protocol

TICK = timedelta(seconds=30)
FLUSH_TICKS = 10
#: A restart of Zigbee2MQTT or the broker takes less. Only after it is it an outage.
RESTART_S = 180
#: An answer that takes longer than this is another message of the device, not the answer.
ANSWER_S = 10
SLOW_MS = 2000
#: A failed command is reported within this time.
FORGET_S = 60
#: When the clock moves this much more or less than time passed, it was set.
CLOCK_SET_S = 60

QUIET, BRIDGE, BROKER = "quiet", "zigbee2mqtt", "broker"

#: The columns of device_hours after the hour and the device.
FIELDS = ("messages", "heard", "commands", "failed", "answered", "answer_ms", "slow")


class Watch:
    """Decides whether the whole network is down (pure: the caller tells the time, in seconds since 1970).

    One silent device means little. When no device at all is heard for much longer than ever happens in
    this home, the radio or Zigbee2MQTT is stuck, even while Zigbee2MQTT still calls itself online.
    """

    FIRST_DAYS_S = 60 * 60
    LEAST_S, MOST_S = 10 * 60, 12 * 60 * 60
    DAYS = 14

    def __init__(self, now: float, gaps: Mapping[str, float] | None = None, outage: Mapping[str, Any] | None = None) -> None:
        #: The longest silence of each day, while all was well.
        self.gaps: dict[str, float] = dict(gaps or {})
        self.outage: dict[str, Any] | None = dict(outage) if outage else None
        self.last = now
        self._bad: tuple[str, float] | None = None

    def shift(self, by: float) -> None:
        """The clock was set: what is remembered moves with it, so a silence keeps its real length."""
        self.last += by
        if self._bad:
            self._bad = (self._bad[0], self._bad[1] + by)

    def limit(self, minutes: int) -> int:
        """Seconds of silence until it counts: the user's choice, or three times the longest normal silence."""
        if minutes:
            return minutes * 60
        if len(self.gaps) < 2:  # not a full day seen yet
            return self.FIRST_DAYS_S
        return round(min(self.MOST_S, max(self.LEAST_S, 3 * max(self.gaps.values()))))

    def heard(self, now: float, day: str) -> dict[str, Any] | None:
        """A device was heard. Returns the outage this ends."""
        ended = None
        if self.outage is not None:
            ended = self.outage | {"end": int(now)}
            self.outage = None
        else:
            self.gaps[day] = max(self.gaps.get(day, 0), now - self.last)
            for old in sorted(self.gaps)[: -self.DAYS]:
                del self.gaps[old]
        self.last = now
        return ended

    def check(self, now: float, *, broker: bool, bridge: bool | None, minutes: int) -> dict[str, Any] | None:
        """Look at the clock. Returns an outage that begins or ends now."""
        bad = BROKER if not broker else BRIDGE if bridge is False else None
        if bad:
            if self._bad is None:
                self._bad = (bad, now)
            if self.outage is None and now - self._bad[1] >= RESTART_S:
                self.outage = {"start": int(self._bad[1]), "cause": self._bad[0]}
                return self.outage | {"end": None}
            return None
        if self._bad is not None:
            self._bad = None
            self.last = now  # the silence so far had another reason
        if self.outage is not None:
            if self.outage["cause"] == QUIET or bridge is None:
                return None  # over only when a device is heard
            ended = self.outage | {"end": int(now)}
            self.outage = None
            self.last = now
            return ended
        if bridge and now - self.last >= self.limit(minutes):
            self.outage = {"start": int(self.last), "cause": QUIET}
            return self.outage | {"end": None}
        return None


class Health:
    """Counts for one hub, and the watch over the network."""

    def __init__(
        self,
        hass: HomeAssistant,
        on_change: Callable[[], None],
        write: Callable[..., Awaitable[Any]],
        view: Callable[[], tuple[bool | None, bool, int]],
    ) -> None:
        self.hass = hass
        self._on_change = on_change
        self._write = write
        #: Zigbee2MQTT online, is there any device, and the user's limit in minutes.
        self._view = view
        #: Zigbee2MQTT begins its count anew after every report.
        self.resets = False
        self.watch = Watch(dt_util.utcnow().timestamp())
        self.kinds: Callable[[str], str | None] = lambda _ieee: None
        self._unsub: CALLBACK_TYPE | None = None
        self._ticks = 0
        self._ticked = 0.0
        self._clock = (0.0, 0.0)
        self._report: tuple[float, dict[str, tuple[int, int, int]]] | None = None
        self._waiting: dict[str, float] = {}
        self._failed_at: dict[str, float] = {}
        self._devices: dict[tuple[int, str], list[int]] = {}
        self._hours: dict[int, list[int]] = {}
        self._events: list[tuple[int, str, str]] = []
        self._outages: list[tuple[int, int | None, str]] = []

    # ------------------------------------------------------------------ start and stop

    @callback
    def async_start(self, gaps: Any, outage: Mapping[str, Any] | None) -> None:
        now = _now()
        good = {str(day): float(gap) for day, gap in gaps.items() if isinstance(gap, (int, float))} if isinstance(gaps, dict) else {}
        self.watch = Watch(now, good, outage)
        self._ticked = now
        self._clock = (now, _passed())
        self._unsub = async_track_time_interval(self.hass, self._tick, TICK)

    @callback
    def async_stop(self) -> None:
        if self._unsub:
            self._unsub()
            self._unsub = None

    def take(self) -> tuple[Any, ...]:
        """What was counted since the last time, for ``Database.add_health``."""
        taken = (
            [(hour, ieee, counts) for (hour, ieee), counts in self._devices.items()],
            [(hour, *counts) for hour, counts in self._hours.items()],
            self._events,
            self._outages,
        )
        self._devices, self._hours, self._events, self._outages = {}, {}, [], []
        return taken

    def _time(self) -> float:
        """Now, after a look whether the clock was set: a small computer without a battery does that after its start."""
        now, passed = _now(), _passed()
        by = (now - self._clock[0]) - (passed - self._clock[1])
        self._clock = (now, passed)
        if abs(by) > CLOCK_SET_S:
            self.watch.shift(by)
            self._waiting.clear()
        return now

    # ------------------------------------------------------------------ what the scanner hears

    def _count(self, now: float, ieee: str, field: str, by: int = 1) -> None:
        row = self._devices.setdefault((int(now // 3600), ieee), [0] * len(FIELDS))
        row[FIELDS.index(field)] += by

    @callback
    def on_message(self, ieee: str) -> None:
        now = self._time()
        self._count(now, ieee, "heard")
        self._hours.setdefault(int(now // 3600), [0, 0])[1] += 1
        if (asked := self._waiting.pop(ieee, None)) is not None and now - asked <= ANSWER_S and self.kinds(ieee) != protocol.END_DEVICE:
            took = max(0, round((now - asked) * 1000))
            self._count(now, ieee, "answered")
            self._count(now, ieee, "answer_ms", took)
            if took > SLOW_MS:
                self._count(now, ieee, "slow")
        if ended := self.watch.heard(now, dt_util.now().date().isoformat()):
            self._outage(ended)

    @callback
    def on_command(self, ieee: str) -> None:
        now = _now()
        self._count(now, ieee, "commands")
        self._waiting.setdefault(ieee, now)

    @callback
    def on_failed(self, ieee: str) -> None:
        """A command with several parts can fail several times: it counts once."""
        now = _now()
        self._waiting.pop(ieee, None)
        if now - self._failed_at.get(ieee, 0) > ANSWER_S:
            self._count(now, ieee, "failed")
        self._failed_at[ieee] = now

    @callback
    def on_availability(self, ieee: str, *, online: bool) -> None:
        self._events.append((int(_now()), ieee, "online" if online else "offline"))

    @callback
    def on_report(self, report: Any, *, retained: bool) -> None:
        """Zigbee2MQTT counts since its own start: what is new is the difference to the report before."""
        try:
            uptime = float(report["process"]["uptime_sec"])
            rows = {
                key: (int(row["messages"]), int(row["leave_count"]), int(row["network_address_changes"]))
                for ieee, row in report["devices"].items()
                if (key := protocol.ieee_of(ieee))
            }
        except (TypeError, KeyError, ValueError, AttributeError):
            return
        before, self._report = self._report, (uptime, rows)
        if retained or before is None:  # an old report: from here on
            return
        now = _now()
        anew = self.resets or uptime < before[0]
        for ieee, counts in rows.items():
            old = (0, 0, 0) if anew else before[1].get(ieee, (0, 0, 0))
            messages, left, moved = (new - base if new >= base else new for new, base in zip(counts, old, strict=True))
            if messages:
                self._count(now, ieee, "messages", messages)
            if left:
                self._events.append((int(now), ieee, "left"))
            if moved:
                self._events.append((int(now), ieee, "moved"))

    # ------------------------------------------------------------------ the clock

    @callback
    def _tick(self, _now_utc: datetime) -> None:
        now = self._time()
        bridge, any_device, minutes = self._view()
        # A computer that slept, or a clock that was set, is not time spent watching.
        spent = min(max(0.0, now - self._ticked), 2 * TICK.total_seconds())
        self._ticked = now
        broker = mqtt.is_connected(self.hass)
        # Without the broker nobody says how Zigbee2MQTT is, not even after a start of Home Assistant.
        if any_device and (bridge is not None or not broker):
            self._hours.setdefault(int(now // 3600), [0, 0])[0] += round(spent)
            if change := self.watch.check(now, broker=broker, bridge=bridge, minutes=minutes):
                self._outage(change)
        for ieee in [ieee for ieee, asked in self._waiting.items() if now - asked > FORGET_S]:
            del self._waiting[ieee]
        self._ticks += 1
        if self._ticks % FLUSH_TICKS == 0:
            self._save()

    def _outage(self, outage: Mapping[str, Any]) -> None:
        self._outages.append((outage["start"], outage["end"], outage["cause"]))
        self._save()
        self._on_change()

    def _save(self) -> None:
        self.hass.async_create_task(self._write(), eager_start=False)

    # ------------------------------------------------------------------ now

    @property
    def problem(self) -> bool | None:
        """Is the whole network down? None while there is nothing to judge."""
        if self.watch.outage is not None:
            return True
        bridge, any_device, _minutes = self._view()
        return None if bridge is None or not any_device else False

    def status(self) -> dict[str, Any]:
        outage = self.watch.outage
        return {
            "problem": self.problem,
            "cause": outage["cause"] if outage else None,
            "since": outage["start"] if outage else None,
            "limit": self.watch.limit(self._view()[2]),
        }


def _now() -> float:
    return dt_util.utcnow().timestamp()


def _passed() -> float:
    """Seconds that really passed, whatever the clock says."""
    return time.monotonic()


# ---------------------------------------------------------------------- what the page shows (pure)


def strip(hours: Mapping[int, int], outages: list[dict[str, Any]], edges: list[int], now: int) -> list[dict[str, Any]]:
    """Up and down time between each pair of edges (seconds since 1970).

    Time in which Home Assistant did not watch counts as neither: ``watched`` says how much there was.
    """
    result = []
    for start, end in pairwise(edges):
        down = sum(max(0, min(end, outage["end"] or now, now) - max(start, outage["start"])) for outage in outages)
        watched = 0.0
        for hour in range(start // 3600, (end - 1) // 3600 + 1):
            part = (min(end, (hour + 1) * 3600) - max(start, hour * 3600)) / 3600
            watched += hours.get(hour, 0) * part
        result.append({"start": start, "end": end, "down": down, "watched": max(round(watched), down)})
    return result


def dropouts(events: list[dict[str, Any]], outages: list[dict[str, Any]], now: int) -> dict[str, list[int]]:
    """When each device went offline. While the whole network was down it was not the device's fault."""
    # Zigbee2MQTT notices a lost device about ten minutes later, and some only after the end.
    spans = [(outage["start"] - 60, (outage["end"] or now) + 15 * 60) for outage in outages]
    result: dict[str, list[int]] = {}
    for event in events:
        if event["kind"] not in ("offline", "left") or any(start <= event["at"] <= end for start, end in spans):
            continue
        times = result.setdefault(event["ieee"], [])
        if not times or event["at"] - times[-1] > 30 * 60:  # leaving and going offline is one thing
            times.append(event["at"])
    return result


def totals(rows: list[dict[str, Any]], watched: int) -> dict[str, Any]:
    """One side of a before and after: the numbers of all devices together."""
    sums = {field: sum(row[field] for row in rows) for field in FIELDS}
    messages = sums["messages"] or sums["heard"]
    return {
        "per_hour": round(messages * 3600 / watched) if watched >= 3600 else None,
        "failed": round(100 * sums["failed"] / max(sums["commands"], sums["failed"]), 1) if sums["commands"] >= 10 else None,
        "answer_ms": round(sums["answer_ms"] / sums["answered"]) if sums["answered"] >= 10 else None,
        "slow": round(100 * sums["slow"] / sums["answered"], 1) if sums["answered"] >= 10 else None,
    }

