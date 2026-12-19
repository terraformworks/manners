"""Run the shift as a KeepAlive LaunchAgent in the logged-in GUI session, inject the harness-kill fault, then stop it.
CU lead, 16 Dec 2026. Usage: python3 -B shift_console.py --run"""
import json, os, pathlib, plistlib, re, subprocess as sp, sys, time
root = pathlib.Path.cwd()
assert re.fullmatch(r'cu-shift\.[a-zA-Z0-9]{8}', root.name) and root.parent == pathlib.Path('/private/tmp')
assert root.stat().st_uid == os.getuid() and not (root.stat().st_mode & 0o077)
assert os.stat('/dev/console').st_uid == os.getuid()
label = 'works.terraform.shift-test.' + root.name.split('.')[-1]
domain = 'gui/' + str(os.getuid())
job = domain + '/' + label
plist = root / 'shift.plist'
cfg = json.loads((root / 'job.json').read_text())
if 'startedAt' not in cfg:
    now = int(time.time() * 1000)
    cfg['startedAt'], cfg['endAt'] = now, now + int(cfg['durationMin'] * 60000)
    tmp = root / 'job.json.tmp'
    tmp.write_text(json.dumps(cfg, indent=1))
    tmp.replace(root / 'job.json')
with plist.open('xb') as f:
    plistlib.dump(dict(Label=label, ProgramArguments=['/opt/homebrew/bin/node', str(root / 'shift.mjs')],
                       WorkingDirectory=str(root), RunAtLoad=True, KeepAlive={'SuccessfulExit': False}, ThrottleInterval=10,
                       LimitLoadToSessionType='Aqua', StandardOutPath=str(root / 'shift.log'), StandardErrorPath=str(root / 'shift.log'),
                       EnvironmentVariables={'PATH': ('/private/tmp/cu-pyenv/bin:' if os.path.exists('/private/tmp/cu-pyenv/bin/python3') else '') + '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', 'PYTHONDONTWRITEBYTECODE': '1'},
                       Umask=0o077), f)
assert sys.argv[1] == '--run'
done = root / 'done.json'
held = root / 'held.json'
killed = set()
caff = sp.Popen(['/usr/bin/caffeinate', '-dims', '-w', str(os.getpid())])
try:
    sp.run(['launchctl', 'bootstrap', domain, str(plist)], check=True, timeout=10)
    deadline = cfg['endAt'] / 1000 + 900
    while time.time() < deadline and not done.exists() and not held.exists():
        minute = (time.time() * 1000 - cfg['startedAt']) / 60000
        for f in cfg['faults']:
            if f['kind'] == 'kill-harness' and minute >= f['atMin'] and f['id'] not in killed:
                killed.add(f['id'])
                r = sp.run(['/usr/bin/pkill', '-9', '-f', str(root / 'shift.mjs')])
                with (root / 'faults.log').open('a') as fl:
                    fl.write(json.dumps({'id': f['id'], 'minute': round(minute, 1), 'pkill': r.returncode, 'at': time.strftime('%H:%M:%S')}) + '\n')
        time.sleep(2)
finally:
    sp.run(['launchctl', 'bootout', job], timeout=20)
    plist.unlink(missing_ok=True)
    for _ in range(40):
        if sp.run(['/usr/bin/pgrep', '-f', str(root / 'shift.mjs')], stdout=sp.DEVNULL).returncode == 1:
            break
        time.sleep(0.5)
    if sp.run(['/usr/bin/pgrep', '-x', 'Preview'], stdout=sp.DEVNULL).returncode == 0:
        sp.run(['/usr/bin/pkill', '-x', 'Preview'])
        time.sleep(3)
        sp.run(['/usr/bin/pkill', '-9', '-x', 'Preview'])
print('shift finished' if done.exists() else 'shift HELD: ' + held.read_text() if held.exists() else 'shift stopped at deadline or by error')
sys.exit(0 if done.exists() else 1)
