from PIL import Image, ImageChops, ImageStat
import json,sys
im=Image.open(sys.argv[1]).convert("RGB")
w,h=im.size
g=im.convert("L")
bg=g.getpixel((w//2,h//2))
mask=g.point(lambda n:255 if abs(n-bg)>72 else 0)
bands=[]
for y in range(1,h-1):
    row=mask.crop((0,y,w,y+1))
    if row.histogram()[255]<6:continue
    if not bands or bands[-1][1]+2<y:bands.append([y,y+1])
    else:bands[-1][1]=y+1
boxes=[]
for y,b in bands:
    if b-y<6 or b-y>48:continue
    x,_,r,_=mask.crop((0,y,w,b)).getbbox()
    if x<.2*w and r-x>100 and r<w*.97:boxes.append([x,y,r,b])
boxes=boxes[-5:]
report={'width':w,'height':h,'lines':boxes}
if len(sys.argv)==3 and len(boxes)==5:
    im.crop((0,max(0,boxes[0][1]-8),min(w,max(i[2] for i in boxes)+14),boxes[-1][3]+8)).resize(((min(w,max(i[2] for i in boxes)+14))*3,(boxes[-1][3]-boxes[0][1]+16)*3)).save(sys.argv[2])
if len(sys.argv)==4:
    after=Image.open(sys.argv[3]).convert('RGB')
    assert im.size==after.size
    diff=ImageChops.difference(im,after)
    changed=[]
    for x,y,r,b in boxes:
        roi=diff.crop((x,y,r,b))
        marked=sum(max(p)>30 for p in roi.get_flattened_data())
        changed.append(round(marked/((r-x)*(b-y)),3))
    report.update(diffs=changed,selection=[i+1 for i,n in enumerate(changed) if n>.60])
print(json.dumps(report))
