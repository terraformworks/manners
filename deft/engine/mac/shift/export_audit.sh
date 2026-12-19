#!/bin/bash
# CU lead, 16 Dec 2026. Export the shift ledger from the work log and audit it on the seat, then fetch summaries.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; D="$1"; out="$2"; mkdir -p "$out"
M() { ssh -o BatchMode=yes -o ConnectTimeout=15 "${CU_SEAT:?set CU_SEAT}" "export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin; $*"; }
M "cd $D && python3 - <<'PY'
import sqlite3,json
db=sqlite3.connect('job/worklog.sqlite')
with open('job/ledger.jsonl','w') as f:
    for file,rec,meta in db.execute('SELECT file,record,meta FROM ledger ORDER BY at'):
        f.write(json.dumps({'file':file,'record':json.loads(rec),**json.loads(meta)})+'\n')
ev=[dict(at=a,run=r,kind=k,data=json.loads(d or '{}')) for a,r,k,d in db.execute('SELECT at,run,kind,data FROM events ORDER BY id')]
docs=[dict(file=f,state=s,attempts=n,note=o) for f,s,n,o in db.execute('SELECT file,state,attempts,note FROM docs ORDER BY seq') if s!='pending' or n]
json.dump({'events':ev,'docs':docs},open('job/worklog-export.json','w'),indent=1)
PY
\$( [ -x /private/tmp/cu-pyenv/bin/python3 ] && echo /private/tmp/cu-pyenv/bin/python3 || echo python3 ) -B invoices.py audit job > job/audit.json"
M "cd $D && touch faults.log && tar -cf - job/ledger.jsonl job/audit.json job/worklog-export.json shift.log window.log faults.log job.json 2>/dev/null" | tar -C "$out" -xf -
