---
paths:
  - "intern/leadsheets.py"
  - "intern/leadsheets_remote.py"
  - "intern/song_links.py"
  - "intern/routes/leadsheets.py"
  - "intern/templates/leadsheets.html"
  - "intern/templates/leadsheet_view.html"
  - "intern/templates/_leadsheet_view.html"
  - "intern/templates/_library_sections.html"
  - "intern/static/js/leadsheets.js"
  - "intern/static/js/leadsheet-view.js"
  - "intern/static/js/library-search.js"
---

# Lead sheets: read-only copies from leadsheets.dk

- **Sheets are made and edited on leadsheets.dk only.** Here they are
  read-only copies, `leadsheets/<id>.json`, fetched through leadsheets.dk's
  API (`leadsheets_remote.py`: `GET /api/sheets`, `/api/sheets/{id}`, bearer
  `LEADSHEETS_API_TOKEN`). Errors become `RemoteError` with a message for
  the page (502). The API's shape is leadsheets.dk's contract; don't work
  around a change there here.
- **Import** ("+", `POST /leadsheets/import`) copies picked sheets under the
  same id when it's free. **Refresh** (circle arrow,
  `POST /leadsheets/refresh`) re-fetches every copy whose `updated_at` on
  leadsheets.dk differs from its `source_updated_at`, keeping its
  connection (`LINK_KEYS`); sheets gone from leadsheets.dk are reported, not
  deleted. `source_id` is the leadsheets.dk id; sheets from before the
  import have none and use their own id (`source_of`).
- **Connecting docs to songs** (`song_links.py`, shared with lyrics):
  `repertoire_id` has three states: **absent** = never decided, so
  `auto_link` may connect it by title; **null** = not a repertoire song
  (maybe `new_song`, a title from an upcoming setlist); **an id** =
  connected. `link_auto` marks a title match. One doc per song per kind.
  Don't collapse absent and null: it would re-link sheets Carl unlinked.
- **`auto_link()` runs on every route that shows or changes sheets** (and
  the repertoire, gig pages and PDFs), then `sync_song_keys()` pushes each
  sheet's key into the repertoire and every gig. It skips the work when the
  sheets (or lyrics), the repertoire, the gigs and the date are the same as
  last time (`song_links.when_changed`): if linking ever depends on
  something else, add it there. Title matching: exact
  (folded) first, else containment only when unambiguous both ways.
- **The Lead sheets and Lyrics pages share one template**
  (`_library_sections.html`, from `song_links.library_sections`): upcoming
  new songs grouped by gig, repertoire songs with a doc, missing ones, and
  unconnected docs. `library-search.js` filters them.
- **Drawing**: `static/js/leadsheet-view.js` is a trimmed, read-only copy
  of leadsheets.dk's `leadsheet-editor.js` (transpose, print, share PDF;
  also used by the gig PDF and live mode). It is synced by hand, last in
  `1490fcb` ("Bring the lead sheet drawing up to date with leadsheets.dk").
  When leadsheets.dk's drawing changes, port the change; keep constants such
  as `PAGE_W`, `PAGE_TOP_PAD` identical, or saved sheets draw differently.
  Its own here: the fonts as WOFF2, fetched for the share PDF on phones only.
  In both: a second draw once the music fonts are in (section boxes are
  measured from their text). Don't ask
  `document.fonts.check()` there: Safari answers yes while they're loading.
- The sheet page's Song picker (`song_choices`) connects a sheet by hand
  (`POST /leadsheets/{id}/link` with `{repertoire_id}`, `{new_song}` or `{}`).
