"""Checks and stores floor plan pictures. Every function blocks: use the executor."""

from __future__ import annotations

from pathlib import Path
import uuid

from PIL import Image, ImageOps, UnidentifiedImageError

from .const import MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE

#: What a browser shows and Pillow can check, with the file ending.
FORMATS = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}
CONTENT_TYPES = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}


class BadImage(ValueError):
    """The file is not a picture we can use; the message is for the user."""


def store(source: Path, folder: Path) -> tuple[str, int, int]:
    """Write a clean copy of an uploaded picture; returns its file name, width and height.

    The copy is drawn again from the pixels, so nothing hidden in the upload (such as where a
    photo was taken) is kept, and a very large plan is made small enough for a phone.
    """
    try:
        with Image.open(source, formats=list(FORMATS)) as image:
            kind = image.format or "PNG"
            if image.width * image.height > MAX_IMAGE_PIXELS:
                raise BadImage("The picture is too large: at most 80 megapixels")
            image.load()
            picture = ImageOps.exif_transpose(image)
    except UnidentifiedImageError as err:
        raise BadImage("This is not a PNG, JPEG or WebP picture") from err
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError) as err:
        if isinstance(err, BadImage):
            raise
        raise BadImage("The picture is damaged or too large") from err
    if min(picture.size) < 20:
        raise BadImage("The picture is too small")
    if max(picture.size) > MAX_IMAGE_SIDE:
        picture.thumbnail((MAX_IMAGE_SIDE, MAX_IMAGE_SIDE), Image.Resampling.LANCZOS)
    if kind == "JPEG":
        picture = picture.convert("RGB")
    elif picture.mode not in ("RGB", "RGBA", "L", "P", "LA"):
        picture = picture.convert("RGBA" if "A" in picture.getbands() else "RGB")
    picture.info = {key: value for key, value in picture.info.items() if key == "transparency"}
    name = f"{uuid.uuid4().hex}.{FORMATS[kind]}"
    folder.mkdir(parents=True, exist_ok=True)
    options = {"JPEG": {"quality": 90}, "WEBP": {"quality": 90}, "PNG": {"optimize": True}}[kind]
    picture.save(folder / name, format=kind, **options)
    return name, picture.width, picture.height


def content_type(name: str) -> str:
    return CONTENT_TYPES.get(name.rpartition(".")[2], "application/octet-stream")
