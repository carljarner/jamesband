---
paths:
  - "intern/repertoire.py"
  - "intern/keys.py"
  - "intern/routes/repertoire.py"
  - "intern/templates/repertoire.html"
  - "intern/static/js/repertoire.js"
  - "intern/static/js/keys.js"
---

# Repertoire, keys and singer transpositions

- **Storage**: `repertoire/songs.json`, one array; a song is `{id (8 hex),
  title, artist, year, key, signe, jonas, duet, indstilling, cover}`. The
  page saves row by row (`POST /repertoire`, `/repertoire/{id}`,
  `/repertoire/{id}/delete`, JSON) through `UI.autosave`.
- **Every save rewrites `public/repertoire.json`** (`export_public`) with
  title, artist and cover only. That's what jamesband.dk lists. Never add
  another field to it.
- **Cover art** comes from the iTunes Search API (`_fetch_cover`, country DK,
  600×600), looked up when a song is added or retitled; best effort, never
  blocks a save. A cover sent explicitly wins.
- **Keys** (`keys.py`, mirrored in `static/js/keys.js`; keep both in step):
  a song's key is `""` or one of 24 fixed spellings (`MAJOR_KEYS` /
  `MINOR_KEYS`: Db, F#, Bb, C#m, …). `read_key` reads free text ("F#
  minor", "Eb/Cm", German "Hm") for lead sheets and old data; `clean_key`
  accepts only the fixed list. Flats vs sharps follow the relative major
  (`prefers_flats`, the same rule as leadsheets.dk).
- **Singer transpositions** `signe`, `jonas`, `duet`: whole half-steps from
  the song's key, -6..+6, `null` until that singer has sung it. Shown in
  whole tones ("+0.5 (C#m)", "Original (F)": `offset_label`, the
  `offsetlabel` filter). Menus list them highest first. The three singers
  are hard-coded (`repertoire.FIELDS`, `gigs.VALID_SINGERS`,
  `gig_bundle.SINGER_NAMES`).
- **A song with a lead sheet takes the sheet's key and can't be given
  another**: the route syncs after every save (`leadsheets.sync_song_keys`),
  and the page locks the key cell (`sheet_keys`). Adding a song runs
  `auto_link` first, so a sheet with the same title connects right away.
- `keys.fold` is how titles compare everywhere; `keys.slugify` makes ids for
  lead sheets and lyrics.
