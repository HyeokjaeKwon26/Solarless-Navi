import json, sys, numpy as np
from pathlib import Path
from shapely.geometry import LineString, shape
from shapely.ops import unary_union
p=Path(sys.argv[1] if len(sys.argv) > 1 else 'dist-release/scene-west-individual-review-20261215-v2')
rels={x['id']:x for x in map(json.loads,(p/'building-relations.jsonl').read_text(encoding='utf8').splitlines())}
ways={x['id']:x for x in map(json.loads,(p/'member-ways.jsonl').read_text(encoding='utf8').splitlines())}
idx=np.memmap('dist-release/scene-refresh-20261214-west/build-latest/work/nodes.bin',dtype=[('id','<u8'),('lat','<i4'),('lng','<i4')],mode='r')
out=[]
for x in map(json.loads,(p/'assembled-buildings.jsonl').read_text(encoding='utf8').splitlines()):
    boundary=shape(x['geometry']).boundary
    bad=[]
    for m in rels[x['id']]['members']:
        if m['type']!='way': continue
        refs=np.array(ways[m['id']]['refs'],dtype='uint64');a=idx[np.searchsorted(idx['id'],refs)]
        line=LineString([(q['lng']/1e7,q['lat']/1e7) for q in a])
        missing=line.difference(boundary.buffer(1e-10)).length
        if missing>max(line.length*1e-6,1e-10):bad.append({'way':m['id'],'role':m['role'],'missingFraction':missing/line.length})
    if bad:out.append({'id':x['id'],'missing':bad})
(p/'unrepresented-boundaries.json').write_text(json.dumps(out,indent=2),encoding='utf8')
print(json.dumps({'relations':len(out),'details':out},separators=(',',':')))
