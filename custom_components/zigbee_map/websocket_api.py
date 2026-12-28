"""What the panel asks for and changes. Reading needs an admin, unless everyone may view."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from functools import wraps
import logging
from math import isfinite
import sqlite3
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_call_later, async_track_time_interval
from homeassistant.util import dt as dt_util
import voluptuous as vol

from . import protocol
from .compare import compare
from .const import DOMAIN, SIGNAL_CHANGED, TRIGGER_MANUAL
from .db import NotFound
from .hub import Hub
from .kinds import KINDS
from .scanner import ScanRefused
from .shapes import MAX_NODES
from .transfer import BadImport

_LOGGER = logging.getLogger(__name__)

type Handler = Callable[[HomeAssistant, websocket_api.ActiveConnection, dict[str, Any], Hub], Awaitable[Any]]

#: Changes that come in a burst are sent once.
PUSH_DELAY_S = 0.5
#: "Last seen" is refreshed this often while the panel is open.
REFRESH = timedelta(seconds=60)


def _ieee(value: Any) -> str:
    if (ieee := protocol.ieee_of(value)) is None:
        raise vol.Invalid("not an IEEE address")
    return ieee


def _coordinate(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not isfinite(value) or abs(value) > 1e6:
        raise vol.Invalid("not a coordinate")
    return float(value)


def _point(value: Any) -> tuple[float, float]:
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise vol.Invalid("not a point")
    return (_coordinate(value[0]), _coordinate(value[1]))


def _two_points(value: Any) -> tuple[tuple[float, float], tuple[float, float]]:
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise vol.Invalid("not two points")
    return (_point(value[0]), _point(value[1]))


def _node(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != {"p", "i", "o"}:
        raise vol.Invalid("not a point of a room")
    return {"p": _point(value["p"]), **{key: None if value[key] is None else _point(value[key]) for key in ("i", "o")}}


NAME = vol.All(str, vol.Strip, vol.Length(min=1, max=60))
ID = vol.All(str, vol.Length(min=1, max=64))

COMMANDS: list[Callable[..., None]] = []


def _command(
    name: str, fields: dict[Any, Any] | None = None, *, change: bool = False
) -> Callable[[Handler], Handler]:
    """Register a command. ``change`` commands are for admins only."""

    def decorate(func: Handler) -> Handler:
        @websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/{name}", **(fields or {})})
        @websocket_api.async_response
        @wraps(func)
        async def handle(
            hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
        ) -> None:
            entries = hass.config_entries.async_loaded_entries(DOMAIN)
            if not entries:
                connection.send_error(msg["id"], "not_loaded", "Zigbee Map is not loaded")
                return
            hub: Hub = entries[0].runtime_data
            if not connection.user.is_admin and (change or not hub.settings["everyone_can_view"]):
                connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED, "Only for administrators")
                return
            try:
                result = await func(hass, connection, msg, hub)
            except NotFound as err:
                connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, str(err))
            except ScanRefused as err:
                connection.send_error(msg["id"], "refused", str(err))
            except sqlite3.Error as err:
                _LOGGER.exception("The map's database failed")
                connection.send_error(msg["id"], websocket_api.ERR_HOME_ASSISTANT_ERROR, f"The database failed: {err}")
            except (vol.Invalid, ValueError) as err:
                connection.send_error(msg["id"], websocket_api.ERR_INVALID_FORMAT, str(err))
            else:
                connection.send_result(msg["id"], result)
                if change:
                    hub.changed()

        COMMANDS.append(handle)
        return func

    return decorate


@callback
def async_register(hass: HomeAssistant) -> None:
    for command in COMMANDS:
        websocket_api.async_register_command(hass, command)


# ---------------------------------------------------------------------- watching


@_command("subscribe")
async def _subscribe(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any], _hub: Hub
) -> None:
    """The whole picture now and after every change. Links only come along when they are new."""
    sent_scan: Any = ()
    timer: CALLBACK_TYPE | None = None
    closed = False

    async def push(_now: datetime | None = None) -> None:
        nonlocal sent_scan, timer
        timer = None
        # Not the hub from above: the integration may have been reloaded since, or be stopped just now.
        entries = hass.config_entries.async_loaded_entries(DOMAIN)
        if closed or not entries:
            return
        hub: Hub = entries[0].runtime_data
        try:
            view = await hub.async_overview()
        except RuntimeError:  # stopped meanwhile; the next start sends a new view
            return
        if closed:
            return
        # The user may have lost the right to look while the panel was open.
        if not connection.user.is_admin and not hub.settings["everyone_can_view"]:
            return
        scan_id = (view["scan"]["id"], view["scan"]["at"]) if view["scan"] else None
        if scan_id == sent_scan:
            del view["links"]
        sent_scan = scan_id
        connection.send_message(websocket_api.event_message(msg["id"], view))

    @callback
    def changed() -> None:
        nonlocal timer
        if timer is None:
            timer = async_call_later(hass, PUSH_DELAY_S, push)

    remove_listener = async_dispatcher_connect(hass, SIGNAL_CHANGED, changed)
    remove_interval = async_track_time_interval(hass, push, REFRESH)

    @callback
    def close() -> None:
        nonlocal closed
        closed = True
        remove_listener()
        remove_interval()
        if timer:
            timer()

    connection.subscriptions[msg["id"]] = close
    await push()


@_command("history")
async def _history(hass: HomeAssistant, _connection: Any, _msg: dict[str, Any], hub: Hub) -> dict[str, Any]:
    def read() -> dict[str, Any]:
        return {
            "scans": hub.db.scan_list(),
            "failures": hub.db.failures(),
            "days": hub.db.days(),
            "storage": hub.storage(),
        }

    return await hass.async_add_executor_job(read)


@_command("scan/get", {vol.Required("scan_id"): int})
async def _scan_get(hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> dict[str, Any]:
    """An older scan, to show on the map."""
    found = await hass.async_add_executor_job(hub.db.scan, msg["scan_id"])
    scan = found.pop("scan")
    links = protocol.links_of(scan)
    rows = protocol.device_rows(scan, links)
    return found | {"links": links, "devices": [{"ieee": ieee, **row} for ieee, row in rows.items()]}


@_command("compare", {vol.Required("before"): ID, vol.Required("after"): ID})
async def _compare(hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> dict[str, Any]:
    def read() -> dict[str, Any]:
        before, after = hub.db.side(msg["before"]), hub.db.side(msg["after"])
        names = {
            ieee: row["name"] for side in (before, after) for ieee, row in side["devices"].items()
        }
        return compare(before, after) | {"names": names}

    return await hass.async_add_executor_job(read)


@_command("trend/device", {vol.Required("ieee"): _ieee})
async def _trend_device(hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> list[Any]:
    return await hass.async_add_executor_job(hub.db.device_trend, msg["ieee"])


@_command("trend/link", {vol.Required("a"): _ieee, vol.Required("b"): _ieee})
async def _trend_link(hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> list[Any]:
    return await hass.async_add_executor_job(hub.db.link_trend, msg["a"], msg["b"])


@_command("device/next", {vol.Required("ieee"): _ieee})
async def _device_next(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> dict[str, Any]:
    return await hub.async_next_routers(msg["ieee"])


@_command("health")
async def _health(_hass: HomeAssistant, _connection: Any, _msg: dict[str, Any], hub: Hub) -> dict[str, Any]:
    return await hub.async_health()


@_command("marks")
async def _marks(_hass: HomeAssistant, _connection: Any, _msg: dict[str, Any], hub: Hub) -> list[dict[str, Any]]:
    return await hub.async_health_marks()


# ---------------------------------------------------------------------- changing


@_command("mark/add", {vol.Required("text"): NAME, vol.Optional("at"): vol.All(int, vol.Range(min=0))}, change=True)
async def _mark_add(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> dict[str, int]:
    """Note that something was changed in the network now, to compare before and after."""
    now = int(dt_util.utcnow().timestamp())
    return {"id": await hub.async_write(hub.db.add_mark, min(now, msg.get("at", now)), msg["text"])}


@_command("mark/delete", {vol.Required("mark"): int}, change=True)
async def _mark_delete(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_write(hub.db.delete_mark, msg["mark"])


@_command("device/wall", {vol.Required("ieee"): _ieee, vol.Required("off"): bool}, change=True)
async def _device_wall(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    """Note that people switch this router off at the wall. Nothing is sent to it."""
    await hub.async_write(hub.db.set_wall_off, msg["ieee"], msg["off"])


@_command("scan/start", {vol.Optional("routes", default=False): bool}, change=True)
async def _scan_start(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_scan(TRIGGER_MANUAL, routes=msg["routes"])


@_command("settings/set", {vol.Required("settings"): dict}, change=True)
async def _settings_set(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_change_settings(msg["settings"])


@_command("floor/add", {vol.Required("name"): NAME}, change=True)
async def _floor_add(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> dict[str, str]:
    return {"id": await hub.async_write(hub.db.add_floor, msg["name"])}


@_command("floor/rename", {vol.Required("floor"): ID, vol.Required("name"): NAME}, change=True)
async def _floor_rename(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_write(hub.db.rename_floor, msg["floor"], msg["name"])


@_command("floor/order", {vol.Required("floors"): [ID]}, change=True)
async def _floor_order(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_write(hub.db.order_floors, msg["floors"])


@_command("floor/delete", {vol.Required("floor"): ID}, change=True)
async def _floor_delete(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_delete_floor(msg["floor"])


@_command(
    "floor/scale",
    {vol.Required("floor"): ID, vol.Required("line"): _two_points, vol.Required("metres"): _coordinate},
    change=True,
)
async def _floor_scale(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    """The line is in pixels of the image."""
    await hub.async_write(hub.db.scale_floor, msg["floor"], msg["line"], msg["metres"])


@_command(
    "floor/align",
    {vol.Required("floor"): ID, vol.Required("pixels"): _two_points, vol.Required("plan"): _two_points},
    change=True,
)
async def _floor_align(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_write(hub.db.align_floor, msg["floor"], msg["pixels"], msg["plan"])


@_command(
    "position/set",
    {
        vol.Required("ieee"): _ieee,
        vol.Required("floor"): ID,
        vol.Required("pixel"): _point,
    },
    change=True,
)
async def _position_set(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_write(hub.db.set_position, msg["ieee"], msg["floor"], msg["pixel"])


@_command("position/remove", {vol.Required("ieee"): _ieee}, change=True)
async def _position_remove(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_write(hub.db.remove_position, msg["ieee"])


@_command("position/confirm", {vol.Required("ieees"): [_ieee]}, change=True)
async def _position_confirm(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_write(hub.db.confirm_positions, msg["ieees"])


@_command(
    "shape/set",
    {
        vol.Optional("shape"): ID,
        vol.Required("floor"): ID,
        vol.Required("area"): ID,
        vol.Required("path"): vol.All([_node], vol.Length(min=2, max=MAX_NODES)),
    },
    change=True,
)
async def _shape_set(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> dict[str, str]:
    """Draw a room, in pixels of the image."""
    if msg["area"] not in hub.areas():
        raise NotFound("this area does not exist in Home Assistant")
    shape = await hub.async_write(hub.db.set_shape, msg.get("shape"), msg["floor"], msg["area"], msg["path"])
    hub.place_soon()
    return {"id": shape}


@_command("shape/delete", {vol.Required("shape"): ID}, change=True)
async def _shape_delete(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    await hub.async_write(hub.db.delete_shape, msg["shape"])


@_command("rooms/set", {vol.Required("rooms"): {_ieee: vol.Any(None, ID)}}, change=True)
async def _rooms_set(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    """Confirm the room of one or more devices. This never changes Home Assistant's own areas."""
    areas = hub.areas()
    if any(area is not None and area not in areas for area in msg["rooms"].values()):
        raise NotFound("this area does not exist in Home Assistant")
    await hub.async_write(hub.db.set_rooms, msg["rooms"])
    hub.place_soon()


@_command("icons/set", {vol.Required("icons"): {_ieee: vol.Any(None, vol.In(KINDS))}}, change=True)
async def _icons_set(_hass: HomeAssistant, _connection: Any, msg: dict[str, Any], hub: Hub) -> None:
    """Choose the icon of devices on this page; None goes back to the automatic one."""
    await hub.async_write(hub.db.set_icons, msg["icons"])


@_command("import/undo", change=True)
async def _import_undo(_hass: HomeAssistant, _connection: Any, _msg: dict[str, Any], hub: Hub) -> None:
    try:
        await hub.async_undo_import()
    except BadImport as err:
        raise NotFound(str(err)) from err
