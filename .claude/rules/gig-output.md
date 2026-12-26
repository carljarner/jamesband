---
paths:
  - "intern/gig_bundle.py"
  - "intern/lyrics_pdf.py"
  - "intern/pdf_utils.py"
  - "intern/templates/leadsheets_bundle.html"
  - "intern/templates/gig_live.html"
  - "intern/templates/_sheet_editor_offscreen.html"
  - "intern/static/js/leadsheets-bundle.js"
  - "intern/static/js/gig-live.js"
---

# What a gig takes on stage: lead-sheet PDF, live mode, lyrics PDF

- **Lead sheets are only drawn in the browser**, by leadsheets.dk's editor off
  screen (`_sheet_editor_offscreen.html`, see `leadsheets.md`). The
  server (`gig_bundle.build_leadsheet_plan`) only works out, in setlist
  order, which sheet each row uses (`song_links.row_finder`) and how far to
  transpose it; `/gigs/{id}/leadsheets` renders that plan, draws each page
  and builds the PDF. The gig page runs it in a hidden frame and gets the
  PDF back. The cover and the note page are ours (`leadsheets-bundle.js`,
  handed over as `plan.front`); the setlist page, the "Set 1" pages and the
  sheets are the editor's (`window.buildLeadSheetBundle`).
- **Modes** (`LEADSHEET_MODES`): `original` (every sheet as written),
  `transposed` (in the key it's played: song key + singer's offset),
  `setlist` (transposed, with the setlist page and "Set 1", "Set 2" pages
  first). `picks` (`"0.signe,3.jonas"`, the gig page's Custom option) limits
  the PDF to those rows and singers and drops the setlist page.
- **Transposition**: `_sheet_semitones` compares keys by their relative
  major (a sheet in Fm for a song in Ab counts as the same key) and takes
  the shorter way round (-5..+6). A mismatch between sheet and repertoire
  key, a missing singer offset or a sheet without a key becomes a line on
  the **note page** at the front, along with songs that have no sheet. The
  file carries its own warnings; there's no separate UI warning.
- **Live mode** (`/gigs/{id}/live`, `gig-live.js`): the `transposed` plan
  with lyrics (`with_lyrics=True`), one song at a time with the setlist
  alongside. `plan.songs` lists every song, sheet or not (`page`/`lyrics`
  index into the plan, null without). The small-screen breakpoint in the JS
  must match `style.css`.
- **Lyrics PDF** (`/gigs/{id}/lyrics`, `gig_bundle.build_lyrics_bundle` →
  `lyrics_pdf.build`): drawn on the server with reportlab, in the key each
  song is played in, two columns like the editor, header like a lead
  sheet's. Fonts: `static/fonts/MuseJazzText.ttf` (a TrueType conversion:
  reportlab can't embed the OTF) for the header, Arial / Liberation Sans
  (installed in the Docker image) / Helvetica for the text. Songs without
  lyrics are listed on a note page (`pdf_utils.note_page_pdf`). It runs in a
  thread (`run_in_threadpool`).
- Filenames: `gig_bundle.gig_filename`. `web.pdf_response` sends an ASCII
  fallback name plus the real one in `filename*`.
