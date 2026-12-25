"""Feature 4: repertoire -- the band's known-song list, editable like a
spreadsheet. Signe/Jonas/Duet hold each singer's transposition for a song
(half-steps from its key) once they've actually sung it; None until then.

A song connected to a lead sheet takes its key from the sheet and can't be
given another one: leadsheets.sync_song_keys() writes it here after every
change (sync_sheet_keys); only a song without one has its key picked by
hand.
"""

import json
import uuid
from concurrent.futures import ThreadPoolExecutor

import requests

import keys
import data_store

REPERTOIRE_PATH = "repertoire/songs.json"
PUBLIC_REPERTOIRE_PATH = "repertoire.json"  # public/repertoire.json, fetched by the public site

FIELDS = ("title", "artist", "year", "key", "signe", "jonas", "duet", "indstilling")
OFFSET_FIELDS = ("signe", "jonas", "duet")


def clean_field(field: str, value):
    """A song field as stored: the key is one of keys.KEYS, each singer's
    transposition a number of half-steps (or None), the rest plain text.
    Raises ValueError for a key or transposition that isn't one of those."""
    if field == "key":
        return keys.clean_key(value)
    if field in OFFSET_FIELDS:
        return keys.clean_offset(value)
    return str(value or "").strip()


def list_songs() -> list[dict]:
    songs = data_store.load_json(REPERTOIRE_PATH, default=[])
    return sorted(songs, key=lambda song: song["title"].casefold())


def _fetch_cover(title: str, artist: str) -> str:
    """Best-effort album art lookup via the iTunes Search API (no key
    needed). Returns '' on no match or any network hiccup -- a bad lookup
    should never block saving a song."""
    if not title:
        return ""
    try:
        resp = requests.get(
            "https://itunes.apple.com/search",
            params={
                "term": f"{title} {artist}".strip(),
                "country": "DK",
                "media": "music",
                "entity": "song",
                "limit": 1,
            },
            timeout=5,
        )
        resp.raise_for_status()
        results = resp.json().get("results") or []
        artwork = results[0].get("artworkUrl100", "") if results else ""
        return artwork.replace("100x100bb", "600x600bb")
    except Exception:
        return ""


def find_covers(wanted: list[tuple[str, str]]) -> dict[tuple[str, str], str]:
    """{(title, artist): cover} for each wanted, looked up a few at a time.
    This waits for the network, so routes run it in a thread, before they
    call what stores the covers (add_song, update_song, merge_from_setlist).
    Those must stay on the event loop: nothing else runs there between
    their reading a file and saving it, which is what keeps two changes at
    once from losing one."""
    wanted = list(dict.fromkeys(wanted))
    if not wanted:
        return {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        return dict(zip(wanted, pool.map(lambda song: _fetch_cover(*song), wanted)))


def export_public() -> None:
    """Regenerate public/repertoire.json -- only the public-safe fields
    (title/artist/cover), the rest are internal transposition notes."""
    public_songs = [
        {"title": song["title"], "artist": song["artist"], "cover": song.get("cover", "")}
        for song in list_songs()
    ]
    data_store.save_bytes(
        data_store.PUBLIC_DIR / PUBLIC_REPERTOIRE_PATH,
        json.dumps(public_songs, indent=2, ensure_ascii=False).encode("utf-8"),
    )


def _save(songs: list[dict]) -> None:
    data_store.save_json(REPERTOIRE_PATH, songs)
    export_public()


def new_song(fields: dict) -> dict:
    """A song from the page's fields, not stored yet (see add_song), without
    its cover."""
    song = {"id": uuid.uuid4().hex[:8]}
    song.update({field: clean_field(field, fields.get(field)) for field in FIELDS})
    return song


def add_song(song: dict, covers: dict) -> dict:
    """Store a new_song(), with its cover from find_covers(). It isn't
    connected to a lead sheet yet; once one is, sync_sheet_keys gives it the
    sheet's key."""
    song["cover"] = covers.get((song["title"], song["artist"]), "")
    songs = list_songs()
    songs.append(song)
    _save(songs)
    return song


def _set_fields(song: dict, fields: dict) -> bool:
    """Change a song's fields; True if its cover should be looked up."""
    retitled = False
    for field in FIELDS:
        if field in fields:
            new_value = clean_field(field, fields[field])
            if field in ("title", "artist") and new_value != song.get(field):
                retitled = True
            song[field] = new_value
    if "cover" in fields:
        # An explicit cover (e.g. a manual fix in the UI) always wins
        # over auto-lookup, even if the title/artist also changed.
        song["cover"] = str(fields["cover"] or "").strip()
        return False
    return retitled or not song.get("cover")


def _get_song(songs: list[dict], song_id: str) -> dict:
    for song in songs:
        if song["id"] == song_id:
            return song
    raise KeyError(song_id)


def cover_for_update(song_id: str, fields: dict) -> list[tuple[str, str]]:
    """What update_song() needs find_covers() for, if anything."""
    song = _get_song(list_songs(), song_id)
    return [(song["title"], song["artist"])] if _set_fields(song, fields) else []


def update_song(song_id: str, fields: dict, covers: dict) -> dict:
    songs = list_songs()
    song = _get_song(songs, song_id)
    if _set_fields(song, fields):
        song["cover"] = covers.get((song["title"], song["artist"]), "")
    _save(songs)
    return song


def delete_song(song_id: str) -> None:
    songs = list_songs()
    remaining = [s for s in songs if s["id"] != song_id]
    if len(remaining) == len(songs):
        raise KeyError(song_id)
    _save(remaining)


def _merge(songs: list[dict], setlist_songs: list[dict]) -> tuple[list[tuple[int, str]], list[dict]]:
    """Overwrite/create entries in `songs` from setlist rows. Returns
    (row_index, new_song_id) for the brand-new ones, and the entries whose
    cover should be looked up."""
    by_id = {song["id"]: song for song in songs}
    created: list[tuple[int, str]] = []
    coverless: list[dict] = []

    for idx, row in enumerate(setlist_songs):
        if not str(row.get("title") or "").strip():
            continue
        target = by_id.get(row.get("repertoire_id"))
        if target is None:
            target = {"id": uuid.uuid4().hex[:8]}
            songs.append(target)
            by_id[target["id"]] = target
            created.append((idx, target["id"]))
        prev_title, prev_artist = target.get("title"), target.get("artist")
        for field in FIELDS:
            target[field] = clean_field(field, row.get(field))
        if target["title"] != prev_title or target["artist"] != prev_artist or not target.get("cover"):
            coverless.append(target)
    return created, coverless


def covers_for_merge(setlist_songs: list[dict]) -> list[tuple[str, str]]:
    """What merge_from_setlist() needs find_covers() for."""
    _, coverless = _merge(list_songs(), setlist_songs)
    return [(song["title"], song["artist"]) for song in coverless]


def merge_from_setlist(setlist_songs: list[dict], covers: dict) -> list[tuple[int, str]]:
    """Overwrite/create repertoire entries from a gig's setlist rows, in one
    save. Returns (row_index, new_song_id) for rows that became brand-new
    entries, so the caller can link them back. Keys from lead sheets are
    the caller's to sync afterwards."""
    if not setlist_songs:
        return []
    songs = list_songs()
    created, coverless = _merge(songs, setlist_songs)
    for song in coverless:
        song["cover"] = covers.get((song["title"], song["artist"]), "")
    _save(songs)
    return created


def sync_sheet_keys(sheet_keys: dict[str, str]) -> list[str]:
    """Give every song in `sheet_keys` ({song id: its lead sheet's key})
    that key. Saves only when one changed; returns the changed titles."""
    songs = list_songs()
    changed = []
    for song in songs:
        if song["id"] in sheet_keys and song.get("key", "") != sheet_keys[song["id"]]:
            song["key"] = sheet_keys[song["id"]]
            changed.append(song["title"])
    if changed:
        _save(songs)
    return changed

