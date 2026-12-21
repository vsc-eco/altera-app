#!/usr/bin/env bash
# Render every social card in cards.json to static/og/<file>.png.
#
# Chromium comes from docker because this host has no local one; any headless
# Chromium works, the flags are the plain --screenshot ones. 1200x630 is the
# size Open Graph and Twitter both want, rendered at 1x because the crawlers
# downscale anything bigger anyway and the file has to stay under a megabyte.
set -euo pipefail
cd "$(dirname "$0")"
root=$(cd ../.. && pwd)
out="$root/static/og"
mkdir -p "$out"
img=${OG_CHROME_IMAGE:-zenika/alpine-chrome:latest}

python3 - "$root" <<'PY' > /tmp/og-args.txt
import json, sys, urllib.parse, io
cards = json.load(io.open('cards.json', encoding='utf-8'))
for c in cards:
    q = urllib.parse.urlencode({k: v for k, v in c.items() if k != 'file'})
    print(c['file'], q, sep='\t')
PY

while IFS=$'\t' read -r file query; do
  docker run --rm --user root -v "$root":/r -w /r --entrypoint chromium-browser "$img" \
    --headless --no-sandbox --disable-gpu --hide-scrollbars \
    --window-size=1200,630 \
    --screenshot="/r/static/og/$file.png" \
    "file:///r/tools/og-cards/card.html?$query" >/dev/null 2>&1
  # A 1200x630 card is almost entirely smooth gradient, which is the one thing
  # PNG stores badly: 185 KB each, 2.9 MB for the set. Quantised to a palette
  # it is a fifth of that and indistinguishable at the size a timeline shows
  # it. Skipped, with a warning, when pngquant is not installed.
  if command -v pngquant >/dev/null; then
    pngquant --force --skip-if-larger --quality 70-95 --speed 1 \
      --output "$out/$file.png" -- "$out/$file.png" || true
  fi
  echo "rendered static/og/$file.png ($(du -h "$out/$file.png" | cut -f1))"
done < /tmp/og-args.txt

command -v pngquant >/dev/null || echo "note: pngquant not found, cards left unoptimised" >&2
