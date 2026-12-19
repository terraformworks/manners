#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"/..
root=$(mktemp -d ../.context/tmp/candid-ui.XXXXXX)
trap 'rm -rf "$root"' EXIT
swiftc -swift-version 5 -target arm64-apple-macosx14.0 Mac/Studio*.swift Mac/Desktop*.swift Tests/DesktopTests.swift -o "$root/check"
if [[ $# == 0 ]]; then
    ffmpeg -v error -f lavfi -i "testsrc2=s=256x144:d=2:r=30" "$root/a.mov"
    cp "$root/a.mov" "$root/b.mov"
    ../.context/tmp/Candid.app/Contents/MacOS/Candid assemble "$root" "$root/Cut.json" --reel
else
    cp "$1" "$root/Cut.json"
fi
"$root/check" "$root/Cut.json" "${2:-}"
