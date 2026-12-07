---
paths:
  - "intern/lyrics.py"
  - "intern/lyrics_import.py"
  - "intern/google_docs.py"
  - "intern/routes/lyrics.py"
  - "intern/templates/lyrics.html"
  - "intern/templates/lyrics_editor.html"
  - "intern/static/js/lyrics.js"
  - "intern/static/js/lyrics-editor.js"
  - "intern/static/js/lyrics-render.js"
---

# Lyrics

- **Storage**: `lyrics/<id>.json`, one doc per song: `{id, title, artist,
  key, blocks, repertoire_id / new_song / link_auto}` (connections as in
  `leadsheets.md`). Ids are slugs (`lyrics.ID_RE`); `new` and `import` are
  reserved because they're routes.
- **Blocks, never HTML**: `[{type: 'section' | 'line' | 'break', runs:
  [{text, hl: 'blue' | 'red' | null}]}]`. A blank line is a line with no
  runs; `break` (at most one) is where the right column starts, typed with
  Cmd+Enter. `_clean_blocks` enforces the shape and limits (`MAX_BLOCKS`,
  `MAX_TEXT`).
- **The editor** (`lyrics-editor.js`) is a native contenteditable on
  purpose, so undo and the usual keys just work: sections `<h3>`, lines
  `<div>`, highlights spans with a background colour, the break an `<hr>`.
  `serialize()` reads blocks back from the DOM; `lyrics-render.js` draws
  blocks (editor and live mode). Only these few formats are possible, on
  purpose, like the band's old Google Doc. Section headings are typed
  ("Vers 1", "Omkvæd"), not picked.
- **New lyrics** open at `/lyrics/new?song=<repertoire id>` or
  `?new_song=<title>` (redirects to existing lyrics for that song); the
  first save creates them (`POST /lyrics`). Guests are redirected away.
- **On phones** lyrics show read-only like a lead sheet, with a PDF button
  and Share. The PDF is drawn on the server (`lyrics_pdf.py`, see
  `gig-output.md`).
- **Import from the band's Google Doc** (`lyrics_import.py`): read through
  its public HTML export (`google_docs.fetch_html`, no credentials; only
  works while the doc lets viewers download). Song headings are found by
  font size (`SONG_HEADING_MIN_PT`), "Title (Key)" split by `split_heading`,
  section lines by `SECTION_WORDS` (Danish and English), red/blue text kept
  as highlights. `suggest` proposes the matching song (numbers spelled out in
  Danish so "i 5" matches "i fem"); the page shows the list to check before
  anything is created. Existing lyrics are never overwritten. The doc URL
  is remembered in `lyrics_import.json`.
- The Links box shows the YouTube/Spotify links of the song's lead sheet.
