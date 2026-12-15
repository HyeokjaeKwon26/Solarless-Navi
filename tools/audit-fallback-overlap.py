import json
import sqlite3
import math
import sys
import os
from pathlib import Path
import numpy as np
from shapely.geometry import Polygon
from shapely.ops import unary_union

if len(sys.argv) != 4:
    raise SystemExit('Expected audit directory, original SQLite index and latest node index')
root, database, node_index = map(Path, sys.argv[1:])
source = json.loads((root / 'source-manifest.json').read_text(encoding='utf-8'))
node_meta = json.loads(Path(str(node_index) + '.meta.json').read_text(encoding='utf-8'))
if source['osmPbfSha256'] != node_meta.get('pbfSha256'):
    raise RuntimeError('Node index belongs to a different OSM extract')
grid = source['grid']
rows = json.loads((root / 'baseline-relation-comparison.json').read_text(encoding='utf-8'))['rows']
unprepared = {x['id'] for x in rows if x['status'] != 'prepared_for_overlay'}
blocked_file = root / 'overlay-blocked.jsonl'
if blocked_file.exists():
    old_ids = {x['id'] for x in rows}
    with blocked_file.open(encoding='utf-8') as source_lines:
        unprepared.update(row['id'] for line in source_lines if line.strip()
                          for row in [json.loads(line)] if row['id'] in old_ids)
def lines(name):
    with (root / name).open(encoding='utf-8') as source:
        for line in source:
            if line.strip():
                yield json.loads(line)
relations = {r['id']: r for r in lines('building-relations.jsonl') if r['id'] in unprepared}
ways_needed = {m['id'] for r in relations.values() for m in r['members'] if m['type'] == 'way' and m['role'] in ('outer', '')}
ways = {w['id']: w for w in lines('member-ways.jsonl') if w['id'] in ways_needed and (w['tags'].get('building') or w['tags'].get('building:part'))}
db = sqlite3.connect(str(database))
expected_baseline = os.environ.get('SCENE_RELATION_FALLBACK_BASE_HASH')
metadata = dict(db.execute('SELECT key,value FROM meta'))
if not expected_baseline or metadata.get('releaseHash') != expected_baseline or metadata.get('relationFallbackMode') != 'true' or not metadata.get('indexComplete'):
    raise RuntimeError('Original release index is missing or mismatched')
dtype = np.dtype([('id', '<u8'), ('lat', '<i4'), ('lng', '<i4')])
nodes = np.memmap(node_index, dtype=dtype, mode='r')
results = []
for rid, rel in relations.items():
    outer = [ways[m['id']] for m in rel['members'] if m['type'] == 'way' and m['role'] in ('outer', '') and m['id'] in ways]
    if not outer:
        continue
    fragments = [json.loads(r[0]) for r in db.execute('SELECT payload FROM relation_pieces WHERE relation_id=?', (rid,))]
    try:
        old = unary_union([Polygon([(p[1], p[0]) for p in b['polygon']]) for b in fragments])
        polygons = list(old.geoms) if old.geom_type == 'MultiPolygon' else [old]
        holes = [Polygon(ring) for polygon in polygons if polygon.geom_type == 'Polygon' for ring in polygon.interiors]
        for way in outer:
            refs = np.asarray(way['refs'], dtype=np.uint64)
            idx = np.searchsorted(nodes['id'], refs)
            if len(refs) < 4 or np.any(idx >= len(nodes)) or np.any(nodes['id'][idx] != refs):
                continue
            coords = nodes[idx]
            poly = Polygon([(float(p['lng']) / 1e7, float(p['lat']) / 1e7) for p in coords])
            if not poly.is_valid or poly.is_empty:
                continue
            filled = sum(poly.intersection(hole).area for hole in holes)
            if filled > 1e-18:
                outer_shapes = [Polygon(p.exterior) for p in polygons if p.geom_type == 'Polygon']
                error = min((poly.symmetric_difference(p).area / max(poly.area, p.area) for p in outer_shapes), default=None)
                lat, lon = float(coords['lat'].mean()) / 1e7, float(coords['lng'].mean()) / 1e7
                scale = math.pi / 180 * 6371000 / 5000
                key = f"{math.floor((lon - grid['lngOrigin']) * scale * grid['cosLat'])}:{math.floor((lat - grid['latOrigin']) * scale)}"
                results.append({'relation': rid, 'way': way['id'], 'holes': len(holes), 'filledAreaDegrees2': filled,
                                'relativeExteriorDifference': error, 'closed': bool(refs[0] == refs[-1]), 'wayTileKey': key,
                                'wayPolygon': [[float(p['lat']) / 1e7, float(p['lng']) / 1e7] for p in coords],
                                'wayTags': way['tags'], 'relationTags': rel['tags']})
    except Exception as error:
        results.append({'relation': rid, 'error': str(error)})
out = {'unpreparedRelations': len(unprepared), 'unpreparedStillBuildingCandidates': len(relations),
       'potentialCourtyardFillOrErrors': len(results), 'details': results}
(root / 'fallback-overlap-audit.json').write_text(json.dumps(out, indent=2), encoding='utf-8')
print(json.dumps({k: v for k, v in out.items() if k != 'details'}))
