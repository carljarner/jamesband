"""Gigs: date, start time, venue, lineup and notes, and the setlist played,
built by picking songs from the repertoire or adding one-off songs that
aren't in it. Setlist rows are a snapshot at add time (same shape as a
repertoire row, plus which singer's transposition applies at this gig),
not a live join against the repertoire, so editing a repertoire song later
doesn't rewrite gig history. The exception is the key of a song with a
lead sheet: that's always the sheet's, on past gigs too, written here by
leadsheets.sync_song_keys() (sync_sheet_keys).

All gigs live in one file, still named setlists.json from when the page
was called Setlists.
"""

import uuid
from datetime import date

import data_store
import keys
import repertoire

GIGS_PATH = "setlists/setlists.json"

FIELDS = ("date", "start_time", "venue", "lineup", "notes")
SONG_FIELDS = repertoire.FIELDS
VALID_SINGERS = {"", "signe", "jonas", "duet"}
VALID_SONG_TYPES = {"song", "break"}


def list_gigs() -> list[dict]:
    """Every gig, newest first."""
    gigs = data_store.load_json(GIGS_PATH, default=[])
    return sorted(gigs, key=lambda g: g["date"], reverse=True)


def split_upcoming_past(gigs: list[dict]) -> tuple[list[dict], list[dict]]:
    """(upcoming soonest first, past most recent first), by today's date."""
    today = date.today().isoformat()
    upcoming = sorted((g for g in gigs if g["date"] >= today), key=lambda g: g["date"])
    past = sorted((g for g in gigs if g["date"] < today), key=lambda g: g["date"], reverse=True)
    return upcoming, past


def get_gig(gig_id: str) -> dict:
    for gig in list_gigs():
        if gig["id"] == gig_id:
            return gig
    raise KeyError(gig_id)


def _save(gigs: list[dict]) -> None:
    data_store.save_json(GIGS_PATH, gigs)


def _clean_songs(songs) -> list[dict]:
    if not isinstance(songs, list):
        raise ValueError("songs must be a list")
    cleaned = []
    for song in songs:
        if not isinstance(song, dict):
            raise ValueError("each song must be an object")
        song_type = str(song.get("type") or "song").strip().lower()
        if song_type not in VALID_SONG_TYPES:
            raise ValueError(f"invalid song type '{song_type}'")
        if song_type == "break":
            # A pause marker between sets -- no song fields to keep.
            cleaned.append({"type": "break"})
            continue
        entry = {field: repertoire.clean_field(field, song.get(field)) for field in SONG_FIELDS}
        singer = str(song.get("singer") or "").strip().lower()
        if singer not in VALID_SINGERS:
            raise ValueError(f"invalid singer '{singer}'")
        entry["singer"] = singer
        entry["repertoire_id"] = song.get("repertoire_id") or None
        entry["type"] = "song"
        if entry["title"]:
            cleaned.append(entry)
    return cleaned


def _apply_sheet_keys(rows: list[dict], row_key) -> bool:
    """Give every song row with a lead sheet that sheet's key; True if any
    changed."""
    changed = False
    for row in rows:
        if row.get("type") == "break":
            continue
        key = row_key(row)
        if key and row.get("key", "") != key:
            row["key"] = key
            changed = True
    return changed


def sync_sheet_keys(row_key) -> None:
    """Give every gig's song rows their lead sheet's key, given
    leadsheets.row_key(). Saves only when one changed."""
    gigs = list_gigs()
    changed = [g for g in gigs if _apply_sheet_keys(g.get("songs", []), row_key)]
    if changed:
        _save(gigs)


def add_gig(fields: dict) -> dict:
    """A new gig, with an empty setlist."""
    gig = {"id": uuid.uuid4().hex[:8]}
    gig.update({field: (fields.get(field) or "").strip() for field in FIELDS})
    gig["songs"] = []
    gigs = list_gigs()
    gigs.append(gig)
    _save(gigs)
    return gig


def update_gig(gig_id: str, fields: dict) -> dict:
    """Change a gig's details (the fields given)."""
    gigs = list_gigs()
    for gig in gigs:
        if gig["id"] == gig_id:
            for field in FIELDS:
                if field in fields:
                    gig[field] = str(fields[field] or "").strip()
            _save(gigs)
            return gig
    raise KeyError(gig_id)


def save_setlist(gig_id: str, songs: list) -> dict:
    """Replace a gig's setlist. Keys from lead sheets are the caller's to
    sync afterwards (leadsheets.sync_song_keys)."""
    gigs = list_gigs()
    for gig in gigs:
        if gig["id"] == gig_id:
            gig["songs"] = _clean_songs(songs)
            _save(gigs)
            return gig
    raise KeyError(gig_id)


def delete_gig(gig_id: str) -> None:
    gigs = list_gigs()
    remaining = [g for g in gigs if g["id"] != gig_id]
    if len(remaining) == len(gigs):
        raise KeyError(gig_id)
    _save(remaining)


def add_to_repertoire(gig_id: str, covers: dict) -> dict:
    """Put the gig's setlist into the repertoire: rows of repertoire songs
    update them, new songs join it and are linked back to their rows.
    `covers` comes from repertoire.find_covers()."""
    gigs = list_gigs()
    target = next((g for g in gigs if g["id"] == gig_id), None)
    if target is None:
        raise KeyError(gig_id)

    created = repertoire.merge_from_setlist(target["songs"], covers)
    if created:
        new_ids = {}
        for row_index, new_id in created:
            row = target["songs"][row_index]
            row["repertoire_id"] = new_id
            new_ids.setdefault(keys.fold(row.get("title")), new_id)
        # The same new song on other upcoming gigs is now this repertoire
        # song too, so it stops counting as new there and a later "Add to
        # repertoire" on that gig updates it instead of adding it again.
        upcoming, _ = split_upcoming_past(gigs)
        for gig in upcoming:
            if gig is target:
                continue
            for row in gig.get("songs", []):
                if row.get("type") == "song" and not row.get("repertoire_id"):
                    row["repertoire_id"] = new_ids.get(keys.fold(row.get("title"))) or None
        _save(gigs)
    return {"song_count": len(target["songs"]), "created_count": len(created)}


def last_singers(gig_id: str) -> dict:
    """Who sang each song at the latest gig before this one that had it, so
    a song added to this setlist starts with that singer. Keyed by
    repertoire id, and by folded title for songs not in the repertoire."""
    gigs = list_gigs()
    target = next((g for g in gigs if g["id"] == gig_id), None)
    if target is None:
        raise KeyError(gig_id)
    by_song, by_title = {}, {}
    # list_gigs is newest first, so the first singer seen is the latest.
    for gig in gigs:
        if gig is target or gig["date"] > target["date"]:
            continue
        for row in gig.get("songs", []):
            singer = row.get("singer")
            if row.get("type") == "break" or not singer:
                continue
            if row.get("repertoire_id"):
                by_song.setdefault(row["repertoire_id"], singer)
            title = keys.fold(row.get("title"))
            if title:
                by_title.setdefault(title, singer)
    return {"by_song": by_song, "by_title": by_title}
