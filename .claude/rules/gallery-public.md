---
paths:
  - "intern/gallery.py"
  - "intern/image_copies.py"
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
  images only for names in `BACKGROUND_SLOTS` (`PUBLIC_IMAGE_SLOTS`); the
  video only under its current filename, with Range support
  (`web.ranged_file_response`, needed by Safari and for seeking).
- **Pages get small WebP copies of photos, never the uploads**
  (`image_copies.small_copy`): 800 px for the Gallery page
  (`gallery/thumbs/<id>.webp`, `/gallery/thumb/{id}`), 2560 px for the
  backgrounds (next to the original in `public/images/`). A copy is made the
  first time it's asked for, in a thread, keeps the photo's colour profile
  (they are Display P3) and rotation, and carries the photo's modification
  time: that's how a replaced photo gets a new one. A photo no copy can be
  made of is sent as it is. `/public/images/dsbs_1.jpg` and the others answer
  with the WebP under their old names (`Vary: Accept`; the original for a
  browser that doesn't ask for WebP). Don't make the backgrounds narrower: a
  tall phone zooms in on them.
- **What the public page loads, and when**: `index.html` preloads the front
  photo and the two fonts; `script.js` only lets the video load once it's
  nearly scrolled into view (browsers fetch several MB for the first frame),
  and shows covers at 88 px (`smallCover`). Fonts are in `public/fonts/`, so
  the page asks no other site than the intern app and Apple's cover images.
- **Gallery storage** (`gallery.py`): `gallery/index.json` lists items;
  photos in `gallery/media/` (≤ 20 MB), videos in `gallery/videos/` (≤ 500
  MB), streamed to disk (`data_store.save_stream`). `gallery/videos/` has a
  `CACHEDIR.TAG` and is excluded from the nightly restic backup on purpose
  (originals are kept elsewhere). `.mov` is served as `video/mp4`.
- **Backgrounds**: picking one for a section (Forside, Video, Koncept,
  Kontakt) overwrites the exact file the public CSS already points at
  (`BACKGROUND_SLOTS[...]["public_path"]` under `public/images/`), so the
  public site needs no change. Renaming one means changing `styles.css` and
  the preload in `index.html` too. A returning visitor may see the old photo
  one last time (`stale-while-revalidate`).
- **The site video**: one clip only. `gallery/public_video.json` points at
  a gallery item; uploading a new clip replaces and deletes the old one
  (`replace_public_video`), Remove deletes it. The filename changes with
  every upload, so it can be cached for a day.
- The Gallery tab is hidden on phones and tablets. Uploads use XHR for a
  progress bar.
