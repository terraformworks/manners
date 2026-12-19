#!/bin/bash
# CU lead, 16 Dec 2026. Authorized experiment seats only (mini, Air). One bounded maintenance window for a long shift.
set -euo pipefail
umask 077
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
main=works.terraform.computer-use
watchdog=$main.watchdog
domain=gui/$(id -u)
plistdir=$HOME/Library/LaunchAgents
cu="$HOME/Library/Application Support/Terraform Works/Computer Use/current/src/cli.ts"
service_ok() {
    launchctl print "$domain/$1" >/dev/null 2>&1
}
check_health() {
    timeout 5 node "$cu" health-local --json </dev/null | python3 -B -c '
import json,sys
h=json.load(sys.stdin)
print(dict(machine=h["machine"], ready=h["ready"],active=bool(h["active"]), held=bool(h["hold"])))
sys.exit(0 if h["ready"] and h["machine"] in ("mini","air") else 1)'
}
ensure_registered() {
    if ! service_ok "$1"; then
        launchctl bootstrap "$domain" "$plistdir/$1.plist" || service_ok "$1"
    fi
}
restore() {
    local err=$?
    trap - EXIT HUP INT TERM
    set +e
    ensure_registered "$main" || err=75
    ensure_registered "$watchdog" || err=75
    # Check as soon as the local worker API comes back. Do not restart an active job.
    for attempt in {1..12}; do
        if service_ok "$main" && service_ok "$watchdog" && check_health 2>/dev/null; then
            echo RESTORED
            exit "$err"
        fi
        sleep 0.5
    done
    echo 'RESTORE HEALTH UNCONFIRMED' >&2
    exit 75
}
service_ok "$main"
service_ok "$watchdog"
check_health
for n in "$main" "$watchdog"; do
    plutil -lint "$plistdir/$n.plist"
done
if [[ ${1:-} = --check ]]; then exit 0; fi
[[ ${1:-} = --shift && $PWD =~ ^/private/tmp/cu-shift\.[a-zA-Z0-9]{8}$ ]]
[[ -f idle.py && -f shift.mjs && -f job.json && ! -e done.json ]]
python3 -B idle.py
node --check shift.mjs
trap restore EXIT
trap 'exit 130' HUP INT TERM
launchctl bootout "$domain/$watchdog"
python3 -B idle.py
launchctl bootout "$domain/$main"
python3 -B shift_console.py --run
