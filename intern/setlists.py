"""Feature 5: setlists -- a record of past gigs (date, venue, lineup, notes)
and the songs played, built by picking songs from the repertoire or adding
one-off songs that aren't in it. Song entries are a snapshot at add time
(same shape as a repertoire row, plus which singer's transposition applies
at this gig), not a live join against the repertoire, so editing a
repertoire song later doesn't rewrite gig history. The exception is the
key of a song with a lead sheet: that's always the sheet's (see
leadsheets.row_key), on past gigs too.
"""

import uuid
from datetime import date

import data_store
import repertoire

SETLISTS_PATH = "setlists/setlists.json"

FIELDS = ("date", "start_time", "venue", "lineup", "notes")
SONG_FIELDS = repertoire.FIELDS
VALID_SINGERS = {"", "signe", "jonas", "duet"}
VALID_SONG_TYPES = {"song", "break"}


def list_setlists() -> list[dict]:
    setlists = data_store.load_json(SETLISTS_PATH, default=[])
    return sorted(setlists, key=lambda s: s["date"], reverse=True)


def split_upcoming_past(setlists: list[dict]) -> tuple[list[dict], list[dict]]:
    """Split into (upcoming, past) using today's date, soonest-first / most-recent-first."""
    today = date.today().isoformat()
    upcoming = sorted((s for s in setlists if s["date"] >= today), key=lambda s: s["date"])
    past = sorted((s for s in setlists if s["date"] < today), key=lambda s: s["date"], reverse=True)
    return upcoming, past


def get_setlist(setlist_id: str) -> dict:
    for setlist in list_setlists():
        if setlist["id"] == setlist_id:
            return setlist
    raise KeyError(setlist_id)


def _save(setlists: list[dict]) -> None:
    data_store.save_json(SETLISTS_PATH, setlists)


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
    _apply_sheet_keys(cleaned, _row_key())
    return cleaned


def _row_key():
    """leadsheets.row_key(), imported here because leadsheets imports this
    module."""
    import leadsheets

    return leadsheets.row_key()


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
    setlists = list_setlists()
    changed = [s for s in setlists if _apply_sheet_keys(s.get("songs", []), row_key)]
    if changed:
        _save(setlists)
        data_store.commit_and_push(f"Take setlist keys from lead sheets ({len(changed)} gigs)")


def add_setlist(fields: dict, songs: list) -> dict:
    setlist = {"id": uuid.uuid4().hex[:8]}
    setlist.update({field: (fields.get(field) or "").strip() for field in FIELDS})
    setlist["songs"] = _clean_songs(songs)
    setlists = list_setlists()
    setlists.append(setlist)
    _save(setlists)
    data_store.commit_and_push(f"Add setlist '{setlist['venue'] or setlist['date']}'")
    return setlist


def update_setlist(setlist_id: str, fields: dict, songs: list) -> dict:
    setlists = list_setlists()
    for setlist in setlists:
        if setlist["id"] == setlist_id:
            for field in FIELDS:
                if field in fields:
                    setlist[field] = str(fields[field] or "").strip()
            if songs is not None:
                setlist["songs"] = _clean_songs(songs)
            _save(setlists)
            data_store.commit_and_push(f"Update setlist '{setlist['venue'] or setlist['date']}'")
            return setlist
    raise KeyError(setlist_id)


def delete_setlist(setlist_id: str) -> None:
    setlists = list_setlists()
    remaining = [s for s in setlists if s["id"] != setlist_id]
    if len(remaining) == len(setlists):
        raise KeyError(setlist_id)
    _save(remaining)
    data_store.commit_and_push("Remove setlist")


def add_to_repertoire(setlist_id: str) -> dict:
    setlists_all = list_setlists()
    target = next((s for s in setlists_all if s["id"] == setlist_id), None)
    if target is None:
        raise KeyError(setlist_id)

    created = repertoire.merge_from_setlist(target["songs"])
    if created:
        new_ids = {}
        for row_index, new_id in created:
            row = target["songs"][row_index]
            row["repertoire_id"] = new_id
            new_ids.setdefault(_fold(row.get("title")), new_id)
        # The same new song on other upcoming gigs is now this repertoire
        # song too, so it stops counting as new there and a later "Add to
        # repertoire" on that gig updates it instead of adding it again.
        upcoming, _ = split_upcoming_past(setlists_all)
        for gig in upcoming:
            if gig is target:
                continue
            for row in gig.get("songs", []):
                if row.get("type") == "song" and not row.get("repertoire_id"):
                    row["repertoire_id"] = new_ids.get(_fold(row.get("title"))) or None
        _save(setlists_all)
        data_store.commit_and_push(
            f"Link new repertoire songs to setlist '{target['venue'] or target['date']}'"
        )
    return {"song_count": len(target["songs"]), "created_count": len(created)}


def _fold(title) -> str:
    return str(title or "").strip().casefold()


def last_singers(setlist_id: str) -> dict:
    """Who sang each song at the latest gig before this one that had it, so
    a song added to this setlist starts with that singer. Keyed by
    repertoire id, and by folded title for songs not in the repertoire."""
    setlists_all = list_setlists()
    target = next((s for s in setlists_all if s["id"] == setlist_id), None)
    if target is None:
        raise KeyError(setlist_id)
    by_song, by_title = {}, {}
    # list_setlists is newest first, so the first singer seen is the latest.
    for gig in setlists_all:
        if gig is target or gig["date"] > target["date"]:
            continue
        for row in gig.get("songs", []):
            singer = row.get("singer")
            if row.get("type") == "break" or not singer:
                continue
            if row.get("repertoire_id"):
                by_song.setdefault(row["repertoire_id"], singer)
            title = _fold(row.get("title"))
            if title:
                by_title.setdefault(title, singer)
    return {"by_song": by_song, "by_title": by_title}
