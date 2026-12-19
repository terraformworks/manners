#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"/..
root=$(mktemp -d ../.context/tmp/candid-mac.XXXXXX)
trap 'rm -rf "$root"' EXIT
app=../.context/tmp/Candid.app
ffmpeg -v error -f lavfi -i "testsrc2=s=256x144:d=2:r=24" "$root/a.mov"
ffmpeg -v error -f lavfi -i "color=red:s=144x256:d=2:r=30" "$root/b.mp4"
bin="$app/Contents/MacOS/Candid"
"$bin" assemble "$root" "$root/First cut.json" --seconds 3 --reel
"$bin" export "$root/First cut.json" "$root" --timeline
test -s "$root/First cut v001/Timeline.fcpxml"
grep -q 'duration="90/30s"' "$root/First cut v001/Timeline.fcpxml"
if "$bin" assemble "$root" "$root/First cut.json"; then exit 1; fi
echo "PASS  Finder bundle and agent assembly without overwrite"
codesign --verify --strict "$app"
test -x ./Candid.command
test -s "$app/Contents/Resources/Candid.icns"
echo "PASS  Local signature, icon and launcher"
