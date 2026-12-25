"""Endpoints for the public site on GitHub Pages (no login): only
public-safe data, the repertoire export (title, artist, cover), the four
section background images and the Video section's clip. Everything else
stays behind the login."""

import json

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, Response
from starlette.concurrency import run_in_threadpool

import data_store
import gallery
import repertoire
from web import ranged_file_response

router = APIRouter()

PUBLIC_IMAGE_SLOTS = {
    slot["public_path"].split("/")[-1]: key for key, slot in gallery.BACKGROUND_SLOTS.items()
}


@router.get("/public/repertoire.json")
async def public_repertoire():
    path = data_store.PUBLIC_DIR / "repertoire.json"
    if not path.exists():
        repertoire.export_public()
    return FileResponse(
        path,
        media_type="application/json",
        headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60"},
    )


@router.get("/public/images/{name}")
async def public_image(name: str, request: Request):
    """A section's background: its small WebP copy, whatever the name says
    (the public page's addresses stay the same), or the original for a
    browser that doesn't ask for WebP.

    A returning visitor gets the photo from their browser's cache at once,
    while it checks for a new one: for a week after a photo is changed they
    may see the old one, one last time."""
    slot = PUBLIC_IMAGE_SLOTS.get(name)
    path = gallery.background_path(slot) if slot else None
    if not path or not path.exists():
        raise HTTPException(status_code=404)
    if "image/webp" in request.headers.get("accept", ""):
        path = await run_in_threadpool(gallery.small_background, slot) or path
    response = FileResponse(path, stat_result=path.stat(), headers={
        "Cache-Control": "public, max-age=300, stale-while-revalidate=604800",
        "Vary": "Accept",
    })
    # FileResponse doesn't answer "still the same" by itself.
    if request.headers.get("if-none-match") == response.headers["etag"]:
        kept = {name: response.headers[name] for name in ("etag", "cache-control", "vary")}
        return Response(status_code=304, headers=kept)
    return response


@router.get("/public/video.json")
async def public_video_info():
    """Which file the public Video section plays: {"file": "<name>"}, or {}
    for none. The name changes with every upload, so the file caches well."""
    item = gallery.public_video()
    return Response(
        content=json.dumps({"file": item["filename"]} if item else {}),
        media_type="application/json",
        headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60"},
    )


@router.get("/public/video/{name}")
async def public_video_file(name: str, request: Request):
    item = gallery.public_video()
    path = gallery.media_path(item["id"]) if item and item["filename"] == name else None
    if not path:
        raise HTTPException(status_code=404)
    return ranged_file_response(request, path, {"Cache-Control": "public, max-age=86400"})
