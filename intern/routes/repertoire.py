"""The Repertoire page: the band's songs, saved row by row."""

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, Response
from starlette.concurrency import run_in_threadpool

import leadsheets
import repertoire
from web import page

router = APIRouter()


@router.get("/repertoire", response_class=HTMLResponse)
async def repertoire_page(request: Request):
    leadsheets.auto_link()
    return page(request, "repertoire.html", {"songs": repertoire.list_songs(), "sheet_keys": leadsheets.song_keys()})


@router.post("/repertoire")
async def repertoire_create(request: Request):
    body = await request.json()
    if not str(body.get("title") or "").strip():
        return Response(content="Song title can't be empty.", status_code=400)
    try:
        song = repertoire.new_song(body)
    except ValueError as exc:
        return Response(content=str(exc), status_code=400)
    covers = await run_in_threadpool(repertoire.find_covers, [(song["title"], song["artist"])])
    repertoire.add_song(song, covers)
    # A sheet with the same title connects to it now, and gives it its key.
    leadsheets.auto_link()
    sheet_key = leadsheets.song_keys().get(song["id"])
    if sheet_key:
        song["key"] = sheet_key
    return {**song, "key_from_sheet": bool(sheet_key)}


@router.post("/repertoire/{song_id}")
async def repertoire_update(song_id: str, request: Request):
    try:
        body = await request.json()
        wanted = repertoire.cover_for_update(song_id, body)
        covers = await run_in_threadpool(repertoire.find_covers, wanted) if wanted else {}
        song = repertoire.update_song(song_id, body, covers)
    except KeyError:
        raise HTTPException(status_code=404)
    except (ValueError, TypeError) as exc:
        return Response(content=str(exc), status_code=400)
    # A song with a lead sheet keeps the sheet's key, whatever was sent.
    leadsheets.sync_song_keys()
    return {"cover": song.get("cover", "")}  # which may just have been looked up


@router.post("/repertoire/{song_id}/delete")
async def repertoire_delete(song_id: str):
    try:
        repertoire.delete_song(song_id)
    except KeyError:
        raise HTTPException(status_code=404)
    return Response(status_code=204)
