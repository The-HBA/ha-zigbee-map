"""Which icon a device gets."""

from __future__ import annotations

from pathlib import Path
import re
from typing import Any

import pytest

from custom_components.zigbee_map.kinds import KINDS, kind_of


@pytest.mark.parametrize(
    ("description", "functions", "kind"),
    [
        ("LED bulb E27, dimmable", "light: effect", "light"),
        ("LED strip controller", "light:", "strip"),
        ("Rotary dimmer", "light:", "dimmer"),
        ("Smart plug (with power monitoring)", "switch: power energy child_lock", "plug"),
        ("Smart wall switch, 2 gang", "switch: switch: action", "switch"),
        ("Single switch module", "switch:", "module"),
        ("Wireless button", "battery action", "button"),
        ("Universal IR remote control", "learn_ir_code battery", "ir"),
        ("Motion sensor", "occupancy illuminance temperature", "motion"),
        ("Human presence sensor", "presence illuminance", "presence"),
        ("mmWave radar sensor", "occupancy", "presence"),
        ("Door sensor", "contact temperature", "contact"),
        ("Temperature and humidity sensor", "temperature humidity pressure", "thermometer"),
        ("DIN rail energy meter", "temperature energy", "meter"),
        ("Smart dimmer switch for LED", "light:", "dimmer"),
        ("Smoke alarm", "smoke temperature", "smoke"),
        ("Water leak sensor", "water_leak battery", "leak"),
        ("Thermostatic radiator valve", "climate: child_lock", "radiator"),
        ("Smart water valve", "switch: battery", "valve"),
        ("Zigbee router", "linkquality", "repeater"),
        ("Something new", "linkquality", None),
        ("", "", None),
    ],
)
def test_the_kind_comes_from_what_a_device_can_do(description: str, functions: str, kind: str | None) -> None:
    exposes = [{"type": f[:-1], "features": []} if f.endswith(":") else {"type": "binary", "name": f} for f in functions.split()]
    assert kind_of({"description": description, "exposes": exposes}) == kind


@pytest.mark.parametrize("definition", [{}, {"exposes": None}, {"exposes": [None, "x", {}, {"type": []}, {"type": {}, "name": []}], "description": 5}])
def test_an_odd_definition_has_no_kind(definition: dict[str, Any]) -> None:
    assert kind_of(definition) is None


def test_every_kind_has_an_icon() -> None:
    page = (Path(__file__).parent.parent / "frontend" / "src" / "icons.ts").read_text()
    assert set(re.findall(r"^  (\w+): \[", page, re.MULTILINE)) == KINDS
