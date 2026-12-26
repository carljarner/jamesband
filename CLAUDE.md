# James Band

Two sites from one repo: the band's public page and its intern tools.
SETUP.md is for people (hosting, deploys, env vars, DNS, how to check a
deploy); this file holds the internals. Per-area detail is in
`.claude/rules/`, which loads when you touch the matching files. The shared
context for all of Carl's repos (web-1, deploys, how this repo depends on
leadsheets.dk) is in `../CLAUDE.md`.

- `public/`: the static public page (jamesband.dk) on GitHub Pages,
  published by `.github/workflows/pages.yml` on a push that touches
  `public/**`. It loads its repertoire, section backgrounds and video from
  the intern app's `/public/...` endpoints.
- `intern/`: the band's FastAPI app (intern.jamesband.dk) on Coolify.

## Stack

- FastAPI + Jinja templates + plain JS, no build step. Python 3.12
  (`intern/Dockerfile`, which also installs Liberation Sans for the lyrics
  PDF); dependencies pinned in `intern/requirements.txt` (reportlab and pypdf
  for PDFs, requests for leadsheets.dk and iTunes). Starlette is
  pinned too, though FastAPI pulls it in, so a rebuild can't change it
  quietly. Check for known holes with
  `uvx pip-audit -r intern/requirements.txt`; after an update, the tests
  plus comparing the lyrics PDF before and after are the check.
- **Tests:** `intern/tests/run.sh` (server, modals, pages, saves; `styles
  <rev>` for changes that shouldn't look different). Run them after any
  change to the app (`/verify`).
- No linter.

## Rules that always apply

- **Every change is a non-GET, and view only (guest) logins get none.** The
  `require_login` middleware in `app.py` refuses them (403) and redirects
  guests away from create/edit pages (`/gigs/new`, `/lyrics/new`,
  `/gigs/<id>/setlist`). A new page that only exists to create or edit must
  be added there; a GET must never change data. Pages hide editing with
  `read_only` (template) / `window.READ_ONLY` (JS), but the server is the
  guard.
- **Everything needs a login except** `/login`, `/gigs.ics`, `/static/` and
  `/public/` (`public_path` in `app.py`). `/public/` and `/gigs.ics` carry
  only public-safe data (title/artist/cover; date/time/venue). Never add
  lineup, notes, transpositions or anything else there.
- **Coolify Watch Paths decide what deploys:** `intern/**`, so any push
  that changes something under `intern/` (tests and docs there included)
  rebuilds the app, and pushes that only touch `public/` or the root docs
  don't. Carl chose the one broad pattern over a list of folders, so a new
  folder under `intern/` deploys without anyone remembering to change
  Coolify. Keep it that way.
- **Routes answer one way** (`routes/__init__.py`): pages are GETs rendering
  a template through `web.page()`; everything else answers a page's `fetch`
  with JSON, 204, or a 4xx with a short plain-text message the page shows
  as is (write it for a person). Only the login posts a form.
- **Reads and writes go through `data_store`** (`load_json`; `save_json`,
  `save_bytes`, `save_stream`: atomic temp file + rename). `load_json` keeps
  what it parsed in memory and checks the file's time and size on every
  read, so a file changed on the disk is noticed; each caller gets a copy of
  its own. Data is passed to pages as `{{ value|tojson }}`.
- **Read, change and save without an `await` in between.** Routes run on one
  event loop, and that is what keeps two changes at once from losing one.
  Anything slow (a cover lookup, a PDF, a photo) goes in a thread
  (`run_in_threadpool`) before or after, never around it.
- **Static files are linked with `{{ static('js/ui.js') }}`** (cached for a
  year; the address has the file's own hash in it, so a deploy only makes
  browsers fetch what changed). Web fonts (`.woff2`) are cached for good
  without one: a changed font gets a new file name.
- **Pages are fetched ahead on hover** (`base.html`'s speculation rules:
  tabs, cards, back links). `require_login` sends `Clear-Site-Data:
  "prefetchCache"` with every change, or the browser would show the page from
  before it. Another reason a GET must never change data.
- **Songs are matched by title** in many places: `keys.fold()` (trimmed,
  case folded) is the one comparison. Use it, not `.lower()`.
- UI text is English; dates are shown Danish-style ("5. sep. 2026", the
  `dadate` filter) on purpose. No em or en dashes in anything a site shows
  (see `../CLAUDE.md`). Comments explain why, in plain sentences.
- Commit messages: a plain sentence saying what changed for the user ("Give
  live mode a compact layout for tablets and small screens").

## Where to look

| Area | Files | Rule file |
| --- | --- | --- |
| Gigs, setlist editor, gig calendar | `gigs.py`, `gig_calendar.py`, `routes/gigs.py`, `templates/gigs.html`, `gig_form.html`, `setlist_editor.html`, `static/js/gigs.js`, `gig-form.js`, `setlist-editor.js` | `gigs.md` |
| A gig's lead-sheet PDF, live mode, lyrics PDF | `gig_bundle.py`, `lyrics_pdf.py`, `pdf_utils.py`, `templates/leadsheets_bundle.html`, `gig_live.html`, `static/js/leadsheets-bundle.js`, `gig-live.js` | `gig-output.md` |
| Repertoire, keys and singer transpositions | `repertoire.py`, `keys.py`, `routes/repertoire.py`, `templates/repertoire.html`, `static/js/repertoire.js`, `keys.js` | `repertoire.md` |
| Lead sheets (copies from leadsheets.dk), connecting docs to songs | `leadsheets.py`, `leadsheets_remote.py`, `song_links.py`, `routes/leadsheets.py`, `templates/leadsheets.html`, `leadsheet_view.html`, `_library_sections.html`, `static/js/leadsheets.js`, `leadsheet-song.js`, `library-search.js` | `leadsheets.md` |
| Drawing lead sheets: leadsheets.dk's editor, copied in by `scripts/sync-leadsheets.sh` (**never edit the copies**) | `static/vendor/leadsheets/`, `templates/vendor/leadsheets/`, `_sheet_head.html`, `_sheet_editor_offscreen.html` | `leadsheets.md` |
| Lyrics and their editor | `lyrics.py`, `routes/lyrics.py`, `templates/lyrics*.html`, `static/js/lyrics*.js` | `lyrics.md` |
| Gallery, the public site and its endpoints | `gallery.py`, `image_copies.py`, `routes/gallery.py`, `routes/public.py`, `templates/gallery.html`, `static/js/gallery.js`, `public/**` | `gallery-public.md` |
| Logins, middleware, shared page helpers | `app.py`, `routes/auth.py`, `web.py`, `data_store.py`, `templates/base.html`, `static/js/ui.js` | this file |

(Paths without a folder are under `intern/`.)

## Hosting & data flow

- Coolify resource from `intern/Dockerfile` (base directory `/intern`), port
  10000. Push to `main` deploys (within the watch paths above). SETUP.md
  has the full setup. The Dockerfile's `HEALTHCHECK` (asks for `/login`) is
  what makes Coolify keep the old container up until the new one answers.
- Data: `/srv/jamesband/data` on web-1, mounted at `/data` (`DATA_DIR`):
  `repertoire/songs.json`, `setlists/setlists.json` (the gigs, named from
  when the page was Setlists), `leadsheets/<id>.json`, `lyrics/<id>.json`,
  `gallery/` (`index.json`, `media/`, `thumbs/`,
  `videos/`, `public_video.json`) and `public/` (what the public site loads:
  `repertoire.json`, `images/`). The `.webp` files in `gallery/thumbs/` and
  `public/images/` are small copies the app makes itself. `gallery/videos/`
  is left out of the backup on purpose.
- `data_store` seeds an empty `DATA_DIR` from `intern/data` once if it
  exists; the Docker image leaves `data/` out, so production never seeds.
- Env vars: `INTERN_PASSWORD`, `INTERN_GUEST_PASSWORD` (optional, view
  only), `SESSION_SECRET`, `DATA_DIR=/data`, `LEADSHEETS_API_TOKEN`
  (`LEADSHEETS_API_URL` only for a local leadsheets.dk). Passwords are
  comma-separated lists.
- Local development:
  ```bash
  rsync -a web-1:/srv/jamesband/data/ intern/data/
  cd intern
  INTERN_PASSWORD=dev INTERN_GUEST_PASSWORD=sub SESSION_SECRET=dev \
    .venv/bin/uvicorn app:app --reload --port 10000
  ```
  For lead sheet import/refresh against a local Lead Sheets on 10001, add
  `LEADSHEETS_API_URL=http://127.0.0.1:10001 LEADSHEETS_API_TOKEN=t`. The
  public page can be opened straight from `public/index.html` (it loads the
  live intern app's data).

## Access

- **Band** (`INTERN_PASSWORD`): everything. **Guest** (`INTERN_GUEST_PASSWORD`,
  substitutes): sees every page, changes nothing. No per-person accounts.
- Session: `authed` + `role` (`band` / `guest`) in a Starlette signed
  cookie. A session without a role (from before roles) keeps full access.
- Passwords are compared as NFC-normalised UTF-8 bytes
  (`_password_matches`), because `compare_digest` refuses non-ASCII strings
  and some keyboards type å as two characters.

## Shared UI

- `static/js/ui.js`, on every page: modals (`.modal-overlay`, close on ×,
  Escape, outside click; `modal:close`/`modal:closed` events;
  `data-manual-close`), `UI.toast`, `UI.autosave` (the one save queue every
  editing page uses: debounced, one request in flight, saves on leaving,
  skips when `READ_ONLY`), `UI.download`.
- `static/css/style.css`: tokens in `:root` (`--bg`, `--surface`,
  `--accent` red, `--accent-2` teal for chosen, `--line*` hairlines,
  `--radius-sm` on every text field). Shared table style (Data tables),
  modals laid out by button count, cards for gigs/lead sheets/lyrics. Reuse
  them rather than adding page-specific copies.
- Tabs in `base.html`; Gallery is hidden on phones and tablets, long tab
  names shorten when they don't fit (`data-short`).

## Adding a page or feature

1. A route file in `routes/` (or a route in the matching one), included in
   `app.py`; data in its own module through `data_store`.
2. A template extending `base.html`, a script in `static/js/` (versioned
   URL), styles in a new section of `style.css`.
3. If it only creates or edits, add it to the guest redirects in
   `app.py`. If it must work without a login, add it to `public_path` and
   keep it public-safe.
4. Add tests to `intern/tests/`, a rule file in `.claude/rules/` and a row
   to "Where to look"; describe it for people in SETUP.md if it affects
   hosting.

## Known issues

- The lead sheet editor in `static/vendor/leadsheets/` is as new as the last
  run of `scripts/sync-leadsheets.sh` (`VERSION` there says which commit);
  changes on leadsheets.dk aren't picked up automatically.
- Last save wins everywhere; there's no conflict detection.
