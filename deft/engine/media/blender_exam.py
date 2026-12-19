"""Generate local media and independently grade the reopened Blender edit."""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
import time

from PIL import Image, ImageStat
from sequence_proof import check_edit
from selected_cut import parse_split
from snapshot_json import parse_snapshot, read_snapshot
from marked_media import make_source, check_export
from frame_identity import read_marker
from roll_review import verified_summary
from roll_brief import BRIEFS, grade_proposal, make_question


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def paired(parallel, first, second):
    """Run two independent jobs, joining both before the next stage."""
    if not parallel:
        return first(), second()
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(first)
        other = second()
        return pending.result(), other


@contextmanager
def warm_verifier(source):
    """Start Node during readback. It gets no live cut until the selection is checked."""
    if source is None:
        yield None
        return
    verifier = Path(__file__).resolve().parent.parent/'replay'/'verify-roll.mjs'
    try:
        worker = sp.Popen(['node', str(verifier), *source, '--repeat'], stdin=sp.PIPE, stdout=sp.PIPE)
    except OSError:
        yield None
        return
    with worker:
        try:
            yield worker
        finally:
            if worker.poll() is None:
                worker.kill()


def repeat_proposal(worker, question):
    if worker is None:
        return None
    try:
        output, _ = worker.communicate(json.dumps(question).encode(), timeout=5)
        if worker.returncode == 0 and len(output) <= 2048:
            return parse_snapshot(output)
    except (OSError, sp.TimeoutExpired, ValueError):
        pass
    return None


def run(root, full=False, split=180, guards=False, screen=False, stream=False,
        *, correct_to=None, resume_corrected=False, delta=None, brief=None, repeat_from=None,
        fast_export=False):
    started = time.monotonic()
    require(not fast_export or full, '--fast-export requires --full')
    timings = {}
    phase_start = started

    def finish_phase(name):
        nonlocal phase_start
        now = time.monotonic()
        timings[name] = round(1000*(now-phase_start), 2)
        phase_start = now

    if repeat_from is not None:
        require(brief is not None and len(repeat_from) == 2 and not screen and stream,
                'Repeat needs --brief and --screen-stream')
    if brief is not None:
        require(brief in BRIEFS and ((screen and not stream) or repeat_from is not None)
                and full and not guards and correct_to is None and delta is None,
                'Brief requires full screen review and no preset edit')
    # Seed creation requires room for a roll. The proposal sets the actual direction below.
    if delta is None:
        delta = -6 if brief is not None and split > 234 else 6
    screen = screen or stream
    summary = sys.stderr if stream else sys.stdout
    require(type(split) is int and parse_split(split, delta) == split, 'Invalid starting cut')
    def within_handles(cut):
        return type(cut) is int and 120 <= cut <= 240 and 120 <= cut + delta <= 240
    require(not screen or within_handles(split), 'Cutroom roll outside handles')
    if correct_to is not None:
        require(within_handles(correct_to) and correct_to != split,
                'Expected a different corrected split within Cutroom handles')
    require(not resume_corrected or correct_to is not None, 'Resume requires a correction')
    active_project = 'original.blend'
    active_split = split
    require(root.parent.resolve(strict=True) == root.parent, 'Expected a real output parent')
    root.mkdir(mode=0o700)
    home = root/'home'
    home.mkdir(mode=0o700)
    env = dict(HOME=str(home), PATH='/usr/bin:/bin', OMP_NUM_THREADS='1',
               LANG='C.UTF-8', TMPDIR=str(home), ALSOFT_DRIVERS='null')
    def invoke(args, *, environment=env):
        with (root/'render.log').open('ab') as log:
            sp.run(args, cwd=root, env=environment, check=True, timeout=60,
                   stdin=sp.DEVNULL,stdout=log,stderr=sp.STDOUT)
    generation = 1
    evidence = None
    def blender(mode, source=None, *, mutation=None, refusal=None, fault_payload=None, environment=env):
        args = ['blender','--background','--factory-startup','--disable-autoexec',
                '--offline-mode','-t','1','--python-exit-code','1']
        if source:
            args.append(source)
        if mutation is not None:
            # Only fixed test cases in selected_guards, never a CLI expression.
            args.extend(['--python-expr', 'import bpy; edits=bpy.context.scene.sequence_editor.strips; '+mutation])
        args.extend(['--python',str(Path(__file__).with_name('sequence.py').resolve()),'--',mode])
        if mode == 'seed' and split != 180:
            args.extend(['--split',str(split)])
        if mode == 'correct':
            args.extend(['--split',str(correct_to)])
        if source == 'corrected.blend':
            args.append('--corrected')
        if mode not in ('render', 'selection'):
            args.extend(['--delta', str(delta)])
        if mode not in ('preview', 'edit'):
            invoke(args, environment=environment)
            return
        args.extend(['--generation', str(generation)])
        payload = b'' if mode == 'preview' or evidence is None else json.dumps(evidence).encode()
        if fault_payload is not None:
            require(refusal and mode == 'edit', 'Faults require a refusal check')
            payload = fault_payload
        result=sp.run(args,cwd=root,env=environment,timeout=30,input=payload,stdout=sp.PIPE,stderr=sp.STDOUT)
        if refusal is None:
            require(result.returncode == 0, f'{mode} failed: {result.stdout[-600:]}')
            if mode == 'preview':
                lines = [line for line in result.stdout.splitlines() if line.startswith(b'CU_PREVIEW ')]
                require(len(lines) == 1, 'Missing or ambiguous preview')
                return parse_snapshot(lines[0].split(b' ', 1)[1])
            return
        require(result.returncode==1 and refusal.encode() in result.stdout,
                f'Expected rejection for {refusal}, received {result.stdout[-400:]}')
        review=root/'review.blend'
        require(not review.exists() and not review.is_symlink() and protected==fingerprints(),
                'Rejected selection changed a source or saved an edit')

    ff = ['ffmpeg','-nostdin','-v','error','-n','-f','lavfi','-i']
    paired(fast_export,
           lambda: make_source(root,'ridge',1,'#173D70',invoke),
           lambda: make_source(root,'afterglow',2,'#AC492E',invoke))
    invoke(ff+['sine=frequency=440:sample_rate=48000:duration=12','bed.wav'])
    finish_phase('sources')
    blender('seed')
    inputs = ['original.blend','ridge.mov','afterglow.mov','bed.wav']
    def fingerprints():
        return {n:sha256((root/n).read_bytes()).hexdigest() for n in inputs}
    protected = fingerprints()
    finish_phase('seed')
    proposal = None
    if brief is not None:
        from screen_exchange import read_decision
        selection_start = time.monotonic()
        with warm_verifier(repeat_from) as verifier:
            blender('selection', active_project)
            selection = read_snapshot(root/'selection.json')
            require(selection == dict(cut=split, sources=protected), 'Unexpected selection')
            question = make_question(brief, selection['cut'])
            begin = time.monotonic()
            if repeat_from is None:
                print('CU_PLAN ' + json.dumps(question), flush=True)
                answer = read_decision(begin + 120)
            else:
                answer = repeat_proposal(verifier, question)
        decision = grade_proposal(brief, question, answer)
        selection_ms = round(1000*(time.monotonic()-selection_start), 2)
        proposal = dict(question=question, decision=decision,
                        relayMs=round(1000*(time.monotonic()-begin), 2))
        if repeat_from is not None and decision is not None:
            proposal['reusedFrom'] = repeat_from[1]
        require(protected == fingerprints() and not os.path.lexists(root/'corrected.blend') and
                not os.path.lexists(root/'review.blend'), 'Selection changed while planning')
        if decision is None or decision['action'] == 'hold':
            reason = 'no-verified-repeat' if repeat_from is not None else 'invalid-decision'
            report = dict(status='held', reason=reason if decision is None else 'clarify',
                          originalPreserved=True, editDispatched=False, proposal=proposal, selectionAndPlanMs=selection_ms,
                          elapsedMs=round(1000*(time.monotonic()-started), 2))
            with (root/'result.json').open('x') as output:
                json.dump(report, output, indent=2)
            print(json.dumps(report), file=summary)
            return
        delta = decision['next'] - selection['cut']
    def preview():
        begin = time.monotonic()
        saved = blender('preview',active_project)
        roll = saved['roll']
        # This logical key always identifies the active input to the roll.
        expected = {k: protected[k] for k in ('ridge.mov','afterglow.mov','bed.wav')}
        expected['original.blend'] = protected[active_project]
        require(saved['sources'] == expected and protected == fingerprints() and not (root/'review.blend').exists(),
                'Preview changed the fixture')
        require((roll['generation'], roll['outgoing'], roll['incoming'], roll['old_cut'], roll['new_cut'],
                 roll['delta']) == (generation, 'Ridge', 'Afterglow', active_split+1, active_split+1+delta, delta),
                'Preview differs from the requested roll')
        with (root/f'preview-{generation}.json').open('x') as output:
            json.dump(saved,output,indent=2)
        return saved, round(1000*(time.monotonic()-begin),2)

    evidence, preview_ms = preview()
    rejected=[]
    refreshed_ms = None
    if guards:
        from selected_guards import check_rejections
        rejected=check_rejections(blender, evidence)
        # Simulate a correction followed by restoration of the same cut.
        # Advancing the runner's generation still invalidates the old plan.
        generation += 1
        blender('edit','original.blend', refusal='Stale roll preview')
        rejected.append('new-generation-same-cut')
        evidence, refreshed_ms = preview()
    correction = None
    if correct_to is not None:
        begin = time.monotonic()
        blender('control','original.blend')
        initial = root/'initial'
        initial.mkdir(mode=0o700)
        for path in [root/'control.json', *root.glob('control-*.png')]:
            path.rename(initial/path.name)
        blender('correct','original.blend')
        require(protected == fingerprints(), 'Correction changed original inputs')
        active_project, active_split = 'corrected.blend', correct_to
        inputs.append(active_project)
        protected[active_project] = sha256((root/active_project).read_bytes()).hexdigest()
        require(protected[active_project] != protected['original.blend'], 'Correction reused original')
        # Attempt both old routes before advancing the generation. These must
        # fail independently of the generation check.
        blender('edit','original.blend',refusal='Original has been superseded')
        blender('edit',active_project,refusal='Preview source mismatch')
        rejected.extend(['superseded-original','old-preview-on-correction'])
        generation += 1
        evidence, refreshed_ms = preview()
        blender('control', active_project)
        require(check_edit(read_snapshot(initial/'control.json'),read_snapshot(root/'control.json'),
                           active_split,original_split=split), 'Incorrect persisted correction')
        correction = dict(original=split, supersededTarget=split+delta, corrected=active_split,
                          proposed=active_split+delta, generation=generation, source=active_project,
                          rearmed=resume_corrected, originalSha256=protected['original.blend'],
                          correctedSha256=protected[active_project], elapsedMs=round(1000*(time.monotonic()-begin),2))
    target = active_split + delta
    handoff = None
    if screen:
        from screen_exchange import request_review
        # Only a re-opened, verified correction supplies a discarded proposal.
        # A generation bump after undo alone carries no history.
        handoff = request_review(root, evidence, env, stream=stream, proposal=proposal,
                                 original=correction['original'] if correction else None)
    require(protected == fingerprints(), 'Project changed during review')
    if (screen and not handoff['matched']) or (correction and not resume_corrected):
        require(not os.path.lexists(root/'review.blend'), 'Unexpected review file')
        reason = 'screen-not-confirmed' if screen and not handoff['matched'] else 'correction-needs-rearm'
        report = dict(status='held', reason=reason, originalPreserved=True, editDispatched=False,
                      screen=handoff, correction=correction, rejected=rejected)
        if proposal is not None:
            report.update(proposal=proposal, selectionAndPlanMs=selection_ms,
                          elapsedMs=round(1000*(time.monotonic()-started), 2))
        with (root/'result.json').open('x') as output:
            json.dump(report,output,indent=2)
        print(json.dumps(report), file=summary)
        return
    finish_phase('previewAndReview')
    start = time.monotonic()
    blender('edit',active_project)
    saved = time.monotonic()
    finish_phase('editAndSave')
    if fast_export and not correction:
        # Keep concurrent Blender caches and scratch files separate.
        with TemporaryDirectory(dir=home) as scratch:
            control_env = dict(env, HOME=scratch, TMPDIR=scratch)
            paired(fast_export, lambda: blender('check','review.blend'),
                   lambda: blender('control', active_project, environment=control_env))
    else:
        blender('check','review.blend')
        if not correction:
            blender('control',active_project)
    require(protected==fingerprints(),'Source changed')
    before = read_snapshot(root/'control.json')
    after = read_snapshot(root/'check.json')
    require(check_edit(before,after,target,original_split=active_split), 'Reopened timeline failed the strip and audio checks')
    require(not check_edit(before,after,active_split-delta,original_split=active_split), 'Opposite roll accepted')
    require(not check_edit(before,after,target-1 if target>1 else 2,original_split=active_split), 'Wrong cut accepted')
    report = dict(originalPreserved=True,sequenceVerified=True,wrongCutRejected=True,rejected=rejected,
                  previewReadOnly=True, previewMs=preview_ms, refreshedPreviewMs=refreshed_ms,
                  generation=generation, delta=delta,
                  editAndSaveMs=round(1000*(saved-start),2))
    if correction:
        report.update(correction=correction,correctedPreserved=True,editDispatched=True)
    if screen:
        report.update(screen=handoff,editDispatched=True)
    if proposal is not None:
        report.update(proposal=proposal, selectionAndPlanMs=selection_ms)
    for name,cut in [('control',active_split),('check',target)]:
        checks={}
        for i in (active_split-1,active_split,target-1,target):
            with Image.open(root/f'{name}-{i}.png') as image:
                require(image.size==(640,360),'Unexpected frame dimensions')
                require(read_marker(image)==(1 if i<cut else 2,i),f'Wrong source marker at {name} frame {i}')
                r,_,b = ImageStat.Stat(image.convert('RGB')).mean
                require((b-r if i<cut else r-b)>20,'Wrong shot at frame '+str(i))
                checks[i]='Ridge' if i<cut else 'Afterglow'
        report[name]=dict(split=cut,frames=checks)
    report['editThroughVerificationMs']=round(1000*(time.monotonic()-start),2)
    if full:
        finish_phase('reopenAndVerify')
        (root/'frames').mkdir()
        blender('render','review.blend')
        finish_phase('render')
        ffmpeg = ['ffmpeg','-nostdin','-v','error','-n']
        encoder = ['-threads','2' if fast_export else '1','-c:v','mjpeg','-q:v','4']
        if fast_export:
            ffmpeg.extend(['-filter_threads','2','-filter_complex_threads','2','-threads','2'])
            # Fixed Huffman tables skip per-frame optimization without changing quantization.
            encoder.extend(['-huffman','default'])
        # Encode the actual Blender-rendered frames with the immutable fixture tone.
        invoke([*ffmpeg,'-framerate','30','-start_number','1',
                '-i','frames/cut-%04d.png','-i','bed.wav',*encoder,'-c:a','pcm_s16le','timeline.mov'])
        finish_phase('encode')
        from verify import verify_file

        def decode():
            result = verify_file(str(root/'timeline.mov'), expected_split=target)
            require(result['pass'], 'Decoded output failed the independent check')
            return result

        report['decode'], report['timeline'] = paired(
            fast_export, decode, lambda: check_export(root/'timeline.mov', target))
        require(report['timeline']['pass'],str(report['timeline']))
        finish_phase('verify')
        # Corrupt a single frame away from the cut, preserving duration and tone.
        invoke([*ffmpeg,'-i','timeline.mov',
                '-filter_complex','[0:v]split[a][b];[a][b]freezeframes=first=72:last=72:replace=71[v]',
                '-map','[v]','-map','0:a:0',*encoder,'-c:a','copy','frozen.mov'])
        finish_phase('frozenEncode')
        report['frozenColorPass'], frozen = paired(
            fast_export, lambda: verify_file(str(root/'frozen.mov'),expected_split=target)['pass'],
            lambda: check_export(root/'frozen.mov',target))
        report['frozenControl']=frozen
        require(not frozen['pass'] and frozen['mismatches']==1 and
                frozen['details'][0]['frame']==72 and frozen['details'][0]['observed']==(1 if 71<target else 2,71),
                'Frozen-frame control did not isolate the expected error')
        finish_phase('frozenVerify')
        require(protected==fingerprints(),'Source changed during export')
        if screen:
            initial = read_snapshot(root/'initial'/'control.json') if correction else None
            receipt = verified_summary(report, initial, before, after)
            require(receipt is not None, 'Incomplete post-edit proof')
            require(sha256((root/'screen.json').read_bytes()).hexdigest() == handoff['packetSha256'],
                    'Screen packet changed')
            index = min(active_split, target)
            stills = []
            for name, boundary in [('control',active_split), ('check',target)]:
                path = root/f'{name}-{index}.png'
                with Image.open(path) as image:
                    require(read_marker(image) == (1 if index < boundary else 2, index), 'Review frame changed')
                stills.append(base64.b64encode(path.read_bytes()).decode('ascii'))
            # Two independent runs can render identical stills at the same cut.
            packet = json.dumps(dict(receipt=receipt, frames=stills,
                                     packetSha256=handoff['packetSha256']),separators=(',',':')).encode()
            with (root/'receipt.json').open('xb') as output:
                output.write(packet)
            report['receiptSha256'] = sha256(packet).hexdigest()
        finish_phase('integrityAndReceipt')
        report.update(fastExport=fast_export, timingsMs=timings)
        report['editThroughExportCheckMs']=round(1000*(time.monotonic()-start),2)
    report['elapsedMs'] = round(1000*(time.monotonic()-started), 2)
    with (root/'result.json').open('x') as output:
        json.dump(report,output,indent=2)
    print(json.dumps(report), file=summary)


if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('output',type=Path)
    parser.add_argument('--full',action='store_true')
    parser.add_argument('--fast-export',action='store_true',
                        help='Pair independent jobs and use bounded multithreaded MJPEG encoding (requires --full)')
    parser.add_argument('--guards',action='store_true')
    review=parser.add_mutually_exclusive_group()
    review.add_argument('--screen',action='store_true',help='Wait for a paired Cutroom preview over stdin')
    review.add_argument('--screen-stream',action='store_true',help='Emit the pin and packet on stdout and read one reply')
    parser.add_argument('--split',type=int,default=180)
    parser.add_argument('--delta',type=int,choices=(-6,6),help='Signed six-frame roll (default +6)')
    parser.add_argument('--brief',choices=BRIEFS,help='Wait for an independent decision on a synthetic brief')
    parser.add_argument('--repeat-from', nargs=2, metavar=('DIR', 'REPORT_SHA256'),
                        help='Propose a previously verified move for the same brief on a fresh cut')
    parser.add_argument('--correct-to',type=int,help='Simulate a different owner-selected cut on a copy')
    parser.add_argument('--resume-corrected',action='store_true',help='Simulate explicit re-arm after the correction')
    args=parser.parse_args()
    if args.fast_export and not args.full:
        parser.error('--fast-export requires --full')
    os.umask(0o077)
    run(args.output.absolute(),args.full,args.split,args.guards,args.screen,args.screen_stream,
        correct_to=args.correct_to,resume_corrected=args.resume_corrected,delta=args.delta,brief=args.brief,
        repeat_from=args.repeat_from,fast_export=args.fast_export)
