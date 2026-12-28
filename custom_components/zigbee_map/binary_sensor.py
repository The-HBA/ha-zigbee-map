"""One alarm: the whole Zigbee network is down. Made for an automation that sends you a message."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .const import DOMAIN, NAME
from .hub import MapEntry

PARALLEL_UPDATES = 0


async def async_setup_entry(
    _hass: HomeAssistant, entry: MapEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    async_add_entities([NetworkDown(entry)])


class NetworkDown(BinarySensorEntity):
    """On while no device at all is heard, or Zigbee2MQTT or the broker is away."""

    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_device_class = BinarySensorDeviceClass.PROBLEM
    _attr_translation_key = "network"

    def __init__(self, entry: MapEntry) -> None:
        self._hub = entry.runtime_data
        self._attr_unique_id = f"{entry.entry_id}_network"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, entry.entry_id)}, name=NAME, entry_type=DeviceEntryType.SERVICE
        )
        self._shown = self._now()

    def _now(self) -> tuple[bool | None, str | None]:
        status = self._hub.health.status()
        return status["problem"], status["cause"]

    @property
    def is_on(self) -> bool | None:
        return self._shown[0]

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"cause": self._shown[1]}

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(self._hub.async_listen(self._changed))

    def _changed(self) -> None:
        if (now := self._now()) != self._shown:
            self._shown = now
            self.async_write_ha_state()
