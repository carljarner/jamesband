"""Feature 4: repertoire -- the band's known-song list, editable like a
spreadsheet. Signe/Jonas/Duet hold each singer's transposition for a song
(half-steps from its key) once they've actually sung it; None until then.

A song connected to a lead sheet takes its key from the sheet and can't be
given another one (see sheet_keys); only a song without one has its key
picked by hand.
"""

import json
import time
import uuid

import requests

import chords
import data_store

REPERTOIRE_PATH = "repertoire/songs.json"
PUBLIC_REPERTOIRE_PATH = "repertoire.json"  # public/repertoire.json, fetched by the public site

FIELDS = ("title", "artist", "year", "key", "signe", "jonas", "duet", "indstilling")
OFFSET_FIELDS = ("signe", "jonas", "duet")


def clean_field(field: str, value):
    """A song field as stored: the key is one of chords.KEYS, each singer's
    transposition a number of half-steps (or None), the rest plain text.
    Raises ValueError for a key or transposition that isn't one of those."""
    if field == "key":
        return chords.clean_key(value)
    if field in OFFSET_FIELDS:
        return chords.clean_offset(value)
    return str(value or "").strip()


def sheet_keys() -> dict[str, str]:
    """{song id: key} for every song whose key comes from its lead sheet.
    Imported here rather than at the top: leadsheets imports this module."""
    import leadsheets

    return leadsheets.song_keys()


def _apply_sheet_key(song: dict, keys: dict[str, str]) -> None:
    if song.get("id") in keys:
        song["key"] = keys[song["id"]]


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


def add_song(fields: dict) -> dict:
    """A brand-new song isn't connected to a lead sheet yet; once one is,
    sync_sheet_keys gives it the sheet's key."""
    song = {"id": uuid.uuid4().hex[:8]}
    song.update({field: clean_field(field, fields.get(field)) for field in FIELDS})
    song["cover"] = _fetch_cover(song["title"], song["artist"])
    songs = list_songs()
    songs.append(song)
    _save(songs)
    data_store.commit_and_push(f"Add repertoire song '{song['title']}'")
    return song


def update_song(song_id: str, fields: dict) -> dict:
    songs = list_songs()
    for song in songs:
        if song["id"] == song_id:
            retitled = False
            for field in FIELDS:
                if field in fields:
                    new_value = clean_field(field, fields[field])
                    if field in ("title", "artist") and new_value != song.get(field):
                        retitled = True
                    song[field] = new_value
            _apply_sheet_key(song, sheet_keys())
            if "cover" in fields:
                # An explicit cover (e.g. a manual fix in the UI) always wins
                # over auto-lookup, even if the title/artist also changed.
                song["cover"] = str(fields["cover"] or "").strip()
            elif retitled or not song.get("cover"):
                song["cover"] = _fetch_cover(song["title"], song["artist"])
            _save(songs)
            data_store.commit_and_push(f"Update repertoire song '{song['title']}'")
            return song
    raise KeyError(song_id)


def delete_song(song_id: str) -> None:
    songs = list_songs()
    remaining = [s for s in songs if s["id"] != song_id]
    if len(remaining) == len(songs):
        raise KeyError(song_id)
    _save(remaining)
    data_store.commit_and_push("Remove repertoire song")


def merge_from_setlist(setlist_songs: list[dict]) -> list[tuple[int, str]]:
    """Overwrite/create repertoire entries from a saved setlist's song rows.
    One _save + one commit_and_push total. Returns (row_index, new_song_id)
    for rows that became brand-new entries, so the caller can link them back.
    """
    if not setlist_songs:
        return []

    songs = list_songs()
    by_id = {song["id"]: song for song in songs}
    keys = sheet_keys()
    created: list[tuple[int, str]] = []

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
        _apply_sheet_key(target, keys)
        if target["title"] != prev_title or target["artist"] != prev_artist or not target.get("cover"):
            target["cover"] = _fetch_cover(target["title"], target["artist"])

    _save(songs)
    data_store.commit_and_push(f"Sync repertoire from setlist ({len(setlist_songs)} songs)")
    return created


def sync_sheet_keys(keys: dict[str, str]) -> list[str]:
    """Give every song in `keys` ({song id: its lead sheet's key}) that key.
    Saves and commits only when one changed; returns the changed titles."""
    songs = list_songs()
    changed = []
    for song in songs:
        if song["id"] in keys and song.get("key", "") != keys[song["id"]]:
            song["key"] = keys[song["id"]]
            changed.append(song["title"])
    if changed:
        _save(songs)
        data_store.commit_and_push(f"Take repertoire keys from lead sheets ({', '.join(changed)})")
    return changed


def backfill_covers() -> int:
    """Maintenance helper: fetch cover art for any song that doesn't have
    one yet (e.g. songs added before cover lookup existed). Returns how
    many songs were updated."""
    songs = list_songs()
    updated = 0
    for song in songs:
        if not song.get("cover"):
            if updated:
                time.sleep(3)  # iTunes' search endpoint rate-limits at ~20 req/min
            song["cover"] = _fetch_cover(song.get("title", ""), song.get("artist", ""))
            updated += 1
    if updated:
        _save(songs)
        data_store.commit_and_push(f"Backfill repertoire cover art ({updated} songs)")
    return updated
