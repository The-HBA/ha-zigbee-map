"""Five small sensors for automations and history. The scans themselves never become states."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util import dt as dt_util

from .const import DOMAIN, NAME
from .hub import Hub, MapEntry

PARALLEL_UPDATES = 0

type Value = str | int | datetime | None


@dataclass(frozen=True, kw_only=True)
class MapSensor(SensorEntityDescription):
    """A sensor and where its value comes from."""

    value: Callable[[Hub], Value]


def _summary(key: str) -> Callable[[Hub], Value]:
    return lambda hub: hub.latest["summary"][key] if hub.latest else None


def _last(hub: Hub) -> Value:
    return dt_util.parse_datetime(hub.latest["at"]) if hub.latest else None


def _result(hub: Hub) -> Value:
    if hub.failed_since_scan:
        return "failed"
    return "ok" if hub.latest else None


SENSORS = (
    MapSensor(key="last_scan", device_class=SensorDeviceClass.TIMESTAMP, value=_last),
    MapSensor(key="scan_result", device_class=SensorDeviceClass.ENUM, options=["ok", "failed"], value=_result),
    MapSensor(key="weak_devices", state_class=SensorStateClass.MEASUREMENT, value=_summary("weak_devices")),
    MapSensor(key="silent_routers", state_class=SensorStateClass.MEASUREMENT, value=_summary("silent_routers")),
    MapSensor(
        key="offline_devices",
        state_class=SensorStateClass.MEASUREMENT,
        value=lambda hub: hub.offline if hub.scanner.available else None,
    ),
)


async def async_setup_entry(
    _hass: HomeAssistant, entry: MapEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    async_add_entities(MapSensorEntity(entry, description) for description in SENSORS)


class MapSensorEntity(SensorEntity):
    """One number of the last scan."""

    entity_description: MapSensor
    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, entry: MapEntry, description: MapSensor) -> None:
        self.entity_description = description
        self._hub = entry.runtime_data
        self._attr_unique_id = f"{entry.entry_id}_{description.key}"
        self._attr_translation_key = description.key
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)}, name=NAME, entry_type=DeviceEntryType.SERVICE
        )
        self._attr_native_value = description.value(self._hub)

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(self._hub.async_listen(self._changed))

    def _changed(self) -> None:
        if (value := self.entity_description.value(self._hub)) != self._attr_native_value:
            self._attr_native_value = value
            self.async_write_ha_state()
