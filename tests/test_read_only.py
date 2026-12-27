"""The promise: this integration can only ask for the network map, nothing else."""

from __future__ import annotations

import ast
import json
from pathlib import Path
from typing import Any

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import async_fire_mqtt_message

SOURCE = Path(__file__).parents[1] / "custom_components" / "zigbee_map"


def test_there_is_one_publish_with_a_fixed_topic() -> None:
    publishes = []
    for path in SOURCE.rglob("*.py"):
        text = path.read_text()
        assert "services.async_call" not in text, f"{path.name} calls an action"
        for node in ast.walk(ast.parse(text)):
            if isinstance(node, ast.Call) and "publish" in ast.unparse(node.func).lower():
                publishes.append((path.name, ast.unparse(node.func), ast.unparse(node)))
    checks = [item for item in publishes if item[1] == "mqtt.valid_publish_topic"]
    sends = [item for item in publishes if item not in checks]
    assert len(sends) == 1
    assert sends[0][0] == "scanner.py"
    assert "/bridge/request/networkmap'" in sends[0][2]


async def test_only_the_map_request_is_ever_sent(hass: HomeAssistant, entry: Any, scan: Any, mqtt_mock: Any) -> None:
    await scan()
    await scan(routes=True)
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"offline"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}')
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    sent = [call.args for call in mqtt_mock.async_publish.call_args_list]
    assert len(sent) == 2
    for args, routes in zip(sent, (False, True), strict=True):
        assert args[0] == "zigbee2mqtt/bridge/request/networkmap"
        message = json.loads(args[1])
        assert set(message) == {"type", "routes", "transaction"}
        assert (message["type"], message["routes"]) == ("raw", routes)
        assert args[3] is False  # not retained: Zigbee2MQTT would scan at every start
