"""Synthetic native roll edit. Launched only by exam.py on a private X server."""
import json
import os
from pathlib import Path
import sys

import gi
gi.require_version("Gtk", "4.0")
from gi.repository import GLib, Gtk

auth = Path(os.environ.get("XAUTHORITY", "/dev/null"))
if (not os.environ.get("CU_FIXTURE") or os.environ.get("CU_FIXTURE") != os.environ.get("DISPLAY")
        or not auth.is_file() or auth.parent != Path(os.environ.get("XDG_RUNTIME_DIR","/"))
        or auth.parent != Path.home() or auth.parent.stat().st_mode & 0o077):
    sys.exit("Use linux/exam.py on a disposable machine.")
Gtk.init()
window = Gtk.Window(title="Cutroom · isolated native timeline")
window.set_decorated(False)
window.set_default_size(960, 540)
view = Gtk.DrawingArea()
window.set_child(view)
split = 180
revision = 0
drag_start = None
loop = GLib.MainLoop()


def draw(_, cr, width, height):
    def rect(x, y, w, h, rgb):
        cr.set_source_rgb(*rgb)
        cr.rectangle(x, y, w, h)
        cr.fill()

    def label(x, y, text, size=16):
        cr.set_source_rgb(.95, .97, 1)
        cr.set_font_size(size)
        cr.move_to(x, y)
        cr.show_text(text)

    rect(0, 0, width, height, (.07, .08, .105))
    label(50, 58, "CUTROOM     /     Northbound     /     Practice copy")
    label(50, 172, "Edit point    %03d" % split, 38)
    label(725, 167, "12 sec   ·   30 fps")
    for i in range(13):
        label(109+i*60, 241, "%02ds" % i, 12)
    cut = 120 + split*2
    rect(120, 256, cut-120, 100, (.15, .32, .5))
    rect(cut, 256, 840-cut, 100, (.64, .29, .22))
    label(45, 313, "V1")
    label(45, 405, "A1")
    label(140, 309, "01    Ridge")
    label(cut+22, 309, "02    Afterglow")
    rect(120, 369, 720, 54, (.09, .26, .26))
    for i in range(240):
        h = 4 + (i*37 % 17)
        rect(120+i*3, 396-h, 2, 2*h, (.35,.74,.68))
    rect(cut-5, 253, 10, 106, (1,.8,.35))
    label(120, 478, "Protected soundtrack     ·     360 frames", 14)


def receipt():
    print(json.dumps(dict(split=split, revision=revision, total=360)), flush=True)
    return False


def begin(gesture, x, y):
    global drag_start
    drag_start = split if abs(x-(120+split*2))<=5 and 253<=y<359 else None
    if drag_start is not None:
        print(json.dumps(dict(held=True, split=drag_start)), flush=True)


def end(gesture, dx, dy):
    global split, revision, drag_start
    if drag_start is not None and abs(dy)<30:
        value = max(120, min(240, drag_start + round(dx/2)))
        if value != split:
            split = value
            revision += 1
            view.queue_draw()
            GLib.idle_add(receipt)
    drag_start = None


view.set_draw_func(draw)
drag = Gtk.GestureDrag.new()
drag.connect("drag-begin", begin)
drag.connect("drag-end", end)
view.add_controller(drag)
window.connect("close-request", lambda *_: loop.quit())
window.present()
GLib.idle_add(receipt)
loop.run()
