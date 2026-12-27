"""Home Assistant's backups: nothing is written while one reads our files."""

from __future__ import annotations

from homeassistant.core import HomeAssistant

from .const import DOMAIN
from .hub import Hub


def _hubs(hass: HomeAssistant) -> list[Hub]:
    return [entry.runtime_data for entry in hass.config_entries.async_loaded_entries(DOMAIN)]


async def async_pre_backup(hass: HomeAssistant) -> None:
    for hub in _hubs(hass):
        await hub.async_pre_backup()


async def async_post_backup(hass: HomeAssistant) -> None:
    for hub in _hubs(hass):
        hub.async_post_backup()
