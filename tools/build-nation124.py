"""Build bounded prefetch-only directed OSM crossing summaries from extract-grid124.
A directed border crossing says nothing about legal traversal inside either cell.
Do not use the output for directions, ETA, or validation of detailed roads.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
import struct
import numpy as np

E7 = 10_000_000
REGIONS = {
    'kr': ((124,32,132,39), ['kr']),
    'ak': ((-192,51,-129,72), ['ak']),
    'hi': ((-178,18,-154,29), ['hi']),
    'us': ((-126,24,-66,50), ['ne','midwest','south','west']),
}
DT = np.dtype([('a','<i4'),('b','<i4'),('c','<i4'),('d','<i4'),('f','u1')])
# Clockwise from east, in lon/lat coordinates.
DIRS = np.array([[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]])
CODE = np.array([[5,6,7],[4,0,0],[3,2,1]])
TILE = 300

def project(data, rect, group):
    a,b,c,d = [data[k].astype(np.int64) for k in 'abcd']
    if group=='ak':
        a[a>0]-=360*E7
        c[c>0]-=360*E7
    x,y,X,Y=rect
    ok=((a>=x*E7)&(a<X*E7)&(c>=x*E7)&(c<X*E7)&
        (b>=y*E7)&(b<Y*E7)&(d>=y*E7)&(d<Y*E7)&
        (abs(c-a)<E7)&(abs(d-b)<E7))
    f=data['f']
    if np.any((f>15)|((f&3)==0)):
        raise ValueError('invalid direction flags')
    return a[ok],b[ok],c[ok],d[ok],f[ok]

def cross(z, r, rect, scale):
    # Split only straight OSM segments that jump across an entire cell.
    a,b,c,d,f=r
    step=E7//scale
    x,y,u,v=a//step,b//step,c//step,d//step
    dx,dy=u-x,v-y
    long=(abs(dx)>1)|(abs(dy)>1)
    if long.any():
        aa,bb,cc,dd,ff=[k[long] for k in r]
        xx,yy=(aa+cc)//2,(bb+dd)//2
        cross(z,(aa,bb,xx,yy,ff),rect,scale)
        cross(z,(xx,yy,cc,dd,ff),rect,scale)
    ok=(~long)&((dx!=0)|(dy!=0))
    if not ok.any():
        return
    a,b,c,d,f,x,y,u,v,dx,dy=[k[ok] for k in (a,b,c,d,f,x,y,u,v,dx,dy)]
    east=dx!=0
    delta=np.where(east,c-a,d-b)
    t=np.where(east,np.maximum(x,u)*step-a,np.maximum(y,v)*step-b)/delta
    # 63 offsets per side. Preserve the midpoint of the occupied bin.
    coord=np.where(east,b-y*step+t*(d-b),a-x*step+t*(c-a))
    side=np.clip(np.floor(coord*63/step),0,62).astype(np.uint8)+1
    # Keep the most important class; ties use a deterministic offset.
    rank=np.where((f&8)>0,128,np.where((f&4)>0,64,0)).astype(np.uint8)
    val=rank+side
    code=CODE[dy+1,dx+1]
    for bit,i,j,k in ((1,x,y,code),(2,u,v,(code+4)%8)):
        q=(f&bit)!=0
        np.maximum.at(z,(j[q]-rect[1]*scale,i[q]-rect[0]*scale,k[q]),val[q])

def isolate(coarse,fine):
    """Prune crossings between different islands accidentally sharing coarse cells.

    Every 0.1 degree cell represents at most one weak component of the
    0.01 degree graph. Retain directions only with a witness on that component.
    This cannot detect disconnections within a fine cell or certify turns.
    """
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import connected_components
    h,w=fine.shape[:2]
    H,W=coarse.shape[:2]
    ys,xs,ds=np.nonzero(fine)
    dx,dy=DIRS[ds].T
    xx,yy=xs+dx,ys+dy
    if (xx<0).any() or (xx>=w).any() or (yy<0).any() or (yy>=h).any():
        raise ValueError('Crossing outside raster')
    a,b=(ys*w+xs).astype(np.int32),(yy*w+xx).astype(np.int32)
    live=np.zeros(h*w,dtype=bool)
    live[a]=True
    live[b]=True
    occupied=np.flatnonzero(live)
    ids=np.cumsum(live,dtype=np.int32)-1
    graph=csr_matrix((np.ones(len(a),dtype=np.uint8),(ids[a],ids[b])),shape=(len(occupied),)*2)
    n,labels=connected_components(graph,directed=True,connection='weak')
    del graph
    sizes=np.bincount(labels)
    order=sizes[labels]*(n+1)+labels
    owner=np.full(H*W,-1,dtype=np.int64)
    np.maximum.at(owner,(occupied//w//10)*W+occupied%w//10,order)
    owner[owner>=0]%=n+1
    marked=np.zeros_like(coarse,dtype=bool)
    u,v=xs//10,ys//10
    du,dv=xx//10-u,yy//10-v
    comp=labels[ids[a]]
    keep=((du!=0)|(dv!=0))&(comp==owner[v*W+u])&(comp==owner[(v+dv)*W+u+du])
    marked[v[keep],u[keep],CODE[dv[keep]+1,du[keep]+1]]=True
    count=np.count_nonzero(coarse[~marked])
    coarse[~marked]=0
    return {'components':int(n),'prunedArcs':int(count),'largestCells':int(sizes.max())}

def pack(z,scale,west,south):
    # Plane-major order preserves repeated zero runs in sparse rural data.
    h,w,_=z.shape
    data=struct.pack('<4s5i',b'NRA1',scale,west,south,w,h)+z.transpose((2,0,1)).tobytes()
    return gzip.compress(data,compresslevel=6,mtime=0)

def build(region,raw,out):
    bounds,ids=REGIONS[region]
    x,y,X,Y=bounds
    grids={n:np.zeros(((Y-y)*n,(X-x)*n,8),dtype=np.uint8) for n in (10,100)}
    seen=0
    for source in ids:
        fn=raw/(source+'.bin')
        if fn.stat().st_size%DT.itemsize:
            raise ValueError('partial input')
        data=np.memmap(fn,dtype=DT,mode='r')
        count=0
        for offset in range(0,len(data),300000):
            r=project(data[offset:offset+300000],bounds,region)
            count+=len(r[-1])
            for scale,grid in grids.items():
                cross(grid,r,bounds,scale)
        if count<100:
            raise ValueError(source+' insufficient crossings')
        seen+=count
        print(source, len(data), count,flush=True)
    files={}
    def put(name,grid,scale,i,j):
        content=pack(grid,scale,i,j)
        path=out/(name+'.gz')
        if not path.exists() or path.read_bytes()!=content:
            path.write_bytes(content)
        files[name]={'name':path.name,'bytes':len(content),'sha256':hashlib.sha256(content).hexdigest()}
    topology=isolate(grids[10],grids[100])
    put('nation-'+region,grids[10],10,x*10,y*10)
    fine=grids[100]
    for row in range(0,len(fine),TILE):
        for col in range(0,len(fine[0]),TILE):
            grid=fine[row:row+TILE,col:col+TILE]
            if np.any(grid):
                put('feeder-%s-%d-%d'%(region,col//TILE,row//TILE),grid,100,x*100+col,y*100+row)
    size=files['nation-'+region]['bytes']+sum(sorted(
        [v['bytes'] for k,v in files.items() if k.startswith('feeder-')],reverse=True)[:2])
    if size>2097152:
        raise ValueError('cache budget exceeded')
    stats={'rows':seen,'topology':topology,'crossings':{str(k):int(np.count_nonzero(g)) for k,g in grids.items()},
           'maxBytes':size,'payloadBytes':sum(v['bytes'] for v in files.values())}
    print(region,stats,flush=True)
    return dict(bounds=list(bounds),files=files,stats=stats)

def main():
    p=argparse.ArgumentParser()
    p.add_argument('raw',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('--regions',nargs='+',choices=REGIONS,default=list(REGIONS))
    p.add_argument('--tag',default='road-atlas-nation-v1')
    p.add_argument('--index',type=Path)
    p.add_argument('--previous',type=Path)
    args=p.parse_args()
    if not re.fullmatch(r'road-atlas-nation-v[1-9][0-9]*',args.tag):
        raise ValueError('bad tag')
    args.out.mkdir(parents=True,exist_ok=True)
    def save(path,s):
        path.write_text(s+'\n',encoding='utf8',newline='\n')
    regions={k:build(k,args.raw,args.out) for k in args.regions}
    if set(regions)!=set(REGIONS):
        return
    index=dict(format=1,tag=args.tag,regions=regions)
    if args.index:
        save(args.index,"// Generated by tools/build-nation124.py. Advisory only.\n(function(root,x){if(typeof module==='object'&&module.exports)module.exports=x;else root.NationIndex=x;})(typeof self!=='undefined'?self:globalThis,"+
             json.dumps(index,separators=(',',':'))+');')
    prior={}
    if args.previous:
        old=json.loads(args.previous.read_text('utf8'))
        for area in old['regions'].values():
            prior.update(area['files'])
    assets={k:v for area in regions.values() for k,v in area['files'].items()}
    changed=[v['name'] for k,v in assets.items() if prior.get(k)!=v]
    def sha(path):
        with path.open('rb') as stream:
            return hashlib.file_digest(stream,'sha256').hexdigest()
    sources={}
    for _,ids in REGIONS.values():
        for key in ids:
            info=json.loads((args.raw/(key+'.json')).read_text('utf8'))
            if (info['area']!=key or info['sha256']!=sha(args.raw/(key+'.bin')) or
                    info['crossingSegments']*17!=(args.raw/(key+'.bin')).stat().st_size):
                raise ValueError('Input mismatch '+key)
            if not re.fullmatch(r'[0-9a-f]{32}',info['sourceMD5']):
                raise ValueError('Missing PBF change marker')
            sources[key]=dict(sha256=info['sourceSHA256'],time=info['osmTimestamp'],crossingSHA256=info['sha256'],
                              md5=info['sourceMD5'],url=info['sourcePage'])
    index.update(license='ODbL 1.0 © OpenStreetMap contributors https://www.openstreetmap.org/copyright',
                 source='Geofabrik https://download.geofabrik.de/',sources=sources,
                 purpose='Directed boundary evidence for fetching nearby detailed roads. Never a driving path.',
                 changed=changed,removed=[v['name'] for k,v in prior.items() if k not in assets])
    save(args.out/'nation-manifest.json',json.dumps(index,indent=2,ensure_ascii=False))

if __name__=='__main__':
    main()
