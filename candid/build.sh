#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
base="$PWD/../.context/tmp"
mkdir -p "$base"
dir=$(mktemp -d "$base/candid-build.XXXXXX")
trap 'rm -rf "$dir"' EXIT
app="$dir/Candid.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
swiftc -parse-as-library -target arm64-apple-macosx14.0 -swift-version 5 -O Mac/*.swift -o "$app/Contents/MacOS/Candid"
mkdir "$dir/Candid.iconset"
swift Icon.swift "$dir/Candid.iconset"
iconutil -c icns "$dir/Candid.iconset" -o "$app/Contents/Resources/Candid.icns"
cp Info.plist "$app/Contents/"
codesign --force --sign - "$app"
if [[ -d "$base/Candid.app" ]]; then mv "$base/Candid.app" "$dir/previous.app"; fi
mv "$app" "$base/"
echo "$base/Candid.app"
