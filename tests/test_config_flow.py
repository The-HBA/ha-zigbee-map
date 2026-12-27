"""Setup and changing the base topic."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import HomeAssistant

from custom_components.zigbee_map.const import DOMAIN


async def test_setup(hass: HomeAssistant, mqtt_mock: Any) -> None:
    flow = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    assert flow["type"] == "form"
    flow = await hass.config_entries.flow.async_configure(flow["flow_id"], {"base_topic": "zigbee/#"})
    assert flow["errors"] == {"base_topic": "invalid_topic"}
    flow = await hass.config_entries.flow.async_configure(flow["flow_id"], {"base_topic": "home/zigbee/"})
    assert flow["type"] == "create_entry"
    assert flow["data"] == {"base_topic": "home/zigbee"}
    await hass.async_block_till_done()
    again = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    assert again["reason"] == "single_instance_allowed"


async def test_mqtt_comes_first(hass: HomeAssistant, monkeypatch: Any, mqtt_mock: Any) -> None:
    for entry in hass.config_entries.async_entries("mqtt"):
        await hass.config_entries.async_unload(entry.entry_id)
    flow = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    assert flow["reason"] == "mqtt_missing"


async def test_another_base_topic(hass: HomeAssistant, entry: Any) -> None:
    flow = await entry.start_reconfigure_flow(hass)
    flow = await hass.config_entries.flow.async_configure(flow["flow_id"], {"base_topic": "zigbee_two"})
    assert flow["reason"] == "reconfigure_successful"
    await hass.async_block_till_done()
    assert entry.runtime_data.scanner.base == "zigbee_two"
