---
paths:
  - "intern/gigs.py"
  - "intern/gig_calendar.py"
  - "intern/routes/gigs.py"
  - "intern/templates/gigs.html"
  - "intern/templates/gig_form.html"
  - "intern/templates/setlist_editor.html"
  - "intern/static/js/gigs.js"
  - "intern/static/js/gig-form.js"
  - "intern/static/js/setlist-editor.js"
---

# Gigs and the setlist editor

- **Storage**: every gig in one file, `setlists/setlists.json` (named from
  when the page was Setlists; old `/setlists…` and `/setlist…` URLs
  301 to `/gigs…`). A gig is `{id (8 hex), date, start_time, venue, lineup,
  notes, songs}`.
- **Setlist rows are snapshots**, not joins: a song row copies the
  repertoire fields (`repertoire.FIELDS`: title, artist, year, key, signe,
  jonas, duet, indstilling) plus `singer` (`""`, `signe`, `jonas`, `duet`),
  `repertoire_id` (or null for a one-off/new song) and `type: 'song'`; a
  pause is `{type: 'break'}`. Editing the repertoire later doesn't rewrite
  gig history. **The one exception is the key**: a row whose song has a lead
  sheet always gets the sheet's key, on past gigs too
  (`gigs.sync_sheet_keys`, called by `leadsheets.sync_song_keys()` after
  every setlist save).
- **Saving**: the gig page autosaves its details (`POST /gigs/{id}`, form
  fields) and the setlist editor the whole list (`POST /gigs/{id}/setlist`,
  form field `songs` = JSON) through `UI.autosave`. `_clean_songs` drops
  rows without a title and refuses unknown singers or types.
- **New songs** are rows without `repertoire_id` whose title isn't in the
  repertoire; `song_links.upcoming_new_songs()` lists them across upcoming
  gigs, and lyrics and lead sheets can be connected to them before they
  join the repertoire. "Add to repertoire" (`gigs.add_to_repertoire`)
  merges the setlist into the repertoire and links the same new song on
  other upcoming gigs too.
- **Singer defaults**: a song added to a setlist starts with whoever sang it
  at the latest earlier gig (`gigs.last_singers`, by repertoire id, else
  folded title).
- **The setlist editor** shows which songs lack lyrics and which keys are
  locked by a lead sheet (`sheet_keys`, matched like `song_links.row_finder`:
  by repertoire id, else folded title). Its three top boxes open and close
  together. Guests are redirected away from it.
- **Gig calendar** (`gig_calendar.py`, public at `/gigs.ics`): only date,
  start time (events run to 23:59, Europe/Copenhagen) and venue, never lineup
  or notes; only gigs from `CALENDAR_START` (2026-11-29) on; past gigs stay.
  Hand-written iCalendar with line folding; no library.
- The date and time pickers are copied from MatRevy's style (Danish month
  names in the date picker, on purpose).
