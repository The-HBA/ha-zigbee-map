"""What a device is, for its icon: read from what Zigbee2MQTT says it can do, the same list its entities come from."""

from __future__ import annotations

from collections.abc import Mapping
import re
from typing import Any

#: Zigbee2MQTT's own types of a function; everything else has only a name.
_TYPES = {"light", "switch", "fan", "cover", "lock", "climate"}

#: (kind, one of these functions, one of these words in the description). The first line that fits wins:
#: a smoke alarm with a thermometer is a smoke alarm, and a plug that measures is a plug.
_RULES: tuple[tuple[str, str, str], ...] = (
    ("ir", "learn_ir_code ir_code_to_send", ""),
    ("smoke", "smoke smoke_state", ""),
    ("gas", "gas gas_value carbon_monoxide", ""),
    ("soil", "soil_moisture", ""),
    ("rain", "rain rain_intensity", ""),
    ("rain", "", r"\brain(water|fall)?\b.*sensor"),
    ("meter", "", r"\b(water|gas|electricity) meter"),
    ("leak", "water_leak", ""),
    ("repeater", "", r"^(usb |zigbee )?router\b|(range|signal) (extender|repeater)"),
    ("feeder", "", r"\bfeeder"),
    ("doorbell", "", r"doorbell|door bell"),
    ("lock", "lock:", ""),
    ("radiator", "climate:", r"radiator|\btrv|thermostatic|heater valve"),
    ("ac", "climate:", r"air.?con|\bac\b|\bhvac\b|heat pump|fan coil|\bsplit\b"),
    ("thermostat", "climate:", ""),
    ("valve", "", r"\bvalve\b|irrigation|sprinkler|watering|water timer"),
    ("garage", "cover: garage_door_contact", r"garage|\bgate\b"),
    ("cover", "cover:", ""),
    ("siren", "warning alarm squawk", r"siren|sounder|alarm"),
    ("fan", "fan:", ""),
    ("cube", "cube_side side angle", r"\bcube\b"),
    ("keypad", "", r"keypad|key pad"),
    ("strip", "light:", r"\bstrip|lightstrip"),
    ("light", "light:", r"bulb|lamp|spot|ambiance|pendant|luminaire|floodlight|downlight"),
    ("dimmer", "light:", r"dimmer|dimming|knob|rotary"),
    ("light", "light:", ""),
    ("plug", "switch:", r"plug|socket|outlet|power strip|extension cord"),
    ("presence", "presence", ""),
    ("presence", "occupancy", r"presence|mm.?wave|millimet|radar|breath"),
    ("module", "switch:", r"module|relay|\bmini\b|\bmicro\b|controller|breaker|\bdin\b|built.?in|flush|in-?line|dry contact"),
    ("switch", "switch:", ""),
    ("contact", "contact window door_state", ""),
    ("motion", "occupancy", ""),
    ("vibration", "vibration tilt", ""),
    ("air", "co2 voc voc_index pm25 pm10 hcho formaldehyd aqi eco2", ""),
    ("button", "action sos", ""),
    ("meter", "power energy", r"\bmeter|monitor"),
    ("thermometer", "temperature local_temperature humidity", ""),
    ("brightness", "illuminance", ""),
    ("meter", "power energy current produced_energy water_consumed", ""),
    ("repeater", "", r"router|repeater|extender|amplifier"),
    # Devices that say little about themselves.
    ("siren", "", r"siren"),
    ("smoke", "", r"smoke"),
    ("leak", "", r"water leak|water sensor|flood"),
    ("ir", "", r"\bir\b|infrared"),
    ("button", "", r"remote|button|wireless switch"),
    ("presence", "", r"presence"),
    ("motion", "", r"\bmotion\b"),
    ("contact", "", r"(contact|door|opening|close) sensor"),
    ("vibration", "", r"vibration"),
    ("gas", "", r"gas (sensor|detector)|combustible"),
    ("meter", "", r"energy meter|power meter|pulse meter"),
)
_COMPILED = [(kind, frozenset(names.split()), re.compile(words, re.IGNORECASE) if words else None) for kind, names, words in _RULES]

#: What a user can choose besides: what is behind a plug, or another picture for the same thing.
_ONLY_CHOSEN = {
    "radar", "lamp", "ceiling", "window", "tv", "monitor", "printer", "washer", "fridge", "heater", "coffee", "speaker", "camera"
}
#: What a user can choose.
KINDS = frozenset(kind for kind, _, _ in _RULES) | _ONLY_CHOSEN


def kind_of(definition: Mapping[str, Any]) -> str | None:
    """The kind of a device from its definition in Zigbee2MQTT, None when nothing fits."""
    exposes = definition.get("exposes")
    functions = set()
    for item in exposes if isinstance(exposes, list) else []:
        if isinstance(item, dict):
            what = str(item.get("type"))
            functions.add(f"{what}:" if what in _TYPES else str(item.get("name")))
    text = str(definition.get("description") or "")
    for kind, names, words in _COMPILED:
        if (not names or names & functions) and (words is None or words.search(text)):
            return kind
    return None
