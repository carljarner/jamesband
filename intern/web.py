"""What the route files in routes/ share: the page templates (with their
filters), who's logged in how, the site's own address, and file and PDF
responses."""

import hashlib
import mimetypes
import re
from datetime import date
from pathlib import Path
from urllib.parse import quote

from fastapi import Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.templating import Jinja2Templates

import keys

# Python 3.12 doesn't know these by itself, and the Docker image has no list
# of its own to look in, so files would be sent as application/octet-stream.
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("font/woff2", ".woff2")

DA_MONTHS_ABBR = (
    "jan.", "feb.", "mar.", "apr.", "maj", "jun.",
    "jul.", "aug.", "sep.", "okt.", "nov.", "dec.",
)


def is_read_only(request: Request) -> bool:
    """Logged in with a guest password. Sessions from before roles existed
    have no role and keep full access."""
    return request.session.get("role") == "guest"


def format_date_da(value: str) -> str:
    """Format an ISO date string as e.g. '5. sep. 2026'."""
    if not value:
        return ""
    try:
        d = date.fromisoformat(value)
    except ValueError:
        return value
    return f"{d.day}. {DA_MONTHS_ABBR[d.month - 1]} {d.year}"


_static_urls = {
    path.relative_to("static").as_posix():
        f"/{path.as_posix()}?v={hashlib.sha1(path.read_bytes()).hexdigest()[:10]}"
    for path in Path("static").rglob("*") if path.is_file()
}


def static_url(name: str) -> str:
    """The address of a file in static/, e.g. static('css/style.css') in a
    template. It has a hash of the file in it, so browsers can keep the file
    for good and still get a new one when a deploy changes it."""
    return _static_urls[name]


def small_cover(url: str) -> str:
    """A cover from iTunes at the size pages show them (28px, on sharp
    screens too) instead of the stored 600px. Covers from elsewhere stay as
    they are. The same as smallCover() in repertoire.js and public/script.js."""
    if not re.match(r"https://[^/]+\.mzstatic\.com/", url or ""):
        return url or ""
    return re.sub(r"/\d+x\d+(b[bf]\.[^/]*)$", r"/88x88\1", url)


templates = Jinja2Templates(
    directory="templates",
    context_processors=[lambda request: {"read_only": is_read_only(request)}],
)
templates.env.globals["static"] = static_url
templates.env.filters["dadate"] = format_date_da
templates.env.filters["smallcover"] = small_cover
templates.env.filters["offsetlabel"] = keys.offset_label
# Pages get their data as {{ value|tojson }}, safe inside <script>; keep
# objects' keys in their own order.
templates.env.policies["json.dumps_kwargs"] = {"sort_keys": False}


def page(request: Request, name: str, context: dict | None = None, status_code: int = 200):
    return templates.TemplateResponse(request, name, context or {}, status_code=status_code)


def site_url(request: Request) -> str:
    """This app's address as the browser sees it. Behind Coolify's proxy the
    request itself arrives over plain http, so trust the proxy's header."""
    scheme = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    return f"{scheme}://{request.url.netloc}"


def pdf_response(pdf_bytes: bytes, filename: str, inline: bool = False) -> Response:
    """A PDF, downloaded (or shown, `inline`) under `filename`. The plain
    filename= is ASCII for old browsers; filename*= has the real one."""
    how = "inline" if inline else "attachment"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f"{how}; filename=\"lyrics.pdf\"; filename*=UTF-8''{quote(filename)}"},
    )


def _media_type(path: Path) -> str:
    # Serve .mov as mp4: most phone .mov files are H.264 inside, which
    # Chrome and Firefox play when told it's mp4 but refuse as quicktime.
    if path.suffix.lower() == ".mov":
        return "video/mp4"
    return mimetypes.guess_type(path.name)[0] or "application/octet-stream"


def ranged_file_response(request: Request, path: Path, headers: dict | None = None) -> Response:
    """FileResponse with HTTP Range support. The pinned Starlette doesn't do
    ranges itself, and Safari (iPhones included) won't play a video without
    them; other browsers need them to seek."""
    headers = {"Accept-Ranges": "bytes", **(headers or {})}
    media_type = _media_type(path)
    size = path.stat().st_size
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", request.headers.get("range", "").strip())
    if not match or not (match[1] or match[2]):
        return FileResponse(path, media_type=media_type, headers=headers)

    if match[1]:
        start = int(match[1])
        end = min(int(match[2]), size - 1) if match[2] else size - 1
    else:  # "bytes=-N": the last N bytes
        start, end = max(size - int(match[2]), 0), size - 1
    if start >= size or start > end:
        return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})

    def body():
        with open(path, "rb") as f:
            f.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                chunk = f.read(min(256 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(
        body(),
        status_code=206,
        media_type=media_type,
        headers={
            **headers,
            "Content-Range": f"bytes {start}-{end}/{size}",
            "Content-Length": str(end - start + 1),
        },
    )
