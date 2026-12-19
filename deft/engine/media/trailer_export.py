"""Independent checks of presentation times, shot identity, picture and lossless audio."""
from fractions import Fraction
import json

from edit_check import grade_timeline
from marked_media import decode_markers
from trailer_audio import verify_bed, NFRAMES, PCM_BYTES
from trailer_proof import REVIEW
from verify import run_bounded

FRAMES = 1800
THUMB = 32 * 17 * 3


def require(condition, message):
    if not condition:
        raise ValueError(message)


def decode(args, limit):
    status, data, err = run_bounded(args, timeout=60, max_out=limit)
    require(status == 0 and not err, 'Unable to decode synthetic movie')
    return data


def timestamps(path):
    probe = json.loads(decode(['ffprobe','-v','error','-protocol_whitelist','file',
        '-show_entries','stream=index,codec_type,codec_name,width,height,channels,sample_rate,time_base:packet=pts,duration,stream_index',
        '-of','json',str(path)], 2_000_000))
    video, audio = probe['streams']
    require((video['codec_type'],video['width'],video['height']) == ('video',640,360), 'Unexpected picture')
    require((audio['codec_name'],audio['sample_rate'],audio['channels']) == ('pcm_s16le','48000',1), 'Unexpected sound')
    for stream,rate,expected in [(video,30,FRAMES),(audio,48000,NFRAMES)]:
        step = Fraction(stream['time_base']) * rate
        cursor = 0
        for packet in probe['packets']:
            if packet['stream_index'] != stream['index']:
                continue
            duration = packet['duration'] * step
            require(packet['pts'] * step == cursor and duration > 0 and duration.denominator == 1,
                    'Timestamp gap or overlap')
            if stream is video:
                require(duration == 1, 'Variable frame duration')
            cursor += duration
        require(cursor == expected, 'Wrong track duration')


def ffmpeg(path):
    return ['ffmpeg','-nostdin','-v','error','-protocol_whitelist','file','-threads','1','-i',str(path)]


def thumbnails(path, count):
    # Exclude the test stripe so a correct marker on a blank image cannot pass.
    raw = decode(ffmpeg(path)+['-map','0:v:0','-an','-threads','1',
        '-vf','crop=640:340:0:0,scale=32:17:flags=area','-fps_mode','passthrough',
        '-pix_fmt','rgb24','-f','rawvideo','pipe:1'], THUMB*count)
    require(len(raw) == THUMB*count, 'Missing picture')
    return [raw[i:i+THUMB] for i in range(0,len(raw),THUMB)]


def verify_export(root):
    movie = root/'trailer.mov'
    timestamps(movie)
    plan = [dict(clip=clip,start=start,end=end) for clip,start,end in REVIEW]
    observed = decode_markers(movie, FRAMES)
    grade = grade_timeline(plan, observed)
    require(grade['pass'], str(grade))
    frozen = observed.copy()
    frozen[150] = frozen[149]
    require(grade_timeline(plan, frozen)['mismatches'] == 1, 'Repeated frame not detected')
    source = {i:thumbnails(root/f'clip{i}.mov',360) for i in range(1,7)}
    errors = []
    for (clip, frame), actual in zip(observed,thumbnails(movie, FRAMES),strict=True):
        expected = source[clip][frame]
        errors.append(sum(abs(x-y) for x,y in zip(expected,actual))/THUMB)
    require(max(errors) <= 8, f'Picture mismatch at frame {errors.index(max(errors))}')
    pcm = decode(ffmpeg(movie)+['-map','0:a:0','-vn','-f','s16le','pipe:1'], PCM_BYTES)
    require(verify_bed(root/'bed.wav',pcm), 'Edited audio differs from source')
    require(not verify_bed(root/'bed.wav',pcm[2:]+pcm[:2]), 'One-sample shift accepted')
    return dict(frames=grade['actualFrames'],mismatches=grade['mismatches'],openingFrames=150,
                frameOrder=[clip for clip,_,_ in REVIEW],maxThumbnailMAE=round(max(errors),3),
                audioSamples=len(pcm)//2,exactAudio=True,timestampsVerified=True,
                repeatedFrameRefused=True,shiftedAudioRefused=True)
