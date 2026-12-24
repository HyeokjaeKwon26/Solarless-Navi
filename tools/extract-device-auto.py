"""Offline companion to replay-device-auto.cjs. Region-sized PBF, in memory.

Each bit denotes one independent window. Sharing the PBF scan never shares
additional streets, nodes, or restrictions between simulation windows.
"""
import json
import math
import sys
import osmium

filename = sys.argv[1]
jobs = json.load(sys.stdin.buffer)
if not 1 <= len(jobs) <= 32 or any(not 1 <= len(job['boxes']) <= 32 for job in jobs):
    raise ValueError('Invalid replay windows')

grid = {}
for index, job in enumerate(jobs):
    for box in job['boxes']:
        s, w, n, e = box
        if not (-76 <= s < n <= 76 and -180 <= w < e <= 180 and n - s < .1 and e - w < .1):
            raise ValueError('Invalid replay area')
        for y in range(math.floor(s * 1000), math.floor(n * 1000) + 1):
            for x in range(math.floor(w * 1000), math.floor(e * 1000) + 1):
                grid.setdefault((y, x), []).append((box, 1 << index))


def window_mask(lat, lon):
    mask = 0
    for (s, w, n, e), bit in grid.get((math.floor(lat * 1000), math.floor(lon * 1000)), ()):
        if s <= lat <= n and w <= lon <= e:
            mask |= bit
    return mask


def way_data(way):
    return dict(type='way', id=way.id, nodes=[n.ref for n in way.nodes], tags=dict(way.tags))


# Match AutoRoads.query rather than including every footpath and bike path.
motor = ('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified',
         'residential', 'living_street', 'service')
keys = [('highway', k + suffix) for k in motor for suffix in ('', '_link')]
ways, roads, nodes, restrictions, members = {}, {}, {}, {}, {}
processor = (osmium.FileProcessor(filename).with_locations('sparse_mem_array')
             .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
             .with_filter(osmium.filter.TagFilter(*keys)))
for way in processor:
    mask = 0
    for ref in way.nodes:
        if ref.location.valid():
            mask |= window_mask(ref.lat, ref.lon)
    if mask:
        ways[way.id] = way_data(way)
        roads[way.id] = mask
del processor


class Restrictions(osmium.SimpleHandler):
    def relation(self, relation):
        if not relation.tags.get('type', '').startswith('restriction'):
            return
        mask = 0
        for m in relation.members:
            if m.type == 'w':
                mask |= roads.get(m.ref, 0)
        if not mask:
            return
        types = {'n': 'node', 'w': 'way', 'r': 'relation'}
        parts = [dict(type=types[m.type], ref=m.ref, role=m.role) for m in relation.members]
        restrictions[relation.id] = (mask, dict(type='relation', id=relation.id,
                                               tags=dict(relation.tags), members=parts))
        for m in relation.members:
            if m.type == 'w':
                members[m.ref] = members.get(m.ref, 0) | mask


class MemberWays(osmium.SimpleHandler):
    def way(self, way):
        ways[way.id] = way_data(way)


class Coordinates(osmium.SimpleHandler):
    def node(self, node):
        data = dict(type='node', id=node.id, lat=node.location.lat, lon=node.location.lon)
        if len(node.tags):
            data['tags'] = dict(node.tags)
        nodes[node.id] = data


def node_ids(ids, relations):
    return ({n for w in ids for n in ways[w]['nodes']} |
            {m['ref'] for r in relations for m in r['members'] if m['type'] == 'node'})


def fill():
    ids = node_ids(ways, [r for _, r in restrictions.values()])
    missing = ids - nodes.keys()
    if missing:
        Coordinates().apply_file(filename, filters=[osmium.filter.IdFilter(missing)])
    if ids - nodes.keys():
        raise ValueError('Incomplete node data')


Restrictions().apply_file(filename)
missing_ways = members.keys() - ways.keys()
if missing_ways:
    MemberWays().apply_file(filename, filters=[osmium.filter.IdFilter(missing_ways)])
fill()

# Sites are optional. Only include outlines sharing an eligible road node.
site_mask = sum(1 << i for i, job in enumerate(jobs) if job['sites'])
entrances, sites = {}, {}
for wid, mask in roads.items():
    if not mask & site_mask:
        continue
    for nid in ways[wid]['nodes']:
        t = nodes[nid].get('tags', {})
        gate = 'entrance' in t or t.get('barrier') == 'entrance'
        cars = t.get('motor_vehicle') == 'yes' or t.get('motorcar') == 'yes'
        if t.get('amenity') == 'parking_entrance' or (gate and cars):
            entrances[nid] = entrances.get(nid, 0) | (mask & site_mask)


class Sites(osmium.SimpleHandler):
    def way(self, way):
        if not way.is_closed() or len(way.nodes) > 128 or 'highway' in way.tags:
            return
        if 'building' not in way.tags and way.tags.get('amenity') not in ('parking', 'fuel'):
            return
        mask = 0
        for n in way.nodes:
            mask |= entrances.get(n.ref, 0)
        if mask:
            sites[way.id] = mask
            ways[way.id] = way_data(way)


if entrances:
    Sites().apply_file(filename, filters=[osmium.filter.KeyFilter('building', 'amenity')])
    fill()

reader = osmium.io.Reader(filename)
as_of = reader.header().get('osmosis_replication_timestamp')
reader.close()
for index in range(len(jobs)):
    bit = 1 << index
    ids = {w for table in (roads, members, sites) for w, mask in table.items() if mask & bit and w in ways}
    rels = [r for mask, r in restrictions.values() if mask & bit]
    elements = [nodes[n] for n in sorted(node_ids(ids, rels))] + [ways[w] for w in sorted(ids)] + rels
    print(json.dumps(dict(elements=elements, asOf=as_of), separators=(',', ':')), flush=True)
