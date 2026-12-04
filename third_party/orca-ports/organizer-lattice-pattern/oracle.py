# SPDX-License-Identifier: GPL-3.0-or-later
# Original fixture harness; source functions retain upstream attribution in NOTICE.
# Run with the pinned shape_arrange.py path; requires NumPy, never hardware.
import importlib.util
import json
import sys
from pathlib import Path
from types import SimpleNamespace
import numpy as np

spec = importlib.util.spec_from_file_location('upstream', sys.argv[1])
m = importlib.util.module_from_spec(spec)
sys.modules['upstream'] = m
spec.loader.exec_module(m)
m.np = np

def item(index, obj='a', dims=((0, 1, 1, 0),)):
    return dict(index=index, objectId=obj, footprint=obj, currentAngle=0,
                center=[0, 0], shapes=[dict(angle=a, width=w, height=h, pad=p) for a,w,h,p in dims])

def request(items, w=4, h=4, fill=False, copies=0):
    return dict(prepared=items, blocked=[[False]*w for _ in range(h)], step=90, fill=fill, copies=copies)

cases = [
 ('square',request([item(0),item(1)])),
 ('copies',request([item(0),item(1)],fill=True,copies=3)),
 ('rotation-twin',request([item(0,dims=((0,3,1,0),(90,1,3,0),(180,3,1,0))),item(1,dims=((0,3,1,0),(90,1,3,0),(180,3,1,0)))],w=5,h=3,fill=True,copies=10)),
 ('originals-before-copies',request([item(0),item(1),item(2,'b',((0,2,1,0),))],w=4,h=2,fill=True,copies=3)),
 ('failed',request([item(0),item(1),item(2,'b',((0,5,5,0),))],w=4,h=4,fill=True,copies=3)),
 ('spacing',request([item(0,dims=((0,1,1,1),)),item(1,dims=((0,1,1,1),))],w=6,h=6)),
 ('blocked',request([item(0),item(1)])),
 ('group-tie',request([item(0),item(1),item(2,'b'),item(3,'b')])),
]
cases[-2][1]['blocked'][0][0]=True

def prepare(r):
    result=[]; cache={}
    for it in r['prepared']:
        shapes=cache.get(it['footprint'])
        if shapes is None:
            shapes=[m.Shape(s['angle'],np.ones((s['height'],s['width']),bool),np.ones((s['height']+2*s['pad'],s['width']+2*s['pad']),bool),s['pad'],0.,0.) for s in it['shapes']]
            cache[it['footprint']]=shapes
        transform=np.eye(4)
        result.append((SimpleNamespace(index=it['index'],object_id=it['objectId'],transform=transform,name='fixture'),tuple(it['center']),shapes))
    return result

def serialize(result):
    if result is None: return dict(status='unavailable')
    placed,failed,copies,bbox=result
    def pos(index,s,x,y,c): return dict(index=index,angle=s.angle,x=int(x),y=int(y),center=list(c))
    return dict(status='success',placed=[pos(i,*v) for i,v in placed.items()],failed=[i.index for i in failed],copies=[pos(it.index,s,x,y,c) for it,s,x,y,c in copies],bbox=list(bbox) if bbox else None)

out=[]
for name,r in cases:
    result=m._lattice_layout(prepare(r),np.array(r['blocked']),SimpleNamespace(step=r['step'],fill=r['fill'],copies=r['copies']))
    out.append(dict(name=name,request=r,expected=serialize(result)))
Path(__file__).with_name('fixtures.json').write_text(json.dumps(out,indent=2)+'\n')

# Explicit pattern boundary: upstream already-generated spots, not replacement lattice generation.
pattern_cases = []
r=request([item(0,dims=((0,2,2,0),)),item(1,dims=((0,2,2,0),)),item(2,'b')],w=6,h=6,fill=True,copies=20)
patterns=[[(0,1,1),(0,4,4)],[(0,0,0),(0,2,0)]]
for name, rr, pats in [
 ('group-alone-rank', r, patterns),
 ('pattern-tie', request([item(0),item(1)],fill=True,copies=1), [[(0,3,3),(0,3,2)],[(0,0,0),(0,1,0)]]),
 ('pattern-obstacle', request([item(0),item(1)]), [[(0,0,0),(0,1,0)]]),
]:
 if name=='pattern-obstacle': rr['blocked'][0][0]=True
 prepared=prepare(rr); group=prepared[:2]; blocked=np.array(rr['blocked']); params=SimpleNamespace(step=rr['step'],fill=rr['fill'],copies=rr['copies'])
 spots=[[(group[0][2][si],x,y) for si,x,y in p] for p in pats]
 solo=prepared[:2]
 trials=[m._pattern_layout(solo,group,blocked,params,p) for p in spots]
 winner=max(range(len(trials)),key=lambda i:(len(trials[i][0]),len(trials[i][2])))
 result=trials[winner] if len(solo)==len(prepared) else m._pattern_layout(prepared,group,blocked,params,spots[winner])
 req={**rr,'group':[0,1],'patterns':[[dict(shapeIndex=si,x=x,y=y) for si,x,y in p] for p in pats]}
 pattern_cases.append(dict(name=name,request=req,expected=serialize(result),trialCounts=[[len(t[0]),len(t[2])] for t in trials],winner=winner))
Path(__file__).with_name('pattern-fixtures.json').write_text(json.dumps(pattern_cases,indent=2)+'\n')
print([(c['name'],c['trialCounts'],c['winner']) for c in pattern_cases])
