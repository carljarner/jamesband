# Hosting setup

James Band runs as two parts from this one repo:

| Part | Folder | Hosted on | Address |
| --- | --- | --- | --- |
| Public page | `public/` | GitHub Pages | `https://jamesband.dk` |
| Intern app | `intern/` | Coolify on the Hetzner server `web-1` | `https://intern.jamesband.dk` |

DNS is on simply.com. The repo is `github.com/carljarner/jamesband`.
How the code works (internals, contracts, landmines) is in `CLAUDE.md` and
`.claude/rules/`.

The public page is static. It loads `repertoire.json` and the four section
backgrounds from the intern app's public endpoints, so they're never stored
in git:

- `https://intern.jamesband.dk/public/repertoire.json` (title, artist and
  cover only; rebuilt whenever the repertoire changes)
- `https://intern.jamesband.dk/public/images/{dsbs_1.jpg, video-bg.png, koncept-bg.png, kontakt-bg.png}`
  (picked on the intern **Gallery** page for Forside, Video, Koncept and
  Kontakt; sent as smaller WebP copies the app makes, the originals stay on
  the server)
- `https://intern.jamesband.dk/public/video.json` and
  `https://intern.jamesband.dk/public/video/<file>`: the clip the Video
  section plays (picked as **Video clip** on the Gallery page; without one
  the section shows its placeholder). Videos can be up to 500MB, but every
  visitor who plays it downloads it, so a smaller file starts sooner.

The gig calendar is public too: `https://intern.jamesband.dk/gigs.ics`
(the calendar button on the Gigs page shows it). Calendar apps can't log in,
so it carries only each gig's date, start time (events run until 23:59)
and venue, never lineup or notes. It only has gigs from 29 Nov 2026 onward (`CALENDAR_START`
in `intern/gig_calendar.py`), and gigs stay in it after they've happened.

All other intern data is behind the login.

## Deploys

- **Public page:** `.github/workflows/pages.yml` publishes `public/` on every
  push to `main` that changes `public/**` or the workflow. You can also start
  it by hand from the Actions tab.
- **Intern app:** Coolify redeploys by itself on every push to `main` that
  touches the app's code (see Watch Paths below), so pushing is all it takes
  to ship a change. There's no manual redeploy step.
- Saving something in the intern app writes to the server disk only. It never
  creates a GitHub commit.

## GitHub Pages

- Repo Settings → Pages → Source: **GitHub Actions** (not "Deploy from
  branch").
- Repo Settings → Pages → Custom domain: `jamesband.dk`. This must match
  `public/CNAME`.

## Coolify (intern app)

- Resource: **jamesband → production**, a Private Repository (with Deploy
  Key) on repo `jamesband`, branch `main`. The deploy key is added read-only
  under the repo's Settings → Deploy keys, and a GitHub webhook (URL and
  secret from the resource's Webhooks tab) makes pushes trigger deploys.
- Build Pack: Dockerfile. Base Directory: `/intern`. Dockerfile Location:
  `/Dockerfile`. Ports Exposes: `10000`.
- Watch Paths: `intern/**`, so pushes that only change `public/` or the
  docs at the repo root don't rebuild the app. Coolify (v4.5.3 at least)
  doesn't show this field for deploy key apps, but webhook deploys still
  follow it, so it's set through Coolify's API: turn on Settings → Advanced
  → API Access, make a token with write permission, then
  `PATCH https://coolify.jamesband.dk/api/v1/applications/<app uuid>` with
  `{"watch_paths": "intern/**"}` (several patterns go one per line, `\n`,
  not commas). The UUID is the last part of the app's address in the
  dashboard. Delete the token and turn API access off afterwards.
- Persistent Storage: a directory mount from `/srv/jamesband/data` on the
  server to `/data` in the container. The nightly restic backup of `/srv`
  (`/usr/local/bin/backup-srv` on web-1, documented in the MatRevy README)
  covers it, except gallery videos: they live in `gallery/videos/`, and the
  job's `restic backup` line has `--exclude /srv/jamesband/data/gallery/videos`.
  Keep the original video files somewhere else.
- Domain: `https://intern.jamesband.dk`. Coolify issues the TLS certificate.
- Environment variables (runtime only, not build variables):
  - `INTERN_PASSWORD`: the band password. You can list several, separated
    by commas, and any one of them logs in.
  - `INTERN_GUEST_PASSWORD` (optional): the password for substitutes, same
    format. It logs in view only: every page can be seen, nothing can be
    changed (the server refuses every change). Logging in again with the
    band password gives full access.
  - `SESSION_SECRET`: a long random string
    (`python3 -c "import secrets; print(secrets.token_hex(32))"`). Changing it
    logs everyone out.
  - `DATA_DIR`: `/data`.
  - `LEADSHEETS_API_TOKEN`: one of leadsheets.dk's `API_TOKEN` values. The
    **+** (import) and circle-arrow (refresh) buttons on the Lead sheets page
    use it to copy sheets from leadsheets.dk. Sheets are only edited on
    leadsheets.dk; the copies here are read-only. `LEADSHEETS_API_URL` defaults to `https://leadsheets.dk`.
    Set it only to point at a local copy while developing.

### Data on the server

Everything the app saves is stored under `/srv/jamesband/data` (`/data` in
the container): `repertoire/`, `setlists/` (the gigs), `leadsheets/`,
`lyrics/`, `lyrics_import.json` (the Google Doc the Lyrics page imports
from), `gallery/`, and `public/` for the files the public page loads. The
Docker image leaves out `intern/data/` (see `.dockerignore`), so a deploy
never overwrites live data.

## DNS on simply.com

- Apex (`@`) → A records to GitHub Pages: `185.199.108.153`,
  `185.199.109.153`, `185.199.110.153`, `185.199.111.153`. Check GitHub's
  Pages docs if these ever change.
- `www` → CNAME → `carljarner.github.io`.
- `intern` → A → the server's IPv4 address (optionally also AAAA → its IPv6
  address).
- `coolify` → A → the server's IPv4 address, for the Coolify dashboard.

## Local development

Copy the live data down, then start the app:

```bash
rsync -a web-1:/srv/jamesband/data/ intern/data/
cd intern
INTERN_PASSWORD=dev SESSION_SECRET=dev uvicorn app:app --reload --port 10000
```

`INTERN_PASSWORD` and `SESSION_SECRET` are required; add
`INTERN_GUEST_PASSWORD=sub` to try the view only login. `DATA_DIR` defaults to
`intern/data`, which is gitignored. Lead sheet import and refresh
also need `LEADSHEETS_API_TOKEN`.

The public page fetches its data from the live intern app, so you can open
`public/index.html` directly.

### Tests

`intern/tests/run.sh` starts the app on a temporary copy of `intern/data`
(so your copy is never changed) and a headless Chrome, and checks every
modal, every page, view only logins, and saving (including failed saves
and lead sheet keys), plus what only shows on the server (cover lookups,
files changed on the disk, the small copies of photos). It needs Node 22+
and Google Chrome.

```bash
intern/tests/run.sh                # server, modals, pages and saves
intern/tests/run.sh saves          # just one
intern/tests/run.sh styles main    # every element's computed style vs. main
```

`styles` is for changes that shouldn't look any different: it runs the
given git revision next to your working copy and lists every element whose
style differs. The tests aren't part of the Docker image.

## Checking it works

- `https://jamesband.dk` loads, including the repertoire list and the
  section backgrounds.
- `https://intern.jamesband.dk` redirects to `/login`. A wrong password is
  rejected. A correct one goes to **Gigs**.
- A push that changes `public/` runs the Pages workflow successfully, and the
  live site updates.
- A push that changes the intern code makes Coolify redeploy.
