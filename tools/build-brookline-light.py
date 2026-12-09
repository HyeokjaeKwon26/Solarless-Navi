"""Build the optional Brookline light grid from cached public USGS 3DEP EPT nodes.
Run python tools/build-brookline-light.py DIRECTORY (see docs/PRECISION_1.3.54.md).
Requires laspy[lazrs], scipy and numpy. All elevations are local differences in metres.
"""
import base64, hashlib, json, math, sys, zlib
from pathlib import Path

import laspy
import numpy as np
from scipy import ndimage as nd

work = Path(sys.argv[1])
west, south = -71.153, 42.333
step = 4
dx, dy = 111195 * math.cos(math.radians(42.34)), 111195
w, h = 700, 330
n = w*h
nodes = json.loads((work/'nodes.json').read_text())
stats = {}
bins = {2:[], 5:[], 6:[]}
digest = hashlib.sha256()
for key, count in sorted(nodes):
    if int(key.split('-')[0]) > 10:
        continue
    f = work/'ept'/(key+'.laz')
    digest.update(hashlib.sha256(f.read_bytes()).digest())
    d = laspy.read(f)
    if len(d.points) != count:
        raise ValueError(key)
    lng = np.asarray(d.x)/111319.49079327357
    lat = np.degrees(2*np.arctan(np.exp(np.asarray(d.y)/6378137))-np.pi/2)
    ix = np.floor((lng-west)*dx/step).astype(int)
    iy = np.floor((lat-south)*dy/step).astype(int)
    inside = (ix>=0)&(ix<w)&(iy>=0)&(iy<h)&(abs(lat-(42.33603+(lng+71.15081)*.211))<.0022)
    cls = np.asarray(d.classification)
    for k in bins:
        sel = inside & (cls==k) & ~np.asarray(d.withheld,dtype=bool)
        bins[k].append(((iy*w+ix)[sel],np.asarray(d.z)[sel]))

def level(k, q, minimum):
    ids, z = [np.concatenate(items) for items in zip(*bins[k])]
    stats[k] = len(ids)
    sort = np.lexsort((z,ids))
    sizes = np.bincount(ids,minlength=n)
    ix = np.cumsum(sizes)-sizes+np.floor(q*(sizes-1)).astype(int)
    good = sizes>=minimum
    result = np.full(n,np.nan)
    result[good] = z[sort[ix[good]]]
    return result.reshape(h,w)

ground = level(2,.5,4)
dist,idx = nd.distance_transform_edt(~np.isfinite(ground),return_indices=True)
near = ground[tuple(idx)]
# No DEM interpolation beyond two cells. Store measured cells separately.
ground = np.where(dist<=2,near,np.nan)
tree = level(5,.80,5)-ground
roof = level(6,.70,8)-ground
def height(a):
    return np.where((a>=3)&(a<=100),np.rint(a),0).astype('u1')
g = np.where(np.isfinite(ground),np.rint(ground*10)+1000,0).astype('<u2')
if np.nanmin(ground)<-90 or np.nanmax(ground)>250:
    raise ValueError('Unexpected vertical scale')
t,r = height(tree),height(roof)
# Zero means no measurement, never sea level. Do not infer grade from filled cells.
data = b''.join([g.tobytes(),t.tobytes(),r.tobytes(),np.packbits(dist.reshape(-1)==0,bitorder='little').tobytes()])
meta = dict(w=w,h=h,west=west,south=south,dx=dx/step,dy=dy/step,step=step)
encoded = base64.b64encode(zlib.compress(data,9)).decode()
Path('js/brookline-grid.js').write_text('// USGS 3DEP MA_CentralEastern_1_2021, public domain. See tools/build-brookline-light.py.\n'+
    '(typeof self!=="undefined"?self:globalThis).BrooklineGrid='+json.dumps(dict(**meta,data=encoded),separators=(',',':'))+';\n',encoding='ascii')
print(json.dumps(dict(points=stats,sourceDigest=digest.hexdigest(),gridDigest=hashlib.sha256(data).hexdigest(),ground=int((dist==0).sum()),tree=int((t>0).sum()),roof=int((r>0).sum()),encoded=len(encoded)),indent=2))
