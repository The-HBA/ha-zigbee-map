"""Which room a device without an area is probably in (pure). Only ever a suggestion: the user chooses."""

from __future__ import annotations

from collections.abc import Mapping
import re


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


def suggestion(name: str, areas: Mapping[str, str], on_plan: str | None = None) -> dict[str, str] | None:
    """The room to suggest for a device without an area in Home Assistant, and where it comes from."""
    if by_name := room_from_name(name, areas):
        return {"area_id": by_name, "source": "name"}
    if on_plan in areas:
        return {"area_id": on_plan, "source": "plan"}
    return None
