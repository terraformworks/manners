"""Run a native GTK trim and grade pixels on a new isolated Xvfb only."""
import argparse
from multiprocessing import Manager
from concurrent.futures import ProcessPoolExecutor
import ctypes as c
import json
import os
from pathlib import Path
import secrets
import selectors
import subprocess as sp
import sys
import tempfile
import time
from contextlib import contextmanager, ExitStack
from unittest.mock import patch


@contextmanager
def process(argv, env, stdout=sp.PIPE):
    p = sp.Popen(argv, stdout=stdout, env=env, stdin=sp.DEVNULL)
    try:
        yield p
    finally:
        if p.poll() is None:
            p.terminate()
        try:
            p.wait(3)
        except sp.TimeoutExpired:
            p.kill()
            p.wait()


def line(proc, timeout=8):
    with selectors.DefaultSelector() as selector:
        selector.register(proc.stdout, selectors.EVENT_READ)
        if not selector.select(timeout):
            raise TimeoutError("Fixture readiness timeout")
        result = proc.stdout.readline()
        if not result:
            raise RuntimeError("Fixture stopped")
        return result


def check(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def run(directory, out, barrier, delta, samples, record):
    from PIL import ImageGrab
    # Never connect to an inherited DISPLAY. Only the fresh server knows this cookie.
    env = dict(PATH="/usr/bin:/bin", HOME=directory, XDG_RUNTIME_DIR=directory,
               LANG="C.UTF-8", GDK_BACKEND="x11", GSK_RENDERER="cairo", GTK_A11Y="none",
               XAUTHORITY=directory+"/auth")
    Path(env["XAUTHORITY"]).touch(mode=0o600)
    display = ":" + str(1000 + secrets.randbelow(3000))
    sp.run(["xauth","-q"],input=f'add {display} . {secrets.token_hex(16)}\n',text=True,env=env,check=True)
    args=[os.environ.get("XVFB","Xvfb"), display, "-screen","0","960x540x24",
          "-nolisten","tcp","-auth",env["XAUTHORITY"],"-displayfd","1","-noreset"]
    with process(args,env) as server, patch.dict(os.environ,DISPLAY=display,XAUTHORITY=env["XAUTHORITY"]):
        number = int(line(server))
        check(display==":"+str(number),"Unexpected display")
        env["DISPLAY"]=display
        env["CU_FIXTURE"]=display
        lib=c.CDLL("libX11.so.6")
        tst=c.CDLL("libXtst.so.6")
        lib.XOpenDisplay.restype=c.c_void_p
        d=c.c_void_p(lib.XOpenDisplay(display.encode()))
        check(d.value,"Private display unavailable")
        try:
            with process([sys.executable,str(Path(__file__).with_name("fixture.py"))],env) as app, ExitStack() as stack:
                def visible(state):
                    check(app.poll() is None and server.poll() is None,"Session lost")
                    img=ImageGrab.grab(xdisplay=display).convert("RGB")
                    check(img.size==(960,540),"Geometry changed")
                    x=120+2*state
                    r,g,b=img.getpixel((x,280))
                    return img if r>245 and g>180 and b<130 else None

                def frame(value):
                    deadline=time.monotonic()+5
                    while time.monotonic()<deadline:
                        img=visible(value)
                        if img is not None:
                            return img
                        # Wait for a relevant X frame with bounded adaptive backoff.
                        time.sleep(min(.016, max(.001, (5-deadline+time.monotonic())/3)))
                    raise TimeoutError("Expected cut did not appear")

                first=json.loads(line(app))
                check(first==dict(split=180,revision=0,total=360),"Wrong initial state")
                before=frame(180)
                before.save(out/"before.png")
                if record:
                    # Capture only our private display. Deliberately slow the demonstration.
                    recorder=stack.enter_context(process([
                        "ffmpeg","-nostdin","-loglevel","error","-n","-f","x11grab",
                        "-video_size","960x540","-framerate","15","-i",display,
                        "-c:v","libvpx","-threads","1","-b:v","1M","-deadline","realtime",
                        "-pix_fmt","yuv420p","-t","5",str(out/"gesture.webm")
                    ],env))
                    time.sleep(1.5)

                def grade(img, expected):
                    x = 120 + expected*2
                    check(img.crop((0,369,960,423)).tobytes()==before.crop((0,369,960,423)).tobytes(),
                          "Protected track changed")
                    check(img.getpixel((x-7,280))[0]<100 and img.getpixel((x+7,280))[0]>125,
                          "Clip colors do not meet at the new cut")
                    check(img.crop((50,125,400,180)).tobytes()!=before.crop((50,125,400,180)).tobytes(),
                          "Frame counter did not change")

                def drag(source, target, revision):
                    start=time.monotonic_ns()
                    check(visible(source) is not None,"Stale target")
                    x0=120+2*source
                    tst.XTestFakeMotionEvent(d,0,x0,280,0)
                    lib.XSync(d,0)
                    try:
                        tst.XTestFakeButtonEvent(d,1,1,0)
                        lib.XSync(d,0)
                        check(json.loads(line(app))==dict(held=True,split=source),"No gesture")
                        held=time.monotonic_ns()
                        if barrier is not None:
                            barrier.wait(timeout=5)
                        steps=12 if record else 3
                        for n in range(1,steps+1):
                            tst.XTestFakeMotionEvent(d,0,x0+2*(target-source)*n//steps,280,0)
                            if record:
                                lib.XSync(d,0)
                                time.sleep(.08)
                        up=time.monotonic_ns()
                    finally:
                        tst.XTestFakeButtonEvent(d,1,0,0)
                        lib.XSync(d,0)
                    after=json.loads(line(app))
                    check(after==dict(split=target,revision=revision,total=360),"Wrong edit")
                    return after,frame(target),start,(held,up)

                timings=[]
                for index in range(samples):
                    if index:
                        drag(180+delta,180,2*index)
                    after,pixels,start,overlap=drag(180,180+delta,2*index+1)
                    grade(pixels,180+delta)
                    timings.append((time.monotonic_ns()-start)/1e6)
                corrupted=pixels.copy()
                corrupted.putpixel((121,380),(255,0,0))
                try:
                    grade(corrupted,180+delta)
                except RuntimeError as exc:
                    check(str(exc)=="Protected track changed","Wrong corruption verdict")
                else:
                    raise RuntimeError("Corrupted proof accepted")
                pixels.save(out/"after.png")
                if record:
                    check(recorder.wait(timeout=12)==0,"Recording failed")
                return dict(platform="linux",backend="GTK4/Xvfb/XTest",before=first,
                            after=after,stepMs=timings,protectedTrackUnchanged=True,
                            corruptRejected=True,heldIntervalNs=overlap,recording=record)
        finally:
            lib.XCloseDisplay(d)


def branch(out, barrier, delta, samples, record):
    out.mkdir(parents=True)
    with tempfile.TemporaryDirectory() as scratch:
        return run(scratch,out,barrier,delta,samples,record)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("output",type=Path)
    parser.add_argument("--record",action="store_true")
    choice=parser.add_mutually_exclusive_group()
    choice.add_argument("--dual",action="store_true")
    choice.add_argument("--bench",action="store_true")
    args=parser.parse_args()
    if args.bench and args.record:
        parser.error("Record and time separately")
    out=args.output
    if args.dual:
        out.mkdir(parents=True)
        with Manager() as manager, ProcessPoolExecutor(max_workers=2) as pool:
            gate=manager.Barrier(2)
            jobs=[pool.submit(branch,out/name,gate,delta,1,args.record) for name,delta in [('a',6),('b',-6)]]
            branches=[job.result() for job in jobs]
        spans=[x['heldIntervalNs'] for x in branches]
        overlap=min(x[1] for x in spans)-max(x[0] for x in spans)
        check(overlap>0,"Independent gestures did not overlap")
        report=dict(overlapNs=overlap,branches=branches)
    else:
        report=branch(out,None,6,100 if args.bench else 1,args.record)
        if args.bench:
            ms=sorted(report['stepMs'])
            report.update(p50=ms[49],p95=ms[94],verified=len(ms))
    (out/"result.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report))
