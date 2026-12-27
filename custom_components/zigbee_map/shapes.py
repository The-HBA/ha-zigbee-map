"""Rooms drawn on a floor, and a free spot in one (pure).

A shape is a closed path of nodes ``{"p": point, "i": point | None, "o": point | None}``: the corner,
and for a curve the handles before and after it, as in any drawing program (cubic Bezier).
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from math import hypot, inf
from typing import Any

from .geometry import Point

type Node = dict[str, Any]

STEPS = 12
MAX_NODES = 200
#: How finely a room is searched for a free spot.
GRID = 24


def mapped(path: Iterable[Node], move: Callable[[Point], Point]) -> list[Node]:
    """The path with every point and handle moved."""
    return [{key: None if node[key] is None else list(move(tuple(node[key]))) for key in ("p", "i", "o")} for node in path]


def outline(path: Sequence[Node]) -> list[Point]:
    """The path as a polygon, its curves cut into short lines."""
    points: list[Point] = []
    for node, after in zip(path, [*path[1:], path[0]], strict=True):
        a, d = node["p"], after["p"]
        points.append((a[0], a[1]))
        if node["o"] is None and after["i"] is None:
            continue
        b, c = node["o"] or a, after["i"] or d
        for step in range(1, STEPS):
            t = step / STEPS
            u = 1 - t
            points.append(tuple(u**3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t**3 * d[k] for k in (0, 1)))  # type: ignore[arg-type]
    return points


def surface(polygon: Sequence[Point]) -> float:
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(polygon, [*polygon[1:], polygon[0]], strict=True))) / 2


def inside(polygon: Sequence[Point], point: Point) -> bool:
    x, y = point
    result = False
    for (x1, y1), (x2, y2) in zip(polygon, [*polygon[1:], polygon[0]], strict=True):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            result = not result
    return result


def _to_edge(polygon: Sequence[Point], point: Point) -> float:
    best = inf
    for (x1, y1), (x2, y2) in zip(polygon, [*polygon[1:], polygon[0]], strict=True):
        dx, dy = x2 - x1, y2 - y1
        size = dx * dx + dy * dy
        t = 0.0 if size == 0 else max(0.0, min(1.0, ((point[0] - x1) * dx + (point[1] - y1) * dy) / size))
        best = min(best, hypot(point[0] - x1 - t * dx, point[1] - y1 - t * dy))
    return best


def free_spot(polygon: Sequence[Point], taken: Iterable[Point]) -> Point | None:
    """A spot in the room away from its walls and from the devices that are there already."""
    taken = list(taken)
    xs, ys = [p[0] for p in polygon], [p[1] for p in polygon]
    left, top, width, height = min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)
    best: tuple[float, Point] | None = None
    for i in range(GRID):
        for j in range(GRID):
            point = (left + (i + 0.5) * width / GRID, top + (j + 0.5) * height / GRID)
            if not inside(polygon, point):
                continue
            # Half the way to the next device counts like the way to a wall, so they spread evenly.
            room = min([_to_edge(polygon, point), *(hypot(point[0] - x, point[1] - y) / 2 for x, y in taken)])
            if best is None or room > best[0]:
                best = (room, point)
    return best[1] if best else None
