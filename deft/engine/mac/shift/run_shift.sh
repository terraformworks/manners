#!/bin/bash
# CU lead, 16 Dec 2026. Controller: stage a long shift on an authorized experiment seat and start it detached.
# Usage: CU_SEAT=<ssh host alias> run_shift.sh <job-config.json> <docs> <seed>    prints the remote folder
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
engine="$here/../.."
M() { ssh -o BatchMode=yes -o ConnectTimeout=15 "${CU_SEAT:?set CU_SEAT to the seat ssh host alias}" "export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin; $*"; }
cfg="$1"; n="$2"; seed="$3"
D=$(M 'mktemp -d /private/tmp/cu-shift.XXXXXXXX')
[[ "$D" =~ ^/private/tmp/cu-shift\.[a-zA-Z0-9]{8}$ ]]
tar -C "$here" -cf - shift.mjs relay.mjs relay_pump.mjs invoices.py shift_window.sh shift_console.py idle.py | M "cd $D && tar -xf -"
tar -C "$here/../learn" -cf - sol.mjs frames.mjs pages.py | M "cd $D && tar -xf -"
tar -C "$engine" -cf - lease.mjs | M "cd $D && tar -xf -"
M "cat > $D/job.json" < "$cfg"
M "PY=\$( python3 -c 'import pypdf,PIL' 2>/dev/null && echo python3 || echo /private/tmp/cu-pyenv/bin/python3 ); cd $D && mkdir -m 700 job && \$PY -B invoices.py batch $n $seed job/gen >/dev/null && mv job/gen/inbox job/inbox && mv job/gen/key.json job/key.json && rmdir job/gen && ls job/inbox | wc -l" >&2
M "cd $D && nohup bash shift_window.sh --shift > window.log 2>&1 < /dev/null & echo started" >&2
echo "$D"
