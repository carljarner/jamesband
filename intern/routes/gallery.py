"""The Gallery page: photos, the public site's section backgrounds, and
the one video its Video section plays."""

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, Response
from starlette.concurrency import run_in_threadpool

import gallery
from web import page, ranged_file_response

router = APIRouter()

# For addresses that always give the same photo (a photo's id is never
# reused, a background's address has its version in it).
KEEP = {"Cache-Control": "private, max-age=31536000, immutable"}


@router.get("/gallery", response_class=HTMLResponse)
async def gallery_page(request: Request):
    return page(request, "gallery.html", {
        "items": gallery.list_items(),
        "background_slots": [
            {"key": key, "version": gallery.background_version(key), **slot}
            for key, slot in gallery.BACKGROUND_SLOTS.items()
        ],
        "public_video": gallery.public_video(),
    })


@router.post("/gallery")
async def gallery_upload(photo: UploadFile = File(...)):
    try:
        item = await run_in_threadpool(gallery.add_item, photo.file, photo.content_type, "image")
    except gallery.GalleryError as exc:
        return Response(content=str(exc), status_code=400)
    return {"item": item}


@router.get("/gallery/background/{slot}")
async def gallery_background(slot: str):
    try:
        path = await run_in_threadpool(gallery.small_background, slot)
    except gallery.GalleryError:
        raise HTTPException(status_code=404)
    if not path:
        raise HTTPException(status_code=404)
    return FileResponse(path, headers=KEEP)


@router.post("/gallery/background/{slot}")
async def gallery_set_background(slot: str, item_id: str = Form(...)):
    try:
        return await run_in_threadpool(gallery.set_background, slot, item_id)
    except gallery.GalleryError as exc:
        return Response(content=str(exc), status_code=400)


@router.post("/gallery/public-video")
async def gallery_replace_public_video(video: UploadFile = File(...)):
    try:
        item = await run_in_threadpool(gallery.replace_public_video, video.file, video.content_type)
    except gallery.GalleryError as exc:
        return Response(content=str(exc), status_code=400)
    return {"item": item}


@router.post("/gallery/public-video/remove")
async def gallery_remove_public_video():
    await run_in_threadpool(gallery.remove_public_video)
    return Response(status_code=204)


@router.post("/gallery/{item_id}/delete")
async def gallery_delete(item_id: str):
    try:
        gallery.delete_item(item_id)
    except gallery.GalleryError:
        raise HTTPException(status_code=404)
    return Response(status_code=204)


@router.get("/gallery/thumb/{item_id}")
async def gallery_thumb(item_id: str):
    path = await run_in_threadpool(gallery.thumb_path, item_id)
    if not path:
        raise HTTPException(status_code=404)
    return FileResponse(path, headers=KEEP)


@router.get("/gallery/media/{item_id}")
async def gallery_media(item_id: str, request: Request):
    path = gallery.media_path(item_id)
    if not path:
        raise HTTPException(status_code=404)
    return ranged_file_response(request, path)
