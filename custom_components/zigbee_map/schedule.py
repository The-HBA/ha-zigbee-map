"""When the next scan is due (pure)."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

#: A scan that was missed while Home Assistant was off waits this long after the start.
CATCH_UP = timedelta(minutes=5)
#: A daily or weekly scan is made up for only this long after its time, then the next day at its time:
#: the time was chosen because the home is quiet then.
STILL_GOOD = timedelta(hours=3)


def next_run(settings: Mapping[str, Any], now: datetime, last: datetime | None) -> datetime | None:
    """The next scan, in the time zone of ``now``.

    ``last`` is the last attempt, or when the schedule was last changed if that is later.
    """
    mode = settings["schedule_mode"]
    if mode == "off":
        return None
    if mode == "hours":
        step = timedelta(hours=settings["schedule_hours"])
        if last is None:
            return now + step
        due = last.astimezone(now.tzinfo) + step
        return due if due > now else now + CATCH_UP
    hour, minute = (int(part) for part in settings["schedule_time"].split(":"))
    due = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    day = timedelta(days=1)
    today = due if due > now else due + day  # the next time the clock shows this hour
    step = day
    if mode == "weekly":
        due += timedelta(days=(settings["schedule_weekday"] - now.weekday()) % 7)
        step = 7 * day
    if due <= now:
        due += step
    missed = due - step
    if last is None or last.astimezone(now.tzinfo) >= missed:
        return due
    return now + CATCH_UP if now - missed < STILL_GOOD else today
