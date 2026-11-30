"""Endpoints for the public site on GitHub Pages (no login): only
public-safe data, the repertoire export (title, artist, cover), the four
section background images and the Video section's clip. Everything else
stays behind the login."""

import json

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, Response

import data_store
import gallery
import repertoire
from web import ranged_file_response

router = APIRouter()

PUBLIC_IMAGE_NAMES = {
    slot["public_path"].split("/")[-1] for slot in gallery.BACKGROUND_SLOTS.values()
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
async def public_image(name: str):
    path = data_store.PUBLIC_DIR / "images" / name
    if name not in PUBLIC_IMAGE_NAMES or not path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(path, headers={"Cache-Control": "public, max-age=300"})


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
