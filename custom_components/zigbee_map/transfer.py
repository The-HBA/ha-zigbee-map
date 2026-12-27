"""Export and import of everything: scans, history, floors, positions and pictures (blocking)."""

from __future__ import annotations

from collections.abc import Mapping
import json
from pathlib import Path
import re
import shutil
import tempfile
from typing import Any
import zipfile

from .const import BEFORE_IMPORT_FILE, DB_FILE, DOMAIN, IMAGES_DIR, MAX_IMPORT_BYTES
from .db import Database, check_file

FORMAT_VERSION = 1
MANIFEST = "manifest.json"
IMAGE_NAME = re.compile(r"^[0-9a-f]{32}\.(png|jpg|webp)$")


class BadImport(ValueError):
    """The file cannot be imported; the message is for the user."""


def write_export(db: Database, folder: Path, settings: Mapping[str, Any], target: Path) -> None:
    """One zip with the database, the pictures in use and the settings."""
    with tempfile.TemporaryDirectory(dir=folder, prefix="tmp-") as work:
        copy = Path(work) / DB_FILE
        db.copy_to(copy)
        used = [floor["image"] for floor in db.floors() if floor["image"]]
        part = Path(work) / "export.zip"
        with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as archive:
            head = {"format": DOMAIN, "version": FORMAT_VERSION, "settings": dict(settings)}
            archive.writestr(MANIFEST, json.dumps(head, indent=2))
            archive.write(copy, DB_FILE)
            for name in used:
                if (path := folder / IMAGES_DIR / name).is_file():
                    archive.write(path, f"{IMAGES_DIR}/{name}", zipfile.ZIP_STORED)
        part.replace(target)


def _unpack(source: Path, work: Path) -> dict[str, Any]:
    """Unpack and check a zip into ``work``; returns its settings."""
    try:
        with zipfile.ZipFile(source) as archive:
            infos = {info.filename: info for info in archive.infolist()}
            if MANIFEST not in infos or DB_FILE not in infos or infos[MANIFEST].file_size > 1_000_000:
                raise BadImport("This is not an export of Zigbee Map")
            head = json.loads(archive.read(MANIFEST))
            if not isinstance(head, dict) or head.get("format") != DOMAIN:
                raise BadImport("This is not an export of Zigbee Map")
            if head.get("version") != FORMAT_VERSION:
                raise BadImport("This export was made by a newer version of Zigbee Map")
            if sum(info.file_size for info in infos.values()) > MAX_IMPORT_BYTES:
                raise BadImport("The export is too large")
            wanted = {DB_FILE: work / DB_FILE}
            (work / IMAGES_DIR).mkdir()
            for name in infos:
                folder, _, file = name.partition("/")
                if folder == IMAGES_DIR and IMAGE_NAME.match(file):
                    wanted[name] = work / IMAGES_DIR / file
            for name, target in wanted.items():
                with archive.open(name) as reader, target.open("wb") as writer:
                    shutil.copyfileobj(reader, writer)
    except (zipfile.BadZipFile, OSError, ValueError, RuntimeError, NotImplementedError) as err:
        if isinstance(err, BadImport):
            raise
        raise BadImport("The file is damaged or is not an export of Zigbee Map") from err
    try:
        check_file(work / DB_FILE)
        db = Database(work / DB_FILE)
        db.open()
        try:
            floors = db.floors()
            latest = db.latest_scan()
            db.positions()
            db.rooms()
            db.icons()
        finally:
            db.close()
        if latest is not None and not isinstance(latest["scan"].get("nodes"), dict):
            raise ValueError("bad scan")
    except Exception as err:
        raise BadImport(f"The export cannot be used: {err}") from err
    for floor in floors:
        name = floor["image"]
        if name is not None and (not IMAGE_NAME.match(name) or not (work / IMAGES_DIR / name).is_file()):
            raise BadImport("The export is incomplete: a floor plan picture is missing")
    settings = head.get("settings")
    return settings if isinstance(settings, dict) else {}


def read_import(db: Database, folder: Path, settings: Mapping[str, Any], source: Path) -> dict[str, Any]:
    """Replace everything with an export; returns its settings. Nothing changes when it is not valid.

    What was there before is kept in before-import.zip, so an import can be undone.
    """
    with tempfile.TemporaryDirectory(dir=folder, prefix="tmp-") as name:
        work = Path(name)
        new_settings = _unpack(source, work)
        before = work / "before.zip"
        write_export(db, folder, settings, before)
        old_images = {path.name for path in (folder / IMAGES_DIR).iterdir()}

        def move_images() -> None:
            for path in (work / IMAGES_DIR).iterdir():
                path.replace(folder / IMAGES_DIR / path.name)

        new_images = {path.name for path in (work / IMAGES_DIR).iterdir()}
        before.replace(folder / BEFORE_IMPORT_FILE)
        db.replace_with(work / DB_FILE, move_images)
        for unused in old_images - new_images:
            (folder / IMAGES_DIR / unused).unlink(missing_ok=True)
    return new_settings


def clean(db: Database, folder: Path) -> None:
    """Remove what an interrupted upload or import left behind."""
    for path in folder.glob("tmp-*"):
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)
        else:
            path.unlink(missing_ok=True)
    used = {floor["image"] for floor in db.floors()}
    for path in (folder / IMAGES_DIR).iterdir():
        if IMAGE_NAME.match(path.name) and path.name not in used:
            path.unlink(missing_ok=True)
