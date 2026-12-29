"""Extract directed OSM road segments crossing a .01 degree grid for prefetch.

Run with Python 3.11+, osmium 4.4 and numpy. Example from the project root:
  python tools/extract-grid124.py kr dist-release/ui79/osm/KR.osm.pbf dist-release/qa124/raw

The .bin consists of packed <iiiiB records (x1, y1, x2, y2 in E7, flags).
Bits 1/2 are forward/reverse, 4 is major, 8 is motorway or trunk (links included).
Interior geometry, barriers and turn restrictions are omitted. Never route on it.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import tempfile
import time

import numpy as np
import osmium

REGIONS = {
    'kr': 'asia/south-korea',
    'ne': 'north-america/us-northeast',
    'midwest': 'north-america/us-midwest',
    'south': 'north-america/us-south',
    'west': 'north-america/us-west',
    'ak': 'north-america/us/alaska',
    'hi': 'north-america/us/hawaii',
}
CLASSES = ('motorway', 'trunk', 'primary', 'secondary', 'tertiary',
           'unclassified', 'residential', 'living_street')
HIGHWAYS = {name + link: (12 if idx < 2 else 4 if idx < 4 else 0)
            for idx, name in enumerate(CLASSES) for link in ('', '_link')}
RECORD = np.dtype([('start', '<i4', 2), ('end', '<i4', 2), ('flags', 'u1')])
CELL = 100000


def classify(tags):
    """Same eligibility and direction rules as build-road-atlas.py."""
    if tags.get('area') == 'yes':
        return 'area'
    if any('conditional' in k for k in tags):
        return 'conditional'
    access = (tags.get('motorcar') or tags.get('motor_vehicle')
              or tags.get('vehicle') or tags.get('access'))
    if access and access not in ('yes', 'permissive', 'designated'):
        return 'access'
    one = (tags.get('oneway:motorcar') or tags.get('oneway:motor_vehicle')
           or tags.get('oneway'))
    if one and one not in ('yes', '1', 'true', 'no', '0', 'false', '-1'):
        return 'oneway'
    h = tags['highway']
    back = one in ('no', '0', 'false', '-1') or (
        not one and tags.get('junction') != 'roundabout' and h != 'motorway')
    return HIGHWAYS[h] | int(one != '-1') | (2 * back)


def crossings(coords, lengths, flags):
    # WKB is in degrees. Round back to OSM E7 before flooring negative cells.
    points = np.rint(np.frombuffer(coords, '<f8').reshape(-1, 2) * 1e7).astype('<i4')
    ends = np.cumsum(lengths) - 1
    if len(points) != ends[-1] + 1:
        raise ValueError('WKB length mismatch')
    cells = points // CELL
    mask = (cells[1:, 0] != cells[:-1, 0]) | (cells[1:, 1] != cells[:-1, 1])
    mask[ends[:-1]] = False  # never join the end of one way to the next way
    idx = np.flatnonzero(mask)
    records = np.empty(len(idx), RECORD)
    records['start'] = points[idx]
    records['end'] = points[idx + 1]
    records['flags'] = np.asarray(flags, 'u1')[np.searchsorted(ends, idx)]
    return records


def extract(area, source, stream, storage):
    start = time.monotonic()
    tags = [('highway', h) for h in HIGHWAYS]
    # Let all nodes into the index. Avoid looking up nodes of non-road ways.
    processor = osmium.FileProcessor(source, osmium.osm.NODE | osmium.osm.WAY,
                                    osmium.io.ThreadPool(3, 6))
    stamp = processor.header.get('osmosis_replication_timestamp')
    if not stamp:
        raise ValueError('Missing PBF timestamp')
    processor.with_filter(osmium.filter.TagFilter(*tags).enable_for(osmium.osm.WAY))
    processor.with_filter(osmium.NodeLocationsForWays(osmium.index.create_map(storage)))
    processor.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
    geom = osmium.geom.WKBFactory()
    classes, excluded, directions = Counter(), Counter(), Counter()
    count = segments = written = 0
    coords, lengths, flags = bytearray(), [], []

    def flush():
        if not flags:
            return 0
        records = crossings(coords, lengths, flags)
        stream.write(records.tobytes())
        coords.clear()
        lengths.clear()
        flags.clear()
        return len(records)

    print(area, stamp, 'loading nodes', flush=True)
    for way in processor:
        if count % 250000 == 0:
            print(area, 'ways', count, 'crossings', written, 'elapsed',
                  round(time.monotonic() - start, 1), flush=True)
        count += 1
        n = len(way.nodes)
        if n < 2:
            excluded['short'] += 1
            continue
        t = dict(way.tags)
        f = classify(t)
        if isinstance(f, str):
            excluded[f] += 1
            continue
        wkb = geom.create_linestring(way.nodes, osmium.geom.ALL)
        if not wkb.startswith('0102000000') or len(wkb) != 18 + 32*n:
            raise ValueError(f'Invalid line geometry on way {way.id}')
        coords.extend(bytes.fromhex(wkb[18:]))
        lengths.append(n)
        flags.append(f)
        classes[t['highway']] += 1
        directions[f & 3] += 1
        segments += n - 1
        if len(coords) >= 4 * 1024 * 1024:
            written += flush()
    written += flush()
    if not written or count != sum(classes.values()) + sum(excluded.values()):
        raise ValueError('Empty or inconsistent extract')
    return dict(area=area, osmTimestamp=stamp, candidateWays=count,
                acceptedWays=sum(classes.values()), waysByClass=dict(classes),
                skippedWays=dict(excluded), waysByDirection=dict(directions),
                acceptedSegments=segments, crossingSegments=written)


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def write_metadata(path, info):
    info['sourcePage'] = f"https://download.geofabrik.de/{REGIONS[info['area']]}.html"
    path.write_text(json.dumps(info, indent=2, sort_keys=True) + '\n', encoding='utf-8', newline='\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('area', choices=REGIONS)
    parser.add_argument('pbf', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--memory', action='store_true', help='Keep sparse node index in memory for small areas')
    args = parser.parse_args()
    out, area = args.out, args.area
    original = args.pbf.stat()
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=area+'-', dir=out) as scratch:
        tmp = Path(scratch)
        # libosmium owns the temp file. On Windows a named sparse_file_array
        # remains locked until process exit, even after LocationTable.clear().
        storage = 'sparse_mem_array' if args.memory else 'sparse_file_array'
        raw = tmp / (area + '.bin')
        with raw.open('wb') as stream:
            info = extract(area, args.pbf, stream, storage)
        info.update(source=args.pbf.name, sourceBytes=original.st_size,
                    sourceSHA256=digest(args.pbf), attribution='© OpenStreetMap contributors, ODbL 1.0 via Geofabrik',
                    bytes=raw.stat().st_size, sha256=digest(raw))
        current = args.pbf.stat()
        if (current.st_size, current.st_mtime_ns) != (original.st_size, original.st_mtime_ns):
            raise ValueError('PBF changed during extraction')
        if info['bytes'] != 17 * info['crossingSegments']:
            raise ValueError('Bad record length')
        meta = tmp / (area + '.json')
        write_metadata(meta, info)
        raw.replace(out/raw.name)
        meta.replace(out/meta.name)
        print(json.dumps(info), flush=True)


if __name__ == '__main__':
    main()
