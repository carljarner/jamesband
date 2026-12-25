"""Small WebP copies of the band's photos. An uploaded photo is several MB,
far more than a page can show, so pages get a copy that is only as wide as
they need and the original stays as it was uploaded.

A copy is made the first time it's asked for. It carries its photo's
modification time, which is how a photo that has been replaced since is
noticed. Copies can be deleted at any time: they're made again."""

import io
import logging
import os
import threading
from pathlib import Path

from PIL import Image, ImageOps

import data_store

QUALITY = 82

# One at a time: a large photo takes a lot of memory while it's open.
_making = threading.Lock()
# (photo, its modification time) for those no copy could be made of, so they
# aren't tried again on every request.
_failed: set[tuple[Path, int]] = set()


def _is_fresh(copy: Path, modified: int) -> bool:
    try:
        return copy.stat().st_mtime_ns == modified
    except FileNotFoundError:
        return False


def _webp(photo: Path, width: int) -> bytes:
    with Image.open(photo) as image:
        # The colour profile has to come along (phone photos are often
        # Display P3), and so has the rotation, which WebP viewers don't
        # reliably read.
        profile = image.info.get("icc_profile")
        if getattr(image, "is_animated", False):
            raise ValueError("animated")
        image = ImageOps.exif_transpose(image)
        if image.mode == "P" or (image.mode in ("1", "L", "LA") and not profile):
            image = image.convert("RGBA" if image.has_transparency_data else "RGB")
        if image.mode not in ("RGB", "RGBA"):
            raise ValueError(f"colour mode {image.mode}")
        if image.width > width:
            image = image.resize((width, round(image.height * width / image.width)), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        image.save(out, "WEBP", quality=QUALITY, icc_profile=profile or b"")
        return out.getvalue()


def small_copy(photo: Path, copy: Path, width: int) -> Path:
    """`copy`: `photo` as WebP, at most `width` pixels wide. Made if it isn't
    there or the photo has changed. Returns the photo itself if no smaller
    copy can be made of it. Takes a moment the first time, so call it in a
    thread."""
    modified = photo.stat().st_mtime_ns
    if _is_fresh(copy, modified):
        return copy
    with _making:
        if _is_fresh(copy, modified):  # made while waiting
            return copy
        if (photo, modified) in _failed:
            return photo
        try:
            data = _webp(photo, width)
            if len(data) >= photo.stat().st_size:
                raise ValueError("the copy is no smaller")
        except Exception as exc:  # Pillow raises all sorts for odd files
            logging.getLogger("uvicorn.error").warning("No small copy of %s: %s", photo.name, exc)
            _failed.add((photo, modified))
            return photo
        data_store.save_bytes(copy, data)
        os.utime(copy, ns=(modified, modified))
        return copy
