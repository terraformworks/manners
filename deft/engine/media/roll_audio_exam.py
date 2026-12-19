"""Independent locked-audio check of a finished blender_exam run (Linux Air only).
Outside Blender: python3 -B media/roll_audio_exam.py EXISTING_RUN. Blender re-runs this file."""
from array import array
from hashlib import sha256
import ctypes, json, os, select, stat, struct, subprocess as sp, sys, time, wave
from pathlib import Path
from tempfile import TemporaryDirectory

RATE, SAMPLES, PCM = 48000, 576000, 576000 * 2
LIMITS = {'original.blend': 64 << 20, 'review.blend': 64 << 20, 'bed.wav': PCM + 65536,
          'timeline.mov': 256 << 20, 'result.json': 1 << 20}
BED = dict(name='Bed', locked=True, channel=3, mute=False, volume=1.0, span=[1, 361], content=[1, 360],
           offsets=[0, 0], filepath='//bed.wav', packed=False)

def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def blender_side(bpy):
    root, extra = Path.cwd().resolve(strict=True), sys.argv[sys.argv.index('--') + 1:]
    require(extra in (['original'], ['review']), 'Expected original or review')
    stem, scene = extra[0], bpy.context.scene
    require(Path(bpy.data.filepath) == root/f'{stem}.blend' and not (root/f'{stem}.blend').is_symlink(),
            'Unexpected project')
    require((scene.frame_start, scene.frame_end, scene.frame_step, scene.render.fps, scene.render.fps_base)
            == (1, 360, 1, 30, 1) and scene.render.use_sequencer and scene.sequence_editor, 'Unexpected timeline')
    sounds = [s for s in scene.sequence_editor.strips if s.type == 'SOUND']
    require(len(sounds) == 1 and len(bpy.data.sounds) == 1, 'Expected exactly one sound')
    bed, sound = sounds[0], sounds[0].sound
    facts = dict(name=bed.name, locked=bool(bed.lock), channel=int(bed.channel), mute=bool(bed.mute),
                 volume=float(bed.volume), span=[bed.left_handle, bed.right_handle],
                 content=[bed.content_start, bed.content_duration],
                 offsets=[bed.left_handle_offset, bed.right_handle_offset],
                 filepath=sound.filepath, packed=sound.packed_file is not None)
    path = Path(bpy.path.abspath(sound.filepath))
    require(facts == BED, 'Audio strip differs: ' + json.dumps(facts, default=str))
    require(path == root/'bed.wav' and not path.is_symlink() and path.resolve(strict=True) == path,
            'Bed is not mapped to the private bed.wav')
    with TemporaryDirectory(dir=root) as staging:
        mix = Path(staging)/f'{stem}.wav'
        libc = ctypes.CDLL(None)  # Same close-write wait as trailer_sequence.mixdown.
        fd = libc.inotify_init1(os.O_CLOEXEC)
        require(fd >= 0, 'Could not open file notification queue')
        try:
            watch = libc.inotify_add_watch(fd, os.fsencode(staging), 0x8)
            require(watch >= 0, 'Could not watch the private directory')
            require(bpy.ops.sound.mixdown(filepath=str(mix), container='WAV', codec='PCM', channels='MONO',
                                          format='S16', mixrate=RATE, accuracy=1024) == {'FINISHED'}, 'Mixdown failed')
            deadline, done = time.monotonic() + 20, False
            while not done and select.select([fd], [], [], max(0, deadline - time.monotonic()))[0]:
                events, pos = os.read(fd, 4096), 0
                while pos < len(events):
                    wd, mask, _, size = struct.unpack_from('iIII', events, pos)
                    name, pos = events[pos+16:pos+16+size].rstrip(b'\0'), pos + 16 + size
                    done = done or (wd == watch and mask & 0x8 and name == os.fsencode(mix.name))
            require(done and mix.is_file() and not mix.is_symlink(), 'No completed mixdown')
        finally:
            os.close(fd)
        os.link(mix, root/mix.name)
    print('CU_AUDIO ' + json.dumps(facts), flush=True)

def copy_bounded(dfd, root, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=dfd)
    with os.fdopen(fd, 'rb') as src, (root/name).open('xb') as dst:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and 0 < st.st_size <= LIMITS[name], f'{name} is not a bounded regular file')
        digest, total = sha256(), 0
        while chunk := src.read(min(1 << 20, LIMITS[name] + 1 - total)):
            digest.update(chunk); dst.write(chunk); total += len(chunk)
        require(total == st.st_size, f'{name} changed while copying')
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns), digest.hexdigest()

def read_wav(path, low, high):
    with wave.open(str(path), 'rb') as w:
        require((w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getcomptype()) == (1, 2, RATE, 'NONE')
                and low <= w.getnframes() <= high, f'{path.name} is not {low}-{high} mono 48k s16le samples')
        pcm, tail = w.readframes(SAMPLES), w.readframes(high)
        require(len(pcm) == PCM and len(pcm) + len(tail) == 2 * w.getnframes(),
                f'{path.name} contains truncated audio')
        return pcm, tail

def compare(label, pcm, ref, mismatches):
    if pcm == ref: return dict(samples=len(pcm) // 2, equal=True)
    a, b = array('h', pcm), array('h', ref)
    diff = [i for i in range(min(len(a), len(b))) if a[i] != b[i]]
    mismatches.append(dict(check=label, samples=len(a), expected=len(b), differing=len(diff),
                           first=diff[0] if diff else None))
    return dict(samples=len(a), equal=False, differing=len(diff))

def main(argv):
    started, mismatches, report, dfd = time.monotonic(), [], {}, None
    try:
        require(len(argv) == 1, 'Usage: roll_audio_exam.py EXISTING_RUN')
        os.umask(0o077)
        dfd = os.open(argv[0], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        with TemporaryDirectory(prefix='roll-audio-') as tmp:
            root = Path(tmp).resolve(strict=True)
            copies = {n: copy_bounded(dfd, root, n) for n in LIMITS}
            result = json.loads((root/'result.json').read_text())
            require(result.get('sequenceVerified') is True and result.get('decode', {}).get('pass') is True,
                    'Run is not a completed --full edit')
            (home := root/'home').mkdir()
            env = dict(HOME=str(home), TMPDIR=str(home), PATH='/usr/bin:/bin', LANG='C.UTF-8',
                       OMP_NUM_THREADS='1', ALSOFT_DRIVERS='null', PYTHONDONTWRITEBYTECODE='1')
            source = read_wav(root/'bed.wav', SAMPLES, SAMPLES)[0]
            require(any(source), 'Source bed is silent')
            report.update(run=Path(argv[0]).name, delta=result.get('delta'), sourceSamples=len(source) // 2)
            facts = {}
            for stem in ('original', 'review'):
                run = sp.run(['blender', '--background', '--factory-startup', '--disable-autoexec', '--offline-mode',
                              '-t', '1', '--python-exit-code', '1', f'{stem}.blend', '--python',
                              str(Path(__file__).resolve()), '--', stem], cwd=root, env=env, stdin=sp.DEVNULL,
                             stdout=sp.PIPE, stderr=sp.STDOUT, timeout=90)
                lines = [l for l in run.stdout.splitlines() if l.startswith(b'CU_AUDIO ')]
                require(run.returncode == 0 and len(lines) == 1, f'{stem} Blender check failed: {run.stdout[-300:]!r}')
                facts[stem] = json.loads(lines[0].split(b' ', 1)[1])
                pcm, tail = read_wav(root/f'{stem}.wav', SAMPLES, SAMPLES + 1024)
                report[stem] = compare(f'{stem}-mixdown', pcm, source, mismatches)
                report[stem].update(bed=facts[stem], extraSamples=len(tail) // 2, extraSilent=not any(tail))
            tool = lambda *args: sp.run(args, cwd=root, env=env, stdin=sp.DEVNULL, capture_output=True,
                                        check=True, timeout=60).stdout
            probe = json.loads(tool('ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries',
                                    'stream=codec_name,sample_rate,channels', '-of', 'json', 'timeline.mov'))['streams']
            require([(s.get('codec_name'), s.get('sample_rate'), s.get('channels')) for s in probe]
                    == [('pcm_s16le', str(RATE), 1)], f'Unexpected timeline audio: {probe}')
            # Read beyond the edit to reject extra audio without buffering an unbounded stream.
            decoded = tool('ffmpeg', '-nostdin', '-v', 'error', '-i', 'timeline.mov', '-map', '0:a:0', '-t', '13',
                           '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1')
            report['timeline'] = compare('timeline-decode', decoded, source, mismatches)
            report['lockedAudioUnchanged'] = facts['original'] == facts['review']
            for n, (key, digest) in copies.items():
                st = os.stat(n, dir_fd=dfd, follow_symlinks=False)
                require((st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns) == key, f'Original {n} changed')
                require(sha256((root/n).read_bytes()).hexdigest() == digest, f'Private copy {n} changed')
            report['sha256'] = {n: h for n, (_, h) in copies.items()}  # Of the private copies.
    except Exception as exc:  # Any failure is reported, never hidden.
        report['error'] = f'{type(exc).__name__}: {exc}'[:400]
    finally:
        if dfd is not None:
            os.close(dfd)
    report.update(mismatches=mismatches, elapsedMs=round(1000 * (time.monotonic() - started), 2),
                  passed='error' not in report and not mismatches and report.get('lockedAudioUnchanged') is True)
    print(json.dumps(report))
    return 0 if report['passed'] else 1


try:
    import bpy
except ImportError:
    if __name__ == '__main__':
        sys.exit(main(sys.argv[1:]))
else:
    blender_side(bpy)
