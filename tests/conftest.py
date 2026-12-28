"""Fixtures. Every home, name and address here is made up."""

from __future__ import annotations

from collections.abc import Callable, Coroutine, Iterator
import io
import json
from typing import Any
from unittest.mock import patch

from homeassistant.components.frontend import DATA_EXTRA_JS_URL_ES5, DATA_EXTRA_MODULE_URL, UrlManager
from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from PIL import Image
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.zigbee_map.const import CONF_BASE_TOPIC, DOMAIN

from .answers import DEVICES, NODES, answer

pytest_plugins = "pytest_homeassistant_custom_component"


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations: Any) -> None:
    """Load custom_components/."""


@pytest.fixture(autouse=True)
def frontend_stand_in(hass: HomeAssistant, tmp_path: Any) -> None:
    """The real frontend needs a large package the tests do not install. Data goes to a fresh folder."""
    hass.data[DATA_EXTRA_MODULE_URL] = UrlManager(lambda *_args: None, [])
    hass.data[DATA_EXTRA_JS_URL_ES5] = UrlManager(lambda *_args: None, [])
    hass.config.components.update({"frontend", "panel_custom"})
    hass.config.config_dir = str(tmp_path)


@pytest.fixture(autouse=True)
def no_mqtt_housekeeping() -> Iterator[None]:
    """The fake MQTT client never disconnects, so its own timer would outlive every test."""
    with patch("homeassistant.components.mqtt.client.MQTT._async_start_misc_periodic"):
        yield


@pytest.fixture(autouse=True)
def time_passes_with_the_clock() -> Iterator[None]:
    """A test that moves the clock means that time passed. Setting the clock has its own tests."""
    with patch("custom_components.zigbee_map.health._passed", side_effect=lambda: dt_util.utcnow().timestamp()):
        yield


@pytest.fixture
async def entry(hass: HomeAssistant, mqtt_mock: Any) -> MockConfigEntry:
    """The integration, set up, with Zigbee2MQTT online and its device list known."""
    await hass.config.async_set_time_zone("Europe/Istanbul")
    mqtt_mock.async_publish.reset_mock()
    entry = MockConfigEntry(domain=DOMAIN, data={CONF_BASE_TOPIC: "zigbee2mqtt"}, title="Zigbee Map")
    entry.add_to_hass(hass)
    assert await async_setup_component(hass, DOMAIN, {})
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}', retain=True)
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", json.dumps(DEVICES), retain=True)
    await hass.async_block_till_done()
    return entry


@pytest.fixture
def scan(
    hass: HomeAssistant, entry: MockConfigEntry, mqtt_mock: Any
) -> Callable[..., Coroutine[Any, Any, None]]:
    """Run one scan with a made-up answer."""

    async def run(nodes: Any = NODES, links: Any = None, **options: Any) -> None:
        await entry.runtime_data.async_scan("manual", **options)
        sent = json.loads(mqtt_mock.async_publish.call_args.args[1])
        async_fire_mqtt_message(
            hass, "zigbee2mqtt/bridge/response/networkmap", json.dumps(answer(sent, nodes, links))
        )
        await hass.async_block_till_done(wait_background_tasks=True)

    return run


@pytest.fixture
def picture() -> Callable[..., bytes]:
    """A small floor plan picture."""

    def make(width: int = 400, height: int = 200, kind: str = "PNG", **options: Any) -> bytes:
        file = io.BytesIO()
        Image.new("RGB", (width, height), "white").save(file, format=kind, **options)
        return file.getvalue()

    return make
