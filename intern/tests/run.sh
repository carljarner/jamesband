#!/bin/bash
# Browser tests for the intern app. Starts the app on a temporary copy of
# intern/data (so nothing you have is changed) and a headless Chrome, runs
# the tests, and stops both. Run from anywhere:
#
#   intern/tests/run.sh                 modals, pages and saves
#   intern/tests/run.sh modals saves    just those
#   intern/tests/run.sh styles main     compare every element's computed style
#                                       with a git revision (here main), for
#                                       changes that shouldn't look different
#
# Needs Node 22+, Google Chrome (CHROME=/path/to/chrome for another one),
# the app's .venv, and intern/data (copied down as SETUP.md describes).
set -u
cd "$(dirname "$0")/.."
INTERN=$(pwd)
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
UVICORN=${UVICORN:-"$INTERN/.venv/bin/uvicorn"}
TMP=$(mktemp -d)
PIDS=()
cleanup() {
  for pid in "${PIDS[@]}"; do { kill "$pid" && wait "$pid"; } 2>/dev/null; done
  rm -rf "$TMP"
}
trap cleanup EXIT

[ -d data ] || { echo "No intern/data: copy the live data down first (see SETUP.md)."; exit 1; }

# serve DIR PORT: the app in DIR on PORT, on its own copy of the data.
serve() {
  local data="$TMP/data-$2"
  if curl -s -o /dev/null "http://localhost:$2/"; then
    echo "Something is already running on port $2; stop it first."; exit 1
  fi
  cp -R "$INTERN/data" "$data"
  # exec, so the PID is the app's own and cleanup stops it.
  (cd "$1" && DATA_DIR="$data" INTERN_PASSWORD=dev INTERN_GUEST_PASSWORD=sub SESSION_SECRET=test \
    exec "$UVICORN" app:app --port "$2" > "$TMP/app-$2.log" 2>&1) &
  PIDS+=($!)
}
# up URL: wait until URL answers.
up() {
  for _ in $(seq 1 30); do curl -s -o /dev/null "$1" && return 0; sleep 0.5; done
  echo "Didn't start: $1"; tail -5 "$TMP"/app-*.log; exit 1
}

serve "$INTERN" 10077
if curl -s -o /dev/null http://localhost:9333/json/version; then
  echo "Something is already running on port 9333; stop it first."; exit 1
fi
"$CHROME" --headless=new --remote-debugging-port=9333 --user-data-dir="$TMP/chrome" \
  --window-size=1400,900 --no-first-run about:blank > "$TMP/chrome.log" 2>&1 &
PIDS+=($!)
up http://localhost:10077/login
up http://localhost:9333/json/version

# What the tests work with, picked from the data: the gig with the most
# songs, a lead sheet, lyrics, and a song whose lead sheet has a key.
eval "$("$INTERN/.venv/bin/python" - "$TMP/data-10077" <<'EOF'
import glob, json, os, shlex, sys
sys.path.insert(0, ".")
import keys
data = sys.argv[1]
def load(path, default):
    try:
        return json.load(open(os.path.join(data, path)))
    except (OSError, ValueError):
        return default
gigs = load("setlists/setlists.json", [])
sheets = [json.load(open(f)) for f in sorted(glob.glob(os.path.join(data, "leadsheets", "*.json")))]
lyrics = sorted(glob.glob(os.path.join(data, "lyrics", "*.json")))
keyed = next(((s["repertoire_id"], keys.key_name(*keys.read_key(s["key"])))
              for s in sheets if s.get("repertoire_id") and keys.read_key(s.get("key"))), ("", ""))
values = {
    "GIG": max(gigs, key=lambda g: len(g.get("songs", [])))["id"] if gigs else "",
    "SHEET": sheets[0]["id"] if sheets else "",
    "LYRICS": os.path.basename(lyrics[0])[:-5] if lyrics else "",
    "KEYED_SONG": keyed[0],
    "SHEET_KEY": keyed[1],
}
for name, value in values.items():
    print(f"export {name}={shlex.quote(value)}")
EOF
)"

failed=0
if [ "${1:-}" = styles ]; then
  rev=${2:?"which revision to compare with, e.g. tests/run.sh styles main"}
  mkdir -p "$TMP/old"
  git -C "$INTERN/.." archive "$rev" intern | tar -x -C "$TMP/old" || exit 1
  serve "$TMP/old/intern" 10079
  up http://localhost:10079/login
  node tests/styles.mjs || failed=1
else
  for test in "${@:-modals pages saves}"; do
    for name in $test; do
      echo "── $name"
      node "tests/$name.mjs" || failed=1
    done
  done
fi
if grep -q Traceback "$TMP"/app-*.log; then
  echo "The app logged an error:"; grep -A15 Traceback "$TMP"/app-*.log | head -40; failed=1
fi
exit $failed
