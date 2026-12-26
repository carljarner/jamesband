#!/usr/bin/env bash
# Copies the lead sheet editor from the Lead Sheets repo
# (github.com/carljarner/leadsheets) into the intern app, unchanged. It draws
# the lead sheets on their own page, in live mode and in the gig PDFs. Never
# edit the copies by hand: change the editor in the Lead Sheets repo and run
# this again.
#
#   scripts/sync-leadsheets.sh                 # from ../Lead Sheets
#   LEADSHEETS_DIR=~/src/leadsheets scripts/sync-leadsheets.sh
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
src="${LEADSHEETS_DIR:-$repo_root/../Lead Sheets}"
static="$repo_root/intern/static/vendor/leadsheets"
templates="$repo_root/intern/templates/vendor/leadsheets"

for f in static/leadsheet-editor.js static/style.css templates/_leadsheet_editor_body.html; do
  [ -f "$src/$f" ] || { echo "Missing $src/$f (set LEADSHEETS_DIR)" >&2; exit 1; }
done

# Only the styles of what's on a sheet: the rest of that stylesheet is
# leadsheets.dk's own look, and would clash with this app's.
sheet_css="$(sed -n '/>>> drawing/,/<<< drawing/p' "$src/static/style.css")"
case "$sheet_css" in
  *"<<< drawing"*) ;;
  *) echo "No '>>> drawing' ... '<<< drawing' part in $src/static/style.css" >&2; exit 1 ;;
esac

mkdir -p "$static" "$templates"
cp "$src/static/leadsheet-editor.js" "$static/leadsheet-editor.js"
printf '%s\n' "$sheet_css" > "$static/sheet.css"
cp "$src/templates/_leadsheet_editor_body.html" "$templates/editor-body.html"

commit="$(git -C "$src" rev-parse --short HEAD 2>/dev/null || echo unknown)"
if [ -n "$(git -C "$src" status --porcelain -- static templates 2>/dev/null)" ]; then
  commit="$commit (with uncommitted changes)"
fi
{
  echo "Copied from the Lead Sheets repo by scripts/sync-leadsheets.sh. Do not edit."
  echo "Source commit: $commit"
} > "$static/VERSION"

# The music fonts aren't copied: this app has them as WOFF2 too, and the
# fonts are cached for good, so a changed one needs a new file name.
for f in MuseJazz.otf MuseJazzText.otf; do
  cmp -s "$src/static/fonts/$f" "$repo_root/intern/static/fonts/$f" ||
    echo "Note: $f differs from intern/static/fonts/$f. The sheets are drawn with our copy." >&2
done
echo "Synced the lead sheet editor ($commit) into intern/static/vendor/leadsheets/ and intern/templates/vendor/leadsheets/"
