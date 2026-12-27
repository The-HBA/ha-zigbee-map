"""Which router a battery device would probably use if it lost its own (pure). An estimate, never a fact.

The device decides this alone, at the moment it happens. What speaks for a router, best first: it lists
the device already, it had it in an earlier scan, or it is near enough on the plan that this home's
other links of that length are good.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from math import hypot
from typing import Any

from .protocol import END_DEVICE

#: So many pairs of routers with known places are needed to learn how the signal falls with the distance.
MIN_PAIRS = 8
MIN_LQI = 20


def _distance(positions: Mapping[str, Mapping[str, Any]], a: str, b: str) -> float | None:
    one, two = positions.get(a), positions.get(b)
    if not one or not two or one["floor"] != two["floor"]:
        return None
    return hypot(one["x"] - two["x"], one["y"] - two["y"])


def fall_off(links: Iterable[Mapping[str, Any]], routers: set[str], positions: Mapping[str, Any]) -> tuple[float, float] | None:
    """LQI = start + slope * metres, from the links between routers; None when they do not show it."""
    pairs = [
        (metres, link["weak"])
        for link in links
        if link["a"] in routers and link["b"] in routers and (metres := _distance(positions, link["a"], link["b"])) is not None
    ]
    if len(pairs) < MIN_PAIRS:
        return None
    mean_x, mean_y = sum(x for x, _ in pairs) / len(pairs), sum(y for _, y in pairs) / len(pairs)
    spread = sum((x - mean_x) ** 2 for x, _ in pairs)
    if spread == 0:
        return None
    slope = sum((x - mean_x) * (y - mean_y) for x, y in pairs) / spread
    return (mean_y - slope * mean_x, slope) if slope < 0 else None


def next_routers(
    ieee: str,
    scan: Mapping[str, Any],
    links: list[Mapping[str, Any]],
    earlier: Mapping[str, tuple[str, int]],
    positions: Mapping[str, Mapping[str, Any]],
    offline: set[str],
    count: int = 3,
) -> dict[str, Any]:
    """``earlier`` maps a router to when it last had the device (ISO time) and how well.

    ``now`` holds the routers that list the device in the last scan. A single one is its router. With
    more than one nobody can tell which it uses, so all of them stay among the likely ones.
    """
    nodes = scan["nodes"]
    routers = {key for key, node in nodes.items() if node["type"] != END_DEVICE and key != ieee and key not in offline}
    now = {(link["b"] if link["a"] == ieee else link["a"]): link["weak"] for link in links if ieee in (link["a"], link["b"])}
    listed = sorted(now, key=lambda key: -now[key])
    found: dict[str, dict[str, Any]] = {}
    model = fall_off(links, {key for key, node in nodes.items() if node["type"] != END_DEVICE}, positions)
    # The device's own aerial: how much better or worse it does than two routers at that distance.
    own = 0.0
    if model and listed and (metres := _distance(positions, ieee, listed[0])) is not None:
        own = (now[listed[0]] - model[0] - model[1] * metres) / 2
    for router in routers:
        metres = _distance(positions, ieee, router)
        row = {"ieee": router, "metres": metres}
        if router in now:
            if len(now) > 1:
                found[router] = row | {"why": "listed", "lqi": now[router], "at": None, "score": 1000 + now[router]}
        elif router in earlier:
            at, lqi = earlier[router]
            found[router] = row | {"why": "earlier", "lqi": lqi, "at": at, "score": 500 + lqi}
        elif model and metres is not None and (lqi := round(min(255.0, model[0] + model[1] * metres + own))) >= MIN_LQI:
            found[router] = row | {"why": "near", "lqi": None, "at": None, "score": lqi}
        elif model is None and metres is not None and metres < 10:
            found[router] = row | {"why": "near", "lqi": None, "at": None, "score": 100 - metres}
    best = sorted(found.values(), key=lambda row: (-row["score"], row["ieee"]))[:count]
    return {"now": listed, "next": [{key: value for key, value in row.items() if key != "score"} for row in best]}
