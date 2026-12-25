"""Flat-file JSON/media storage on the server's persistent disk.

DATA_DIR holds everything the app writes:
  <DATA_DIR>/...            internal data (setlists, repertoire, gallery, ...)
  <DATA_DIR>/public/        files the public site loads from this app:
                            repertoire.json and images/<background files>

Production: DATA_DIR=/data, bind-mounted from /srv/jamesband/data on the
server, so it survives redeploys and is covered by the nightly backup
(except gallery/videos/, which the backup leaves out; see gallery.py).
Local dev: defaults to ./data next to this file (gitignored).

If DATA_DIR is empty on startup and differs from ./data, the contents of
./data (when present) are copied in once as a seed. The Docker image
excludes data/ (.dockerignore), so production never seeds from the image.
"""

import json
import marshal
import os
import shutil
import tempfile
import threading
from pathlib import Path

HERE = Path(__file__).parent
DATA_DIR = Path(os.environ.get("DATA_DIR", HERE / "data")).resolve()
PUBLIC_DIR = DATA_DIR / "public"
_SEED_DIR = (HERE / "data").resolve()

_write_lock = threading.Lock()


def _seed_if_empty() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if _SEED_DIR != DATA_DIR and _SEED_DIR.is_dir() and not any(DATA_DIR.iterdir()):
        shutil.copytree(_SEED_DIR, DATA_DIR, dirs_exist_ok=True)


_seed_if_empty()


# Every page reads most of the data (each lead sheet and lyrics file, some of
# them several times), so what's parsed is kept in memory: {path: (the
# file's stamp, its content)}. The stamp is checked on every read, so a file
# changed on the disk by something else (a restore, an rsync) is still read
# again. The content is kept marshalled, because callers change what they
# get: each read has to be a copy of its own, and unmarshalling is the
# quickest way to make one.
_parsed: dict[Path, tuple[tuple, bytes]] = {}


def _file_stamp(st: os.stat_result) -> tuple:
    return st.st_mtime_ns, st.st_size, st.st_ino


def load_json(relative_path: str, default=None):
    """The file's content (the caller's own copy), or `default` when there's
    no such file."""
    path = DATA_DIR / relative_path
    try:
        now = _file_stamp(path.stat())
    except (FileNotFoundError, ValueError):  # ValueError: a name no file can have
        return default
    kept = _parsed.get(path)
    if kept is None or kept[0] != now:
        kept = (now, marshal.dumps(json.loads(path.read_text(encoding="utf-8"))))
        _parsed[path] = kept
    return marshal.loads(kept[1])


def stamp(relative_path: str) -> tuple:
    """Changes whenever the file does, or any of the .json files in it when
    it's a folder. For telling whether anything happened since last time."""
    path = DATA_DIR / relative_path
    try:
        if not path.is_dir():
            return _file_stamp(path.stat())
        with os.scandir(path) as entries:
            return tuple(sorted((e.name, *_file_stamp(e.stat())) for e in entries if e.name.endswith(".json")))
    except FileNotFoundError:
        return ()


def _atomic_write(path: Path, data: bytes) -> None:
    """Write to a temp file in the same folder, then rename over the target,
    so a crash mid-write never leaves a half-written file behind."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with _write_lock:
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            os.replace(tmp, path)
            _parsed.pop(path, None)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise


class TooLargeError(Exception):
    """Raised by save_stream when the stream is bigger than max_bytes."""


def save_stream(path: Path, stream, max_bytes: int) -> int:
    """Copy a file-like object to path in chunks (so big uploads never sit
    in memory), atomically like _atomic_write. Returns the size written.
    Raises TooLargeError, leaving nothing behind, past max_bytes."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    size = 0
    try:
        with os.fdopen(fd, "wb") as f:
            while chunk := stream.read(1024 * 1024):
                size += len(chunk)
                if size > max_bytes:
                    raise TooLargeError(size)
                f.write(chunk)
        with _write_lock:
            os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return size


def save_json(relative_path: str, data) -> None:
    _atomic_write(DATA_DIR / relative_path, json.dumps(data, indent=2, ensure_ascii=False).encode("utf-8"))


def save_bytes(path: Path, data: bytes) -> None:
    _atomic_write(path, data)
