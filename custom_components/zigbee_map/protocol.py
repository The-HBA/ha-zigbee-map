"""Zigbee2MQTT's network map answer, turned into what this integration keeps (pure).

Facts, from Zigbee2MQTT 2.14.4 (lib/extension/networkMap.ts):

- Only the coordinator and routers are asked for their neighbour table. In a link, ``target`` is
  the device that was asked and ``source`` the neighbour it hears; ``lqi`` is how well.
- ``failed`` of a node names what an asked device did not answer ("lqi", "routingTable").
- Battery devices are never asked, so a link to one is known from one side only.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
import re
from typing import Any

from .makers import maker_of

IEEE = re.compile(r"^0x[0-9a-f]{16}$")
COORDINATOR, ROUTER, END_DEVICE = "Coordinator", "Router", "EndDevice"
TYPES = (COORDINATOR, ROUTER, END_DEVICE)
SCAN_VERSION = 1


class BadAnswer(ValueError):
    """The answer holds no usable map."""


def ieee_of(value: Any) -> str | None:
    if isinstance(value, str) and IEEE.match(value.lower()):
        return value.lower()
    return None


def _text(value: Any, limit: int = 200) -> str | None:
    return value[:limit] if isinstance(value, str) and value else None


def _lqi(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return max(0, min(255, int(value)))


def _node(raw: Mapping[str, Any]) -> dict[str, Any]:
    definition = raw.get("definition") if isinstance(raw.get("definition"), dict) else {}
    failed = raw.get("failed")
    last_seen = raw.get("lastSeen")
    return {
        "name": _text(raw.get("friendlyName")) or raw["ieeeAddr"],
        "type": raw.get("type") if raw.get("type") in TYPES else END_DEVICE,
        "model": _text(definition.get("model")) or _text(raw.get("modelID")),
        "vendor": _text(definition.get("vendor")) or _text(raw.get("manufacturerName")),
        "failed": [str(item)[:40] for item in failed[:5]] if isinstance(failed, list) else [],
        # Milliseconds since 1970, as Zigbee2MQTT gives it.
        "last_seen": int(last_seen) if isinstance(last_seen, (int, float)) and last_seen > 0 else None,
    }


def parse_networkmap(value: Any) -> dict[str, Any]:
    """The scan to store. Raises BadAnswer when there is nothing to show."""
    if not isinstance(value, dict) or not isinstance(value.get("nodes"), list):
        raise BadAnswer("the answer has no device list")
    nodes: dict[str, dict[str, Any]] = {}
    for raw in value["nodes"]:
        if isinstance(raw, dict) and (ieee := ieee_of(raw.get("ieeeAddr"))):
            nodes[ieee] = _node(raw)
    if not nodes:
        raise BadAnswer("the answer has no devices")

    readings: dict[tuple[str, str], dict[str, Any]] = {}
    strangers: set[str] = set()
    unknown: list[dict[str, Any]] = []
    for raw in value.get("links") or []:
        if not isinstance(raw, dict):
            continue
        asked = ieee_of((raw.get("target") or {}).get("ieeeAddr") or raw.get("targetIeeeAddr"))
        heard = ieee_of((raw.get("source") or {}).get("ieeeAddr") or raw.get("sourceIeeeAddr"))
        lqi = _lqi(raw.get("lqi", raw.get("linkquality")))
        if asked is None or heard is None or lqi is None or asked == heard:
            continue
        if asked not in nodes or heard not in nodes:
            strangers.add(heard if heard not in nodes else asked)
            if asked in nodes:
                kind = raw.get("deviceType")
                unknown.append({"ieee": heard, "by": asked, "lqi": lqi, "router": kind == 1 if kind in (0, 1, 2) else None})
            continue
        routes = raw.get("routes")
        reading = {
            "by": asked,
            "of": heard,
            "lqi": lqi,
            "rel": raw.get("relationship") if isinstance(raw.get("relationship"), int) else None,
            # How many routes of the asked device go through this neighbour.
            "routes": len(routes) if isinstance(routes, list) else 0,
        }
        old = readings.get((asked, heard))
        if old is None or lqi < old["lqi"]:  # the same neighbour twice in a table: the careful one
            readings[asked, heard] = reading
    if not any(answered(node) for node in nodes.values() if node["type"] != END_DEVICE):
        raise BadAnswer("no router answered")
    routers = [answered(node) for node in nodes.values() if node["type"] == ROUTER]
    # One or two can be unplugged. All of many, or an empty map, is a network in trouble: keep the last good map.
    if routers and not any(routers) and (len(routers) > 2 or not readings):
        raise BadAnswer("only the coordinator answered, no router did")
    return {
        "v": SCAN_VERSION,
        "nodes": nodes,
        "readings": list(readings.values()),
        "strangers": sorted(strangers)[:200],
        # Who hears them, for a guess at where they are. Scans before version 0.1.0 do not have it.
        "unknown": sorted(unknown, key=lambda row: -row["lqi"])[:1000],
    }


def unknown_of(scan: Mapping[str, Any], known: Iterable[str]) -> list[dict[str, Any]]:
    """The devices routers hear and Zigbee2MQTT does not know, best heard first."""
    skip = set(known)
    found = {ieee: {"ieee": ieee, "router": None, "maker": maker_of(ieee), "heard": []} for ieee in scan.get("strangers", []) if ieee not in skip}
    for row in scan.get("unknown", []):
        if (device := found.get(row["ieee"])) is None:
            continue
        device["router"] = row["router"] if device["router"] is None else device["router"] or bool(row["router"])
        if all(other["ieee"] != row["by"] for other in device["heard"]):
            device["heard"].append({"ieee": row["by"], "lqi": row["lqi"]})
    return sorted(found.values(), key=lambda device: (-max((row["lqi"] for row in device["heard"]), default=-1), device["ieee"]))


def answered(node: Mapping[str, Any]) -> bool | None:
    """Whether the device gave its neighbour table; None for a battery device (never asked)."""
    if node["type"] == END_DEVICE:
        return None
    return "lqi" not in node["failed"]


def links_of(scan: Mapping[str, Any]) -> list[dict[str, Any]]:
    """One row per pair of devices with both directions.

    ``ab`` is how well a hears b, ``ba`` how well b hears a, None when that side gave no reading;
    ``weak`` is the weaker reading there is. ``ra`` and ``rb``: routes of a through b, of b through a.
    """
    pairs: dict[tuple[str, str], dict[str, Any]] = {}
    for reading in scan["readings"]:
        a, b = sorted((reading["by"], reading["of"]))
        row = pairs.setdefault((a, b), {"a": a, "b": b, "ab": None, "ba": None, "ra": 0, "rb": 0, "child": None})
        side, route = ("ab", "ra") if reading["by"] == a else ("ba", "rb")
        row[side] = reading["lqi"]
        row[route] = reading["routes"]
        if reading["rel"] == 1:  # the asked device calls this neighbour its child
            row["child"] = reading["of"]
        elif reading["rel"] == 0:  # ... its parent
            row["child"] = reading["by"]
    for row in pairs.values():
        row["weak"] = min(value for value in (row["ab"], row["ba"]) if value is not None)
    return sorted(pairs.values(), key=lambda row: (row["a"], row["b"]))


def device_rows(scan: Mapping[str, Any], links: Iterable[Mapping[str, Any]]) -> dict[str, dict[str, Any]]:
    """What a scan says about each device: its links and its best one (by the weaker direction)."""
    rows = {
        ieee: {
            "name": node["name"],
            "type": node["type"],
            "links": 0,
            "best": None,
            "answered": answered(node),
        }
        for ieee, node in scan["nodes"].items()
    }
    for link in links:
        for ieee in (link["a"], link["b"]):
            row = rows[ieee]
            row["links"] += 1
            if row["best"] is None or link["weak"] > row["best"]:
                row["best"] = link["weak"]
    return rows


def summary_of(scan: Mapping[str, Any], weak: int) -> dict[str, int]:
    """The numbers of a scan that the sensors and the history show."""
    links = links_of(scan)
    rows = device_rows(scan, links)
    routers = [row for row in rows.values() if row["type"] == ROUTER]
    return {
        "devices": len(rows),
        "routers": len(routers),
        "silent_routers": sum(1 for row in routers if row["answered"] is False),
        "links": len(links),
        "weak_links": sum(1 for link in links if link["weak"] < weak),
        # The devices to look at: even their best link is weak.
        "weak_devices": sum(1 for row in rows.values() if row["best"] is not None and row["best"] < weak),
        "no_data": sum(1 for row in rows.values() if row["best"] is None),
    }
