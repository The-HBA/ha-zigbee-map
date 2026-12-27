"""The page in the sidebar."""

from __future__ import annotations

import hashlib
from pathlib import Path

from homeassistant.components import frontend
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant, callback

from .const import DOMAIN

BUNDLE = Path(__file__).parent / "frontend" / "zigbee-map.js"
URL = f"/{DOMAIN}_static/zigbee-map.js"
PANEL_PATH = "zigbee-map"


async def async_register_files(hass: HomeAssistant) -> str:
    """Serve the page's code (no private data in it); returns its address with a version."""
    await hass.http.async_register_static_paths([StaticPathConfig(URL, str(BUNDLE), cache_headers=True)])
    digest = await hass.async_add_executor_job(lambda: hashlib.sha256(BUNDLE.read_bytes()).hexdigest())
    return f"{URL}?v={digest[:12]}"


@callback
def async_show(hass: HomeAssistant, url: str, *, everyone: bool) -> None:
    """Add the page or update it in place: an open page would break if it was removed and added."""
    frontend.async_register_built_in_panel(
        hass,
        component_name="custom",
        sidebar_title="Zigbee Map",
        sidebar_icon="mdi:floor-plan",
        frontend_url_path=PANEL_PATH,
        config={
            "_panel_custom": {
                "name": "zigbee-map-panel",
                "embed_iframe": False,
                "trust_external": False,
                "module_url": url,
            }
        },
        require_admin=not everyone,
        update=True,
    )


@callback
def async_hide(hass: HomeAssistant) -> None:
    frontend.async_remove_panel(hass, PANEL_PATH, warn_if_unknown=False)
