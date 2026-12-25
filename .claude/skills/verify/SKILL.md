---
name: verify
description: How to run and verify the James Band intern app and public page locally (browser tests + headless checks)
---

# Verifying James Band changes

## 1. Run the browser tests (always, after any change to `intern/`)

```bash
intern/tests/run.sh                 # server, modals, pages and saves (from anywhere)
intern/tests/run.sh saves           # one suite
intern/tests/run.sh styles main     # computed style of every element vs. main
```

- It starts the app on port 10077 on a **temporary copy** of `intern/data`
  (your copy is never changed) and headless Google Chrome on 9333, picks
  fixtures from the data (the gig with the most songs, a lead sheet, lyrics,
  a song whose sheet has a key), runs the suites and stops both. `styles`
  also serves the given git revision on 10079.
- Needs Node 22+, Google Chrome, `intern/.venv` and `intern/data` (copy it
  down first: `rsync -a web-1:/srv/jamesband/data/ intern/data/`). It refuses
  to start if one of its ports is taken.
- It fails on a FAIL line, a JS exception, or a Python `Traceback` in the
  app's log. Use `styles main` for refactors and CSS tidying that shouldn't
  change how anything looks.
- When a change adds behaviour the suites don't cover, add a check to the
  matching `intern/tests/*.mjs` (helpers in `lib.mjs`: `openBrowser`, login,
  PASS/FAIL), or to `server.py` for what a browser can't see (it runs the
  app itself, with a slow stand-in for the cover lookup).
- Suites can run side by side on their own ports:
  `PORT=10081 DEBUG_PORT=9341 intern/tests/run.sh saves &`.

## 2. Check by hand what the tests don't reach

```bash
cd intern
INTERN_PASSWORD=dev INTERN_GUEST_PASSWORD=sub SESSION_SECRET=dev \
  .venv/bin/uvicorn app:app --port 10000      # background it; stop it after
```

Drive it with Playwright (in the npx cache, not global):

```js
const pw = require('/Users/carljarner/.npm/_npx/361ceb562f3b3235/node_modules/playwright');
// Chrome itself: Playwright's own headless browser stops drawing after the
// app's first page change (the cross-fade between pages).
const browser = await pw.chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
// phone: browser.newContext({ ...pw.devices['iPhone SE'] }); iPad: pw.devices['iPad (gen 7)']
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(`${page.url()} ${e.message}`));
page.on('console', m => { if (m.type() === 'error') errors.push(`${page.url()} ${m.text()}`); });
await page.goto('http://127.0.0.1:10000/login');
await page.fill('input[name=password]', 'dev');   // 'sub' for the view only login
await Promise.all([page.waitForURL('**/gigs'), page.click('button[type=submit]')]);
```

Note this one runs on **your** `intern/data`: saves change it (it's only
the local copy, but copy it down again if a test leaves a mess).

- **Both logins** for anything that changes data: as guest every non-GET
  must answer 403 and create/edit pages must redirect.
- **Phones and tablets** for the gig page, live mode, lyrics and lead sheets
  (they have their own layouts below 1100 px and on phones).
- **PDFs**: the gig's lead-sheet PDF (`/gigs/<id>/leadsheets?mode=setlist`)
  and live mode (`/gigs/<id>/live`) draw in the browser; give them a few
  seconds. The lyrics PDF (`/gigs/<id>/lyrics`) is built on the server.
- **Lead sheet import/refresh** needs leadsheets.dk: run the Lead Sheets app
  on 10001 and start this one with
  `LEADSHEETS_API_URL=http://127.0.0.1:10001 LEADSHEETS_API_TOKEN=t`.
- **The public page**: open `public/index.html` directly. It loads the
  *live* intern app's data, so a change to `/public/...` endpoints only shows
  there after deploying; check those endpoints locally with `curl`
  (`-H 'Accept: image/webp'` for the backgrounds).
- **Safari's engine** (WebKit) differs for the PDFs and the public page's
  video: `require('playwright-core').webkit` from the npx cache, if its
  browser is installed.
