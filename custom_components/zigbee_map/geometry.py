"""Where the picture of a floor lies in the home, in metres (pure).

A floor's ``Placement`` turns a pixel of its image into metres on that floor: scale, turn, then
move. Devices are stored in metres, so a new image only needs a new placement.
"""

from __future__ import annotations

from dataclasses import dataclass
from math import atan2, cos, hypot, isfinite, sin

type Point = tuple[float, float]


@dataclass(frozen=True, slots=True)
class Placement:
    """metres = scale * turned(pixel) + (tx, ty)."""

    scale: float  # metres per pixel
    angle: float = 0.0  # radians
    tx: float = 0.0
    ty: float = 0.0

    def to_plan(self, pixel: Point) -> Point:
        """Metres on the floor of an image pixel."""
        c, s = cos(self.angle) * self.scale, sin(self.angle) * self.scale
        return (c * pixel[0] - s * pixel[1] + self.tx, s * pixel[0] + c * pixel[1] + self.ty)

    def to_image(self, point: Point) -> Point:
        """The image pixel of a point on the floor."""
        c, s = cos(self.angle) / self.scale, sin(self.angle) / self.scale
        x, y = point[0] - self.tx, point[1] - self.ty
        return (c * x + s * y, -s * x + c * y)


def distance(a: Point, b: Point) -> float:
    return hypot(a[0] - b[0], a[1] - b[1])


def rescaled(old: Placement, line: tuple[Point, Point], metres: float) -> Placement:
    """The placement after the user drew a line on the image and gave its real length."""
    pixels = distance(*line)
    if pixels < 2:
        raise ValueError("the line is too short")
    if not isfinite(metres) or not 0.05 <= metres <= 1000:
        raise ValueError("the length must be between 0.05 and 1000 metres")
    return Placement(metres / pixels, old.angle, old.tx, old.ty)


def moved_with_image(old: Placement, new: Placement, point: Point) -> Point:
    """Where a device goes when its image changes size: it stays on the same spot of the image."""
    return new.to_plan(old.to_image(point))


def aligned(pixels: tuple[Point, Point], plan: tuple[Point, Point]) -> Placement:
    """The placement that puts two pixels of a new image on two known points of the floor."""
    if distance(*pixels) < 2 or distance(*plan) < 0.05:
        raise ValueError("the two points are too close together")
    scale = distance(*plan) / distance(*pixels)
    angle = atan2(plan[1][1] - plan[0][1], plan[1][0] - plan[0][0]) - atan2(
        pixels[1][1] - pixels[0][1], pixels[1][0] - pixels[0][0]
    )
    x, y = Placement(scale, angle).to_plan(pixels[0])
    return Placement(scale, angle, plan[0][0] - x, plan[0][1] - y)


def fitted(old: Placement, old_size: tuple[int, int], new_size: tuple[int, int]) -> tuple[Placement, bool]:
    """A first placement of a replaced image over the old one, and whether it is the same drawing.

    The same shape (within 1 %) means the same drawing in another size: nothing to line up.
    """
    placement = Placement(old.scale * old_size[0] / new_size[0], old.angle, old.tx, old.ty)
    same = abs(old_size[0] / old_size[1] / (new_size[0] / new_size[1]) - 1) < 0.01
    return placement, same
