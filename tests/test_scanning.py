"""Scans: one at a time, failures, other people's scans, the schedule."""

from __future__ import annotations

import asyncio
from datetime import timedelta
import json
import threading
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import async_fire_mqtt_message, async_fire_time_changed

from custom_components.zigbee_map.scanner import ScanRefused

from .answers import DEVICES, FAR, HUB, LAMP, NODES, PLUG, answer, node

ANSWER = "zigbee2mqtt/bridge/response/networkmap"


def last_sent(mqtt_mock: Any) -> dict[str, Any]:
    return json.loads(mqtt_mock.async_publish.call_args.args[1])


async def settle(hass: HomeAssistant) -> None:
    await hass.async_block_till_done(wait_background_tasks=True)


async def test_a_good_scan(hass: HomeAssistant, entry: Any, scan: Any) -> None:
    hub = entry.runtime_data
    assert hub.latest is None
    await scan()
    assert hub.latest["trigger"] == "manual"
    assert hub.scanner.running is None
    assert hass.states.get("sensor.zigbee_map_scan_result").state == "ok"
    assert hass.states.get("sensor.zigbee_map_devices_with_a_weak_link").state == "0"
    assert hass.states.get("sensor.zigbee_map_last_scan").state != "unknown"
    # Nothing of the scan itself is in a state or an attribute.
    for state in hass.states.async_all("sensor"):
        assert len(json.dumps(dict(state.attributes), default=str)) < 500


async def test_never_two_scans_at_once(hass: HomeAssistant, entry: Any, mqtt_mock: Any) -> None:
    hub = entry.runtime_data
    await hub.async_scan("manual")
    with pytest.raises(ScanRefused):
        await hub.async_scan("manual")
    assert mqtt_mock.async_publish.call_count == 1


async def test_no_scan_while_zigbee2mqtt_is_offline(hass: HomeAssistant, entry: Any, mqtt_mock: Any) -> None:
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", "offline")
    with pytest.raises(ScanRefused, match="offline"):
        await entry.runtime_data.async_scan("manual")
    assert mqtt_mock.async_publish.call_count == 0


async def test_a_failed_scan_keeps_the_last_good_one(hass: HomeAssistant, entry: Any, scan: Any, mqtt_mock: Any) -> None:
    hub = entry.runtime_data
    await scan()
    good = hub.latest["id"]
    answers = (
        {"data": {}, "status": "error", "error": "Something went wrong"},
        {"data": {"type": "raw", "value": {"nodes": [], "links": []}}, "status": "ok"},
    )
    for wrong in answers:
        await hub.async_scan("manual")
        reply = wrong | {"transaction": last_sent(mqtt_mock)["transaction"]}
        async_fire_mqtt_message(hass, ANSWER, json.dumps(reply))
        await settle(hass)
        assert hub.latest["id"] == good
        assert hub.scanner.running is None
    assert len(hub.db.failures()) == 2
    # The failure is recorded in the same second as the scan here; move it on to see the sensor.
    hub.last_failure = hub.last_failure | {"at": "2999-01-01T00:00:00+00:00"}
    hub.changed()
    assert hass.states.get("sensor.zigbee_map_scan_result").state == "failed"
    assert hass.states.get("sensor.zigbee_map_routers_that_did_not_answer").state == "0"


async def test_no_answer_in_time_and_then_a_late_one(hass: HomeAssistant, entry: Any, mqtt_mock: Any) -> None:
    hub = entry.runtime_data
    await hub.async_scan("manual")
    request = last_sent(mqtt_mock)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=16))
    await settle(hass)
    assert "no answer" in hub.last_failure["error"]
    # Zigbee2MQTT may still be busy: no second scan on top of it.
    with pytest.raises(ScanRefused, match="busy"):
        await hub.async_scan("manual")
    async_fire_mqtt_message(hass, ANSWER, json.dumps(answer(request)))
    await settle(hass)
    assert hub.latest is not None
    assert hub.scanner.why_not() is None


async def test_the_wait_for_a_late_answer_ends(hass: HomeAssistant, entry: Any) -> None:
    hub = entry.runtime_data
    await hub.async_scan("manual")
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=16))
    await settle(hass)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(minutes=80))
    await settle(hass)
    assert hub.scanner.why_not() is None
    assert len(hub.db.failures()) == 1


async def test_a_scan_started_in_zigbee2mqtt_itself(hass: HomeAssistant, entry: Any, mqtt_mock: Any) -> None:
    hub = entry.runtime_data
    log = {"level": "info", "message": "Starting network scan (includeRoutes 'false')", "namespace": "z2m"}
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/logging", json.dumps(log))
    assert hub.scanner.running["trigger"] == "external"
    with pytest.raises(ScanRefused, match="somewhere else"):
        await hub.async_scan("manual")
    async_fire_mqtt_message(hass, ANSWER, json.dumps(answer({})))
    await settle(hass)
    assert hub.latest["trigger"] == "external"
    assert mqtt_mock.async_publish.call_count == 0


async def test_an_answer_to_someone_else_is_not_ours(hass: HomeAssistant, entry: Any) -> None:
    hub = entry.runtime_data
    await hub.async_scan("manual")
    async_fire_mqtt_message(hass, ANSWER, json.dumps(answer({"transaction": "other"})))
    await settle(hass)
    assert hub.latest is None
    assert hub.scanner.running is not None


async def test_silent_routers_are_seen_while_it_runs(hass: HomeAssistant, entry: Any, mqtt_mock: Any) -> None:
    hub = entry.runtime_data
    await hub.async_scan("manual")
    log = {"level": "error", "message": "Failed to execute LQI for 'lamp_hall'"}
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/logging", json.dumps(log))
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/logging", json.dumps(log))
    assert hub.status()["running"]["silent"] == ["lamp_hall"]
    nodes = [*NODES[:2], node(LAMP, "lamp_hall", "Router", ["lqi"]), *NODES[3:]]
    async_fire_mqtt_message(hass, ANSWER, json.dumps(answer(last_sent(mqtt_mock), nodes)))
    await settle(hass)
    assert hub.latest["summary"]["silent_routers"] == 1


async def test_the_schedule_scans_and_only_when_it_is_on(
    hass: HomeAssistant, entry: Any, mqtt_mock: Any, freezer: Any
) -> None:
    hub = entry.runtime_data
    freezer.move_to("2030-05-15 09:00:00+00:00")  # noon in Istanbul
    assert hub.next_run is None
    await hub.async_change_settings({"schedule_mode": "daily", "schedule_time": "04:00"})
    assert hub.next_run.isoformat() == "2030-05-16T04:00:00+03:00"
    assert mqtt_mock.async_publish.call_count == 0
    freezer.move_to("2030-05-16 01:00:01+00:00")
    async_fire_time_changed(hass)
    await settle(hass)
    assert mqtt_mock.async_publish.call_count == 1
    assert hub.next_run.isoformat() == "2030-05-17T04:00:00+03:00"
    # The next day comes while that scan is still running: it is refused and written down.
    hub.scanner.running["late"] = False
    freezer.move_to("2030-05-17 01:00:01+00:00")
    hub.scanner._clear_timeout()
    async_fire_time_changed(hass)
    await settle(hass)
    assert mqtt_mock.async_publish.call_count == 1
    assert "already running" in hub.last_failure["error"]
    await hub.async_change_settings({"schedule_mode": "off"})
    assert hub.next_run is None


async def test_live_state(hass: HomeAssistant, entry: Any, scan: Any) -> None:
    hub = entry.runtime_data
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", '{"linkquality": 7}', retain=True)
    assert PLUG not in hub.scanner.last_message  # stored by the broker: not a sign of life
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", '{"linkquality": 7}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/button_garden/availability", '{"state":"offline"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen/availability", "online")
    await scan()
    devices = {device["ieee"]: device for device in (await hub.async_overview())["devices"]}
    assert set(devices) == {item["ieeeAddr"] for item in NODES}  # no Green Power device
    assert devices[FAR]["online"] is False
    assert devices[PLUG]["online"] is True
    assert devices[LAMP]["online"] is None
    assert devices[FAR]["best"] is None
    assert devices[PLUG]["last_seen"] > 1_800_000_000_000 or devices[PLUG]["last_seen"] > 1_700_000_000_000
    assert "linkquality" not in json.dumps(devices)
    assert hass.states.get("sensor.zigbee_map_offline_devices").state == "1"
    assert devices[HUB]["type"] == "Coordinator"


async def test_offline_known_before_the_device_list(hass: HomeAssistant, entry: Any) -> None:
    """After a restart the broker may send the stored availability first; after a rename it empties the old topic."""
    scanner = entry.runtime_data.scanner
    scanner.devices, scanner._by_name = {}, {}  # as at the very start
    async_fire_mqtt_message(hass, "zigbee2mqtt/button_garden/availability", '{"state":"offline"}', retain=True)
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen/availability", '{"state":"online"}', retain=True)
    assert scanner.available == {}
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", json.dumps(DEVICES))
    assert scanner.available == {FAR: False, PLUG: True}
    async_fire_mqtt_message(hass, "zigbee2mqtt/button_garden/availability", "")
    assert scanner.available == {PLUG: True}


async def test_old_word_about_a_device_that_is_not_watched(hass: HomeAssistant, entry: Any) -> None:
    """The broker keeps "offline" when availability is switched off for a device, or for all of them."""
    scanner = entry.runtime_data.scanner
    async_fire_mqtt_message(hass, "zigbee2mqtt/button_garden/availability", '{"state":"offline"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen/availability", '{"state":"offline"}')
    assert scanner.available == {FAR: False, PLUG: False}

    def info(**config: Any) -> None:
        async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/info", json.dumps({"version": "2.14.4", "config": config}))

    info(availability={"enabled": True}, devices={FAR: {"friendly_name": "button_garden", "availability": False}, PLUG: {}})
    assert scanner.available == {PLUG: False}
    info(availability={"enabled": False}, devices={FAR: {"availability": {"timeout": 60}}})
    assert scanner.available == {FAR: False}
    info(availability={"enabled": True}, device_options={"availability": False}, devices={})
    assert scanner.available == {}
    info(availability={"enabled": True}, devices={})
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/info", '["no", "settings"]')
    assert scanner.available == {FAR: False, PLUG: False}
    device = next(d for d in DEVICES if d["ieee_address"] == PLUG)
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", json.dumps([{**device, "disabled": True}]))
    assert scanner.available == {}


async def test_a_start_of_zigbee2mqtt_is_not_a_sign_of_life(hass: HomeAssistant, entry: Any) -> None:
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"offline"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")
    assert PLUG not in entry.runtime_data.scanner.last_message


async def test_a_start_of_home_assistant_is_not_a_sign_of_life(hass: HomeAssistant, entry: Any, freezer: Any) -> None:
    """Half a minute after it, Zigbee2MQTT says "online" once more and sends every old state again."""
    heard = entry.runtime_data.scanner.last_message
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}', retain=True)
    freezer.tick(30)
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")
    assert PLUG not in heard
    freezer.tick(61)
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")
    assert PLUG in heard


async def test_the_scan_knows_best_when_a_device_was_last_seen(
    hass: HomeAssistant, entry: Any, scan: Any, freezer: Any
) -> None:
    hub = entry.runtime_data

    async def seen() -> dict[str, Any]:
        return {device["ieee"]: device["last_seen"] for device in (await hub.async_overview())["devices"]}

    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")  # an old state, sent again
    freezer.tick(5)
    long_ago = 1_600_000_000_000
    await scan([item | {"lastSeen": long_ago} for item in NODES])
    assert (await seen())[PLUG] == long_ago
    assert (await seen())[HUB] is None  # Zigbee2MQTT's time for the coordinator says nothing
    freezer.tick(5)
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")
    assert (await seen())[PLUG] > long_ago
    assert (await seen())[LAMP] == long_ago


async def test_everything_survives_a_restart(hass: HomeAssistant, entry: Any, scan: Any) -> None:
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")
    await scan()
    scan_id = entry.runtime_data.latest["id"]
    assert await hass.config_entries.async_reload(entry.entry_id)
    await settle(hass)
    assert entry.runtime_data.latest["id"] == scan_id
    assert PLUG in entry.runtime_data.scanner.last_message


async def test_a_scan_waits_for_a_backup(hass: HomeAssistant, entry: Any, mqtt_mock: Any) -> None:
    from custom_components.zigbee_map import backup

    hub = entry.runtime_data
    await hub.async_scan("manual")
    await backup.async_pre_backup(hass)
    async_fire_mqtt_message(hass, ANSWER, json.dumps(answer(last_sent(mqtt_mock))))
    for _ in range(20):
        await hass.async_add_executor_job(lambda: None)
    assert hub.db.scan_list() == []
    await backup.async_post_backup(hass)
    await settle(hass)
    assert len(hub.db.scan_list()) == 1


async def test_a_backup_waits_for_a_write_that_has_begun(hass: HomeAssistant, entry: Any) -> None:
    from custom_components.zigbee_map import backup

    hub, go, order = entry.runtime_data, threading.Event(), []

    def slow() -> None:
        go.wait(5)
        order.append("write")

    write = hass.async_create_task(hub.async_write(slow))
    await asyncio.sleep(0)
    pre = hass.async_create_task(backup.async_pre_backup(hass))
    pre.add_done_callback(lambda _: order.append("backup"))
    await asyncio.sleep(0.05)
    assert order == []
    go.set()
    await asyncio.gather(write, pre)
    await asyncio.sleep(0)
    assert order == ["write", "backup"]
    # A scan does not write its start into a running backup either, and a stop does not wait for the backup.
    with pytest.raises(ScanRefused, match="backup"):
        await hub.async_scan("manual")
    scan = hass.async_create_task(hub.async_scan("schedule"))
    await asyncio.sleep(0.05)
    assert hub.db.get_meta("last_attempt") is None
    await backup.async_post_backup(hass)
    await scan
    assert hub.db.get_meta("last_attempt")


async def test_a_failed_scan_of_someone_else_is_told(hass: HomeAssistant, entry: Any) -> None:
    hub = entry.runtime_data
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/request/networkmap", '{"type":"raw"}')
    async_fire_mqtt_message(hass, ANSWER, json.dumps({"data": {}, "status": "error", "error": "Busy"}))
    await settle(hass)
    assert hub.scanner.running is None
    assert "Busy" in hub.last_failure["error"]
