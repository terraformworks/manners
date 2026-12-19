#!/bin/bash
# Private mini only. Receive one pinned synthetic packet. stdout is the reply channel.
set -euo pipefail
umask 077
[[ "$PWD" == /Volumes/Store/* && -d temp && -f exam.mjs ]] || exit 1
[[ ${1:-} =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$ ]] || exit 1
out=$1
shift
for flag in "$@"; do
  case "$flag" in
    --record|--correct) ;;
    *) exit 1 ;;
  esac
done
export PATH="/opt/homebrew/bin:$PATH" TMPDIR="$PWD/temp"
IFS= read -r -n 75 header
[[ "$header" =~ ^CU_SCREEN[[:space:]]([0-9a-f]{64})$ ]] || exit 1
pin=${BASH_REMATCH[1]}
worker="$HOME/Library/Application Support/Terraform Works/Computer Use/current/src/cli.ts"
node "$worker" health-local --json </dev/null | python3 -c '
import json,sys
health=json.load(sys.stdin)
sys.exit(0 if health.get("ready") and not health.get("hold") and not health.get("active") else 1)
'
mkdir .browser-lease
trap 'rmdir .browser-lease' EXIT
node exam.mjs "$out" --roll=- --pin="$pin" "$@"
