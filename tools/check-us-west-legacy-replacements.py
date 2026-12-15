import json,sqlite3,math,sys,numpy as np
from pathlib import Path
from shapely.geometry import Polygon
from shapely.ops import unary_union
p=Path(sys.argv[1] if len(sys.argv) > 1 else 'dist-release/scene-west-individual-review-20261215-v5')
r=json.loads(Path('docs/data/us-west-scene-work-2026-12-15.json').read_text(encoding='utf8'))
s=json.loads((p/'source-relations.json').read_text(encoding='utf8'))
m=json.loads(Path('dist-release/scene-refresh-20261214-west/release-latest/manifest.json').read_text(encoding='utf8'))
idx=np.memmap('dist-release/scene-refresh-20261214-west/build-latest/work/nodes.bin',dtype=[('id','<u8'),('lat','<i4'),('lng','<i4')],mode='r')
db=sqlite3.connect('dist-release/scene-refresh-20261214-west/baseline-relations-aware.sqlite')
output=[]
for x in r['unpreparedPriorRelations']:
 if x.get('status')!='assembly_rejected:conflicting_legacy_outer_tags':continue
 ids=[z['id'] for z in s['relations'][str(x['id'])]['members'] if z['type']=='w']
 objects=[]
 for wid in ids:
  w=s['memberWays'][str(wid)];ref=np.array(w['refs'],dtype='uint64');a=idx[np.searchsorted(idx['id'],ref)]
  lat=float(np.mean(a['lat']))/1e7;lng=float(np.mean(a['lng']))/1e7;scale=math.pi/180*6371000/5000;g=m['grid'];key=f"{math.floor((lng-g['lngOrigin'])*scale*g['cosLat'])}:{math.floor((lat-g['latOrigin'])*scale)}"
  file=Path('dist-release/scene-refresh-20261214-west/build-latest/generated')/(key.replace(':','_')+'.json')
  tile=json.loads(file.read_text(encoding='utf8')) if file.exists() else {}

  target=Polygon([(float(q['lng'])/1e7,float(q['lat'])/1e7) for q in a])
  for b in tile.get('buildings',[]):
   if b['id']==f'way/{wid}':
    geom=Polygon([(z[1],z[0]) for z in b['polygon']]);delta=target.symmetric_difference(geom).area/max(target.area,geom.area)
    objects.append({'key':key,'building':b,'sourceDelta':delta})
 old=[json.loads(v[0]) for v in db.execute('select payload from relation_pieces where relation_id=?',(x['id'],))]
 before=unary_union([Polygon([(p[1],p[0]) for p in b['polygon']]) for b in old]);after=unary_union([Polygon([(p[1],p[0]) for p in o['building']['polygon']]) for o in objects])
 coverage=before.difference(after).area/before.area if before.area else 1
 row={'id':x['id'],'waysExpected':len(ids),'waysFound':len(objects),'priorUncoveredAreaFraction':coverage,'wayIds':[o['building']['id'] for o in objects],'wayKeys':[o['key'] for o in objects],'sourceDeltas':[o['sourceDelta'] for o in objects]}
 output.append(row)
(p/'legacy-replacement-assessment.json').write_text(json.dumps(output,indent=2),encoding='utf8')
print(json.dumps(output))
