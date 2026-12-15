"""Build independent, directional ODbL speed hump tiles from Geofabrik / BBBike PBFs.
First run extract on each input; then pack all the generated *.points.json files.
"""
import argparse
from collections import Counter, defaultdict
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import zlib
import osmium as osm

spec = importlib.util.spec_from_file_location("controls", Path(__file__).with_name("build-road-controls.py"))
controls = importlib.util.module_from_spec(spec)
spec.loader.exec_module(controls)
TYPES = ['bump', 'hump', 'table', 'cushion', 'crossing']


def extract(path, out, name):
    tags = {}
    for n in osm.FileProcessor(path, osm.osm.NODE).with_filter(osm.filter.KeyFilter('traffic_calming')):
        values = n.tags.get('traffic_calming', '').split(';')
        kind = next((x.strip() for x in values if x.strip() in TYPES[:4]), None)
        if not kind:
            continue
        if kind == 'table' and (n.tags.get('highway') == 'crossing' or n.tags.get('crossing') not in (None, 'no')):
            kind = 'crossing'
        tags[n.id] = (kind, dict(n.tags), n.location.lon, n.location.lat)
    print(name, 'candidate nodes', len(tags), flush=True)
    adj = defaultdict(list)
    for w in osm.FileProcessor(path, osm.osm.WAY).with_filter(osm.filter.KeyFilter('highway')):
        h = w.tags['highway'].removesuffix('_link')
        if h not in controls.ROAD or w.tags.get('motorcar', w.tags.get('motor_vehicle', w.tags.get('access'))) in ('private', 'no'):
            continue
        ids = [v.ref for v in w.nodes]
        for i, ref in enumerate(ids):
            if ref not in tags:
                continue
            d = w.tags.get('oneway', 'yes' if h == 'motorway' or w.tags.get('junction') == 'roundabout' else 'no')
            major = int(h in ('motorway', 'trunk', 'primary', 'secondary'))
            if i and d != '-1':
                adj[ref].append((ids[i-1], 'forward', True, major))
            if i+1 < len(ids) and d not in ('yes', '1', 'true'):
                adj[ref].append((ids[i+1], 'backward', True, major))
    edges = {k: controls.approaches('bump', tags[k][1], v) for k, v in adj.items()}
    needed = {v for pairs in edges.values() for v, _ in pairs}
    xy = {n.id: (n.location.lon, n.location.lat) for n in osm.FileProcessor(path, osm.osm.NODE).with_filter(osm.filter.IdFilter(list(needed)))}
    rows = {}
    for ref, pairs in edges.items():
        kind, _, x, y = tags[ref]
        angles = set()
        for v, major in pairs:
            if v not in xy:
                continue
            dx, dy = (x-xy[v][0])*math.cos(math.radians(y)), y-xy[v][1]
            if math.hypot(dx, dy)*111195 >= 1:
                angles.add(round(math.degrees(math.atan2(dx, dy))) % 360 + 360*major)
        if angles:
            rows[ref] = [round(x*1e6), round(y*1e6), TYPES.index(kind), *sorted(angles)]
    with osm.io.Reader(str(path)) as src:
        stamp = src.header().get('osmosis_replication_timestamp')
    with path.open('rb') as fd:
        digest = hashlib.file_digest(fd, 'sha256').hexdigest()
    obj = dict(region=name, timestamp=stamp, sha256=digest, nodes=len(rows), rows=rows)
    (out/(name+'.points.json')).write_text(json.dumps(obj, separators=(',', ':')), encoding='utf-8')
    print(name, stamp, len(rows), flush=True)


def pack(sources, out, tag):
    records, meta, rank = {}, [], {}
    for path in sources:
        part = json.loads(path.read_bytes())
        rows = part.pop('rows')
        meta.append(part)
        # City and country extracts overlap. A smaller, older extract must
        # never replace a more recently surveyed copy of the same node.
        stamp = (part['timestamp'] or '', part['region'])
        for ref, row in rows.items():
            if ref not in rank or stamp > rank[ref]:
                rank[ref] = stamp
                records[ref] = row
    cells = defaultdict(set)
    for row in records.values():
        cells[f'{row[0]//4000000}_{row[1]//4000000}'].add(tuple(row))
    entries, totals = {}, Counter()
    for key, rows in sorted(cells.items()):
        data = zlib.compress(json.dumps(sorted(rows), separators=(',', ':')).encode(), 9)
        (out/f'humps-{key}.bin').write_bytes(data)
        entries[key] = [len(data), hashlib.sha256(data).hexdigest(), len(rows)]
        totals.update(TYPES[r[2]] for r in rows)
    index = dict(tag=tag, entries=entries)
    (out/'humps.json').write_text(json.dumps(dict(attribution='© OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright',
        types=TYPES, totals=totals, sources=meta, **index), indent=2, ensure_ascii=False), encoding='utf-8')
    Path('js/hump-index.js').write_text('globalThis.HumpIndex='+json.dumps(index, separators=(',', ':'))+';\n',encoding='utf-8')
    print(len(meta), len(entries), sum(totals.values()), totals, sum(a[0] for a in entries.values()), max(a[0] for a in entries.values()))


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['extract', 'pack'])
    ap.add_argument('out', type=Path)
    ap.add_argument('inputs', type=Path, nargs='+')
    ap.add_argument('--name')
    ap.add_argument('--tag', default='speed-humps-v1')
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    if args.mode == 'extract':
        for p in args.inputs:
            extract(p, args.out, args.name or p.name.split('.')[0])
    else:
        pack(args.inputs, args.out, args.tag)
