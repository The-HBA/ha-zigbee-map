"""The settings of the panel: defaults and validation (pure).

They are stored in the config entry's options, so Home Assistant backs them up.
"""

from __future__ import annotations

from collections.abc import Mapping
import re
from typing import Any

import voluptuous as vol

MODES = ("off", "hours", "daily", "weekly")
TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")

DEFAULTS: dict[str, Any] = {
    # Off until the user turns it on: a scan loads the Zigbee network for minutes.
    "schedule_mode": "off",
    "schedule_hours": 24,
    "schedule_time": "04:00",
    "schedule_weekday": 0,  # 0 is Monday
    "keep_scans": 30,  # 0 keeps every scan
    "keep_summary_days": 730,  # 0 keeps every daily summary
    "lqi_weak": 50,  # below: weak
    "lqi_good": 100,  # from: good
    "scan_timeout_min": 15,
    "everyone_can_view": False,
    "quiet_min": 0,  # minutes without any message until the network counts as down; 0: learned from this home
    "auto_place": True,  # a new device goes into its drawn room
    "z2m_url": "",
}


def _whole(low: int, high: int) -> Any:
    def check(value: Any) -> int:
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            raise vol.Invalid(f"must be a whole number from {low} to {high}")
        return value

    return check


def _time(value: Any) -> str:
    if not isinstance(value, str) or not TIME.match(value):
        raise vol.Invalid("must be a time such as 04:00")
    return value


def _url(value: Any) -> str:
    """Empty, a path on Home Assistant, or an http(s) address: it becomes a link in the panel."""
    if not isinstance(value, str) or len(value) > 500:
        raise vol.Invalid("must be an address")
    value = value.strip()
    if value and not re.match(r"^(https?://[^\s/]|/[^\s/])\S*$", value):
        raise vol.Invalid("must start with http://, https:// or /")
    return value


FIELDS: dict[str, Any] = {
    "schedule_mode": vol.In(MODES),
    "schedule_hours": _whole(1, 24 * 30),
    "schedule_time": _time,
    "schedule_weekday": _whole(0, 6),
    "keep_scans": _whole(0, 5000),
    "keep_summary_days": _whole(0, 36500),
    "lqi_weak": _whole(1, 254),
    "lqi_good": _whole(2, 255),
    "scan_timeout_min": _whole(2, 120),
    "everyone_can_view": bool,
    "quiet_min": _whole(0, 24 * 60),
    "auto_place": bool,
    "z2m_url": _url,
}

_SCHEMA = vol.Schema({vol.Optional(key): check for key, check in FIELDS.items()})


def current(options: Mapping[str, Any]) -> dict[str, Any]:
    """The settings in use: the stored values over the defaults."""
    return {key: options.get(key, default) for key, default in DEFAULTS.items()}


def changed(options: Mapping[str, Any], changes: Any) -> dict[str, Any]:
    """The settings after a change; raises vol.Invalid when a value is not possible."""
    new = current(options) | _SCHEMA(changes)
    if new["lqi_weak"] >= new["lqi_good"]:
        raise vol.Invalid("the weak limit must be lower than the good limit")
    return new
