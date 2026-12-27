"""Setup: only the base topic of Zigbee2MQTT. Everything else is set in the page itself."""

from __future__ import annotations

from typing import Any

from homeassistant.components import mqtt
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
import voluptuous as vol

from .const import CONF_BASE_TOPIC, DEFAULT_BASE_TOPIC, DOMAIN, NAME


def _topic(value: str) -> str | None:
    topic = value.strip().strip("/")
    try:
        return mqtt.valid_publish_topic(topic)
    except vol.Invalid:
        return None


class MapConfigFlow(ConfigFlow, domain=DOMAIN):
    """One entry: one Zigbee2MQTT."""

    VERSION = 1

    async def _form(self, step: str, topic: str, user_input: dict[str, Any] | None) -> ConfigFlowResult | str:
        errors = {}
        if user_input is not None:
            if found := _topic(user_input[CONF_BASE_TOPIC]):
                return found
            topic, errors = user_input[CONF_BASE_TOPIC], {CONF_BASE_TOPIC: "invalid_topic"}
        return self.async_show_form(
            step_id=step,
            data_schema=vol.Schema({vol.Required(CONF_BASE_TOPIC, default=topic): str}),
            errors=errors,
        )

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if not self.hass.config_entries.async_loaded_entries(mqtt.DOMAIN):
            return self.async_abort(reason="mqtt_missing")
        result = await self._form("user", DEFAULT_BASE_TOPIC, user_input)
        if isinstance(result, str):
            return self.async_create_entry(title=NAME, data={CONF_BASE_TOPIC: result})
        return result

    async def async_step_reconfigure(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self._get_reconfigure_entry()
        result = await self._form("reconfigure", entry.data[CONF_BASE_TOPIC], user_input)
        if isinstance(result, str):
            return self.async_update_reload_and_abort(entry, data={CONF_BASE_TOPIC: result})
        return result
