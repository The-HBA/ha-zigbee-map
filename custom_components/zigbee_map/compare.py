"""Two days of the network side by side (pure).

A side is ``{"devices": {ieee: {name, type, links, best, answered}}, "links": {(a, b): lqi}}``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

#: LQI jumps around by itself; smaller changes are not worth a line.
MIN_CHANGE = 20
MAX_ROWS = 200


def compare(before: Mapping[str, Any], after: Mapping[str, Any]) -> dict[str, Any]:
    old, new = before["devices"], after["devices"]
    both = [ieee for ieee in new if ieee in old]

    def rows(ieees: list[str], side: Mapping[str, Any]) -> list[dict[str, Any]]:
        return sorted(
            ({"ieee": i, "name": side[i]["name"], "type": side[i]["type"]} for i in ieees),
            key=lambda row: row["name"].lower(),
        )

    changes = []
    for ieee in both:
        was, now = old[ieee]["best"], new[ieee]["best"]
        if was is not None and now is not None and abs(now - was) >= MIN_CHANGE:
            changes.append(
                {"ieee": ieee, "name": new[ieee]["name"], "type": new[ieee]["type"], "before": was, "after": now}
            )
    changes.sort(key=lambda row: row["after"] - row["before"])

    links_old, links_new = before["links"], after["links"]
    link_changes = [
        {"a": a, "b": b, "before": links_old[a, b], "after": lqi}
        for (a, b), lqi in links_new.items()
        if (a, b) in links_old and abs(lqi - links_old[a, b]) >= MIN_CHANGE
    ]
    link_changes.sort(key=lambda row: row["after"] - row["before"])
    # Links to a router that did not answer on one of the days say nothing about that day.
    known = {
        ieee for ieee in both if old[ieee]["answered"] is not False and new[ieee]["answered"] is not False
    }
    lost = [(pair, lqi) for pair, lqi in links_old.items() if pair not in links_new and known.issuperset(pair)]
    gained = [(pair, lqi) for pair, lqi in links_new.items() if pair not in links_old and known.issuperset(pair)]

    def link_rows(items: list[tuple[tuple[str, str], int]]) -> list[dict[str, Any]]:
        items.sort(key=lambda item: -item[1])
        return [{"a": a, "b": b, "lqi": lqi} for (a, b), lqi in items[:MAX_ROWS]]

    return {
        "added": rows([i for i in new if i not in old], new),
        "removed": rows([i for i in old if i not in new], old),
        "went_silent": rows([i for i in both if new[i]["answered"] is False and old[i]["answered"] is True], new),
        "answers_again": rows([i for i in both if new[i]["answered"] is True and old[i]["answered"] is False], new),
        "worse": [row for row in changes if row["after"] < row["before"]],
        "better": [row for row in reversed(changes) if row["after"] > row["before"]],
        "links_worse": [row for row in link_changes if row["after"] < row["before"]][:MAX_ROWS],
        "links_better": [row for row in reversed(link_changes) if row["after"] > row["before"]][:MAX_ROWS],
        "links_lost": link_rows(lost),
        "links_gained": link_rows(gained),
        "totals": {
            "before": {"devices": len(old), "links": len(links_old)},
            "after": {"devices": len(new), "links": len(links_new)},
        },
        "min_change": MIN_CHANGE,
    }
