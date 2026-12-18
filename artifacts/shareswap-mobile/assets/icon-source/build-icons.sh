#!/usr/bin/env bash
# Renders every icon asset from the vector sources. Never upscales a PNG:
# each size is rasterised straight from the SVG.
# Usage: build-icons.sh <teal|white-bg> <outdir>   (needs ImageMagick with RSVG)
# Symbol colours/backgrounds: see variants below.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# svg_for <bg|none> <symbol colour> <symbol width fraction of canvas>
svg_for() {
  local bg="$1" fg="$2" frac="$3" size="${4:-1024}"
  local s; s=$(python3 -c "print($frac*1024/544)")
  local rect=""; [ "$bg" != none ] && rect="<rect width=\"1024\" height=\"1024\" fill=\"$bg\"/>"
  cat <<SVG
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="$size" height="$size">
$rect
<g transform="translate(512 512) scale($s) translate(-505 -516)" fill="none" stroke="$fg" stroke-linecap="round" stroke-linejoin="round">
$(sed -n '/<g id="half">/,/<\/use>\|<use /p' "$here/symbol.svg")
</g></svg>
SVG
}
# render <bg|none> <fg> <frac> <size> <out.png> [opaque]
render() {
  local bg="$1" fg="$2" frac="$3" size="$4" out="$5"
  svg_for "$bg" "$fg" "$frac" "$size" > "$out.svg"
  if [ "$bg" = none ]; then magick -background none "$out.svg" -define png:color-type=6 "$out"
  else magick -background "$bg" "$out.svg" -alpha off -define png:color-type=2 "$out"; fi
  rm "$out.svg"
}
