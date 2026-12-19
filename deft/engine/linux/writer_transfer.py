"""Isolated two-paragraph LibreOffice Writer save for synthetic catalog handoff."""
import argparse
from contextlib import ExitStack
import ctypes as C
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tempfile
import time

_DIR = Path(__file__).resolve().parent
for _p in (str(_DIR.parent), str(_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from exam import check, process
from linux.odt_proof import check as check_odt
from writer_exam import isolated_display, wait_until, writer

TITLE_RE = re.compile(r'^[A-Za-z0-9()-](?:[A-Za-z0-9 ()-]{0,62}[A-Za-z0-9()-])?$')
NAME_RE = re.compile(r'^[A-Za-z0-9._-]{1,80}$')
XK_BACKSPACE, XK_RETURN, XK_SHIFT_L, XK_CONTROL_L = 0xff08, 0xff0d, 0xffe1, 0xffe3
US_CHORDS = {
    **{chr(c): (c, False) for c in range(ord('a'), ord('z') + 1)},
    **{chr(c): (ord(chr(c).lower()), True) for c in range(ord('A'), ord('Z') + 1)},
    **{chr(c): (c, False) for c in range(ord('0'), ord('9') + 1)},
    ' ': (0x0020, False),
    '-': (0x002d, False),
    '(': (0x0039, True),
    ')': (0x0030, True),
}


def _digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _write_exclusive(dest, data):
    dest = Path(dest)
    # Publish only complete files. A competing destination always wins and
    # cleanup only removes the temporary name we created.
    with tempfile.NamedTemporaryFile(dir=dest.parent, prefix='.transfer-') as fp:
        fp.write(data)
        fp.flush()
        os.fsync(fp.fileno())
        os.link(fp.name, dest)


def validate_inputs(output, seed, title, quantity):
    if not isinstance(seed, int) or isinstance(seed, bool) or not 0 <= seed <= 999_999:
        raise ValueError('Seed must be an integer in 0..999999')
    if (not isinstance(title, str) or not TITLE_RE.fullmatch(title)
            or not any(ch.isalnum() for ch in title) or '  ' in title or ' - ' in title
            or re.search(r'\((?:c|r|tm)\)', title, re.IGNORECASE)):
        raise ValueError('Expected a 1..64 character catalog title without AutoCorrect patterns')
    if not isinstance(quantity, int) or isinstance(quantity, bool) or not 1 <= quantity <= 999:
        raise ValueError('Quantity must be an integer in 1..999')
    raw = os.fspath(output)
    output = Path(raw)
    if not raw or not raw.isprintable() or '..' in output.parts:
        raise ValueError('Unsafe output path')
    if not NAME_RE.fullmatch(output.name) or output.name.startswith('.'):
        raise ValueError('Unsafe output name')
    if any(parent.is_symlink() for parent in reversed(output.absolute().parents)):
        raise ValueError('Symlinked parent directory')
    if output.exists() or output.is_symlink():
        raise FileExistsError('Output path must be fresh')
    if not output.parent.exists() or not output.parent.is_dir():
        raise FileNotFoundError('Output parent directory does not exist')
    parent = output.parent.resolve(strict=True)
    if output.suffix.lower() == '.odt':
        return None, parent / output.name
    return parent / output.name, None


def transfer(output, seed, title, quantity, width=1280, height=800, record=False):
    out_dir, out_file = validate_inputs(output, seed, title, quantity)
    if record and out_dir is None:
        raise ValueError('Recording needs a fresh output directory')
    from PIL import ImageGrab
    start = time.monotonic()
    qty_line = '1 unit' if quantity == 1 else f'{quantity} units'
    expected = [title, qty_line]
    seed_text = f'batch {seed:08d}'
    # Writer always generates a lowercase .odt, even for an uppercase destination.
    doc_name = f'transfer-{seed:06d}.odt'

    with tempfile.TemporaryDirectory(prefix='cu-writer-transfer-') as td:
        home = Path(td)
        seed_txt = home / Path(doc_name).with_suffix('.txt').name
        seed_txt.write_text(seed_text, encoding='ascii')
        doc = home / doc_name

        with isolated_display(home, width, height) as (env, server):
            office = [
                'soffice',
                '-env:UserInstallation=' + (home / 'profile').as_uri(),
                '--norestore', '--nofirststartwizard', '--nologo',
            ]
            sp.run(
                office + ['--headless', '--convert-to', 'odt', '--outdir', str(home), str(seed_txt)],
                env=env, check=True, timeout=25, stdin=sp.DEVNULL, stdout=sp.DEVNULL,
            )
            check(check_odt(doc, seed_text), 'Bad starting file')
            initial = _digest(doc)
            decoy = home / 'other' / doc.name
            decoy.parent.mkdir(mode=0o700)
            decoy.write_bytes(doc.read_bytes())

            x = C.CDLL('libX11.so.6')
            xt = C.CDLL('libXtst.so.6')
            x.XOpenDisplay.restype = C.c_void_p
            x.XKeysymToKeycode.restype = C.c_ubyte
            x.XkbKeycodeToKeysym.restype = C.c_ulong
            x.XDefaultRootWindow.restype = C.c_ulong
            d = C.c_void_p(x.XOpenDisplay(env['DISPLAY'].encode()))
            check(d.value, 'Display unavailable')
            try:
                with ExitStack() as stack:
                    if record:
                        recorder = stack.enter_context(process([
                            'ffmpeg', '-loglevel', 'error', '-nostdin', '-n', '-f', 'x11grab',
                            '-video_size', f'{width}x{height}', '-framerate', '15', '-i', env['DISPLAY'],
                            '-c:v', 'libvpx', '-threads', '1', '-b:v','1M', '-deadline', 'realtime',
                            '-pix_fmt','yuv420p','-t','8', str(home/'writer.webm')
                        ], env))
                    app = stack.enter_context(writer(office + ['--writer', str(doc)], env))
                    def window():
                        check(app.poll() is None and server.poll() is None, 'Session lost')
                        root, parent = C.c_ulong(), C.c_ulong()
                        ids = C.POINTER(C.c_ulong)()
                        count = C.c_uint()
                        check(
                            x.XQueryTree(
                                d, x.XDefaultRootWindow(d),
                                C.byref(root), C.byref(parent), C.byref(ids), C.byref(count),
                            ),
                            'Missing root',
                        )
                        eligible = []
                        try:
                            for i in range(count.value):
                                w = ids[i]
                                props = sp.run(
                                    ['xprop', '-id', str(w), '_NET_WM_PID', '_NET_WM_NAME', 'WM_NAME'],
                                    env=env, timeout=2, capture_output=True,
                                ).stdout
                                match = re.search(rb'_NET_WM_PID.*?= (\d+)', props)
                                if not match:
                                    continue
                                try:
                                    if os.getpgid(int(match[1])) != app.pid:
                                        continue
                                except OSError:
                                    continue
                                if doc.name.encode() in props and b'Writer' in props:
                                    eligible.append(w)
                        finally:
                            if ids:
                                x.XFree(ids)
                        if len(eligible) != 1:
                            return None
                        w = eligible[0]
                        props = sp.run(
                            ['xprop', '-id', str(w), '_NET_WM_PID'],
                            env=env, timeout=2, capture_output=True,
                        ).stdout
                        match = re.search(rb'= (\d+)', props)
                        try:
                            if not match or os.getpgid(int(match[1])) != app.pid:
                                return None
                        except OSError:
                            return None
                        return w

                    target = wait_until(window, 7)
                    x.XSetInputFocus(d, target, 1, 0)
                    x.XSync(d, 0)

                    def focused():
                        actual, revert = C.c_ulong(), C.c_int()
                        x.XGetInputFocus(d, C.byref(actual), C.byref(revert))
                        return actual.value == target and server.poll() is None and app.poll() is None

                    def key(symbol, ctrl=False, shift=False):
                        check(focused(), 'Focus moved')
                        code = x.XKeysymToKeycode(d, symbol)
                        check(code > 0, 'Key unavailable')
                        mods = []
                        if ctrl:
                            mods.append(x.XKeysymToKeycode(d, XK_CONTROL_L))
                        if shift:
                            mods.append(x.XKeysymToKeycode(d, XK_SHIFT_L))
                        check(all(m > 0 for m in mods), 'Modifier unavailable')
                        pressed = []
                        try:
                            for m in mods:
                                xt.XTestFakeKeyEvent(d, m, 1, 0)
                                pressed.append(m)
                            if pressed:
                                x.XSync(d, 0)
                            xt.XTestFakeKeyEvent(d, code, 1, 0)
                            xt.XTestFakeKeyEvent(d, code, 0, 0)
                            x.XSync(d, 0)
                        finally:
                            for m in reversed(pressed):
                                xt.XTestFakeKeyEvent(d, m, 0, 0)
                            x.XSync(d, 0)

                    # Check the actual shifted symbol. A keypad may provide a
                    # separate unshifted parenthesis on this same keyboard.
                    for ch in set(title + qty_line):
                        chord = US_CHORDS.get(ch)
                        check(chord is not None, 'Disallowed character')
                        base_sym, shift = chord
                        code = x.XKeysymToKeycode(d, base_sym)
                        check(code and x.XkbKeycodeToKeysym(d, code, 0, int(shift)) == ord(ch),
                              'Unexpected keyboard layout')

                    def type_text(text):
                        for ch in text:
                            base_sym, shift = US_CHORDS[ch]
                            key(base_sym, shift=shift)
                            if record:
                                time.sleep(.045)  # Visible demonstration only.

                    def rendered():
                        image = ImageGrab.grab(xdisplay=env['DISPLAY']).convert('L')
                        hist = image.crop((width // 10, 180, width // 2, 325)).histogram()
                        return image if hist[255] > 16000 and sum(hist[:90]) > 50 else None

                    image = wait_until(rendered)
                    check(window() == target and focused(), 'Writer document not active')
                    edit_start = time.monotonic()

                    left = width // 10
                    ink = image.crop((left, 180, width // 2, 325)).point(lambda v: 255 if v < 90 else 0)
                    bbox = ink.getbbox()
                    check(bbox is not None, 'Missing seed text')
                    x0, y0, x1, y1 = bbox
                    check(60 <= x1 - x0 <= 200 and 6 <= y1 - y0 <= 30, 'Unexpected document layout')
                    px, py = left + x1 + 18, 180 + (y0 + y1) // 2
                    check(image.getpixel((px, py)) == 255, 'No blank paper after text')
                    xt.XTestFakeMotionEvent(d, 0, px, py, 0)
                    try:
                        xt.XTestFakeButtonEvent(d, 1, 1, 0)
                    finally:
                        xt.XTestFakeButtonEvent(d, 1, 0, 0)
                        x.XSync(d, 0)

                    key(ord('a'), ctrl=True)
                    key(XK_BACKSPACE)
                    # XSync confirms server receipt only. Writer may still be
                    # deleting its selection when subsequent events arrive.
                    def line_ink(offset):
                        check(focused(), 'Writer lost focus')
                        top = 180 + y0 + offset
                        row = ImageGrab.grab(xdisplay=env['DISPLAY']).convert('L')
                        return sum(row.crop((left, top, width//2, top+14)).histogram()[:90])
                    wait_until(lambda: line_ink(0) < 32, 4)
                    type_text(title)
                    wait_until(lambda: line_ink(0) > 50, 4)
                    key(XK_RETURN)
                    type_text(qty_line)
                    wait_until(lambda: line_ink(17) > 35, 4)
                    check(window() == target, 'Surface changed')
                    key(ord('s'), ctrl=True)
                    wait_until(lambda: doc.is_file() and check_odt(doc, expected), 6)

                    wrong_qty = quantity + 1 if quantity < 999 else quantity - 1
                    check(_digest(decoy) == initial and _digest(doc) != initial, 'Wrong file')
                    check(not check_odt(doc, [title, f'{wrong_qty} units']), 'Wrong quantity accepted')
                    check(not check_odt(doc, [title]), 'Single paragraph accepted')
                    if record:
                        check(recorder.wait(timeout=12)==0, 'Recording failed')
            finally:
                x.XCloseDisplay(d)

        payload = doc.read_bytes()
        check(validate_inputs(output, seed, title, quantity) == (out_dir, out_file),
              'Destination changed during editing')
        if out_dir is not None:
            out_dir.mkdir(mode=0o700)
            dest = out_dir / doc_name
        else:
            dest = out_file
        _write_exclusive(dest, payload)
        if record:
            _write_exclusive(out_dir/'writer.webm', (home/'writer.webm').read_bytes())
        check(check_odt(dest, expected), 'Saved output failed independent ODT proof')
        check(_digest(decoy) == initial and _digest(dest) == _digest(doc), 'Output integrity mismatch')

    result = dict(
        app='LibreOffice Writer',
        recording=record,
        output=str(dest),
        seed=seed,
        paragraphs=expected,
        verified=True,
        siblingPreserved=True,
        wrongAnswerRejected=True,
        elapsedMs=round(1000 * (time.monotonic() - start), 2),
        editToProofMs=round(1000 * (time.monotonic() - edit_start), 2),
    )
    if out_dir is not None:
        result['outputDir'] = str(out_dir)
        _write_exclusive(out_dir / 'result.json', json.dumps(result, indent=2).encode('utf-8'))
    return result


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--seed', type=int, required=True)
    parser.add_argument('--title', type=str, required=True)
    parser.add_argument('--quantity', type=int, required=True)
    parser.add_argument('--record', action='store_true')
    args = parser.parse_args(argv)
    result = transfer(args.output, args.seed, args.title, args.quantity, record=args.record)
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
