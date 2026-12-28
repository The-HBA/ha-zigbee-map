"""The health of the network: the watch, the counting and what the page is told."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import sqlite3
from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import async_fire_mqtt_message, async_fire_time_changed

from custom_components.zigbee_map import protocol
from custom_components.zigbee_map.db import SCHEMA, Database, check_file
from custom_components.zigbee_map.health import (
    BRIDGE,
    BROKER,
    QUIET,
    RESTART_S,
    Watch,
    dropouts,
    strip,
    totals,
)
from custom_components.zigbee_map.health_report import health_report, mark_report

from .answers import HUB, LAMP, LINKS, NODES, PLUG, SENSOR, STRANGER, answer, link

DAY = 86400
SENSOR_ID = "binary_sensor.zigbee_map_network_down"
OK = {"broker": True, "bridge": True, "minutes": 0}


# ---------------------------------------------------------------------- the watch


def test_a_silence_much_longer_than_usual_is_an_outage() -> None:
    watch = Watch(0, {"1": 40, "2": 300})
    assert watch.limit(0) == 900
    assert watch.limit(5) == 300
    assert watch.check(899, **OK) is None
    assert watch.check(900, **OK) == {"start": 0, "cause": QUIET, "end": None}
    assert watch.check(5000, **OK) is None  # told once
    assert watch.heard(6000, "3") == {"start": 0, "cause": QUIET, "end": 6000}
    assert "3" not in watch.gaps  # the outage is not learned as normal
    watch.heard(6100, "3")
    assert watch.gaps["3"] == 100


def test_the_limit_is_careful_at_first_and_has_bounds() -> None:
    assert Watch(0).limit(0) == 3600
    assert Watch(0, {"1": 1, "2": 1}).limit(0) == 600
    assert Watch(0, {"1": 1, "2": 80_000}).limit(0) == 12 * 3600
    watch = Watch(0)
    for day in range(30):
        watch.heard(day * 60, f"{day:02}")
    assert len(watch.gaps) == Watch.DAYS


def test_a_restart_is_not_an_outage_but_staying_away_is() -> None:
    watch = Watch(0)
    away = OK | {"bridge": False}
    assert watch.check(100, **away) is None
    assert watch.check(100 + RESTART_S - 1, **away) is None
    assert watch.check(200, **OK) is None
    assert watch.last == 200  # the silence had another reason
    assert watch.check(300, **away) is None
    assert watch.check(300 + RESTART_S, **away) == {"start": 300, "cause": BRIDGE, "end": None}
    assert watch.check(1000, **OK) == {"start": 300, "cause": BRIDGE, "end": 1000}
    watch.check(2000, **(OK | {"broker": False}))
    assert watch.check(2000 + RESTART_S, **(OK | {"broker": False}))["cause"] == BROKER


def test_a_silent_network_is_not_healed_by_a_restart_of_zigbee2mqtt() -> None:
    watch = Watch(0, outage={"start": -500, "cause": QUIET})
    watch.check(10, **(OK | {"bridge": False}))
    assert watch.check(1000, **OK) is None
    assert watch.outage == {"start": -500, "cause": QUIET}
    assert watch.heard(1200, "1")["end"] == 1200


def test_a_clock_that_was_set_is_no_silence() -> None:
    watch = Watch(0, {"1": 40, "2": 300})
    watch.check(100, **(OK | {"broker": False}))
    watch.shift(10_000)
    assert watch.check(10_100 + RESTART_S - 1, **(OK | {"broker": False})) is None
    assert watch.check(10_100 + RESTART_S, **(OK | {"broker": False})) == {"start": 10_100, "cause": BROKER, "end": None}


# ---------------------------------------------------------------------- what is shown


def test_the_strip_tells_down_from_not_watched() -> None:
    hours = {0: 3600, 1: 3600, 3: 1800}
    outages = [{"start": 5400, "end": 9000, "cause": QUIET}]
    rows = strip(hours, outages, [0, 3600, 7200, 10800, 12600], 12600)
    assert [row["down"] for row in rows] == [0, 1800, 1800, 0]
    assert [row["watched"] for row in rows] == [3600, 3600, 1800, 900]
    going_on = strip({0: 3600}, [{"start": 1800, "end": None, "cause": QUIET}], [0, 3600], 2400)
    assert going_on[0]["down"] == 600


def test_dropouts_leave_out_the_times_the_network_was_down() -> None:
    at = lambda minute, kind="offline", ieee=PLUG: {"at": minute * 60, "ieee": ieee, "kind": kind}  # noqa: E731
    events = [at(1), at(5, "left"), at(60), at(60, "online"), at(300), at(310, ieee=LAMP), at(500, ieee=LAMP)]
    outages = [{"start": 290 * 60, "end": 305 * 60, "cause": QUIET}]
    assert dropouts(events, outages, 10**6) == {PLUG: [60, 3600], LAMP: [30000]}


def test_totals_say_nothing_without_enough() -> None:
    row = {"messages": 0, "heard": 100, "commands": 5, "failed": 1, "answered": 4, "answer_ms": 400, "slow": 0}
    assert totals([row], 7200) == {"per_hour": 50, "failed": None, "answer_ms": None, "slow": None}
    many = {"messages": 720, "heard": 1, "commands": 20, "failed": 1, "answered": 10, "answer_ms": 3000, "slow": 1}
    assert totals([many], 3600) == {"per_hour": 720, "failed": 5.0, "answer_ms": 300, "slow": 10.0}
    assert totals([many], 60)["per_hour"] is None


def test_unknown_devices_and_who_hears_them() -> None:
    other = {**link(PLUG, STRANGER, 90), "deviceType": 1}
    scan = protocol.parse_networkmap(answer({}, NODES, [*LINKS, other])["data"]["value"])
    [found] = protocol.unknown_of(scan, [])
    assert found == {"ieee": STRANGER, "router": True, "maker": "NXP", "heard": [{"ieee": PLUG, "lqi": 90}, {"ieee": LAMP, "lqi": 10}]}
    assert protocol.unknown_of(scan, [STRANGER]) == []  # it joined since
    old = {key: value for key, value in scan.items() if key != "unknown"}  # a scan of an older version
    assert protocol.unknown_of(old, [])[0]["heard"] == []


# ---------------------------------------------------------------------- the database


@pytest.fixture
def db(tmp_path: Path) -> Any:
    db = Database(tmp_path / "map.db")
    db.open()
    yield db
    db.close()


def test_an_older_database_gets_the_new_tables_and_keeps_the_rest(tmp_path: Path) -> None:
    path = tmp_path / "map.db"
    con = sqlite3.connect(path)
    con.executescript(f"{SCHEMA} PRAGMA user_version = 1;")
    con.execute("INSERT INTO meta VALUES ('icons', '{}')")
    con.commit()
    con.close()
    check_file(path)  # an export of the older version can be imported
    db = Database(path)
    db.open()
    assert db.get_meta("icons") == {}
    assert db.marks() == []
    db.close()
    check_file(path)


@pytest.mark.parametrize(
    "change",
    [
        "INSERT INTO device_hours VALUES (1, 1, 'x', 0, 0, 0, 0, 0, 0)",
        "INSERT INTO outages VALUES (1, 'x', 'quiet')",
        "INSERT INTO marks VALUES (1, 1, x'00')",
        "DROP TABLE marks",
    ],
)
def test_a_file_with_a_damaged_health_history_is_refused(db: Database, change: str) -> None:
    db.con.execute(change)
    with pytest.raises(ValueError):
        check_file(db.path)


def test_the_report(db: Database) -> None:
    now = datetime(2030, 5, 15, 12, 30, tzinfo=UTC)
    at = int(now.timestamp())
    hour = at // 3600
    counts = [[(key, PLUG, [100, 10, 2, 1, 1, 500, 0]), (key, LAMP, [5, 5, 0, 0, 0, 0, 0])] for key in range(hour - 48, hour)]
    db.add_health(
        [row for rows in counts for row in rows],
        [(key, 3600, 105) for key in range(hour - 48, hour)],
        [(at - 3 * DAY, PLUG, "offline"), (at - 3600 * 5, PLUG, "offline"), (at - 3600 * 2, LAMP, "offline")],
        [(at - 3600 * 2, at - 3600, QUIET)],
    )
    report = health_report(db, now)
    assert [row["ieee"] for row in report["talk"]] == [PLUG, LAMP]
    assert report["talk"][0]["messages"] == 4800
    assert report["watched"] == 48 * 3600
    assert report["source"] == "messages"
    assert report["commands"] == [{"ieee": PLUG, "commands": 96, "failed": 48, "answered": 48, "slow": 0, "answer_ms": 500}]
    assert [row["ieee"] for row in report["drops"]] == [PLUG]
    assert sum(report["drops"][0]["days"]) == 2
    for name, count in (("day", 24), ("week", 56), ("month", 30), ("quarter", 90)):
        assert len(report["strips"][name]) == count
        assert sum(slot["down"] for slot in report["strips"][name]) == 3600
        assert all(slot["start"] < slot["end"] for slot in report["strips"][name])
    assert report["hours"][0]["messages"] is None  # Home Assistant did not watch yet
    json.dumps(report)


def test_before_and_after_a_mark(db: Database) -> None:
    now = datetime(2030, 5, 15, 12, tzinfo=UTC)
    at = int(now.timestamp())
    hour = at // 3600
    for key in range(hour - 72, hour):
        db.add_health([(key, PLUG, [1000 if key < hour - 24 else 10, 0, 1, 0, 1, 100, 0])], [(key, 3600, 1)], [], [])
    db.add_mark(at - DAY, "Sensor swapped")
    [mark] = mark_report(db, now)
    assert (mark["before"]["per_hour"], mark["after"]["per_hour"]) == (1000, 10)
    assert mark["before"]["weak_devices"] is None
    db.add_mark(at - 2 * DAY, "Plug added")
    newer, older = mark_report(db, now)
    assert older["until"] == newer["at"]  # not across another change
    assert newer["from"] == older["at"]
    db.delete_mark(newer["id"])
    assert len(db.marks()) == 1


def test_old_health_is_forgotten(db: Database) -> None:
    now = int(datetime(2030, 5, 15, tzinfo=UTC).timestamp())
    for days in (1, 100, 800):
        then = now - days * DAY
        db.add_health([(then // 3600, PLUG, [1] * 7)], [(then // 3600, 60, 1)], [(then, PLUG, "offline")], [(then, then + 5, QUIET)])
    db.trim(5, 5, "2030-05-15")
    assert len(db.hour_totals(0)) == 1
    assert len(db.network_hours(0)) == len(db.events(0)) == len(db.outages(0)) == 2


# ---------------------------------------------------------------------- in Home Assistant


def report(uptime: int, **messages: int) -> str:
    devices = {
        ieee: {"messages": count, "messages_per_sec": 0.1, "leave_count": 0, "network_address_changes": 0}
        for ieee, count in ((PLUG, messages.get("plug", 0)), (LAMP, messages.get("lamp", 0)))
    }
    return json.dumps({"response_time": 1, "process": {"uptime_sec": uptime}, "devices": devices})


async def test_messages_are_the_difference_between_two_reports(hass: HomeAssistant, entry: Any) -> None:
    hub = entry.runtime_data
    topic = "zigbee2mqtt/bridge/health"
    async_fire_mqtt_message(hass, topic, report(1000, plug=500, lamp=5), retain=True)
    async_fire_mqtt_message(hass, topic, report(1600, plug=700, lamp=6))
    async_fire_mqtt_message(hass, topic, report(300, plug=20))  # Zigbee2MQTT was restarted
    async_fire_mqtt_message(hass, topic, "nonsense")
    await hass.async_block_till_done()
    view = await hub.async_health()
    assert view["talk"] == [{"ieee": PLUG, "messages": 220}, {"ieee": LAMP, "messages": 1}]


async def test_commands_answers_and_failures(hass: HomeAssistant, entry: Any, freezer: Any) -> None:
    hub = entry.runtime_data
    freezer.move_to(dt_util.utcnow() + timedelta(minutes=2))  # past the old states of a start

    def failed(name: str) -> None:
        text = f"Publish 'set' 'state' to '{name}' failed: 'Error: no answer'"
        async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/logging", json.dumps({"level": "error", "message": text}))

    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen/set", '{"state":"ON"}')
    await hass.async_block_till_done()
    freezer.tick(3)
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", '{"state":"ON"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/lamp_hall/left/set", "ON")
    async_fire_mqtt_message(hass, "zigbee2mqtt/nobody/set", "ON")
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/request/set", "ON")
    failed("lamp_hall")
    failed("lamp_hall")
    failed("nobody")
    await hass.async_block_till_done()
    rows = {row["ieee"]: row for row in (await hub.async_health())["commands"]}
    assert rows == {
        PLUG: {"ieee": PLUG, "commands": 1, "failed": 0, "answered": 1, "slow": 1, "answer_ms": 3000},
        LAMP: {"ieee": LAMP, "commands": 1, "failed": 1, "answered": 0, "slow": 0, "answer_ms": None},
    }


async def test_a_sleeping_device_does_not_count_as_slow(hass: HomeAssistant, entry: Any, freezer: Any) -> None:
    freezer.move_to(dt_util.utcnow() + timedelta(minutes=2))
    async_fire_mqtt_message(hass, "zigbee2mqtt/door_hall/set", "{}")
    async_fire_mqtt_message(hass, "zigbee2mqtt/door_hall", "{}")
    await hass.async_block_till_done()
    [row] = (await entry.runtime_data.async_health())["commands"]
    assert (row["ieee"], row["answered"]) == (SENSOR, 0)


async def test_the_alarm(hass: HomeAssistant, entry: Any, freezer: Any) -> None:
    hub = entry.runtime_data
    assert hass.states.get(SENSOR_ID).state == "off"
    await hub.async_change_settings({"quiet_min": 5})

    async def wait(seconds: int) -> None:
        for _ in range(seconds // 30):
            freezer.tick(30)
            async_fire_time_changed(hass, dt_util.utcnow())
            await hass.async_block_till_done()

    await wait(240)
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")
    await wait(240)
    assert hass.states.get(SENSOR_ID).state == "off"
    await wait(90)
    state = hass.states.get(SENSOR_ID)
    assert (state.state, state.attributes["cause"]) == ("on", QUIET)
    assert (await hub.async_overview())["status"]["network"]["problem"] is True
    # It survives a restart, and an old state sent again is not a sign of life.
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}', retain=True)
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", hub_devices(), retain=True)
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}", retain=True)
    await hass.async_block_till_done()
    assert hass.states.get(SENSOR_ID).state == "on"
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")
    await hass.async_block_till_done()
    assert hass.states.get(SENSOR_ID).state == "off"
    [outage] = (await entry.runtime_data.async_health())["outages"]
    assert outage["end"] - outage["start"] >= 300


def hub_devices() -> str:
    from .answers import DEVICES

    return json.dumps(DEVICES)


@pytest.mark.parametrize("jump", [3 * 3600, -5 * 3600])
async def test_setting_the_clock_raises_and_hides_no_alarm(hass: HomeAssistant, entry: Any, freezer: Any, jump: int) -> None:
    await entry.runtime_data.async_change_settings({"quiet_min": 10})
    start = dt_util.utcnow()

    async def at(passed: int, set_by: int) -> str:
        freezer.move_to(start + timedelta(seconds=passed + set_by))
        with patch("custom_components.zigbee_map.health._passed", return_value=base + passed):
            entry.runtime_data.health._tick(dt_util.utcnow())
            await hass.async_block_till_done()
        return hass.states.get(SENSOR_ID).state

    base = entry.runtime_data.health._clock[1]
    assert await at(300, 0) == "off"
    assert await at(330, jump) == "off"
    assert await at(570, jump) == "off"
    assert await at(630, jump) == "on"


async def test_the_broker_is_away_when_home_assistant_starts(hass: HomeAssistant, entry: Any, scan: Any, freezer: Any) -> None:
    await scan()
    with patch("custom_components.zigbee_map.health.mqtt.is_connected", return_value=False):
        await hass.config_entries.async_reload(entry.entry_id)
        await hass.async_block_till_done()
        assert hass.states.get(SENSOR_ID).state == "unknown"
        for _ in range(9):
            freezer.tick(30)
            async_fire_time_changed(hass, dt_util.utcnow())
            await hass.async_block_till_done()
        state = hass.states.get(SENSOR_ID)
        assert (state.state, state.attributes["cause"]) == ("on", BROKER)
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}', retain=True)
    freezer.tick(30)
    async_fire_time_changed(hass, dt_util.utcnow())
    await hass.async_block_till_done()
    assert hass.states.get(SENSOR_ID).state == "off"


async def test_old_counts_go_without_any_scan(hass: HomeAssistant, entry: Any, freezer: Any) -> None:
    hub = entry.runtime_data
    async_fire_mqtt_message(hass, "zigbee2mqtt/plug_kitchen", "{}")
    await hass.async_block_till_done()
    await hub.async_health()
    assert len(hub.db.device_hours(0, 10**9)) == 1
    freezer.tick(timedelta(days=62))
    await hub.async_health()
    assert hub.db.device_hours(0, 10**9) == []


async def test_zigbee2mqtt_away(hass: HomeAssistant, entry: Any, freezer: Any) -> None:
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"offline"}')
    for _ in range(9):
        freezer.tick(30)
        async_fire_time_changed(hass, dt_util.utcnow())
        await hass.async_block_till_done()
    assert hass.states.get(SENSOR_ID).attributes["cause"] == BRIDGE
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}')
    freezer.tick(30)
    async_fire_time_changed(hass, dt_util.utcnow())
    await hass.async_block_till_done()
    assert hass.states.get(SENSOR_ID).state == "off"


async def test_a_device_that_drops_out(hass: HomeAssistant, entry: Any) -> None:
    topic = "zigbee2mqtt/plug_kitchen/availability"
    async_fire_mqtt_message(hass, topic, '{"state":"online"}', retain=True)
    async_fire_mqtt_message(hass, topic, '{"state":"offline"}')
    async_fire_mqtt_message(hass, topic, '{"state":"online"}')
    await hass.async_block_till_done()
    [row] = (await entry.runtime_data.async_health())["drops"]
    assert row["ieee"] == PLUG
    assert row["days"][-1] == 1


async def test_marks_and_the_wall_switch_over_the_page(hass: HomeAssistant, entry: Any, hass_ws_client: Any, scan: Any) -> None:
    await scan()
    client = await hass_ws_client(hass)

    async def ask(name: str, **fields: Any) -> Any:
        await client.send_json_auto_id({"type": f"zigbee_map/{name}", **fields})
        answer = await client.receive_json()
        assert answer["success"], answer
        return answer["result"]

    mark = await ask("mark/add", text="  Sensor swapped ")
    [found] = await ask("marks")
    assert (found["id"], found["text"]) == (mark["id"], "Sensor swapped")
    await ask("mark/delete", mark=mark["id"])
    assert await ask("marks") == []
    await ask("device/wall", ieee=PLUG, off=True)
    devices = {row["ieee"]: row for row in (await entry.runtime_data.async_overview())["devices"]}
    assert devices[PLUG]["wall_off"] and not devices[HUB]["wall_off"]
    await ask("device/wall", ieee=PLUG, off=False)
    assert entry.runtime_data.db.wall_off() == []
    assert (await ask("health"))["network"]["problem"] is False
