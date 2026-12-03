# James Band

Two sites from one repo. SETUP.md has the hosting, deploys, environment
variables and DNS.

- `public/`: the static public page (jamesband.dk), on GitHub Pages. It loads
  its repertoire, backgrounds and video from the intern app's `/public/...`
  endpoints.
- `intern/`: the band's FastAPI app (intern.jamesband.dk), on Coolify. A push
  to `main` deploys it; there's no manual step.

## The intern app

- `app.py`: logins, the view only (guest) guard, static files. Every change
  is a POST, and guests get none of them.
- `routes/`: one file per area. Pages are GETs that render a template;
  everything else answers a page's `fetch` with JSON, 204, or a 4xx with a
  short plain-text message (see `routes/__init__.py`).
- `web.py`: what the route files share (templates, `page()`, file and PDF
  responses).
- The modules beside them (`gigs.py`, `repertoire.py`, `leadsheets.py`,
  `lyrics.py`, `gallery.py`, ...) hold the data and what's done with it,
  stored as JSON under `DATA_DIR` through `data_store.py`. Gigs live in
  `setlists/setlists.json`, named from when the page was called Setlists.
- `templates/` and `static/js/` (one script per page, shared bits in
  `ui.js`), `static/css/style.css`.
- Lead sheets are made on leadsheets.dk and only viewed here.
  `static/js/leadsheet-view.js` draws them (transposed, printed, shared as
  PDF) on the sheet page, the gig lead-sheet PDF and live mode.

Run it locally (needs `intern/data`, copied down as SETUP.md says):

```bash
cd intern
INTERN_PASSWORD=dev SESSION_SECRET=dev .venv/bin/uvicorn app:app --reload --port 10000
```

## Tests

`intern/tests/run.sh` runs the browser tests (modals, pages, saves) against a
temporary copy of `intern/data`. Run it after any change to the app.
`intern/tests/run.sh styles main` lists every element whose computed style
differs from `main`, for changes that shouldn't look different.

## Writing for the sites

- No em or en dashes in anything a site shows (labels, toasts, modals,
  tooltips, placeholders, PDFs). Use a period, comma or parentheses. Code
  comments may use them.
- Comments explain why, in plain sentences, like the ones already there.
