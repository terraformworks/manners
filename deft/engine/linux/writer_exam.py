"""Run a disposable real Writer edit on an authenticated private X server."""
import argparse
import ctypes as C
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess as sp
import tempfile
import time
from contextlib import contextmanager, ExitStack
from unittest.mock import patch

from exam import check, line, process
from odt_proof import check as saved


@contextmanager
def isolated_display(home, width, height):
    display = f":{1000 + secrets.randbelow(3000)}"
    auth = home / 'authority'
    auth.touch(mode=0o600)
    env = dict(PATH='/usr/bin:/bin', HOME=str(home), XDG_RUNTIME_DIR=str(home),
               LANG='C.UTF-8', DISPLAY=display, XAUTHORITY=str(auth),
               SAL_USE_VCLPLUGIN='gen', SAL_DISABLE_OPENCL='1',
               SAL_DISABLESKIA='1', OMP_NUM_THREADS='1')
    sp.run(['xauth', '-q'], input=f'add {display} . {secrets.token_hex(16)}\n',
           text=True, env=env, check=True)
    args = [os.environ.get('XVFB','Xvfb'), display, '-screen', '0',
            f'{width}x{height}x24', '-nolisten','tcp','-auth', str(auth),
            '-displayfd','1','-noreset']
    with process(args, env) as server, patch.dict(os.environ, env):
        check(int(line(server)) == int(display[1:]), 'Display not ours')
        yield env, server


def wait_until(predicate, timeout=15):
    deadline = time.monotonic() + timeout
    delay = .005
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(delay)
        delay = min(delay * 1.6, .15)
    raise TimeoutError('Expected Writer state not observed')


@contextmanager
def writer(args, env):
    app = sp.Popen(args, env=env, start_new_session=True, stdin=sp.DEVNULL,
                   stdout=sp.DEVNULL)
    try:
        yield app
    finally:
        if app.poll() is None:
            os.killpg(app.pid, signal.SIGTERM)
            try:
                app.wait(4)
            except sp.TimeoutExpired:
                os.killpg(app.pid, signal.SIGKILL)
                app.wait()


def exercise(home, out, width, height, record):
    from PIL import ImageGrab
    start = time.monotonic()
    nonce = secrets.token_hex(4)
    base = 'intake-' + nonce
    text = home / (base+'.txt')
    text.write_text('batch '+nonce)
    doc = text.with_suffix('.odt')
    addition = ' verified '+str(1000 + secrets.randbelow(9000))
    expected = text.read_text()+addition
    digest = lambda file: hashlib.sha256(file.read_bytes()).hexdigest()
    with isolated_display(home,width,height) as (env,server):
        office = ['soffice','-env:UserInstallation='+(home/'profile').as_uri(),
                  '--norestore','--nofirststartwizard','--nologo']
        sp.run(office+['--headless','--convert-to','odt','--outdir',str(home),str(text)],
               env=env, check=True,timeout=25,stdout=sp.DEVNULL)
        check(saved(doc,text.read_text()),'Bad starting file')
        initial = digest(doc)
        decoy = home / 'other' / doc.name
        decoy.parent.mkdir()
        decoy.write_bytes(doc.read_bytes())
        x = C.CDLL('libX11.so.6')
        xt = C.CDLL('libXtst.so.6')
        x.XOpenDisplay.restype = C.c_void_p
        d = C.c_void_p(x.XOpenDisplay(env['DISPLAY'].encode()))
        check(d.value,'Display unavailable')
        try:
            with ExitStack() as stack:
                if record:
                    recorder = stack.enter_context(process([
                        'ffmpeg','-nostdin','-loglevel','error','-n','-f','x11grab',
                        '-framerate','15','-video_size',f'{width}x{height}','-i',env['DISPLAY'],
                        '-c:v','libvpx','-threads','1','-b:v','1M','-deadline','realtime',
                        '-pix_fmt','yuv420p','-t','8',str(out/'writer.webm')
                    ],env))
                app = stack.enter_context(writer(office+['--writer',str(doc)],env))
                def window():
                    check(app.poll() is None and server.poll() is None,'Session lost')
                    # Xvfb runs without a window manager. Enumerate only this new root.
                    root, parent = C.c_ulong(), C.c_ulong()
                    ids = C.POINTER(C.c_ulong)()
                    count = C.c_uint()
                    check(x.XQueryTree(d,x.XDefaultRootWindow(d),C.byref(root),C.byref(parent),
                                      C.byref(ids),C.byref(count)), 'Missing root')
                    eligible = []
                    try:
                        for i in range(count.value):
                            w = ids[i]
                            props = sp.run(['xprop','-id',str(w),'_NET_WM_PID','_NET_WM_NAME','WM_NAME'],
                                           env=env,timeout=2,capture_output=True).stdout
                            match = re.search(rb'_NET_WM_PID.*?= (\d+)',props)
                            if not match or os.getpgid(int(match[1])) != app.pid:
                                continue
                            if doc.name.encode() in props and b'Writer' in props:
                                eligible.append(w)
                    finally:
                        if ids:
                            x.XFree(ids)
                    if len(eligible)!=1:
                        return None
                    w = eligible[0]
                    props = sp.check_output(['xprop','-id',str(w),'_NET_WM_PID'],env=env,timeout=2)
                    match = re.search(rb'= (\d+)',props)
                    if not match or os.getpgid(int(match[1])) != app.pid:
                        return None
                    return w

                try:
                    target = wait_until(window, 7)
                except TimeoutError:
                    ImageGrab.grab(xdisplay=env['DISPLAY']).save(out/'blocked.png')
                    raise
                x.XSetInputFocus(d,target,1,0)
                x.XSync(d,0)
                def focused():
                    actual, revert = C.c_ulong(), C.c_int()
                    x.XGetInputFocus(d,C.byref(actual),C.byref(revert))
                    return actual.value==target and server.poll() is None and app.poll() is None

                def key(symbol, ctrl=False):
                    check(focused(),'Focus moved')
                    code = x.XKeysymToKeycode(d,symbol)
                    check(code>0,'Key unavailable')
                    mod = x.XKeysymToKeycode(d,0xffe3)
                    try:
                        if ctrl:
                            xt.XTestFakeKeyEvent(d,mod,1,0)
                        xt.XTestFakeKeyEvent(d,code,1,0)
                    finally:
                        xt.XTestFakeKeyEvent(d,code,0,0)
                        if ctrl:
                            xt.XTestFakeKeyEvent(d,mod,0,0)
                        x.XSync(d,0)

                def capture(name):
                    ImageGrab.grab(xdisplay=env['DISPLAY']).save(out/name)
                def rendered():
                    # On the pinned Xvfb profile Writer exposes its window title
                    # before it paints the body and accepts navigation shortcuts.
                    image = ImageGrab.grab(xdisplay=env['DISPLAY']).convert('L')
                    region = image.crop((width//10, 180, width//2, 325))
                    hist = region.histogram()
                    return image if hist[255] > 16000 and sum(hist[:90]) > 50 else None

                image=wait_until(rendered)
                check(window()==target and focused(), 'Writer document not active')
                capture('before.png')
                if record:
                    time.sleep(.8)  # Demonstration pacing only.
                t = time.monotonic()
                # Locate the right edge of the one-line seed, then hit-test
                # the blank paper just beyond it instead of assuming focus.
                left=width//10
                ink=image.crop((left,180,width//2,325)).point(lambda v:255 if v<90 else 0)
                x0,y0,x1,y1=ink.getbbox()
                check(60<=x1-x0<=200 and 6<=y1-y0<=30, 'Unexpected document layout')
                px,py=left+x1+18,180+(y0+y1)//2
                check(image.getpixel((px,py))==255, 'No blank paper after text')
                xt.XTestFakeMotionEvent(d,0,px,py,0)
                try:
                    xt.XTestFakeButtonEvent(d,1,1,0)
                finally:
                    xt.XTestFakeButtonEvent(d,1,0,0)
                    x.XSync(d,0)
                for ch in addition:
                    key(ord(ch))
                    if record:
                        time.sleep(.09)
                check(window()==target,'Surface changed')
                key(ord('s'),ctrl=True)
                try:
                    wait_until(lambda: doc.is_file() and saved(doc,expected), 6)
                finally:
                    capture('after.png')
                check(digest(decoy)==initial and digest(doc)!=initial,'Wrong file')
                check(not saved(doc,expected+'0'),'Decoy answer accepted')
                if record:
                    check(recorder.wait(timeout=12)==0,'Recording failed')
                    return dict(app='LibreOffice Writer', recording=True, verified=True,
                                siblingPreserved=True, wrongAnswerRejected=True)
                return dict(app='LibreOffice Writer', width=width,height=height, verified=True,
                            siblingPreserved=True, wrongAnswerRejected=True,
                            elapsedMs=round(1000*(time.monotonic()-start),2),
                            editToProofMs=round(1000*(time.monotonic()-t),2))
        finally:
            x.XCloseDisplay(d)


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('output',type=Path)
    parser.add_argument('--compact',action='store_true')
    parser.add_argument('--record',action='store_true')
    args=parser.parse_args()
    args.output.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory() as td:
        size = (1024,700) if args.compact else (1280,800)
        result=exercise(Path(td),args.output,*size,args.record)
    (args.output/'result.json').write_text(json.dumps(result,indent=2))
    print(json.dumps(result))
