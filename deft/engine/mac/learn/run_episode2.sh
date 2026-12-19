#!/bin/bash
# CU lead, 16 Dec 2026. Controller side: stage one learning episode on the mini, run it in a bounded
# worker maintenance window, and fetch the evidence. Usage: run_episode.sh <case.json> <local-out-dir>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
engine="$here/../.."
case_file="$1"; out="$2"
[[ -f "$case_file" && ! -e "$out" ]]
mkdir -p "$out"
M() { ssh -o BatchMode=yes -o ConnectTimeout=15 "${CU_SEAT:?set CU_SEAT to the seat ssh host alias}" "export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin; $*"; }
D=$(M 'mktemp -d /private/tmp/cu-learn.XXXXXXXX')
[[ "$D" =~ ^/private/tmp/cu-learn\.[a-zA-Z0-9]{8}$ ]]
echo "$D" > "$out/remote-dir.txt"
tar -C "$here" -s "/^learn_trial2.mjs$/learn_trial.mjs/" -cf - learn_trial2.mjs frames.mjs sol.mjs pages.py window.sh console.py idle.py \
  | M "cd $D && tar -xf - && mkdir -m 700 mac"
tar -C "$engine" -cf - lease.mjs | M "cd $D && tar -xf -"
M "cat > $D/case.json" < "$case_file"
set +e
M "cd $D && bash window.sh --one-learning-episode" > "$out/window.log" 2>&1
code=$?
set -e
echo "window exit $code" >> "$out/window.log"
M "cd $D/trial 2>/dev/null && tar -cf - report.json frame-*.png lesson.json sheet.png call-*/prompt.txt call-*/reply.json 2>/dev/null" \
  | tar -C "$out" -xf - 2>/dev/null || true
cp "$case_file" "$out/case.json"
exit $code
