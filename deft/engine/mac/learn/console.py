"""Run exactly one learning-trial episode in the logged-in GUI domain."""
import os, sys, pathlib, plistlib, subprocess as sp, re, time
root=pathlib.Path.cwd()
assert re.fullmatch(r'cu-learn\.[a-zA-Z0-9]{8}',root.name)
assert root.parent in [pathlib.Path('/private/tmp')]
assert root.stat().st_uid==os.getuid() and not (root.stat().st_mode & 0o077)
assert os.stat('/dev/console').st_uid==os.getuid()
label='works.terraform.learn-test.'+root.name.split('.')[-1]
domain='gui/'+str(os.getuid())
job=domain+'/'+label
path=root/'one-shot.plist'
out=root/'trial.log'
with path.open('xb') as f:
    plistlib.dump(dict(Label=label,ProgramArguments=['/opt/homebrew/bin/node',str(root/'learn_trial.mjs'),'--live'],
        WorkingDirectory=str(root),RunAtLoad=True,KeepAlive=False,LimitLoadToSessionType='Aqua',
        StandardOutPath=str(out),StandardErrorPath=str(out),EnvironmentVariables={
            'PATH':'/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin','PYTHONDONTWRITEBYTECODE':'1'},
        Umask=0o077),f)
if sys.argv[1]=='--check':
    sp.run(['plutil','-lint',str(path)],check=True)
    path.unlink()
    sys.exit(0)
assert sys.argv[1]=='--run'
assert not (root/'trial').exists()
launched=False
passed=False
try:
    sp.run(['launchctl','bootstrap',domain,str(path)],check=True,timeout=7)
    launched=True
    end=time.monotonic()+420
    while time.monotonic()<end:
        proc=sp.run(['launchctl','print',job],text=True,capture_output=True,timeout=4,check=True)
        if re.search(r'^\s*state = (not running|exited)$',proc.stdout,re.M) and 'last exit' in proc.stdout:
            passed='last exit code = 0' in proc.stdout
            break
        time.sleep(.3)
finally:
    if launched:
        sp.run(['launchctl','bootout',job],check=True,timeout=9)
    if out.is_file():print(out.read_text()[-3000:])
    path.unlink(missing_ok=True)
sys.exit(0 if passed and (root/'trial'/'report.json').is_file() else 1)
