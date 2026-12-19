#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
app=../.context/tmp/Candid.app
if [[ ! -x "$app/Contents/MacOS/Candid" ]] ||
   [[ -n "$(find Mac Info.plist build.sh Icon.swift -newer "$app/Contents/MacOS/Candid" -print -quit)" ]]; then
    ./build.sh
fi
open "$app"
