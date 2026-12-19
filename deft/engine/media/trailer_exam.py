"""Air-only development exam. Create a fresh, synthetic, editable VSE trailer."""
import argparse
import json
from hashlib import sha256
import os
import wave
from pathlib import Path
import subprocess as sp
from time import monotonic
from zipfile import ZipFile, ZIP_DEFLATED

from trailer_audio import make_bed, verify_bed, NFRAMES
from snapshot_json import read_snapshot
from trailer_proof import check_trailer
from trailer_sources import generate


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def check_mix(root, name):
    with wave.open(str(root/name), 'rb') as mix:
        require(mix.getparams()[:3] == (1, 2, 48000), 'Wrong mix format')
        extra = mix.getnframes() - NFRAMES
        require(0 <= extra <= 1024, 'Unexpected mix duration')
        require(verify_bed(root/'bed.wav', mix.readframes(NFRAMES)), 'Mix differs inside the edit')
        return extra


def run(root, full, guards=False):
    start = monotonic()
    require(root.parent.resolve(strict=True) == root.parent, 'Output parent must be an unaliased directory')
    root.mkdir(mode=0o700)
    home = root/'home'
    home.mkdir(mode=0o700)
    env = dict(HOME=str(home), PATH='/usr/bin:/bin', OMP_NUM_THREADS='1',
               LANG='C.UTF-8', TMPDIR=str(home), OPENBLAS_NUM_THREADS='1', ALSOFT_DRIVERS='null')

    def invoke(args, stdin=sp.DEVNULL, cwd=root, refusal=None):
        if refusal is not None:
            result = sp.run(args, stdin=stdin, stdout=sp.PIPE, stderr=sp.STDOUT,
                            env=env, cwd=cwd, timeout=60)
            require(result.returncode == 1 and ('RuntimeError: '+refusal).encode() in result.stdout,
                    f'Expected Blender to refuse: {refusal}')
            return
        with (root/'render.log').open('ab') as log:
            sp.run(args, stdin=stdin, stdout=log, stderr=sp.STDOUT,
                   env=env, cwd=cwd, timeout=300, check=True)

    def blender(mode, project=None, *, mix=False, cwd=root, refusal=None):
        args = ['blender','--background','--factory-startup','--disable-autoexec',
                '--offline-mode','-t','1','--python-exit-code','1']
        if project:
            args.append(project)
        script = Path(__file__).with_name('trailer_sequence.py').resolve()
        args.extend(['--python', str(script), '--', mode])
        if mix:
            args.append('--mix')
        invoke(args, cwd=cwd, refusal=refusal)

    def seconds(since):
        return round(monotonic()-since, 3)

    sources = [f'clip{i}.mov' for i in range(1,7)] + ['bed.wav']
    def hashes(names):
        return {name:sha256((root/name).read_bytes()).hexdigest() for name in names}

    generate(root, invoke)
    make_bed(root/'bed.wav')
    source_hashes = hashes(sources)
    blender('seed')
    original = hashes(['rough.blend'])
    blender('control','rough.blend',mix=True)
    setup = seconds(start)
    edit = monotonic()
    blender('edit','rough.blend')
    edit_time = seconds(edit)
    saved = hashes(['review.blend'])
    proof = monotonic()
    blender('check','review.blend',mix=True)
    before = read_snapshot(root/'control.json')
    after = read_snapshot(root/'check.json')
    require(check_trailer(before,after), 'Reopened sequence mismatch')
    mix_tail = [check_mix(root, name) for name in ('control.wav','check.wav')]
    require(not check_trailer(before,before), 'Stale project accepted')
    require(original['rough.blend'] != saved['review.blend'], 'No edit')
    result = dict(setupSeconds=setup, editAndSaveSeconds=edit_time, reopenSeconds=seconds(proof),
                  shots=6, sequenceVerified=True, staleProjectRefused=True, exported=False,
                  extraMixSamples=mix_tail, matchingMixSamples=NFRAMES)
    if full:
        from trailer_export import verify_export
        render = monotonic()
        blender('render','review.blend')
        result['renderSeconds'] = seconds(render)
        encode = monotonic()
        invoke(['ffmpeg','-nostdin','-v','error','-n','-framerate','30','-start_number','1',
                '-i','frames/cut-%04d.png','-i','check.wav','-threads','1',
                '-map','0:v:0','-map','1:a:0','-c:v','mjpeg','-q:v','4',
                '-af',f'atrim=end_sample={NFRAMES}','-c:a','pcm_s16le','trailer.mov'])
        result['encodeSeconds'] = seconds(encode)
        grade = monotonic()
        result['exportCheck'] = verify_export(root)
        result['verificationSeconds'] = seconds(grade)
        result['exported'] = True
    protected = source_hashes | original | saved
    require(hashes(protected) == protected, 'Project or source changed')
    result.update(originalPreserved=True, sourceFiles=len(sources), elapsedSeconds=seconds(start))
    if guards:
        from trailer_guards import check_retries
        guard_start = monotonic()
        result['guardChecks'] = check_retries(root, blender, protected)
        result['guardSeconds'] = seconds(guard_start)
        require(hashes(protected) == protected, 'Project or source changed during retry checks')
    with ZipFile(root/'project.zip', 'x', compression=ZIP_DEFLATED) as archive:
        for name in protected:
            archive.write(root/name,name)
    with (root/'result.json').open('x') as report:
        json.dump(result,report,indent=2)
    print(json.dumps(result))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('output',type=Path)
    parser.add_argument('--full',action='store_true')
    parser.add_argument('--guards',action='store_true',help='Run isolated Blender retry checks')
    args = parser.parse_args()
    os.umask(0o077)
    run(args.output.absolute(),args.full,args.guards)
