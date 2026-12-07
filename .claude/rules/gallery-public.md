---
paths:
  - "intern/gallery.py"
  - "intern/routes/gallery.py"
  - "intern/routes/public.py"
  - "intern/templates/gallery.html"
  - "intern/static/js/gallery.js"
  - "public/**"
  - ".github/workflows/pages.yml"
---

# Gallery and the public site

- **The public site** (`public/`: `index.html`, `styles.css`, `script.js`,
  `CNAME`) is static on GitHub Pages, published by
  `.github/workflows/pages.yml` on a push touching `public/**`. Its data
  comes live from the intern app (`INTERN` in `script.js`):
  `/public/repertoire.json`, `/public/video.json` + `/public/video/<file>`,
  and the four section backgrounds, which `styles.css` loads by absolute URL
  (`https://intern.jamesband.dk/public/images/...`). None of it is in git.
- **Public endpoints** (`routes/public.py`, no login): only those files.
  JSON is sent with `Access-Control-Allow-Origin: *` and short caching;
  images only for names in `BACKGROUND_SLOTS` (`PUBLIC_IMAGE_NAMES`); the
  video only under its current filename, with Range support
  (`web.ranged_file_response`, needed by Safari and for seeking).
- **Gallery storage** (`gallery.py`): `gallery/index.json` lists items;
  photos in `gallery/media/` (≤ 20 MB), videos in `gallery/videos/` (≤ 500
  MB), streamed to disk (`data_store.save_stream`). `gallery/videos/` has a
  `CACHEDIR.TAG` and is excluded from the nightly restic backup on purpose
  (originals are kept elsewhere). `.mov` is served as `video/mp4`.
- **Backgrounds**: picking one for a section (Forside, Video, Koncept,
  Kontakt) overwrites the exact file the public CSS already points at
  (`BACKGROUND_SLOTS[...]["public_path"]` under `public/images/`), so the
  public site needs no change. Renaming one means changing `styles.css` too.
- **The site video**: one clip only. `gallery/public_video.json` points at
  a gallery item; uploading a new clip replaces and deletes the old one
  (`replace_public_video`), Remove deletes it. The filename changes with
  every upload, so it can be cached for a day.
- The Gallery tab is hidden on phones and tablets. Uploads use XHR for a
  progress bar.
