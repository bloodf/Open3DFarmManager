# SPDX-License-Identifier: GPL-3.0-or-later
# Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
# Execute the verbatim source functions; <=8 rotations make _screen identity.
import json, runpy
from pathlib import Path
from types import SimpleNamespace
import numpy as np
scope = dict(np=np, MAX_COPIES=10000, _tick=lambda _: None, _screen=lambda s, *_: s)
exec(Path(__file__).with_name('reference-source.py').read_text(), scope)
shape = lambda id, raw: SimpleNamespace(id=id, raw=np.array(raw), kernel=np.array(raw), pad=0)
a, b = shape('wide', [[1,1]]), shape('small', [[1]])
padded = SimpleNamespace(id='padded', raw=np.array([[1]]), kernel=np.ones((3,3),dtype=int), pad=1)
fixtures=[]
for name, ids, occ, box, limit in [
 ('mixed-order', [('small',b),('wide',a),('small',b)], [[0]*6 for _ in range(2)], None, 5),
 ('blocked-excluded', [('wide',a),('small',b)], [[1,0,0,1],[1,0,0,0]], (0,0,1,2), 9),
 ('no-space', [('wide',a),('small',b)], [[1,1],[1,1]], (0,0,2,2), 4),
 ('rotations', [('wide',a)], [[0,0],[1,0],[0,0]], (0,1,1,2), 2),
 ('padded', [('pad',padded)], [[0]*5 for _ in range(4)], (0,0,1,1), 3),
 ('zero', [('wide',a)], [[0,0]], None, 0),
]:
 prepared=[(SimpleNamespace(object_id=id),np.array([i, i+0.5]),[s]) for i,(id,s) in enumerate(ids)]
 if name == 'rotations': prepared[0][2].append(shape('vertical',[[1],[1]]))
 grid=np.array(occ,dtype=float)
 copies=scope['_fill'](prepared,grid,box,limit=limit)
 final_box=box
 for _,s,x,y,_ in copies: final_box=scope['_stamp'](np.array(occ,dtype=float),s,x,y,final_box)
 fixtures.append(dict(name=name,prepared=[dict(objectId=it.object_id,center=c.tolist(),shapes=[dict(id=s.id,raw=s.raw.tolist(),kernel=s.kernel.tolist(),pad=s.pad) for s in ss]) for it,c,ss in prepared],occupancy=occ,bbox=box,copies=limit,expectedCopies=[dict(objectId=it.object_id,shape=s.id,x=x,y=y,center=c.tolist()) for it,s,x,y,c in copies],expectedBbox=final_box,expectedOccupancy=grid.tolist()))
lead=SimpleNamespace(object_id='a')
center=np.array([0,0])
spots=[(b,0,0),(b,2,0)]
grid=np.array([[1,0,0]],dtype=float)
pattern=(lead,center,spots,lambda s,x,y: not scope['_hits'](np.fft.rfft2(grid),grid.shape,s.kernel)[y,x])
copies=scope['_fill']([(lead,center,[b])],grid,None,limit=2,pattern=pattern)
final_box=None
for _,s,x,y,_ in copies: final_box=scope['_stamp'](np.array([[1,0,0]],dtype=float),s,x,y,final_box)
fixtures.append(dict(name='pattern',prepared=[dict(objectId='a',center=[0,0],shapes=[dict(id=b.id,raw=[[1]],kernel=[[1]],pad=0)])],occupancy=[[1,0,0]],bbox=None,copies=2,expectedCopies=[dict(objectId=it.object_id,shape=s.id,x=x,y=y,center=c.tolist()) for it,s,x,y,c in copies],expectedOccupancy=grid.tolist(),expectedBbox=final_box,pattern=True))
print(json.dumps(fixtures,indent=2))
