"""Six original, deterministic motion-graphics sources for the Blender exam."""
from functools import lru_cache
from math import cos, sin, pi
from random import Random
from tempfile import TemporaryFile

from PIL import Image, ImageDraw, ImageFont, ImageOps
from frame_identity import stamp

W, H = 640, 340  # the bottom 20 lines carry the examiner's stripe
SKIES = [
    ('#142749','#ed927d','#ffdf93'), ('#091536','#164960','#54bcad'),
    ('#080f2a','#253863','#b36281'), ('#0e1938','#374770','#ed9380'),
    ('#142043','#5e537f','#ffac86'), ('#3d365f','#db7880','#ffdf8d')
]
INK = '#07172a'
LIGHT = '#fff1ce'


@lru_cache(maxsize=6)
def sky(clip):
    return ImageOps.colorize(Image.linear_gradient('L').resize((W, 276)),
                             SKIES[clip-1][0], SKIES[clip-1][2], SKIES[clip-1][1], midpoint=178)


@lru_cache(maxsize=3)
def font(size):
    try:
        return ImageFont.truetype('LiberationSans-Bold.ttf', size)
    except OSError:
        return ImageFont.load_default(size=size)


def glow(draw, x, y, radius, rgb):
    for i in range(20, 0, -1):
        r = radius * i / 20
        draw.ellipse((x-r,y-r,x+r,y+r), fill=(*rgb, 3+int(8*(1-i/20))))


def telescope(draw, t):
    x, y = 235, 198
    angle = -.1 - .74 * (1-cos(pi*t))/2
    def p(a, b):
        return (x+a*cos(angle)-b*sin(angle), y+a*sin(angle)+b*cos(angle))
    for dx in (-85, 0, 85):
        draw.line((x,y,x+dx,349), fill=INK, width=11)
    for a,b,r,color in [(-105,-50,10,INK), (-63,149,25,INK), (143,156,30,'#16283b'),
                         (134,139,25,'#eeb28f'), (-23,3,29,'#172d42')]:
        draw.polygon([p(a,-r), p(b,-r), p(b,r), p(a,r)], fill=color)
    draw.line([p(-50,-24),p(133,-24)], fill='#66708b', width=2)
    draw.ellipse((x-21,y-21,x+21,y+21), fill=INK, outline='#354561', width=4)
    draw.ellipse((x-6,y-6,x+6,y+6), fill=LIGHT)
    if t > .48:
        glow(draw, *p(157,0), 75*(t-.48), (151,244,227))


def beacon(draw, x, y, scale, phase):
    def box(l,t,r,b):
        return (x+l*scale,y+t*scale,x+r*scale,y+b*scale)
    beam = sin(phase)*140
    draw.polygon([(x,y-64*scale),(x+beam*2,y-123*scale),(x+beam*2,y-76*scale)],
                 fill=(255,238,175,38))
    draw.polygon([(x-16*scale,y),(x-8*scale,y-59*scale),
                  (x+8*scale,y-59*scale),(x+16*scale,y)], fill=INK)
    draw.rectangle(box(-12,-60,12,-56), fill=INK)
    draw.rectangle(box(-8,-70,8,-61), fill=LIGHT)
    draw.polygon([(x-12*scale,y-70*scale),(x,y-81*scale),(x+12*scale,y-70*scale)],fill=INK)
    glow(draw, x,y-65*scale,43*scale,(255,200,116))


def frame(clip, index):
    t = index/359
    image = Image.new('RGB', (W,360), INK)
    image.paste(sky(clip))
    draw = ImageDraw.Draw(image,'RGBA')
    rng = Random(7300 + clip)
    for _ in range(122):
        x, y, phase = rng.randrange(W), rng.randrange(165), rng.random()*6
        draw.point((x,y), fill=(255,255,248,int((2+sin(phase+9*t))*(165-y)/2)))
    if clip == 2:
        # A traveling curtain of light across the observatory.
        for x in range(W):
            y = 98 + 39*sin(x*.011+4*t) + 14*cos(x*.027-6*t)
            a = min(1,t*4)*(.68+.32*cos(x*.075+4*t))
            for j in range(13):
                draw.line((x+j*2,y-j*9,x+j*2+2,y-j*9-9),
                          fill=(77+j*6,255-j*6,187+j*5,int(a*155*(1-j/13))))
    if clip in (1,5,6):
        x = {1:452,5:166,6:317}[clip]
        y = {1:116+36*t,5:105+49*t,6:228-108*t}[clip]
        r = {1:35,5:61,6:48}[clip]
        glow(draw,x,y,3*r,(255,209,119))
        draw.ellipse((x-r,y-r,x+r,y+r),fill=LIGHT)
    if clip == 4:
        x, y = -90+862*t, 18+145*t
        for j in range(65):
            draw.line((x-3*j,y-j*.5,x-3*j-3,y-j*.5-.5),
                      fill=(134,238,251,225-3*j),width=3)
        glow(draw,x,y,39,(173,238,251))
        draw.ellipse((x-3,y-3,x+3,y+3), fill='white')
    for layer, color in enumerate(('#484569','#283958','#172942')):
        line = []
        for x in range(0,W+4,4):
            z = x + t*(18+layer*35) + clip*32 + layer*89
            h = 191+layer*24 + 21*sin(z*.019) + 9*cos(z*.055) + 4*sin(z*.155)
            line.append((x,h))
        draw.polygon(line+[(W,276),(0,276)], fill=color)
    image.paste(image.crop((0,205,W,270)).transpose(Image.Transpose.FLIP_TOP_BOTTOM),(0,270))
    draw.rectangle((0,270,W,H),fill=(6,21,42,104))
    for _ in range(200):
        x, y = rng.randrange(W), rng.randrange(271,H)
        offset = 11*sin(y+14*t)
        draw.line((x+offset,y,x+offset+rng.randrange(3,29),y),fill=(255,232,180,rng.randrange(15,75)))
    if clip == 3:
        draw.polygon([(0,298),(230,270),(640,334),(640,H),(0,H)],fill=INK)
        telescope(draw,t)
    elif clip in (1,2,6):
        x = 498-20*t
        draw.polygon([(338,H),(430,273),(x,248),(556,253),(640,221),(640,H)],fill=INK)
        beacon(draw,x,255,.82,t*8)
    if clip in (5,6):
        for j in range(6):
            x = 685-706*t+j*23
            y = (105 if clip == 5 else 161)+14*sin(5*t+j*.5)+j*4
            a = 4*sin(38*t+j)
            draw.line((x-7,y-a,x,y+1,x+7,y-a),fill=INK,width=2)
    if clip == 1:
        draw.text((36,50),'N O R T H   P A S S',font=font(15),fill=LIGHT)
        draw.line((37,78,76,78),fill=LIGHT,width=2)
        draw.text((36,87),'05:14 AM',font=font(11),fill=LIGHT)
    if clip == 6:
        a = int(255*min(1,max(0,(t-.13)*4)))
        draw.text((35,35),'FIRST LIGHT',font=font(49),fill=(255,244,215,a))
        draw.text((39,103),'A   S I G N A L   F R O M   T H E   N O R T H',font=font(10),fill=(255,244,215,a))
    draw.text((16,315),f'0{clip}    /    {index:03d}',font=font(10),fill=(255,255,255,182))
    return stamp(image,clip,index)


def generate(root, invoke):
    for clip in range(1,7):
        with TemporaryFile(dir=root) as stream:
            for i in range(360):
                frame(clip,i).save(stream,format='JPEG',quality=94)
            stream.seek(0)
            invoke(['ffmpeg','-v','error','-n','-f','mjpeg','-framerate','30','-i','pipe:0',
                    '-c:v','copy',f'clip{clip}.mov'], stdin=stream)
