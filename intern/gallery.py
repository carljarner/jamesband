"""Gallery: photos/videos the band uploads, the fixed background photo
behind each section of the public site's one-page scroll, and the video
clip its Video section plays. Setting a section's background overwrites the
exact file public/styles.css already points to (e.g. images/dsbs_1.jpg),
so the public site needs no changes to pick it up. The public video is just
a pointer to a gallery item (PUBLIC_VIDEO_PATH); the public site asks
/public/video.json which file to play.

Pages don't load the uploaded photos themselves but small WebP copies of
them (image_copies.py).
"""

import uuid
from datetime import datetime, timezone
from pathlib import Path

import data_store
import image_copies

INDEX_PATH = "gallery/index.json"
PUBLIC_VIDEO_PATH = "gallery/public_video.json"
MEDIA_DIR = "gallery/media"
# Small copies for the Gallery page, sharp at the size it shows them.
THUMB_DIR = "gallery/thumbs"
THUMB_WIDTH = 800
# The public site's backgrounds fill the screen, and a tall phone zooms in on
# them to do so. Any narrower and they'd look soft.
BACKGROUND_WIDTH = 2560
# Videos get their own folder so the server's restic backup can leave them
# out with one exclude (they're big, and the band keeps the originals).
# The CACHEDIR.TAG in it also makes `restic --exclude-caches` skip it.
VIDEO_DIR = "gallery/videos"
_CACHEDIR_TAG = (
    "Signature: 8a477f597d28d172789f06886806bc55\n"
    "# Gallery videos: left out of the backup on purpose (see gallery.py).\n"
)

# Media lives on the server disk (photos also in the nightly backups), so keep it sane.
MAX_UPLOAD_BYTES = {
    "image": 20 * 1024 * 1024,
    "video": 500 * 1024 * 1024,
}

CONTENT_TYPES = {
    "image/jpeg": ("image", "jpg"),
    "image/jpg": ("image", "jpg"),
    "image/png": ("image", "png"),
    "image/webp": ("image", "webp"),
    "video/mp4": ("video", "mp4"),
    "video/x-m4v": ("video", "mp4"),
    "video/webm": ("video", "webm"),
    "video/quicktime": ("video", "mov"),
}

# Public site section -> the exact background file its CSS rule loads.
BACKGROUND_SLOTS = {
    "home": {"label": "Forside", "public_path": "images/dsbs_1.jpg"},
    "video": {"label": "Video", "public_path": "images/video-bg.png"},
    "koncept": {"label": "Koncept", "public_path": "images/koncept-bg.png"},
    "kontakt": {"label": "Kontakt", "public_path": "images/kontakt-bg.png"},
}


class GalleryError(Exception):
    """Raised for unsupported uploads or unknown items/slots."""


def _file_path(item: dict) -> Path:
    folder = VIDEO_DIR if item["kind"] == "video" else MEDIA_DIR
    return data_store.DATA_DIR / folder / item["filename"]


def _prepare_video_dir() -> None:
    """Tag the video folder, and move videos uploaded before it existed
    out of gallery/media. Runs once per start; a no-op after that."""
    video_dir = data_store.DATA_DIR / VIDEO_DIR
    video_dir.mkdir(parents=True, exist_ok=True)
    tag = video_dir / "CACHEDIR.TAG"
    if not tag.exists():
        tag.write_text(_CACHEDIR_TAG)
    for item in data_store.load_json(INDEX_PATH, default=[]):
        old = data_store.DATA_DIR / MEDIA_DIR / item["filename"]
        if item["kind"] == "video" and old.exists():
            old.replace(_file_path(item))


def _kind_and_ext(content_type: str) -> tuple[str, str]:
    entry = CONTENT_TYPES.get((content_type or "").lower())
    if not entry:
        raise GalleryError(f"Unsupported file type '{content_type}'. Use a photo or an mp4/webm/mov video.")
    return entry


def list_items() -> list[dict]:
    items = data_store.load_json(INDEX_PATH, default=[])
    return sorted(items, key=lambda item: item["uploaded_at"], reverse=True)


def _save(items: list[dict]) -> None:
    data_store.save_json(INDEX_PATH, items)


def add_item(stream, content_type: str, expect_kind: str | None = None) -> dict:
    """Save an upload from a file-like object, streamed to disk in chunks.
    expect_kind ('image' or 'video') rejects the other kind up front."""
    kind, ext = _kind_and_ext(content_type)
    if expect_kind and kind != expect_kind:
        raise GalleryError("Upload a photo here." if expect_kind == "image" else "Upload a video here.")
    limit = MAX_UPLOAD_BYTES[kind]

    item_id = uuid.uuid4().hex[:8]
    filename = f"{item_id}.{ext}"
    path = _file_path({"kind": kind, "filename": filename})
    try:
        data_store.save_stream(path, stream, limit)
    except data_store.TooLargeError:
        noun = "Photos" if kind == "image" else "Videos"
        raise GalleryError(f"File is too large. {noun} can be at most {limit // (1024 * 1024)}MB.")

    item = {
        "id": item_id,
        "kind": kind,
        "filename": filename,
        "uploaded_at": datetime.now(timezone.utc).isoformat(),
    }
    items = list_items()
    items.append(item)
    _save(items)
    return item


def delete_item(item_id: str) -> None:
    items = list_items()
    remaining = [item for item in items if item["id"] != item_id]
    if len(remaining) == len(items):
        raise GalleryError(f"Unknown gallery item '{item_id}'.")
    removed = next(item for item in items if item["id"] == item_id)

    _save(remaining)
    if public_video_id() == item_id:
        set_public_video(None)

    path = _file_path(removed)
    if path.exists():
        path.unlink()
    _thumb_path(item_id).unlink(missing_ok=True)


def _thumb_path(item_id: str) -> Path:
    return data_store.DATA_DIR / THUMB_DIR / f"{item_id}.webp"


def media_path(item_id: str):
    for item in list_items():
        if item["id"] == item_id:
            path = _file_path(item)
            return path if path.exists() else None
    return None


def thumb_path(item_id: str) -> Path | None:
    """The photo's small copy. The first time it has to be made: call this
    in a thread."""
    item = next((i for i in list_items() if i["id"] == item_id and i["kind"] == "image"), None)
    path = _file_path(item) if item else None
    if not path or not path.exists():
        return None
    return image_copies.small_copy(path, _thumb_path(item_id), THUMB_WIDTH)


def background_path(slot: str) -> Path:
    if slot not in BACKGROUND_SLOTS:
        raise GalleryError(f"Unknown background slot '{slot}'.")
    return data_store.PUBLIC_DIR / BACKGROUND_SLOTS[slot]["public_path"]


def small_background(slot: str) -> Path | None:
    """The WebP copy of a section's background, next to the original in
    public/images, or None if the section has none. The first time it has
    to be made: call this in a thread."""
    path = background_path(slot)
    if not path.exists():
        return None
    return image_copies.small_copy(path, path.with_suffix(".webp"), BACKGROUND_WIDTH)


def background_version(slot: str) -> str:
    """Changes with the photo, for the address the Gallery page loads it by."""
    path = background_path(slot)
    return str(path.stat().st_mtime_ns) if path.exists() else ""


def set_background(slot: str, item_id: str) -> dict:
    item = next((i for i in list_items() if i["id"] == item_id), None)
    if item is None:
        raise GalleryError(f"Unknown gallery item '{item_id}'.")
    if item["kind"] != "image":
        raise GalleryError("Only photos can be used as a background.")

    src = _file_path(item)
    data_store.save_bytes(background_path(slot), src.read_bytes())
    small_background(slot)  # so the first visitor doesn't have to wait for it
    return {"slot": slot, "item": item}


def public_video_id() -> str | None:
    return (data_store.load_json(PUBLIC_VIDEO_PATH, default={}) or {}).get("item_id")


def public_video() -> dict | None:
    """The gallery item the public site's Video section plays, if any."""
    item_id = public_video_id()
    if not item_id:
        return None
    return next((i for i in list_items() if i["id"] == item_id and i["kind"] == "video"), None)


def set_public_video(item_id: str | None) -> dict | None:
    """Play item_id in the public Video section, or show the placeholder for None."""
    item = None
    if item_id:
        item = next((i for i in list_items() if i["id"] == item_id), None)
        if item is None:
            raise GalleryError(f"Unknown gallery item '{item_id}'.")
        if item["kind"] != "video":
            raise GalleryError("Only videos can be used in the Video section.")
    data_store.save_json(PUBLIC_VIDEO_PATH, {"item_id": item["id"] if item else None})
    return item


def _delete_videos(keep_id: str | None = None) -> None:
    """Delete every video item except keep_id: the site only ever has one."""
    for item in list_items():
        if item["kind"] == "video" and item["id"] != keep_id:
            delete_item(item["id"])


def replace_public_video(stream, content_type: str) -> dict:
    """Upload a new clip for the Video section, replacing the old one."""
    item = add_item(stream, content_type, expect_kind="video")
    set_public_video(item["id"])
    _delete_videos(keep_id=item["id"])
    return item


def remove_public_video() -> None:
    """Take the clip off the Video section and delete it."""
    set_public_video(None)
    _delete_videos()


_prepare_video_dir()
