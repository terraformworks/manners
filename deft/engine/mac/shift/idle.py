import json,os,pathlib,sys,sqlite3,subprocess
base=pathlib.Path.home()/'Library/Application Support/Terraform Works/Computer Use'
assert os.getuid() == os.stat('/dev/console').st_uid
assert subprocess.run(['pgrep','-x','Preview'], stdout=subprocess.DEVNULL).returncode==1
for suffix in ('','.watchdog'):
    assert (pathlib.Path.home()/f'Library/LaunchAgents/works.terraform.computer-use{suffix}.plist').is_file()
helper=pathlib.Path.home()/'Applications/Terraform Computer Use.app'
subprocess.run(['codesign','--verify','--strict',helper],check=True)
db=sqlite3.connect((base/'journal.sqlite').as_uri()+'?mode=ro',uri=True)
assert db.execute("SELECT COUNT(*) FROM jobs WHERE state IN ('queued','running','approval','uncertain')").fetchone()==(0,)
assert db.execute("SELECT hold FROM machine WHERE id=1").fetchone()==('',)
db.close()
h=json.loads(subprocess.check_output(['node',base/'current/src/cli.ts','health-local','--json'],stdin=subprocess.DEVNULL,timeout=6))
assert h['ready'] and h['machine'] in ('mini','air') and not h['hold'] and not h['active']
n=h['native']
assert not n['secureInput'] and n['console']=='unlocked' and n['input'] and n['accessibility'] and n['gui'] and n['screen'] and not n['desktopBlocker']
print("Seat idle, healthy and ready")
