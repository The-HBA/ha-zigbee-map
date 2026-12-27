"""Which room a device is probably in (pure). Only ever a suggestion: the user confirms it."""

from __future__ import annotations

from collections.abc import Mapping
import re
from typing import Any


def _words(text: str) -> list[str]:
    return [word for word in re.split(r"[^\w]+|_", text.lower()) if word]


def room_from_name(name: str, areas: Mapping[str, str]) -> str | None:
    """The area whose name appears in the device's name; the longest name wins.

    ``areas`` maps area IDs to names. "Guest bathroom" beats "Bathroom" for lamp_guest-bathroom.
    """
    words = _words(name)
    best: tuple[int, str] | None = None
    for area_id, area_name in areas.items():
        wanted = _words(area_name)
        if not wanted:
            continue
        found = any(words[i : i + len(wanted)] == wanted for i in range(len(words) - len(wanted) + 1))
        if found and (best is None or len(wanted) > best[0]):
            best = (len(wanted), area_id)
    return best[1] if best else None


def suggestion(name: str, ha_area: str | None, areas: Mapping[str, str], on_plan: str | None = None) -> dict[str, Any] | None:
    """The room to suggest, where it comes from, and the other one when the two disagree."""
    by_name = room_from_name(name, areas)
    if ha_area in areas:
        other = by_name if by_name and by_name != ha_area else None
        return {"area_id": ha_area, "source": "home_assistant", "other": other}
    if by_name:
        return {"area_id": by_name, "source": "name", "other": None}
    if on_plan in areas:
        return {"area_id": on_plan, "source": "plan", "other": None}
    return None
