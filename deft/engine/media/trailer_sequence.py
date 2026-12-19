"""Blender-side 60s synthetic trailer VSE fixture. All paths stay inside cwd."""
import ctypes
import fcntl
import json
import os
import select
import struct
import time
from pathlib import Path
from tempfile import TemporaryDirectory
import sys

import bpy

FPS = 30
FRAME_START, FRAME_END = 1, 1800
END_EXCL = FRAME_END + 1
WIDTH, HEIGHT = 640, 360
CLIP_FRAMES = 360

ROUGH = tuple((cid, 0, 300) for cid in range(1, 7))
REVIEW = (
    (1, 0, 150),
    (4, 30, 330),
    (3, 60, 330),
    (2, 0, 360),
    (5, 0, 360),
    (6, 0, 360),
)
EXPECTED_SOURCES = {f'Shot{i}': f'clip{i}.mov' for i in range(1, 7)} | {'Bed': 'bed.wav'}
EXPECTED_CHANNELS = {f'Shot{i}': i for i in range(1, 7)} | {'Bed': 7}

root = Path.cwd().resolve(strict=True)
scene = bpy.context.scene


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def exact_int(value, label):
    n = int(round(value))
    require(abs(value - n) < 1e-6, f'Non-integer {label}: {value}')
    return n


def span(strip):
    return [exact_int(strip.left_handle, 'start'), exact_int(strip.right_handle, 'end')]


def strip_offset(strip):
    off = exact_int(strip.left_handle - strip.content_start, 'offset')
    raw = exact_int(strip.left_handle_offset, 'frame_offset_start')
    require(off == raw and off >= 0, f'Inconsistent offset on {strip.name}')
    return off


def safe_file(name):
    path = root / name
    require(path.name == name and not path.is_symlink() and path.is_file(), f'Unsafe path: {name}')
    require(path.resolve(strict=True) == root / name, f'Outside fixture: {name}')
    return path


def source_name(strip):
    clip = strip.sound if strip.type == 'SOUND' else strip
    raw = Path(bpy.path.abspath(clip.filepath))
    require(not raw.is_symlink() and raw.is_file() and raw.resolve(strict=True) == root / raw.name, 'Source outside fixture')
    return raw.name


def verify_open_blend(expected_name=None):
    require(bool(bpy.data.filepath), 'No reopened blend file')
    opened = Path(bpy.data.filepath)
    require(not opened.is_symlink() and opened.suffix == '.blend', 'Invalid reopened blend path')
    resolved = opened.resolve(strict=True)
    require(resolved == root / opened.name, 'Reopened blend outside fixture')
    if expected_name is not None:
        require(opened.name == expected_name, f'Expected {expected_name}, got {opened.name}')
    return resolved


def verify_scene():
    require(scene.render.fps == FPS and scene.render.fps_base == 1, 'Unexpected fps')
    require(scene.frame_start == FRAME_START and scene.frame_end == FRAME_END, 'Unexpected frame range')
    require(scene.render.resolution_x == WIDTH and scene.render.resolution_y == HEIGHT, 'Unexpected resolution')
    require(scene.render.resolution_percentage == 100 and scene.render.use_sequencer, 'Unexpected render config')
    require(scene.frame_step == 1 and scene.view_settings.view_transform == 'Standard', 'Unexpected render settings')


def plan_layout(cuts):
    layout = {}
    cursor = FRAME_START
    for cid, src_start, src_end in cuts:
        require(0 <= src_start < src_end <= CLIP_FRAMES, f'Bad trim for Shot{cid}')
        dur = src_end - src_start
        layout[f'Shot{cid}'] = (cursor, cursor + dur, src_start, src_end)
        cursor += dur
    require(cursor == END_EXCL, f'Layout must end at {END_EXCL}, got {cursor}')
    return layout


def place_movie(strip, tl_start, tl_end, src_start, src_end):
    require(not strip.lock, f'{strip.name} must be unlocked')
    require(exact_int(strip.content_duration, 'duration') == CLIP_FRAMES, f'Bad source duration on {strip.name}')
    strip.left_handle_offset = 0
    strip.right_handle_offset = 0
    strip.content_start = tl_start - src_start
    strip.left_handle_offset = src_start
    strip.right_handle_offset = CLIP_FRAMES - src_end
    require(span(strip) == [tl_start, tl_end] and strip_offset(strip) == src_start, f'Placement mismatch on {strip.name}')


def snapshot():
    require(scene.sequence_editor is not None, 'Missing sequence editor')
    edits = scene.sequence_editor.strips
    require(len(edits) == 7, f'Expected 7 strips, got {len(edits)}')
    out = {}
    for s in edits:
        require(s.name in EXPECTED_SOURCES, f'Unexpected strip name: {s.name}')
        require(s.name not in out, f'Duplicate strip name: {s.name}')
        expected_type = 'SOUND' if s.name == 'Bed' else 'MOVIE'
        require(s.type == expected_type, f'Wrong strip type on {s.name}')
        require(not s.mute, 'Unexpected muted strip')
        if s.name == 'Bed':
            require(s.volume == 1, 'Unexpected Bed volume')
        out[s.name] = {
            'source': source_name(s),
            'channel': int(s.channel),
            'locked': bool(s.lock),
            'span': span(s),
            'offset': strip_offset(s),
        }
    require(set(out) == set(EXPECTED_SOURCES), 'Missing expected strips')
    return out


def verify_layout(snap, cuts):
    layout = plan_layout(cuts)
    require(snap['Bed'] == {
        'source': 'bed.wav', 'channel': 7, 'locked': True, 'span': [FRAME_START, END_EXCL], 'offset': 0,
    }, 'Unexpected Bed state')
    for name, (tl_start, tl_end, src_start, _) in layout.items():
        require(snap[name] == {
            'source': EXPECTED_SOURCES[name], 'channel': EXPECTED_CHANNELS[name],
            'locked': False, 'span': [tl_start, tl_end], 'offset': src_start,
        }, f'Bad layout on {name}')


def save_blend(name):
    require(name in ('rough.blend', 'review.blend'), 'Disallowed blend filename')
    path = root / name
    require(not path.exists() and not path.is_symlink(), f'Destination already exists: {name}')
    for s in scene.sequence_editor.strips:
        clip = s.sound if s.type == 'SOUND' else s
        src = source_name(s)
        clip.filepath = '//' + src
    # Blender may replace an existing destination. Publish only a complete
    # file, with an exclusive link, keeping // paths relative to the final root.
    with TemporaryDirectory(dir=root) as directory:
        staged = Path(directory) / name
        result = bpy.ops.wm.save_as_mainfile(filepath=str(staged), relative_remap=False, copy=True)
        require(result == {'FINISHED'} and staged.is_file() and not staged.is_symlink(), f'Save failed: {name}')
        os.link(staged, path)


def mixdown(mix):
    # On this Linux build FINISHED means that Blender queued the audio job.
    # Keep the process alive until the worker closes this exact WAV file.
    libc = ctypes.CDLL(None)
    fd = libc.inotify_init1(os.O_CLOEXEC)
    require(fd >= 0, 'Could not open file notification queue')
    try:
        close_write = 0x8
        watch = libc.inotify_add_watch(fd, os.fsencode(mix.parent), close_write)
        require(watch >= 0, 'Could not watch the private render directory')
        result = bpy.ops.sound.mixdown(filepath=str(mix), container='WAV', codec='PCM',
                                       channels='MONO', format='S16', mixrate=48000, accuracy=1024)
        require(result == {'FINISHED'}, 'Mixdown failed')
        deadline = time.monotonic() + 20
        while select.select([fd], [], [], max(0, deadline-time.monotonic()))[0]:
            events = os.read(fd, 4096)
            pos = 0
            while pos < len(events):
                wd, mask, _, size = struct.unpack_from('iIII', events, pos)
                pos += 16
                name = events[pos:pos+size].rstrip(b'\0')
                pos += size
                if wd == watch and mask & close_write and name == os.fsencode(mix.name):
                    return
        raise RuntimeError('No completed mixdown')
    finally:
        os.close(fd)


def write_snapshot(mode, with_mix):
    out_path = root / f'{mode}.json'
    mix = root / f'{mode}.wav'
    require(not out_path.exists() and not out_path.is_symlink(), f'Destination already exists: {out_path.name}')
    if with_mix:
        require(not mix.exists() and not mix.is_symlink(), 'Mix already exists')
    evidence = snapshot()
    with TemporaryDirectory(dir=root) as directory:
        staged = Path(directory) / out_path.name
        with staged.open('x', encoding='utf-8') as fh:
            json.dump(evidence, fh, sort_keys=True)
        if with_mix:
            staged_mix = staged.with_suffix('.wav')
            mixdown(staged_mix)
            require(staged_mix.is_file() and not staged_mix.is_symlink(), 'Missing mix')
            os.link(staged_mix, mix)
        # Publish the snapshot last. A failed mix cannot leave a success record.
        os.link(staged, out_path)


def main():
    require('--' in sys.argv, 'Missing -- mode delimiter')
    extra = sys.argv[sys.argv.index('--') + 1:]
    require(len(extra) == 1 or extra in (['check', '--mix'], ['control', '--mix']),
            'Expected a mode and optional --mix for check or control')
    mode = extra[0]

    if mode == 'seed':
        scene.render.fps = FPS
        scene.frame_start, scene.frame_end = FRAME_START, FRAME_END
        scene.render.resolution_x, scene.render.resolution_y = WIDTH, HEIGHT
        scene.render.resolution_percentage = 100
        scene.render.use_sequencer = True
        scene.view_settings.view_transform = 'Standard'
        edits = scene.sequence_editor_create().strips
        layout = plan_layout(ROUGH)
        for cid in range(1, 7):
            name = f'Shot{cid}'
            src = safe_file(f'clip{cid}.mov')
            strip = edits.new_movie(name, str(src), cid, 1)
            place_movie(strip, *layout[name])
        bed_src = safe_file('bed.wav')
        bed = edits.new_sound('Bed', str(bed_src), 7, FRAME_START)
        bed.lock = True
        verify_layout(snapshot(), ROUGH)
        save_blend('rough.blend')
    elif mode == 'edit':
        verify_open_blend('rough.blend')
        verify_scene()
        verify_layout(snapshot(), ROUGH)
        edits = scene.sequence_editor.strips
        layout = plan_layout(REVIEW)
        for name, spec in layout.items():
            place_movie(edits[name], *spec)
        verify_layout(snapshot(), REVIEW)
        save_blend('review.blend')
    elif mode in ('control', 'check'):
        verify_open_blend('rough.blend' if mode == 'control' else 'review.blend')
        verify_scene()
        write_snapshot(mode, with_mix=len(extra) == 2)
    elif mode == 'render':
        verify_open_blend('review.blend')
        verify_scene()
        verify_layout(snapshot(), REVIEW)
        frames_dir = root / 'frames'
        if frames_dir.exists() or frames_dir.is_symlink():
            require(not frames_dir.is_symlink() and frames_dir.is_dir(), 'Invalid frames directory')
            require(frames_dir.resolve(strict=True) == root / 'frames', 'frames outside fixture')
            require(not any(frames_dir.iterdir()), 'frames directory must be empty')
        else:
            frames_dir.mkdir(mode=0o700)
        scene.render.image_settings.file_format = 'PNG'
        scene.render.use_file_extension = True
        scene.render.use_overwrite = False
        scene.render.filepath = str(frames_dir / 'cut-')
        require(bpy.ops.render.render(animation=True) == {'FINISHED'}, 'Animation render failed')
        rendered = sorted(p.name for p in frames_dir.iterdir())
        expected = [f'cut-{i:04d}.png' for i in range(FRAME_START, END_EXCL)]
        require(rendered == expected, f'Expected {FRAME_END} rendered PNGs, got {len(rendered)}')
    else:
        raise ValueError(f'Unknown fixture mode: {mode}')


def run_exclusive():
    # Two workers must not both pass the empty-frame-directory check.
    # The lock follows the directory inode and is released on process exit.
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError('Fixture directory is busy') from exc
        main()
    finally:
        os.close(fd)


run_exclusive()
