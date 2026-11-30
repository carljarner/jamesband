"""Lyrics: written here, in the browser (static/js/lyrics-editor.js), one
doc per song, or imported from the band's Google Doc."""

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from starlette.concurrency import run_in_threadpool

import google_docs
import keys
import leadsheets
import lyrics
import lyrics_import
import lyrics_pdf
import repertoire
import song_links
from web import page, pdf_response

router = APIRouter()


@router.get("/lyrics", response_class=HTMLResponse)
async def lyrics_page(request: Request):
    lyrics.auto_link()
    sections = song_links.library_sections(lyrics.list_lyrics())
    sections["import_doc_url"] = lyrics_import.get_doc_url()
    return page(request, "lyrics.html", sections)


def _practice_links(doc: dict) -> list[dict]:
    """The YouTube and Spotify links of the song's lead sheet, for the
    lyrics page's Links box: [{label, url}]. The sheet is the one connected
    to the same song, or else one with the same title."""
    leadsheets.auto_link()
    find = song_links.row_finder(leadsheets.list_leadsheets())
    sheet = find({"repertoire_id": doc.get("repertoire_id"), "title": doc.get("new_song") or doc.get("title")})
    if not sheet:
        return []
    return [
        {"label": label, "url": sheet[field]}
        for field, label in (("youtube_url", "YouTube"), ("spotify_url", "Spotify"))
        if sheet.get(field)
    ]


def _editor(request: Request, doc: dict):
    return page(request, "lyrics_editor.html", {
        "doc": doc,
        "practice_links": _practice_links(doc),
        "song_choices": song_links.song_choices(lyrics.list_lyrics()),
    })


@router.get("/lyrics/new", response_class=HTMLResponse)
async def lyrics_new(request: Request, song: str = "", new_song: str = ""):
    """The editor for lyrics not saved yet, for a song when `song` (a
    repertoire id) or `new_song` (an upcoming new song's title) is given.
    The first save creates them."""
    doc = {"id": None, "title": "", "artist": "", "key": "", "blocks": [], "repertoire_id": None}
    if song:
        match = next((s for s in repertoire.list_songs() if s["id"] == song), None)
        if match:
            existing = lyrics.links().get(song)
            if existing:
                return RedirectResponse(f"/lyrics/{existing['id']}", status_code=303)
            doc.update(title=match["title"], artist=match.get("artist", ""), key=match.get("key", ""), repertoire_id=song)
    elif new_song:
        folded = keys.fold(new_song)
        match = next((s for s in song_links.upcoming_new_songs() if keys.fold(s["title"]) == folded), None)
        if match:
            existing = lyrics.new_song_links().get(folded)
            if existing:
                return RedirectResponse(f"/lyrics/{existing['id']}", status_code=303)
            doc.update(title=match["title"], artist=match.get("artist") or "", key=match.get("key") or "", new_song=match["title"])
        else:
            # A song from a past gig: just its title, which the gig's lyrics
            # find it by.
            doc.update(title=new_song.strip())
    return _editor(request, doc)


@router.post("/lyrics")
async def lyrics_create(request: Request):
    try:
        return lyrics.create(await request.json())
    except (ValueError, TypeError) as exc:
        return Response(content=str(exc), status_code=400)


@router.post("/lyrics/import/preview")
async def lyrics_import_preview(request: Request):
    """The songs in the band's Google Doc, each with the song it most
    likely is, for the Lyrics page's import list."""
    try:
        body = await request.json()
        doc_url = str(body.get("doc_url") or "").strip() if isinstance(body, dict) else ""
        if not doc_url:
            raise ValueError("Paste the Google Doc link.")
        html = await run_in_threadpool(lyrics_import.fetch_doc_html, doc_url)
    except (ValueError, google_docs.GoogleDocError) as exc:
        return Response(content=str(exc), status_code=400)
    lyrics_import.set_doc_url(doc_url)
    songs = lyrics_import.parse(html)
    lyrics_import.suggest(songs, repertoire.list_songs(), song_links.upcoming_new_songs(), lyrics.list_lyrics())
    return {"songs": songs, "choices": song_links.song_choices(lyrics.list_lyrics())}


@router.post("/lyrics/import")
async def lyrics_import_songs(request: Request):
    """Creates lyrics for the picked songs: [{title, key, blocks,
    repertoire_id | new_song}]. A song that already has lyrics is refused
    (lyrics.create), never overwritten."""
    body = await request.json()
    songs = body.get("songs") if isinstance(body, dict) else None
    if not isinstance(songs, list):
        return Response(content="Pick the songs to import.", status_code=400)
    by_id = {song["id"]: song for song in repertoire.list_songs()}
    new_by_title = {keys.fold(s["title"]): s for s in song_links.upcoming_new_songs()}
    created, errors = [], []
    for song in songs:
        if not isinstance(song, dict):
            continue
        doc = {
            "title": song.get("title"),
            "artist": "",
            "key": song.get("key") or "",
            "blocks": song.get("blocks", []),
            "repertoire_id": song.get("repertoire_id"),
            "new_song": song.get("new_song"),
        }
        target = by_id.get(doc["repertoire_id"]) or new_by_title.get(keys.fold(doc["new_song"]))
        if target:
            doc["title"] = target["title"]
            doc["artist"] = target.get("artist") or ""
            doc["key"] = doc["key"] or target.get("key") or ""
        if not target and lyrics_import.already_imported(str(doc["title"] or ""), lyrics.list_lyrics()):
            errors.append({"title": str(doc["title"]), "error": "already imported"})
            continue
        try:
            created.append(lyrics.create(doc)["title"])
        except (ValueError, TypeError) as exc:
            errors.append({"title": str(doc["title"] or "?"), "error": str(exc)})
    return {"created": created, "errors": errors}


def _get_lyrics(lyrics_id: str) -> dict:
    try:
        return lyrics.get_lyrics(lyrics_id)
    except KeyError:
        raise HTTPException(status_code=404)


@router.get("/lyrics/{lyrics_id}", response_class=HTMLResponse)
async def lyrics_page_one(request: Request, lyrics_id: str):
    return _editor(request, _get_lyrics(lyrics_id))


@router.get("/lyrics/{lyrics_id}/pdf")
async def lyrics_pdf_page(lyrics_id: str):
    """One song's lyrics as an A4 PDF, for the phone viewer's PDF and Share
    buttons: drawn like the gig lyrics PDF, in the lyrics' own key."""
    doc = _get_lyrics(lyrics_id)
    pdf_page = {
        "title": doc.get("title") or "",
        "artist": doc.get("artist") or "",
        "blocks": doc.get("blocks") or [],
        "key": doc.get("key") or "",
        "semitones": 0,
        "singer": "",
    }
    pdf_bytes = await run_in_threadpool(lyrics_pdf.build, [pdf_page])
    return pdf_response(pdf_bytes, f"{pdf_page['title'] or 'Lyrics'}.pdf", inline=True)


@router.post("/lyrics/{lyrics_id}")
async def lyrics_save(lyrics_id: str, request: Request):
    try:
        doc = lyrics.save(lyrics_id, await request.json())
    except KeyError:
        raise HTTPException(status_code=404)
    except (ValueError, TypeError) as exc:
        return Response(content=str(exc), status_code=400)
    return {"updated_at": doc["updated_at"]}


@router.post("/lyrics/{lyrics_id}/link")
async def lyrics_link(lyrics_id: str, request: Request):
    """Connect lyrics by hand: {repertoire_id}, {new_song} or {} for none."""
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError("Malformed request.")
        lyrics.set_link(lyrics_id, body.get("repertoire_id"), body.get("new_song"))
    except KeyError:
        raise HTTPException(status_code=404)
    except (ValueError, TypeError) as exc:
        return Response(content=str(exc), status_code=400)
    return Response(status_code=204)
