"""Private offline PBF extraction for replay-device-corridors.cjs. No files written."""
import json
import math
import sys
import time
import osmium

f = sys.argv[1]
packs = json.load(sys.stdin.buffer)
if not 1 <= len(packs) <= 64:
    raise ValueError('Expected 1..64 trips')
regions={}
for n,p in enumerate(packs):
    for b in p['boxes']:
        for i in range(math.floor(b[0]*1000),math.floor(b[2]*1000)+1):
            for j in range(math.floor(b[1]*1000),math.floor(b[3]*1000)+1):
                regions.setdefault((i,j),[]).append((b,1<<n))
low=min(b['bounds'][0] for b in packs)
high=max(b['bounds'][2] for b in packs)
w=min(b['bounds'][1] for b in packs)
e=max(b['bounds'][3] for b in packs)
nodes={}
start=time.monotonic()
def stamp(*txt):
    print(round(time.monotonic()-start),*txt,flush=True,file=sys.stderr)
class Nodes(osmium.SimpleHandler):
    def node(self,o):
        lat=o.location.lat
        if not low<=lat<=high:return
        lng=o.location.lon
        if not w<=lng<=e:return
        mask=0
        for b,m in regions.get((math.floor(lat*1000),math.floor(lng*1000)),()):
            if b[0]<=lat<=b[2] and b[1]<=lng<=b[3]:mask|=m
        if mask:nodes[o.id]=mask
Nodes().apply_file(f)
stamp('nodes',len(nodes))
ways={}
class Ways(osmium.SimpleHandler):
    def way(self,o):
        mask=0
        for ref in o.nodes:
            mask|=nodes.get(ref.ref,0)
        if mask:
            ways[o.id]=(mask,dict(type='way',id=o.id,nodes=[r.ref for r in o.nodes],tags=dict(o.tags)))
Ways().apply_file(f,filters=[osmium.filter.KeyFilter('highway')])
stamp('ways',len(ways))
nodes.clear()
relations={}
class Relations(osmium.SimpleHandler):
    def relation(self,o):
        if not o.tags.get('type','').startswith('restriction'):return
        mask=0
        for r in o.members:
            if r.type=='w' and r.ref in ways:mask|=ways[r.ref][0]
        if mask:relations[o.id]=(mask,dict(type='relation',id=o.id,tags=dict(o.tags),members=[dict(type={'n':'node','w':'way','r':'relation'}[r.type],ref=r.ref,role=r.role) for r in o.members]))
Relations().apply_file(f)
stamp('restrictions',len(relations))
ids={i for mask,o in ways.values() for i in o['nodes']}
class Fill(osmium.SimpleHandler):
    def node(self,o):
        nodes[o.id]=dict(type='node',id=o.id,lat=o.location.lat,lon=o.location.lon)
        if len(o.tags):nodes[o.id]['tags']=dict(o.tags)
Fill().apply_file(f,filters=[osmium.filter.IdFilter(ids)])
stamp('resolved_nodes',len(nodes),len(ids))
assert len(nodes)==len(ids)
for i,p in enumerate(packs):
    paths=[v for m,v in ways.values() if m&(1<<i)]
    restrictions=[v for m,v in relations.values() if m&(1<<i)]
    p['elements']=[nodes[n] for n in sorted({n for way in paths for n in way['nodes']})]+paths+restrictions
    print(json.dumps(p,separators=(',',':')),flush=True)
stamp('finished',len(packs))
