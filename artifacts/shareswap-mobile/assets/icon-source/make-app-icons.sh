#!/usr/bin/env bash
# Regenerates the shipped app icon files from symbol.svg (all rasterised from the vector).
# Icon/splash/adaptive-icon background: #0CB992, a teal between the old icon colour (#0AA383) and the in-app brand mint (#0DCEA1).
# The brand colour inside the app stays #0DCEA1 (constants/colors.ts). Run from anywhere.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/build-icons.sh"
out="$here/../images"
TEAL="#0CB992"
# iOS / store icon: 1024, opaque (no alpha), square corners, symbol 67% wide
render "$TEAL" "#FFFFFF" 0.67 1024 "$out/icon.png"
# Android adaptive foreground: transparent 1024 canvas. The safe zone is a circle 66% of the
# canvas wide; the symbol's rounded corners reach 1.22x its half-width, so 54% wide fits the circle.
render none "#FFFFFF" 0.54 1024 "$out/android-icon-foreground.png"
# Splash: transparent, symbol 50% of the square image; centred on the teal background by Expo (resizeMode contain)
render none "#FFFFFF" 0.50 1024 "$out/splash-icon.png"
# Android notification icon: white silhouette on transparent, 96px
render none "#FFFFFF" 0.88 96 "$out/notification-icon.png"
