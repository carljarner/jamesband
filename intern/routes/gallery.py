"""The Gallery page: photos, the public site's section backgrounds, and
the one video its Video section plays."""

from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool

import gallery
from web import page, ranged_file_response

router = APIRouter()


@router.get("/gallery", response_class=HTMLResponse)
async def gallery_page(request: Request, error: str = None):
    return page(request, "gallery.html", {
        "items": gallery.list_items(),
        "background_slots": [{"key": key, **slot} for key, slot in gallery.BACKGROUND_SLOTS.items()],
        "public_video": gallery.public_video(),
        "error": error,
    })


@router.post("/gallery")
async def gallery_upload(photo: UploadFile = File(...)):
    try:
        await run_in_threadpool(gallery.add_item, photo.file, photo.content_type, "image")
    except gallery.GalleryError as exc:
        return RedirectResponse(f"/gallery?error={quote(str(exc))}", status_code=303)
    return RedirectResponse("/gallery", status_code=303)


@router.get("/gallery/background/{slot}")
async def gallery_background(slot: str):
    try:
        path = gallery.background_path(slot)
    except gallery.GalleryError:
        raise HTTPException(status_code=404)
    if not path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(path)


@router.post("/gallery/background/{slot}")
async def gallery_set_background(slot: str, item_id: str = Form(...)):
    try:
        return gallery.set_background(slot, item_id)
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


@router.get("/gallery/media/{item_id}")
async def gallery_media(item_id: str, request: Request):
    path = gallery.media_path(item_id)
    if not path:
        raise HTTPException(status_code=404)
    return ranged_file_response(request, path)
