"""Pictures, export and import over HTTP, for logged-in users only."""

from __future__ import annotations

from pathlib import Path
import tempfile

from aiohttp import web
from homeassistant.components.http import KEY_HASS, KEY_HASS_USER, HomeAssistantView
from homeassistant.core import HomeAssistant, callback
from homeassistant.util import dt as dt_util

from .const import DOMAIN, MAX_IMAGE_BYTES, MAX_IMPORT_BYTES
from .db import NotFound
from .hub import Hub
from .images import BadImage, content_type
from .transfer import BadImport

PRIVATE = {"Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff"}


@callback
def async_register(hass: HomeAssistant) -> None:
    hass.http.register_view(ImageView)
    hass.http.register_view(ExportView)
    hass.http.register_view(ImportView)


def _hub(request: web.Request, *, change: bool) -> Hub:
    """The hub, if this user may see it (or change it)."""
    hass = request.app[KEY_HASS]
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    if not entries:
        raise web.HTTPServiceUnavailable(text="Zigbee Map is not loaded")
    hub: Hub = entries[0].runtime_data
    user = request[KEY_HASS_USER]
    if not user.is_admin and (change or not hub.settings["everyone_can_view"]):
        raise web.HTTPForbidden(text="You have no access to Zigbee Map")
    return hub


async def _receive(request: web.Request, hub: Hub, limit: int) -> Path:
    """Stream the body of a request into a temporary file, up to ``limit`` bytes."""
    hass = hub.hass
    if (request.content_length or 0) > limit:
        raise web.HTTPRequestEntityTooLarge(max_size=limit, actual_size=request.content_length or 0)

    def create() -> Path:
        with tempfile.NamedTemporaryFile(dir=hub.folder, prefix="tmp-", delete=False) as file:
            return Path(file.name)

    path = await hass.async_add_executor_job(create)
    size = 0
    try:
        file = await hass.async_add_executor_job(path.open, "wb")
        try:
            async for chunk in request.content.iter_chunked(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    raise web.HTTPRequestEntityTooLarge(max_size=limit, actual_size=size)
                await hass.async_add_executor_job(file.write, chunk)
        finally:
            await hass.async_add_executor_job(file.close)
    except BaseException:
        await hass.async_add_executor_job(path.unlink, True)
        raise
    return path


class ImageView(HomeAssistantView):
    """The picture of one floor."""

    url = f"/api/{DOMAIN}/image/{{floor_id}}"
    name = f"api:{DOMAIN}:image"
    requires_auth = True

    async def get(self, request: web.Request, floor_id: str) -> web.StreamResponse:
        hub = _hub(request, change=False)
        try:
            floor = await hub.hass.async_add_executor_job(hub.db.floor, floor_id)
        except NotFound as err:
            raise web.HTTPNotFound from err
        path = hub.images / (floor["image"] or "none")
        if not floor["image"] or not await hub.hass.async_add_executor_job(path.is_file):
            raise web.HTTPNotFound
        return web.FileResponse(path, headers=PRIVATE | {"Content-Type": content_type(path.name)})

    async def post(self, request: web.Request, floor_id: str) -> web.Response:
        """Give the floor a new picture: the request body is the file."""
        hub = _hub(request, change=True)
        path = await _receive(request, hub, MAX_IMAGE_BYTES)
        try:
            fits = await hub.async_set_image(floor_id, path)
        except NotFound:
            return self.json_message("This floor does not exist", 404)
        except BadImage as err:
            return self.json_message(str(err), 400)
        finally:
            await hub.hass.async_add_executor_job(path.unlink, True)
        return self.json({"fits": fits})


class ExportView(HomeAssistantView):
    """Everything in one zip."""

    url = f"/api/{DOMAIN}/export"
    name = f"api:{DOMAIN}:export"
    requires_auth = True

    async def get(self, request: web.Request) -> web.StreamResponse:
        hub = _hub(request, change=True)
        path = await hub.async_export()
        try:
            day = dt_util.now().date().isoformat()
            response = web.StreamResponse(
                headers=PRIVATE
                | {
                    "Content-Type": "application/zip",
                    "Content-Disposition": f'attachment; filename="zigbee-map-{day}.zip"',
                }
            )
            file = await hub.hass.async_add_executor_job(path.open, "rb")
            try:
                await response.prepare(request)
                while chunk := await hub.hass.async_add_executor_job(file.read, 1024 * 1024):
                    await response.write(chunk)
                await response.write_eof()
            finally:
                await hub.hass.async_add_executor_job(file.close)
        finally:
            await hub.hass.async_add_executor_job(path.unlink, True)
        return response


class ImportView(HomeAssistantView):
    """Replace everything with an export: the request body is the zip."""

    url = f"/api/{DOMAIN}/import"
    name = f"api:{DOMAIN}:import"
    requires_auth = True

    async def post(self, request: web.Request) -> web.Response:
        hub = _hub(request, change=True)
        path = await _receive(request, hub, MAX_IMPORT_BYTES)
        try:
            await hub.async_import(path)
        except BadImport as err:
            return self.json_message(str(err), 400)
        finally:
            await hub.hass.async_add_executor_job(path.unlink, True)
        return self.json({})
