"""What the Health tab shows, read from the database (blocking)."""

from __future__ import annotations

from datetime import datetime, timedelta
from itertools import pairwise
from typing import Any

from .db import Database
from .health import dropouts, strip, totals

DAY = 86400
#: A mark compares up to this long before and after it, and needs at least so much of both.
SPAN_S, LEAST_S = 7 * DAY, 6 * 3600
DROP_DAYS = 14
TALK_DAYS = 7


def _midnights(now: datetime, days: int) -> list[int]:
    """The starts of the last local days, and the end of this second as the end of the last one."""
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return [int((today - timedelta(days=back)).timestamp()) for back in range(days - 1, -1, -1)] + [int(now.timestamp()) + 1]


def health_report(db: Database, now_local: datetime) -> dict[str, Any]:
    now = int(now_local.timestamp())
    hour = now // 3600
    outages = db.outages(now - 90 * DAY)
    hours = {row["hour"]: row["watched"] for row in db.network_hours(hour - 90 * 24 - 24)}
    even = [(hour + 1 - back) * 3600 for back in range(24, 0, -1)]
    thirds = [hour // 3 * 3 * 3600 - back * 3 * 3600 for back in range(55, -1, -1)]
    strips = {
        "day": strip(hours, outages, [*even, now], now),
        "week": strip(hours, outages, [*thirds, now], now),
        "month": strip(hours, outages, _midnights(now_local, 30), now),
        "quarter": strip(hours, outages, _midnights(now_local, 90), now),
    }

    since = hour - TALK_DAYS * 24 + 1
    watched = sum(seconds for key, seconds in hours.items() if key >= since)
    rows = db.device_hours(since)
    # Zigbee2MQTT's own count is exact; without it, what came over the broker.
    source = "messages" if any(row["messages"] for row in rows) else "heard"
    per_hour = {row["hour"]: row for row in db.hour_totals(since)}
    first_drop = _midnights(now_local, DROP_DAYS)
    drops = dropouts(db.events(first_drop[0]), outages, now)
    return {
        "now": now,
        "watched": watched,
        "strips": strips,
        "outages": outages[:20],
        "source": source,
        "talk": sorted(
            ({"ieee": row["ieee"], "messages": row[source]} for row in rows if row[source]), key=lambda row: -row["messages"]
        ),
        "commands": [
            {key: row[key] for key in ("ieee", "commands", "failed", "answered", "slow")}
            | {"answer_ms": round(row["answer_ms"] / row["answered"]) if row["answered"] else None}
            for row in rows
            if row["commands"] or row["failed"]
        ],
        "hours": [
            {
                "at": key * 3600,
                "messages": per_hour[key][source] if key in per_hour else (0 if hours.get(key) else None),
                "commands": per_hour[key]["commands"] if key in per_hour else 0,
                "failed": per_hour[key]["failed"] if key in per_hour else 0,
                "answered": per_hour[key]["answered"] if key in per_hour else 0,
                "answer_ms": per_hour[key]["answer_ms"] if key in per_hour else 0,
            }
            for key in range(since, hour + 1)
        ],
        "drops": [
            {
                "ieee": ieee,
                "last": times[-1],
                "days": [sum(1 for at in times if start <= at < end) for start, end in pairwise(first_drop)],
            }
            for ieee, times in sorted(drops.items(), key=lambda item: (-len(item[1]), -item[1][-1]))
        ],
    }


def _side(db: Database, start: int, end: int, now: int) -> dict[str, Any]:
    """The network between two moments."""
    first, last = -(-start // 3600), end // 3600  # whole hours only
    hours = {row["hour"]: row["watched"] for row in db.network_hours(first) if row["hour"] < last}
    watched = sum(hours.values())
    outages = db.outages(start)
    drops = sum(1 for times in dropouts(db.events(start - DAY), outages, now).values() for at in times if start <= at < end)
    scans = db.summaries(start, end)
    days = watched / DAY
    return totals(db.device_hours(first, last), watched) | {
        "watched": watched,
        "down": sum(max(0, min(end, outage["end"] or now) - max(start, outage["start"])) for outage in outages),
        "drops": round(drops / days, 1) if watched >= LEAST_S else None,
        "scans": len(scans),
        "weak_devices": round(sum(scan["weak_devices"] for scan in scans) / len(scans), 1) if scans else None,
        "silent_routers": round(sum(scan["silent_routers"] for scan in scans) / len(scans), 1) if scans else None,
    }


def mark_report(db: Database, now_local: datetime) -> list[dict[str, Any]]:
    """Every mark with the network before and after it, up to a week and not across another mark."""
    now = int(now_local.timestamp())
    marks = db.marks()
    times = sorted({mark["at"] for mark in marks})
    result = []
    for mark in marks:
        at = mark["at"]
        before = max([at - SPAN_S, *(other for other in times if other < at)])
        after = min([at + SPAN_S, now, *(other for other in times if other > at)])
        result.append(mark | {"from": before, "until": after, "before": _side(db, before, at, now), "after": _side(db, at, after, now), "enough": LEAST_S})
    return result
