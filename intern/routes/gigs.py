"""Gigs: the list and calendar, a gig's page, its setlist editor, its
lead sheets PDF and live mode, and its lyrics PDF."""

import json

from fastapi import APIRouter, Form, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool

import gig_bundle
import gig_calendar
import gigs
import keys
import leadsheets
import lyrics
import repertoire
import song_links
from web import format_date_da, page, pdf_response, site_url

router = APIRouter()


# Old bookmarks: "Setlists" (gig history) was renamed "Gigs".
@router.get("/setlists")
async def setlists_redirect():
    return RedirectResponse("/gigs", status_code=301)


@router.get("/setlists/new")
async def setlists_new_redirect():
    return RedirectResponse("/gigs/new", status_code=301)


@router.get("/setlists/{gig_id}")
async def setlists_edit_redirect(gig_id: str):
    return RedirectResponse(f"/gigs/{gig_id}", status_code=301)


@router.get("/setlist")
async def setlist_picker_redirect():
    return RedirectResponse("/gigs", status_code=301)


@router.get("/setlist/{gig_id}")
async def setlist_editor_redirect(gig_id: str):
    return RedirectResponse(f"/gigs/{gig_id}/setlist", status_code=301)


def _get_gig(gig_id: str) -> dict:
    try:
        return gigs.get_gig(gig_id)
    except KeyError:
        raise HTTPException(status_code=404)


@router.get("/gigs", response_class=HTMLResponse)
async def gigs_page(request: Request):
    upcoming, past = gigs.split_upcoming_past(gigs.list_gigs())
    return page(request, "gigs.html", {
        "upcoming_gigs": upcoming,
        "past_gigs": past,
        "calendar_url": f"{site_url(request)}/gigs.ics",
        "calendar_start": gig_calendar.CALENDAR_START,
    })


@router.get("/gigs.ics")
async def gigs_calendar(request: Request):
    # Public (see require_login): calendar apps can't log in. It only
    # carries dates, start times and venues, never lineup or notes.
    return Response(
        content=gig_calendar.build_ics(gigs.list_gigs(), site_url(request)),
        media_type="text/calendar; charset=utf-8",
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/gigs/new", response_class=HTMLResponse)
async def gigs_new_page(request: Request):
    return page(request, "gig_form.html", {"gig": None})


def _gig_fields(date: str, start_time: str, venue: str, lineup: str, notes: str) -> dict:
    """The gig form's fields, checked. Raises ValueError with the message."""
    if not date.strip():
        raise ValueError("Date can't be empty.")
    start_time = gig_calendar.clean_time(start_time)
    return {"date": date, "start_time": start_time, "venue": venue, "lineup": lineup, "notes": notes}


@router.post("/gigs")
async def gigs_create(
    date: str = Form(...),
    start_time: str = Form(""),
    venue: str = Form(""),
    lineup: str = Form(""),
    notes: str = Form(""),
):
    try:
        fields = _gig_fields(date, start_time, venue, lineup, notes)
    except ValueError as err:
        return Response(content=str(err), status_code=400)
    return gigs.add_gig(fields)


@router.get("/gigs/{gig_id}", response_class=HTMLResponse)
async def gig_page(request: Request, gig_id: str):
    return page(request, "gig_form.html", {"gig": _get_gig(gig_id)})


@router.post("/gigs/{gig_id}")
async def gig_update(
    gig_id: str,
    date: str = Form(...),
    start_time: str = Form(""),
    venue: str = Form(""),
    lineup: str = Form(""),
    notes: str = Form(""),
):
    try:
        fields = _gig_fields(date, start_time, venue, lineup, notes)
    except ValueError as err:
        return Response(content=str(err), status_code=400)
    try:
        gigs.update_gig(gig_id, fields)
    except KeyError:
        raise HTTPException(status_code=404)
    return Response(status_code=204)


@router.post("/gigs/{gig_id}/delete")
async def gig_delete(gig_id: str):
    try:
        gigs.delete_gig(gig_id)
    except KeyError:
        raise HTTPException(status_code=404)
    return Response(status_code=204)


# ── The setlist editor ─────────────────────────────────────────────────

def _lyrics_index() -> dict:
    """Which songs have lyrics, for the setlist editor's "Missing lyrics":
    {by_song: {repertoire id: lyrics id}, by_title: {folded title: lyrics
    id}}; by_title for rows that aren't repertoire songs, matched the way
    song_links.row_finder() does."""
    lyrics.auto_link()
    docs = lyrics.list_lyrics()
    by_title = {keys.fold(d["title"]): d["id"] for d in docs}
    by_title.update({title: d["id"] for title, d in song_links.new_song_links(docs).items()})
    return {"by_song": {rep_id: d["id"] for rep_id, d in song_links.links(docs).items()}, "by_title": by_title}


def _sheet_key_index() -> dict:
    """Which songs take their key from a lead sheet, for the setlist
    editor: {by_song: {repertoire id: key}, by_title: {folded title: key}},
    rows matched the way song_links.row_finder() does."""
    docs = leadsheets.list_leadsheets()
    by_title = {keys.fold(d["title"]): leadsheets.sheet_key(d) for d in docs}
    by_title.update({t: leadsheets.sheet_key(d) for t, d in song_links.new_song_links(docs).items()})
    return {
        "by_song": leadsheets.song_keys(),
        "by_title": {title: key for title, key in by_title.items() if key},
    }


@router.get("/gigs/{gig_id}/setlist", response_class=HTMLResponse)
async def setlist_editor_page(request: Request, gig_id: str):
    leadsheets.auto_link()
    gig = _get_gig(gig_id)
    return page(request, "setlist_editor.html", {
        "gig": gig,
        "repertoire_songs": repertoire.list_songs(),
        "new_songs": song_links.upcoming_new_songs(),
        "last_singers": gigs.last_singers(gig_id),
        "lyrics_index": _lyrics_index(),
        "sheet_keys": _sheet_key_index(),
    })


@router.post("/gigs/{gig_id}/setlist")
async def setlist_save(gig_id: str, songs: str = Form("[]")):
    try:
        gigs.save_setlist(gig_id, json.loads(songs))
    except KeyError:
        raise HTTPException(status_code=404)
    except (json.JSONDecodeError, ValueError) as exc:
        return Response(content=str(exc), status_code=400)
    # A song with a lead sheet always has the sheet's key.
    leadsheets.sync_song_keys()
    return Response(status_code=204)


@router.post("/gigs/{gig_id}/setlist/add-to-repertoire")
async def setlist_add_to_repertoire(gig_id: str):
    wanted = repertoire.covers_for_merge(_get_gig(gig_id)["songs"])
    covers = await run_in_threadpool(repertoire.find_covers, wanted)
    try:
        result = gigs.add_to_repertoire(gig_id, covers)
    except KeyError:
        raise HTTPException(status_code=404)
    # A song that just joined the repertoire may take over a sheet (and its key).
    leadsheets.auto_link()
    return result


# ── What a gig takes on stage ──────────────────────────────────────────

@router.get("/gigs/{gig_id}/leadsheets", response_class=HTMLResponse)
async def gig_leadsheets(request: Request, gig_id: str, mode: str = "setlist", picks: str | None = None):
    # Lead sheets are only drawn in the browser, so this page draws each
    # song's sheet (as gig_bundle plans it) and builds the PDF there.
    # `picks` ("0.signe,3.jonas,…": setlist row and singer) is the gig
    # page's Custom selection.
    picked = None
    if picks is not None:
        picked = {}
        for part in picks.split(","):
            index, _, singer = part.partition(".")
            if index.isdigit():
                picked[int(index)] = singer if singer in gig_bundle.SINGER_NAMES else ""
    gig = _get_gig(gig_id)
    plan = gig_bundle.build_leadsheet_plan(
        gig_id, mode if mode in gig_bundle.LEADSHEET_MODES else "setlist", picked
    )
    plan["subtitle"] = " · ".join(
        part for part in (gig.get("venue"), format_date_da(gig.get("date", ""))) if part
    )
    return page(request, "leadsheets_bundle.html", {"gig": gig, "plan": plan})


@router.get("/gigs/{gig_id}/live", response_class=HTMLResponse)
async def gig_live(request: Request, gig_id: str):
    # On stage: the gig's lead sheets on screen one at a time, in the
    # singers' keys, with the setlist alongside to jump around in.
    gig = _get_gig(gig_id)
    plan = gig_bundle.build_leadsheet_plan(gig_id, "transposed", with_lyrics=True)
    return page(request, "gig_live.html", {"gig": gig, "plan": plan})


@router.get("/gigs/{gig_id}/lyrics")
async def gig_lyrics(gig_id: str):
    gig = _get_gig(gig_id)
    pdf_bytes, _missing = await run_in_threadpool(gig_bundle.build_lyrics_bundle, gig_id)
    return pdf_response(pdf_bytes, gig_bundle.gig_filename(gig, "lyrics"))
