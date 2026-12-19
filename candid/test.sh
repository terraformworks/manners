#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p ../.context/tmp
out=$(mktemp -d ../.context/tmp/candid-test.XXXXXX)
trap 'rm -rf "$out"' EXIT
swiftc -target arm64-apple-macosx14.0 -swift-version 5 Mac/Studio*.swift Tests/StudioTests.swift -o "$out/tests"
"$out/tests"
node --test interactions.test.mjs
