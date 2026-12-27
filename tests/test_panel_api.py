"""What the page asks for: rights, floors, pictures, export and import."""

from __future__ import annotations

from datetime import timedelta
import io
import json
from typing import Any
import zipfile

from homeassistant.components.frontend import DATA_PANELS
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar, device_registry as dr
from homeassistant.util import dt as dt_util
from PIL import Image
import pytest
from pytest_homeassistant_custom_component.common import async_fire_time_changed

from custom_components.zigbee_map.const import DOMAIN

from .answers import LAMP, PLUG


@pytest.fixture
async def ws(hass: HomeAssistant, entry: Any, hass_ws_client: Any) -> Any:
    client = await hass_ws_client(hass)

    async def ask(name: str, /, **fields: Any) -> Any:
        await client.send_json_auto_id({"type": f"{DOMAIN}/{name}", **fields})
        while (message := await client.receive_json())["type"] != "result":
            pass
        return message["result"] if message["success"] else message["error"]

    return ask


@pytest.fixture
async def reader(hass: HomeAssistant, entry: Any, hass_ws_client: Any, hass_read_only_access_token: str) -> Any:
    client = await hass_ws_client(hass, hass_read_only_access_token)

    async def ask(name: str, /, **fields: Any) -> Any:
        await client.send_json_auto_id({"type": f"{DOMAIN}/{name}", **fields})
        return await client.receive_json()

    return ask


async def upload(client: Any, floor: str, data: bytes) -> Any:
    return await client.post(f"/api/{DOMAIN}/image/{floor}", data=data)


async def test_floor_plan_from_upload_to_scale(hass: HomeAssistant, entry: Any, ws: Any, hass_client: Any, picture: Any) -> None:
    http = await hass_client()
    floor = (await ws("floor/add", name=" Ground floor "))["id"]
    assert (await http.get(f"/api/{DOMAIN}/image/{floor}")).status == 404
    response = await upload(http, floor, picture(1000, 500))
    assert (response.status, await response.json()) == (200, {"fits": True})
    shown = await http.get(f"/api/{DOMAIN}/image/{floor}")
    assert shown.status == 200
    assert shown.headers["Content-Type"] == "image/png"
    assert "private" in shown.headers["Cache-Control"]
    await ws("position/set", ieee=PLUG, floor=floor, pixel=[500, 250])
    await ws("floor/scale", floor=floor, line=[[0, 0], [500, 0]], metres=5)
    view = await entry.runtime_data.async_overview()
    assert view["floors"][0]["name"] == "Ground floor"
    assert view["floors"][0]["scale"] == pytest.approx(0.01)
    plug = next(device for device in view["devices"] if device["ieee"] == PLUG)
    assert plug["position"]["x"] == pytest.approx(5)
    # The page sends spots of the picture, so an old scale in the browser cannot misplace a device.
    await ws("position/set", ieee=LAMP, floor=floor, pixel=[200, 100])
    lamp = entry.runtime_data.db.positions()[LAMP]
    assert (lamp["x"], lamp["y"]) == (pytest.approx(2), pytest.approx(1))
    # A second picture replaces the first one's file.
    assert (await (await upload(http, floor, picture(500, 500))).json()) == {"fits": False}
    assert len(list(entry.runtime_data.images.iterdir())) == 1
    await ws("floor/delete", floor=floor)
    assert list(entry.runtime_data.images.iterdir()) == []
    assert not list(entry.runtime_data.folder.glob("tmp-*"))
    assert (await ws("floor/rename", floor=floor, name="x"))["code"] == "not_found"


async def test_only_real_pictures_are_taken(entry: Any, ws: Any, hass_client: Any, picture: Any) -> None:
    http = await hass_client()
    floor = (await ws("floor/add", name="Ground"))["id"]
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    for wrong in (svg, b"", b"\x89PNG\r\n\x1a\n broken", picture(5, 5), picture(kind="GIF"), picture()[:-40]):
        response = await upload(http, floor, wrong)
        assert response.status == 400, wrong[:20]
        assert (await response.json())["message"]
    assert (await upload(http, "unknown", picture())).status == 404
    assert list(entry.runtime_data.images.iterdir()) == []
    assert not list(entry.runtime_data.folder.glob("tmp-*"))


async def test_a_photo_is_turned_upright_and_loses_its_hidden_data(
    entry: Any, ws: Any, hass_client: Any, picture: Any
) -> None:
    exif = Image.Exif()
    exif[0x0112] = 6  # turned
    exif[0x010E] = "secret place"
    http = await hass_client()
    floor = (await ws("floor/add", name="Ground"))["id"]
    assert (await upload(http, floor, picture(400, 200, "JPEG", exif=exif))).status == 200
    data = await (await http.get(f"/api/{DOMAIN}/image/{floor}")).read()
    assert b"secret place" not in data
    assert Image.open(io.BytesIO(data)).size == (200, 400)


async def test_a_large_picture_is_made_smaller(entry: Any, ws: Any, hass_client: Any, picture: Any) -> None:
    http = await hass_client()
    floor = (await ws("floor/add", name="Ground"))["id"]
    assert (await upload(http, floor, picture(8000, 4000))).status == 200
    stored = entry.runtime_data.db.floor(floor)
    assert (stored["width"], stored["height"]) == (5000, 2500)


async def test_without_a_login_nothing_is_shown(entry: Any, ws: Any, hass_client_no_auth: Any) -> None:
    floor = (await ws("floor/add", name="Ground"))["id"]
    http = await hass_client_no_auth()
    assert (await http.get(f"/api/{DOMAIN}/image/{floor}")).status == 401
    assert (await http.post(f"/api/{DOMAIN}/image/{floor}", data=b"x")).status == 401
    assert (await http.get(f"/api/{DOMAIN}/export")).status == 401
    assert (await http.post(f"/api/{DOMAIN}/import", data=b"x")).status == 401


async def test_who_may_look_and_who_may_change(
    hass: HomeAssistant, entry: Any, ws: Any, reader: Any, hass_client: Any, hass_read_only_access_token: str, picture: Any
) -> None:
    floor = (await ws("floor/add", name="Ground"))["id"]
    await upload(await hass_client(), floor, picture())
    http = await hass_client(hass_read_only_access_token)
    assert hass.data[DATA_PANELS]["zigbee-map"].require_admin is True
    assert (await reader("history"))["error"]["code"] == "unauthorized"
    assert (await reader("subscribe"))["error"]["code"] == "unauthorized"
    assert (await http.get(f"/api/{DOMAIN}/image/{floor}")).status == 403
    await ws("settings/set", settings={"everyone_can_view": True})
    assert hass.data[DATA_PANELS]["zigbee-map"].require_admin is False
    assert (await reader("history"))["success"]
    assert (await http.get(f"/api/{DOMAIN}/image/{floor}")).status == 200
    # Looking is not changing.
    changes = {
        "scan/start": {},
        "settings/set": {"settings": {}},
        "floor/add": {"name": "x"},
        "floor/delete": {"floor": floor},
        "position/set": {"ieee": PLUG, "floor": floor, "pixel": [1, 1]},
        "rooms/set": {"rooms": {}},
        "icons/set": {"icons": {}},
        "import/undo": {},
    }
    for name, fields in changes.items():
        assert (await reader(name, **fields))["error"]["code"] == "unauthorized", name
    assert (await upload(http, floor, picture())).status == 403
    assert (await http.get(f"/api/{DOMAIN}/export")).status == 403
    assert (await http.post(f"/api/{DOMAIN}/import", data=b"x")).status == 403


async def test_watching(hass: HomeAssistant, entry: Any, scan: Any, hass_ws_client: Any) -> None:
    client = await hass_ws_client(hass)
    await scan()
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    messages = [await client.receive_json(), await client.receive_json()]
    first = next(message for message in messages if message["type"] == "event")["event"]
    assert len(first["links"]) == 4
    assert first["scan"]["summary"]["devices"] == 5
    assert "payload" not in json.dumps(first)
    entry.runtime_data.changed()
    entry.runtime_data.changed()
    second = (await client.receive_json())["event"]
    assert "links" not in second  # the scan did not change


async def test_the_area_in_home_assistant_is_the_room(hass: HomeAssistant, entry: Any, ws: Any, scan: Any) -> None:
    areas = ar.async_get(hass)
    hall, kitchen = areas.async_create("Hall"), areas.async_create("Kitchen")
    registry = dr.async_get(hass)
    device = registry.async_get_or_create(
        config_entry_id=hass.config_entries.async_entries("mqtt")[0].entry_id,
        identifiers={("mqtt", f"zigbee2mqtt_{LAMP}")},
    )
    await scan()

    async def lamp() -> tuple[Any, ...]:
        view = await entry.runtime_data.async_overview()
        return next((d["room"], d["room_from"], d["suggested"]) for d in view["devices"] if d["ieee"] == LAMP)

    # Without an area its name (lamp_hall) is only a guess, and a room can be chosen here.
    assert await lamp() == (None, None, {"area_id": hall.id, "source": "name"})
    await ws("rooms/set", rooms={LAMP: hall.id})
    assert await lamp() == (hall.id, "page", None)
    assert registry.async_get(device.id).area_id is None  # Home Assistant is untouched
    assert (await ws("rooms/set", rooms={LAMP: "nowhere"}))["code"] == "not_found"
    # With an area there is nothing to choose or confirm, whatever was chosen before and whatever the name says.
    registry.async_update_device(device.id, area_id=kitchen.id)
    assert await lamp() == (kitchen.id, "home_assistant", None)
    # The area was deleted: the room chosen here counts again.
    areas.async_delete(kitchen.id)
    assert await lamp() == (hall.id, "page", None)
    await ws("rooms/set", rooms={LAMP: None})
    assert await lamp() == (None, None, {"area_id": hall.id, "source": "name"})


async def test_an_icon_can_be_chosen(entry: Any, ws: Any, scan: Any) -> None:
    await scan()

    async def lamp() -> tuple[Any, ...]:
        view = await entry.runtime_data.async_overview()
        return next((d["kind"], d["icon"]) for d in view["devices"] if d["ieee"] == LAMP)

    assert await lamp() == ("light", None)
    await ws("icons/set", icons={LAMP: "ceiling", PLUG: "tv"})
    assert await lamp() == ("light", "ceiling")
    assert (await ws("icons/set", icons={LAMP: "rocket"}))["code"] == "invalid_format"
    await ws("icons/set", icons={LAMP: None})
    assert await lamp() == ("light", None)
    db = entry.runtime_data.db
    assert db.icons() == {PLUG: "tv"}
    # An icon only a newer version knows is not shown, and not lost either.
    db.set_meta("icons", {PLUG: "hologram"})
    db.set_icons({LAMP: "lamp"})
    assert db.icons() == {LAMP: "lamp"}
    assert db.get_meta("icons")[PLUG] == "hologram"


async def test_history_and_old_scans(entry: Any, ws: Any, scan: Any) -> None:
    await scan()
    await scan(links=[])
    history = await ws("history")
    assert len(history["scans"]) == 2
    assert history["storage"]["scans"] == 2
    newest, oldest = (item["id"] for item in history["scans"])
    old = await ws("scan/get", scan_id=oldest)
    assert len(old["links"]) == 4
    assert "scan" not in old
    result = await ws("compare", before=f"scan:{oldest}", after=f"scan:{newest}")
    assert len(result["links_lost"]) == 4
    assert result["names"][LAMP] == "lamp_hall"
    assert (await ws("trend/device", ieee=LAMP))[0]["links"] == 0
    assert (await ws("scan/get", scan_id=999))["code"] == "not_found"
    await ws("settings/set", settings={"keep_scans": 1})
    assert len((await ws("history"))["scans"]) == 1


async def test_export_import_and_undo(entry: Any, ws: Any, scan: Any, hass_client: Any, picture: Any) -> None:
    http = await hass_client()
    floor = (await ws("floor/add", name="Ground"))["id"]
    await upload(http, floor, picture())
    await ws("position/set", ieee=PLUG, floor=floor, pixel=[20, 30])
    await ws("settings/set", settings={"keep_scans": 9, "schedule_mode": "daily"})
    await scan()
    response = await http.get(f"/api/{DOMAIN}/export")
    assert response.status == 200
    assert "zigbee-map-" in response.headers["Content-Disposition"]
    data = await response.read()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == 3

    assert (await ws("import/undo"))["code"] == "not_found"
    await ws("floor/delete", floor=floor)
    await ws("settings/set", settings={"keep_scans": 3, "schedule_mode": "off"})
    response = await http.post(f"/api/{DOMAIN}/import", data=data)
    assert response.status == 200, await response.text()
    hub = entry.runtime_data
    view = await hub.async_overview()
    assert view["floors"][0]["id"] == floor
    assert next(device for device in view["devices"] if device["ieee"] == PLUG)["position"]["x"] == pytest.approx(0.6)
    assert view["settings"]["keep_scans"] == 9
    assert view["settings"]["schedule_mode"] == "off"  # an import never starts scanning
    assert (await http.get(f"/api/{DOMAIN}/image/{floor}")).status == 200

    assert await ws("import/undo") is None
    assert (await hub.async_overview())["floors"] == []
    assert not list(hub.folder.glob("tmp-*"))


async def test_a_wrong_import_changes_nothing(entry: Any, ws: Any, scan: Any, hass_client: Any) -> None:
    http = await hass_client()
    await ws("floor/add", name="Ground")
    await scan()
    good = await (await http.get(f"/api/{DOMAIN}/export")).read()

    def changed(remove: str = "", **files: bytes) -> bytes:
        out = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(good)) as old, zipfile.ZipFile(out, "w") as new:
            for name in old.namelist():
                if name != remove and name not in files:
                    new.writestr(name, old.read(name))
            for name, content in files.items():
                new.writestr(name, content)
        return out.getvalue()

    for wrong in (
        b"no zip",
        changed("map.db"),
        changed("manifest.json"),
        changed(**{"map.db": b"nonsense"}),
        changed(**{"manifest.json": b'{"format":"other"}'}),
        good[: len(good) // 2],
    ):
        response = await http.post(f"/api/{DOMAIN}/import", data=wrong)
        assert response.status == 400
    # A path that points outside is not unpacked.
    evil = changed(**{"images/../../evil.png": b"x"})
    assert (await http.post(f"/api/{DOMAIN}/import", data=evil)).status == 200
    assert not list(entry.runtime_data.folder.parent.rglob("evil*"))
    assert len((await entry.runtime_data.async_overview())["floors"]) == 1
    assert entry.runtime_data.latest is not None


async def test_bad_numbers_are_refused(entry: Any, ws: Any) -> None:
    floor = (await ws("floor/add", name="Ground"))["id"]
    assert (await ws("position/set", ieee="plug", floor=floor, pixel=[1, 1]))["code"] == "invalid_format"
    assert (await ws("position/set", ieee=PLUG, floor=floor, pixel=["1", 1]))["code"] == "invalid_format"
    assert (await ws("floor/scale", floor=floor, line=[[0, 0], [5, 5]], metres=5))["code"] == "invalid_format"
    assert (await ws("settings/set", settings={"lqi_weak": 200}))["code"] == "invalid_format"
    assert (await ws("floor/add", name="  "))["code"] == "invalid_format"


async def test_the_page_stays_through_a_reload(hass: HomeAssistant, entry: Any) -> None:
    panels = hass.data[DATA_PANELS]
    assert panels["zigbee-map"].config["_panel_custom"]["module_url"].startswith("/zigbee_map_static/")
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert "zigbee-map" in panels
    await hass.config_entries.async_remove(entry.entry_id)
    await hass.async_block_till_done()
    assert "zigbee-map" not in panels


async def test_an_open_page_follows_a_reload(hass: HomeAssistant, entry: Any, scan: Any, hass_ws_client: Any) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    await client.receive_json(), await client.receive_json()
    old = entry.runtime_data
    await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.runtime_data is not old
    assert old._listeners == []
    assert (await client.receive_json())["event"]["scan"] is None
    await scan()
    while (view := (await client.receive_json())["event"])["scan"] is None:
        pass
    assert len(view["links"]) == 4
    # While it is not loaded, the page's refresh does nothing.
    await hass.config_entries.async_unload(entry.entry_id)
    async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=61))
    await hass.async_block_till_done()
