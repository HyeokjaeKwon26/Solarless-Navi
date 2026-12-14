"""Extract directed OSM driving controls into independent ODbL cells. Requires pyosmium."""
import argparse
import hashlib
import json
import math
import zlib
from collections import defaultdict
from pathlib import Path

import osmium as osm

KINDS = ['signal', 'stop', 'yield', 'all', 'rail', 'bump', 'school', 'noRed',
         'round', 'bus', 'noEntry', 'priority', 'priorityEnd', 'emissions', 'oneWay']
ROAD = set('motorway trunk primary secondary tertiary residential unclassified living_street service'.split())
SIGN = {'US:R10-11': 'noRed', 'US:R10-11A': 'noRed', 'US:R10-11B': 'noRed',
        'US:S1-1': 'school', 'GB:602': 'yield', 'JP:330': 'stop', 'JP:303': 'noEntry',
        'DE:306': 'priority', 'DE:307': 'priorityEnd', 'DE:270.1': 'emissions', 'DE:205': 'yield',
        'JP:326': 'oneWay', 'KR:330': 'bus'}


def classify(tags):
    h = tags.get('highway')
    if h == 'stop':
        return 'all' if tags.get('stop') == 'all' else 'stop'
    if h == 'traffic_signals':
        return 'signal'
    if h == 'give_way':
        return 'yield'
    if h == 'mini_roundabout':
        return 'round'
    if tags.get('railway') == 'level_crossing':
        return 'rail'
    if tags.get('traffic_calming') in ('bump', 'hump', 'table', 'cushion'):
        return 'bump'
    return SIGN.get(tags.get('traffic_sign'))


def approaches(kind, tags, links):
    # Forward/backward refer to way order, not to the compass bearing of the plate.
    if tags.get('stop') == 'minor' or tags.get('traffic_signals') in ('blink_mode', 'emergency'):
        return []
    direction = tags.get(tags.get('highway', '') + ':direction') or tags.get('direction')
    if direction not in (None, 'forward', 'backward', 'both'):
        return []
    if kind in ('noEntry', 'priority', 'priorityEnd', 'oneWay', 'bus', 'noRed', 'emissions') and direction not in ('forward', 'backward'):
        return []
    if kind in ('stop', 'yield') and not direction and any(not e[2] for e in links):
        return []
    if kind in ('stop', 'yield') and len({e[0] for e in links}) > 1:
        return []
    return [(n, major) for n, order, _, major in links if direction in (None, 'both', order)]


def extract(path, cells):
    tags = {}
    for n in osm.FileProcessor(path, osm.osm.NODE).with_filter(osm.filter.KeyFilter('highway', 'railway', 'traffic_sign', 'traffic_calming')):
        k = classify(n.tags)
        if k:
            tags[n.id] = (k, dict(n.tags))
    adj = defaultdict(list)
    for w in osm.FileProcessor(path, osm.osm.WAY).with_filter(osm.filter.KeyFilter('highway')):
        h = w.tags['highway'].removesuffix('_link')
        if h not in ROAD or w.tags.get('motorcar', w.tags.get('motor_vehicle', w.tags.get('access'))) in ('no', 'private'):
            continue
        direction = w.tags.get('oneway', 'yes' if h == 'motorway' or w.tags.get('junction') == 'roundabout' else 'no')
        ids = [v.ref for v in w.nodes]
        for i, ref in enumerate(ids):
            if ref not in tags:
                continue
            major = int(h in ('motorway', 'trunk', 'primary', 'secondary'))
            if i and direction != '-1':
                adj[ref].append((ids[i-1], 'forward', direction in ('yes', '1', 'true'), major))
            if i+1 < len(ids) and direction not in ('yes', '1', 'true'):
                adj[ref].append((ids[i+1], 'backward', direction == '-1', major))
    links = {ref: approaches(*tags[ref], neighbors) for ref, neighbors in adj.items()}
    needed = {v for pairs in links.values() for v, _ in pairs} | set(links)
    xy = {n.id: (n.location.lon, n.location.lat) for n in osm.FileProcessor(path, osm.osm.NODE).with_filter(osm.filter.IdFilter(list(needed)))}
    count = 0
    for ref, pairs in links.items():
        x, y = xy[ref]
        angles = set()
        for v, major in pairs:
            if v not in xy:
                continue
            dx, dy = (x-xy[v][0])*math.cos(math.radians(y)), y-xy[v][1]
            if math.hypot(dx, dy)*111195 >= 1:
                angles.add(round(math.degrees(math.atan2(dx, dy))) % 360 + 360*major)
        if angles:
            a, b = round(x*1e6), round(y*1e6)
            key = f'{a//500000}_{b//500000}'
            cells[key].add((a, b, KINDS.index(tags[ref][0]), *sorted(angles)))
            count += 1
    with osm.io.Reader(str(path)) as file:
        stamp = file.header().get('osmosis_replication_timestamp')
    with path.open('rb') as fd:
        digest = hashlib.file_digest(fd, 'sha256').hexdigest()
    print(path.name, stamp, count, flush=True)
    return dict(source=path.name, timestamp=stamp or None, sha256=digest, nodes=count)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--extend', action='store_true', help='Retain previous, non-overlapping extracts')
    parser.add_argument('output', type=Path)
    parser.add_argument('sources', nargs='+', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    cells = defaultdict(set)
    meta = [extract(path, cells) for path in args.sources]
    previous = json.loads((args.output/'controls.json').read_text(encoding='utf-8')) if args.extend else {}
    entries = previous.get('entries', {})
    meta = previous.get('sources', []) + meta
    if set(entries).intersection(cells):
        raise ValueError('Overlapping cells require a combined rebuild')
    for key, data in sorted(cells.items()):
        raw = json.dumps(sorted(data), separators=(',', ':')).encode()
        body = zlib.compress(raw, 9)
        file = args.output / ('controls-'+key+'.bin')
        file.write_bytes(body)
        entries[key] = [len(body), hashlib.sha256(body).hexdigest(), len(data)]
    index = dict(tag='road-controls-v1', entries=entries)
    js = 'globalThis.ControlIndex='+json.dumps(index, separators=(',', ':'))+';\n'
    Path('js/control-index.js').write_text(js, encoding='utf-8')
    manifest = dict(attribution='© OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright',
                    kinds=KINDS, sources=meta, **index)
    (args.output/'controls.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
