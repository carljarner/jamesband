"""Lead sheets: read-only copies of leadsheets.dk sheets, imported and
refreshed from there (sheets are made and edited on leadsheets.dk only),
and each one's page."""

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, Response
from starlette.concurrency import run_in_threadpool

import leadsheets
import leadsheets_remote
import song_links
from web import page

router = APIRouter()


@router.get("/leadsheets", response_class=HTMLResponse)
async def leadsheets_page(request: Request):
    leadsheets.auto_link()
    return page(request, "leadsheets.html", song_links.library_sections(leadsheets.list_leadsheets()))


@router.get("/leadsheets/available")
async def leadsheets_available():
    """The leadsheets.dk sheets not imported yet, for the "+" picker."""
    try:
        remote = await run_in_threadpool(leadsheets_remote.list_sheets)
    except leadsheets_remote.RemoteError as exc:
        return Response(content=str(exc), status_code=502)
    imported = leadsheets.imported_source_ids()
    available = [
        {"id": s.get("id", ""), "title": s.get("title", ""), "artist": s.get("artist", "")}
        for s in remote
        if s.get("id") and s["id"] not in imported
    ]
    return sorted(available, key=lambda s: s["title"].casefold())


@router.post("/leadsheets/import")
async def leadsheets_import(request: Request):
    body = await request.json()
    ids = body.get("ids") if isinstance(body, dict) else None
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        return Response(content="Pick the sheets to import.", status_code=400)
    imported, errors = [], []
    already = leadsheets.imported_source_ids()
    for source_id in dict.fromkeys(ids):
        if source_id in already:
            continue
        try:
            doc = await run_in_threadpool(leadsheets_remote.get_sheet, source_id)
            imported.append(leadsheets.import_sheet(doc))
        except (leadsheets_remote.RemoteError, ValueError) as exc:
            errors.append({"id": source_id, "error": str(exc)})
    leadsheets.auto_link()
    return {"imported": imported, "errors": errors}


@router.post("/leadsheets/refresh")
async def leadsheets_refresh():
    """Bring every copy whose leadsheets.dk version changed up to date."""
    try:
        remote = await run_in_threadpool(leadsheets_remote.list_sheets)
    except leadsheets_remote.RemoteError as exc:
        return Response(content=str(exc), status_code=502)
    stale, gone = leadsheets.stale_sheets(remote)
    updated, errors = [], []
    for sheet in stale:
        try:
            doc = await run_in_threadpool(leadsheets_remote.get_sheet, leadsheets.source_of(sheet))
            leadsheets.reset_from_source(sheet["id"], doc)
            updated.append(sheet["title"])
        except leadsheets_remote.NotFound:
            gone.append(sheet)
        except (leadsheets_remote.RemoteError, ValueError) as exc:
            errors.append({"title": sheet["title"], "error": str(exc)})
    leadsheets.auto_link()
    return {"updated": updated, "gone": [s["title"] for s in gone], "errors": errors}


@router.get("/leadsheets/{leadsheet_id}", response_class=HTMLResponse)
async def leadsheet_page(request: Request, leadsheet_id: str):
    leadsheets.auto_link()
    try:
        sheet = leadsheets.get_leadsheet(leadsheet_id)
    except KeyError:
        raise HTTPException(status_code=404)
    return page(request, "leadsheet_editor.html", {
        "sheet": sheet,
        "song_choices": song_links.song_choices(leadsheets.list_leadsheets()),
    })


@router.post("/leadsheets/{leadsheet_id}/link")
async def leadsheet_link(leadsheet_id: str, request: Request):
    """Connect a sheet by hand: {repertoire_id}, {new_song} or {} for none."""
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError("Malformed request.")
        leadsheets.set_link(leadsheet_id, body.get("repertoire_id"), body.get("new_song"))
    except KeyError:
        raise HTTPException(status_code=404)
    except (ValueError, TypeError) as exc:
        return Response(content=str(exc), status_code=400)
    return Response(status_code=204)
