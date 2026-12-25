"""What can't be seen from a browser: files changed on the disk behind the
app's back, saving while covers are being looked up, and the small copies of
photos. Runs the app inside this script (so the cover lookup can be made
slow, and never asks iTunes) on the copy of the data run.sh gives it in
DATA_DIR."""

import io
import json
import mimetypes
import os
import socket
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

# The Docker image has no list of file types, unlike a Mac: don't use it here
# either, so a type Python doesn't know by itself shows up as wrong.
mimetypes.knownfiles.clear()

os.environ.update(INTERN_PASSWORD="dev", INTERN_GUEST_PASSWORD="sub", SESSION_SECRET="test")
sys.path.insert(0, os.getcwd())  # run.sh runs this from intern/

import requests
import uvicorn
from PIL import Image, ImageCms

import app
import gallery
import repertoire

DATA = Path(os.environ["DATA_DIR"])
results = {"PASS": 0, "FAIL": 0}


def check(label, ok, got=None):
    word = "PASS" if ok else "FAIL"
    results[word] += 1
    print(f"{word} {label}" + ("" if ok or got is None else f"  (got {got!r})"))


# ── The app, on a free port, with a slow cover lookup of our own.
lookups = []


def slow_cover(title, artist):
    lookups.append(title)
    time.sleep(1)
    return f"https://covers.example/{title}.jpg"


repertoire._fetch_cover = slow_cover
listener = socket.create_server(("127.0.0.1", 0))
BASE = f"http://127.0.0.1:{listener.getsockname()[1]}"
server = uvicorn.Server(uvicorn.Config(app.app, log_level="warning"))
threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True).start()
while not server.started:
    time.sleep(0.05)


def login(password):
    session = requests.Session()
    session.post(f"{BASE}/login", data={"password": password})
    return session


band, guest = login("dev"), login("sub")


def songs():
    return json.loads((DATA / "repertoire/songs.json").read_text(encoding="utf-8"))


def song(title):
    return next((s for s in songs() if s["title"] == title), None)


# ── A file changed by something else (a restore, an rsync) is read again.
band.get(f"{BASE}/repertoire")
path = DATA / "repertoire/songs.json"
edited = songs()
edited.append({**edited[0], "id": "disk0001", "title": "Changed on disk"})
path.write_text(json.dumps(edited), encoding="utf-8")
check("a song added to the file on the disk shows up", "Changed on disk" in band.get(f"{BASE}/repertoire").text)
sheet = {"id": "disk-sheet", "title": "Changed on disk", "artist": "", "key": "D", "elements": []}
(DATA / "leadsheets/disk-sheet.json").write_text(json.dumps(sheet), encoding="utf-8")
check("a lead sheet added on the disk shows up", "/leadsheets/disk-sheet" in band.get(f"{BASE}/leadsheets").text)
linked = json.loads((DATA / "leadsheets/disk-sheet.json").read_text(encoding="utf-8")).get("repertoire_id")
check("and is connected to the song with its title", linked == "disk0001", linked)
check("which gets the sheet's key", song("Changed on disk")["key"] == "D", song("Changed on disk")["key"])
(DATA / "leadsheets/disk-sheet.json").unlink()
check("a lead sheet deleted on the disk is gone",
      band.get(f"{BASE}/leadsheets/disk-sheet").status_code == 404)

# ── Covers: looked up without holding anyone up, and no save gets lost.
new = {"artist": "Test", "year": "", "key": "", "signe": "", "jonas": "", "duet": "", "indstilling": ""}
before = len(songs())
with ThreadPoolExecutor() as pool:
    started = time.monotonic()
    saves = [pool.submit(band.post, f"{BASE}/repertoire", json={**new, "title": f"Slow {n}"}) for n in range(3)]
    time.sleep(0.3)
    asked = time.monotonic()
    band.get(f"{BASE}/gigs")
    waited = time.monotonic() - asked
    statuses = [s.result().status_code for s in saves]
check("songs save while their covers are looked up", statuses == [200] * 3, statuses)
check("pages answer meanwhile", waited < 0.5, round(waited, 2))
check("no song is lost when several save at once", len(songs()) == before + 3, len(songs()) - before)
check("each has its own cover", all(song(f"Slow {n}")["cover"] == f"https://covers.example/Slow {n}.jpg" for n in range(3)))

target = song("Slow 0")["id"]
lookups.clear()
band.post(f"{BASE}/repertoire/{target}", json={"title": "Slow 0", "year": "1999"})
check("changing another field doesn't look the cover up", lookups == [], lookups)
band.post(f"{BASE}/repertoire/{target}", json={"title": "Renamed", "cover": "https://mine.example/x.jpg"})
check("a cover sent along is kept, without a lookup",
      lookups == [] and song("Renamed")["cover"] == "https://mine.example/x.jpg", [lookups, song("Renamed")])
band.post(f"{BASE}/repertoire/{target}", json={"title": "Renamed again"})
check("a title or artist sent without a cover answers with the new one",
      band.post(f"{BASE}/repertoire/{target}", json={"artist": "Someone"}).json() == {"cover": "https://covers.example/Renamed again.jpg"})
check("a new title gets a new cover", song("Renamed again")["cover"] == "https://covers.example/Renamed again.jpg")
missing = band.post(f"{BASE}/repertoire/nothere", json={"title": "x"}).status_code
check("changing a song that isn't there is a 404", missing == 404, missing)

band.post(f"{BASE}/gigs", data={"date": "2030-01-01", "venue": "Server test"})
gig = next(g["id"] for g in json.loads((DATA / "setlists/setlists.json").read_text(encoding="utf-8"))
           if g.get("venue") == "Server test")
rows = [{"type": "song", "title": f"From setlist {n}", "artist": "Test", "singer": "signe"} for n in range(4)]
band.post(f"{BASE}/gigs/{gig}/setlist", data={"songs": json.dumps(rows)})
started = time.monotonic()
status = band.post(f"{BASE}/gigs/{gig}/setlist/add-to-repertoire").status_code
took = time.monotonic() - started
check("a setlist joins the repertoire, its covers looked up together", status == 200 and took < 3, [status, round(took, 1)])
check("with every song's cover",
      all((song(f"From setlist {n}") or {}).get("cover") == f"https://covers.example/From setlist {n}.jpg" for n in range(4)))

# ── After a change the browser drops the pages it fetched ahead.
check("a change tells the browser to drop pages it fetched ahead",
      band.post(f"{BASE}/repertoire/{target}", json={"year": "2000"}).headers.get("clear-site-data") == '"prefetchCache"')
check("looking at a page doesn't", "clear-site-data" not in band.get(f"{BASE}/gigs").headers)

# ── Small copies of photos.
profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()


def photo(size, fmt="JPEG", mode="RGB", **options):
    out = io.BytesIO()
    # Noise, so the file is as big as a photo's.
    Image.effect_noise(size, 80).convert(mode).save(out, fmt, **options)
    return out.getvalue()


def upload(data, content_type="image/jpeg"):
    return band.post(f"{BASE}/gallery", files={"photo": ("p", data, content_type)}).json()["item"]["id"]


def opened(response):
    return Image.open(io.BytesIO(response.content))


turned = Image.Exif()
turned[0x0112] = 6  # taken with the phone on its side
original = photo((3000, 2000), quality=95, icc_profile=profile, exif=turned.tobytes())
wide = photo((3600, 1200), quality=95)
item = upload(original)
thumb = guest.get(f"{BASE}/gallery/thumb/{item}")
small = opened(thumb)
check("a photo's small copy is a WebP, 800 wide, the right way up",
      (thumb.headers["content-type"], small.format, small.size) == ("image/webp", "WEBP", (800, 1200)),
      (thumb.headers["content-type"], small.format, small.size))
check("with the photo's colour profile", small.info.get("icc_profile") == profile)
check("the photo itself is untouched", band.get(f"{BASE}/gallery/media/{item}").content == original)

webp = {"Accept": "image/avif,image/webp,*/*"}
band.post(f"{BASE}/gallery/background/home", data={"item_id": item})
address = f"{BASE}/public/images/dsbs_1.jpg"
shown = requests.get(address, headers=webp)
check("a background is sent as WebP, never wider than the photo",
      (shown.headers["content-type"], opened(shown).size) == ("image/webp", (2000, 3000)),
      (shown.headers["content-type"], opened(shown).size))
check("a browser that doesn't ask for WebP gets the photo itself",
      requests.get(address, headers={"Accept": "image/png,*/*"}).content == original)
again = requests.get(address, headers={**webp, "If-None-Match": shown.headers["etag"]})
check("asking again for the same background sends nothing", (again.status_code, again.content) == (304, b""), again.status_code)
band.post(f"{BASE}/gallery/background/home", data={"item_id": upload(wide)})
changed = requests.get(address, headers={**webp, "If-None-Match": shown.headers["etag"]})
check("a new background replaces its copy, at most 2560 wide",
      changed.status_code == 200 and opened(changed).size == (2560, 853), changed.status_code)
print_photo = photo((1200, 800), mode="CMYK")
item_cmyk = upload(print_photo)
check("a photo no copy can be made of is shown as it is",
      band.get(f"{BASE}/gallery/thumb/{item_cmyk}").content == print_photo)
copy = DATA / gallery.THUMB_DIR / f"{item}.webp"
had = copy.exists()
band.post(f"{BASE}/gallery/{item}/delete")
check("deleting a photo deletes its small copy", had and not copy.exists())
check("and it's gone", band.get(f"{BASE}/gallery/thumb/{item}").status_code == 404)
check("the photos still need a login",
      "/login" in requests.get(f"{BASE}/gallery/thumb/{item_cmyk}").url)

# ── Files a page loads are kept for good, under an address that changes with them.
page = band.get(f"{BASE}/gigs").text
for name, kind in (("/static/css/style.css?v=", "text/css"), ("/static/fonts/Inter-latin-v21.woff2", "font/woff2"),
                   ("/static/logo-small.webp?v=", "image/webp")):
    start = page.index(name)
    answer = band.get(BASE + page[start:page.index('"', start)])
    check(f"{name.split('?')[0]} is kept by the browser", "immutable" in answer.headers.get("cache-control", ""))
    check(f"and sent as {kind}", answer.headers["content-type"].startswith(kind), answer.headers["content-type"])

print(f"server: {results['PASS']} passed, {results['FAIL']} failed")
server.should_exit = True
sys.exit(1 if results["FAIL"] else 0)
