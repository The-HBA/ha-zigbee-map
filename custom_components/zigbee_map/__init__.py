"""Zigbee Map: the Zigbee2MQTT network on your own floor plan."""

from __future__ import annotations

from homeassistant.components import mqtt
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType
from homeassistant.util.hass_dict import HassKey

from . import http, panel, websocket_api
from .const import DOMAIN
from .hub import Hub, MapEntry

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
PLATFORMS = [Platform.BINARY_SENSOR, Platform.SENSOR]
PANEL_URL: HassKey[str] = HassKey(f"{DOMAIN}_panel_url")


async def async_setup(hass: HomeAssistant, _config: ConfigType) -> bool:
    websocket_api.async_register(hass)
    http.async_register(hass)
    hass.data[PANEL_URL] = await panel.async_register_files(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: MapEntry) -> bool:
    if not await mqtt.async_wait_for_mqtt_client(hass):
        raise ConfigEntryNotReady("MQTT is not ready")
    hub = Hub(hass, entry)
    try:
        await hub.async_start()
    except BaseException:
        await hub.async_stop()
        raise
    entry.runtime_data = hub
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    shown: bool | None = None

    def show_panel() -> None:
        nonlocal shown
        if (everyone := hub.settings["everyone_can_view"]) != shown:
            shown = everyone
            panel.async_show(hass, hass.data[PANEL_URL], everyone=everyone)

    show_panel()
    entry.async_on_unload(hub.async_listen(show_panel))
    hub.changed()  # pages that were open before a reload
    return True


async def async_unload_entry(hass: HomeAssistant, entry: MapEntry) -> bool:
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    await entry.runtime_data.async_stop()
    if entry.disabled_by:  # not on a reload: an open page would go blank
        panel.async_hide(hass)
    return True


async def async_remove_entry(hass: HomeAssistant, _entry: MapEntry) -> None:
    """The stored data stays in the config folder, for a new start or for you to delete."""
    panel.async_hide(hass)
