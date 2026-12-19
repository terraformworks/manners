"""Source identity for the fixed 640 x 360 synthetic Blender fixture."""
from pathlib import Path
import tempfile

from PIL import Image, ImageDraw, ImageFont
from edit_check import grade_timeline
from frame_identity import BAND, H, W, read_marker, stamp
from verify import run_bounded

FRAME_COUNT = 360


def make_source(root, name, clip, color, invoke):
    """Mark the sources once, never the output, and remux without changing order."""
    title = ImageFont.load_default(size=42)
    small = ImageFont.load_default(size=20)
    with tempfile.NamedTemporaryFile(dir=root, suffix='.mjpeg') as stream:
        for frame in range(FRAME_COUNT):
            image = Image.new('RGB', (W, H), color)
            draw = ImageDraw.Draw(image, 'RGBA')
            for x in range(frame * 4 % 64, W, 64):
                draw.line((x, 0, x, H), fill=(255,255,255,36))
            for y in range(10, H, 60):
                draw.line((0, y, W, y), fill=(255,255,255,36))
            draw.text((36, 42), f'SOURCE  0{clip}', font=small, fill='white')
            draw.text((36, 110), name.title(), font=title, fill='white')
            draw.text((36, 176), f'Frame {frame:03d}    /    30 fps', font=small, fill='white')
            draw.rectangle((36, 288, 604, 293), fill=(255,255,255,50))
            draw.rectangle((36, 288, 36+568*frame//359, 293), fill='white')
            stamp(image,clip,frame).save(stream,format='JPEG',quality=94)
        stream.flush()
        invoke(['ffmpeg','-nostdin','-v','error','-n','-f','mjpeg','-framerate','30',
                '-i',stream.name,'-c:v','copy',name+'.mov'])


def decode_markers(path, frame_count):
    """Decode only the marker band, without scaling, skipping or padding frames."""
    source = str(Path(path).resolve(strict=True))
    common = ['-v','error','-protocol_whitelist','file','-i',source]
    status, size, _ = run_bounded(['ffprobe',*common,'-select_streams','v:0',
                                   '-show_entries','stream=width,height','-of','csv=p=0:s=x'])
    if status or size.strip() != f'{W}x{H}'.encode():
        raise ValueError('Unexpected marker geometry')
    frame_bytes = W * BAND
    status, data, error = run_bounded([
        'ffmpeg','-nostdin',*common,'-map','0:v:0','-an','-threads','1',
        '-vf',f'crop={W}:{BAND}:0:{H-BAND}','-fps_mode','passthrough',
        '-f','rawvideo','-pix_fmt','gray','pipe:1'
    ], max_out=frame_bytes*(frame_count+1),timeout=60)
    if status or error or len(data) % frame_bytes:
        raise ValueError('Invalid decoded marker stream')
    observed = []
    image = Image.new('L',(W,H))
    for offset in range(0,len(data),frame_bytes):
        band = Image.frombytes('L',(W,BAND),data[offset:offset+frame_bytes])
        image.paste(band,(0,H-BAND))
        observed.append(read_marker(image))
    return observed


def check_export(path, expected_split=186):
    edits = [
        {'clip': 1, 'start': 0, 'end': expected_split},
        {'clip': 2, 'start': expected_split, 'end': FRAME_COUNT},
    ]
    return grade_timeline(edits, decode_markers(path, FRAME_COUNT))
