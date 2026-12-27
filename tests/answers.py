"""A made-up Zigbee network, in the shape of Zigbee2MQTT 2.14's messages."""

from __future__ import annotations

from typing import Any

HUB = "0x00124b0000000001"
PLUG = "0x00158d0000000002"
LAMP = "0xf0d1b80000000003"  # a high first bit: SQLite numbers are signed
SENSOR = "0x00158d0000000004"
FAR = "0x00158d0000000005"
STRANGER = "0x00158d00000000ff"


def node(ieee: str, name: str, kind: str, failed: list[str] | None = None, seen: int | None = None) -> dict[str, Any]:
    return {
        "ieeeAddr": ieee,
        "friendlyName": name,
        "type": kind,
        "networkAddress": int(ieee[-4:], 16),
        "manufacturerName": "Maker",
        "modelID": "M1",
        "failed": failed or [],
        "lastSeen": seen,
        "definition": None if kind == "Coordinator" else {"model": "M1", "vendor": "Maker", "description": "Thing"},
    }


def link(asked: str, heard: str, lqi: int, rel: int = 2, routes: int = 0) -> dict[str, Any]:
    return {
        "source": {"ieeeAddr": heard, "networkAddress": 1},
        "target": {"ieeeAddr": asked, "networkAddress": 2},
        "linkquality": lqi,
        "lqi": lqi,
        "depth": 1,
        "relationship": rel,
        "routes": [{"destinationAddress": i, "status": "ACTIVE", "nextHop": 1} for i in range(routes)],
        "sourceIeeeAddr": heard,
        "targetIeeeAddr": asked,
        "sourceNwkAddr": 1,
    }


NODES = [
    node(HUB, "Coordinator", "Coordinator"),
    node(PLUG, "plug_kitchen", "Router", seen=1_700_000_000_000),
    node(LAMP, "lamp_hall", "Router"),
    node(SENSOR, "door_hall", "EndDevice"),
    node(FAR, "button_garden", "EndDevice"),
]
LINKS = [
    link(HUB, PLUG, 180),
    link(PLUG, HUB, 90),
    link(HUB, LAMP, 40),
    link(LAMP, PLUG, 120),
    link(LAMP, SENSOR, 200, rel=1),
    link(LAMP, STRANGER, 10),
]
DEVICES = [
    {"ieee_address": item["ieeeAddr"], "type": item["type"], "friendly_name": item["friendlyName"],
     "definition": item["definition"], "disabled": False}
    for item in NODES
] + [{"ieee_address": "0x0000000000000009", "type": "GreenPower", "friendly_name": "switch", "definition": None}]
DEVICES[2]["definition"] = {**DEVICES[2]["definition"], "exposes": [{"type": "light", "features": []}]}  # the lamp


def answer(request: dict[str, Any], nodes: Any = None, links: Any = None) -> dict[str, Any]:
    return {
        "data": {
            "type": "raw",
            "routes": request.get("routes", False),
            "value": {"nodes": NODES if nodes is None else nodes, "links": LINKS if links is None else links},
        },
        "status": "ok",
        "transaction": request.get("transaction"),
    }
