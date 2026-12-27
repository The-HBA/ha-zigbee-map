"""Rooms drawn on the plan, devices put into them, and the likely next router."""

from __future__ import annotations

from datetime import timedelta
import json
import sqlite3
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar, device_registry as dr
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import async_fire_mqtt_message, async_fire_time_changed

from custom_components.zigbee_map import shapes
from custom_components.zigbee_map.db import Database, NotFound, check_file
from custom_components.zigbee_map.next_router import next_routers

from .answers import DEVICES, HUB, LAMP, PLUG, SENSOR
from .test_panel_api import upload, ws  # noqa: F401


def corner(x: float, y: float) -> dict[str, Any]:
    return {"p": [x, y], "i": None, "o": None}


def box(left: float, top: float, right: float, bottom: float) -> list[dict[str, Any]]:
    return [corner(left, top), corner(right, top), corner(right, bottom), corner(left, bottom)]


# ---------------------------------------------------------------------- shapes


def test_a_curve_is_part_of_the_room() -> None:
    # A half circle on top of a line, drawn with two points and their handles.
    dome = [{"p": [0, 0], "i": None, "o": [0, -4]}, {"p": [6, 0], "i": [6, -4], "o": None}]
    outline = shapes.outline(dome)
    assert shapes.inside(outline, (3, -2.5))
    assert not shapes.inside(outline, (3, -3.5))
    assert not shapes.inside(outline, (3, 1))
    assert shapes.surface(shapes.outline(box(0, 0, 4, 3))) == pytest.approx(12)


def test_free_spots_stay_inside_and_apart() -> None:
    # An L: its middle point lies outside of it.
    room = shapes.outline([corner(*p) for p in ((0, 0), (6, 0), (6, 1.5), (1.5, 1.5), (1.5, 6), (0, 6))])
    taken: list[Any] = []
    for _ in range(8):
        spot = shapes.free_spot(room, taken)
        assert spot is not None
        assert shapes.inside(room, spot)
        assert all((spot[0] - x) ** 2 + (spot[1] - y) ** 2 > 0.4**2 for x, y in taken)
        taken.append(spot)
    assert shapes.free_spot([(0, 0), (1, 0), (2, 0)], []) is None


@pytest.fixture
def db(tmp_path: Any) -> Any:
    database = Database(tmp_path / "map" / "map.db")
    database.open()
    yield database
    database.close()


@pytest.fixture
def floor(db: Database) -> str:
    made = db.add_floor("Ground")
    db.set_image(made, "one.png", 1200, 600)  # 1 cm per pixel
    return made


def test_rooms_keep_their_place(db: Database, floor: str) -> None:
    shape = db.set_shape(None, floor, "hall", box(0, 0, 600, 300))
    assert db.shapes()[0]["path"][2]["p"] == [6, 3]
    db.scale_floor(floor, ((0, 0), (600, 0)), 12)
    assert db.shapes()[0]["path"][2]["p"] == [12, 6]  # it grows with the picture
    db.set_image(floor, "two.png", 500, 500)
    db.align_floor(floor, ((0, 0), (500, 0)), ((0, 0), (24, 0)))
    assert db.shapes()[0]["path"][2]["p"] == [12, 6]  # another picture moves under it
    assert db.set_shape(shape, floor, "attic", box(0, 0, 100, 100)) == shape
    assert [(row["id"], row["area"]) for row in db.shapes()] == [(shape, "attic")]
    with pytest.raises(ValueError):
        db.set_shape(None, floor, "hall", box(0, 0, 1, 1))
    with pytest.raises(NotFound):
        db.set_shape("gone", floor, "hall", box(0, 0, 100, 100))
    db.delete_floor(floor)
    assert db.shapes() == []


def test_devices_go_into_their_room(db: Database, floor: str) -> None:
    db.set_shape(None, floor, "hall", box(0, 0, 400, 300))
    db.set_shape(None, floor, "attic", box(500, 0, 900, 300))
    db.set_position(PLUG, floor, (1000, 500))  # placed by the user, outside of its room
    assert db.auto_place({PLUG: "hall", LAMP: "hall", SENSOR: "cellar"}) == 1
    first = db.positions()[LAMP]
    assert first["auto"] and 0 < first["x"] < 4 and 0 < first["y"] < 3
    assert not db.positions()[PLUG]["auto"]
    assert db.auto_place({LAMP: "hall"}) == 0
    # Another area: it follows, until the user says where it is.
    assert db.auto_place({LAMP: "attic"}) == 1
    assert 5 < db.positions()[LAMP]["x"] < 9
    db.confirm_positions([LAMP])
    assert db.auto_place({LAMP: "hall"}) == 0
    # Taken off the plan: it stays off, until the user puts it back.
    db.remove_position(LAMP)
    assert db.auto_place({LAMP: "hall"}) == 0
    db.set_position(LAMP, floor, (100, 100))
    assert db.positions()[LAMP]["auto"] is False


@pytest.mark.parametrize("path", ["[]", "5", '[{"p":[0,0]}]', '[{"p":[0,"x"],"i":null,"o":null},{"p":[1,1],"i":null,"o":null}]', '[{"p":null,"i":null,"o":null},{"p":[1,1],"i":null,"o":null}]', '[{"p":[0,NaN],"i":null,"o":null},{"p":[1,1],"i":null,"o":null}]', "{"])
def test_a_damaged_room_is_refused(db: Database, floor: str, tmp_path: Any, path: str) -> None:
    db.set_shape(None, floor, "hall", box(0, 0, 400, 300))
    copy = tmp_path / "copy.db"
    db.copy_to(copy)
    check_file(copy)
    con = sqlite3.connect(copy)
    con.execute("UPDATE shapes SET path = ?", (path,))
    con.commit()
    con.close()
    with pytest.raises(ValueError):
        check_file(copy)


# ---------------------------------------------------------------------- through the page


async def settle(hass: HomeAssistant) -> None:
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=5))
    await hass.async_block_till_done(wait_background_tasks=True)


async def test_a_new_device_appears_in_its_room(hass: HomeAssistant, entry: Any, ws: Any, hass_client: Any, picture: Any) -> None:  # noqa: F811
    hall = ar.async_get(hass).async_create("Hall")
    mqtt = hass.config_entries.async_entries("mqtt")[0]
    registry = dr.async_get(hass)
    sensor = registry.async_get_or_create(config_entry_id=mqtt.entry_id, identifiers={("mqtt", f"zigbee2mqtt_{SENSOR}")})
    floor = (await ws("floor/add", name="Ground"))["id"]
    await upload(await hass_client(), floor, picture(1000, 500))
    assert (await ws("shape/set", floor=floor, area="nowhere", path=box(0, 0, 500, 500)))["code"] == "not_found"
    shape = (await ws("shape/set", floor=floor, area=hall.id, path=box(0, 0, 500, 500)))["id"]
    db = entry.runtime_data.db
    await settle(hass)
    assert db.positions() == {}
    registry.async_update_device(sensor.id, area_id=hall.id)  # as when the user gives it a room
    await settle(hass)
    assert db.positions()[SENSOR]["auto"] is True
    view = await entry.runtime_data.async_overview()
    assert view["shapes"][0]["area"] == hall.id
    await ws("position/confirm", ieees=[SENSOR])
    assert db.positions()[SENSOR]["auto"] is False
    # Switched off: nothing moves by itself. The room confirmed on the page counts like the area.
    await ws("settings/set", settings={"auto_place": False})
    await ws("rooms/set", rooms={LAMP: hall.id})
    await settle(hass)
    assert LAMP not in db.positions()
    await ws("settings/set", settings={"auto_place": True})
    await settle(hass)
    assert db.positions()[LAMP]["auto"] is True
    # A device that joins later comes with Zigbee2MQTT's list.
    late = "0x00158d0000000077"
    registry.async_get_or_create(config_entry_id=mqtt.entry_id, identifiers={("mqtt", f"zigbee2mqtt_{late}")})
    await ws("rooms/set", rooms={late: hall.id})
    await settle(hass)
    assert late not in db.positions()
    new = {"ieee_address": late, "type": "EndDevice", "friendly_name": "new", "definition": None, "disabled": False}
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", json.dumps([*DEVICES, new]))
    await settle(hass)
    assert db.positions()[late]["auto"] is True
    # A device without an area gets the room it lies in as a suggestion.
    await ws("position/set", ieee=PLUG, floor=floor, pixel=[100, 100])
    plug = next(d for d in (await entry.runtime_data.async_overview())["devices"] if d["ieee"] == PLUG)
    assert plug["suggested"] == {"area_id": hall.id, "source": "plan", "other": None}
    await ws("shape/delete", shape=shape)
    assert db.shapes() == []


# ---------------------------------------------------------------------- the next router


def line(a: str, b: str, weak: int) -> dict[str, Any]:
    return {"a": a, "b": b, "weak": weak}


def test_the_likely_next_router() -> None:
    routers = [f"r{i}" for i in range(6)]
    scan = {"nodes": {key: {"type": "Router"} for key in routers} | {"s": {"type": "EndDevice"}, "t": {"type": "EndDevice"}}}
    at = {key: {"floor": "g", "x": 3.0 * i, "y": 0.0} for i, key in enumerate(routers)} | {"s": {"floor": "g", "x": 1.0, "y": 0.0}}
    links = [line(a, b, 200 - 40 * (j - i)) for i, a in enumerate(routers) for j, b in enumerate(routers) if i < j]
    one = next_routers("s", scan, [*links, line("r0", "s", 180)], {"r0": ("d1", 180), "r4": ("d0", 60)}, at, {"r1"})
    assert one["now"] == ["r0"]
    # The earlier one first, then by distance; the offline one never, and no battery device.
    assert [(row["ieee"], row["why"]) for row in one["next"]] == [("r4", "earlier"), ("r2", "near"), ("r3", "near")]
    assert one["next"][0]["at"] == "d0"
    assert one["next"][1]["metres"] == 5.0
    # Two list it: nobody knows which one it uses, so both are named.
    two = next_routers("s", scan, [*links, line("r0", "s", 180), line("r3", "s", 90)], {}, at, set())
    assert two["now"] == ["r0", "r3"]
    assert [(row["ieee"], row["why"]) for row in two["next"]][:2] == [("r0", "listed"), ("r3", "listed")]
    # Without places or history there is nothing to say.
    assert next_routers("t", scan, [*links, line("r0", "t", 180)], {}, at, set())["next"] == []


async def test_the_next_router_from_the_page(entry: Any, ws: Any, scan: Any) -> None:  # noqa: F811
    assert await ws("device/next", ieee=SENSOR) == {"now": [], "next": []}
    await scan()
    answer = await ws("device/next", ieee=SENSOR)
    assert answer["now"] == [LAMP]
    assert HUB not in [row["ieee"] for row in answer["next"]]


async def test_an_unload_during_the_placing_is_quiet(hass: HomeAssistant, entry: Any, ws: Any, hass_client: Any, picture: Any, caplog: Any) -> None:  # noqa: F811
    hub = entry.runtime_data
    hall = ar.async_get(hass).async_create("Hall")
    floor = (await ws("floor/add", name="Ground"))["id"]
    await upload(await hass_client(), floor, picture(1000, 500))
    await ws("shape/set", floor=floor, area=hall.id, path=box(0, 0, 500, 500))
    await ws("rooms/set", rooms={LAMP: hall.id})
    write = hub.async_write

    async def late(*args: Any) -> Any:
        assert await hass.config_entries.async_unload(entry.entry_id)
        return await write(*args)

    hub.async_write = late
    await settle(hass)
    assert hub._stopped
    assert "is closed" not in caplog.text
