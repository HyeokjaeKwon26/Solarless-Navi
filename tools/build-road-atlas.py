"""Build a directional reachability atlas for MA download planning only.

Usage: python tools/build-road-atlas.py state.osm.pbf OUT [--benchmark OD.json]
Requires osmium, numpy and scipy. Give each changed snapshot its own --tag.
Do not reuse this representation for navigation: interior shape points, turn
relations and barrier nodes are omitted. OSM attribution is emitted with data.
"""
import argparse
from array import array
import gzip
import heapq
import hashlib
import json
from pathlib import Path
import re
import struct

import numpy as np
import osmium
from scipy.sparse import csr_matrix, vstack, hstack
from scipy.sparse.csgraph import dijkstra

CELL = 5000
CLASSES = ('motorway', 'trunk', 'primary', 'secondary', 'tertiary',
           'unclassified', 'residential', 'living_street')
CHUNK = 240 * 1024


def roads(pbf):
    """Rebuild from one extract. Keep the 1.3.122 experiment's sampling frame."""
    tags = [('highway', h + suffix) for h in CLASSES for suffix in ('', '_link')]
    reader = (osmium.FileProcessor(pbf).with_locations('sparse_mem_array')
              .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
              .with_filter(osmium.filter.TagFilter(*tags)))
    index = {}
    xs, ys, refs, offsets, flags = map(array, 'iiIIB')
    for way in reader:
        t = dict(way.tags)
        if len(way.nodes) < 2 or t.get('area') == 'yes' or any('conditional' in k for k in t):
            continue
        access = t.get('motorcar') or t.get('motor_vehicle') or t.get('vehicle') or t.get('access')
        if access and access not in ('yes', 'permissive', 'designated'):
            continue
        one = t.get('oneway:motorcar') or t.get('oneway:motor_vehicle') or t.get('oneway')
        if one and one not in ('yes', 'true', '1', 'no', '0', 'false', '-1'):
            continue
        back = one in ('no', '0', 'false', '-1') or (
            not one and t.get('junction') != 'roundabout' and t['highway'] != 'motorway')
        major = t['highway'].removesuffix('_link') in CLASSES[:4]
        offsets.append(len(refs))
        flags.append(int(major) + 4 * (one != '-1') + 8 * back)
        for pt in way.nodes:
            vertex = index.get(pt.ref)
            if vertex is None:
                vertex = len(index)
                index[pt.ref] = vertex
                xs.append(pt.location.x)
                ys.append(pt.location.y)
            refs.append(vertex)
    del reader, index
    r = np.asarray(refs)
    x, y = [np.asarray(a, dtype=np.float64) * 1e-7 for a in (xs, ys)]
    starts = np.asarray(offsets)
    ends = np.r_[starts[1:] - 1, len(r) - 1]
    keep = np.bincount(r) > 1
    keep[r[starts]] = keep[r[ends]] = True
    slots = np.flatnonzero(keep[r])
    segments = 111195 * np.hypot(
        np.diff(x[r]) * np.cos(np.radians((y[r][1:] + y[r][:-1]) * .5)), np.diff(y[r]))
    lengths = np.diff(np.r_[0, np.cumsum(segments)][slots])
    flags = np.asarray(flags)[np.searchsorted(starts, slots[:-1], side='right') - 1]
    ok = (~np.isin(slots[:-1], ends)) & (lengths > 0)
    idx = np.cumsum(keep).astype(np.int32) - 1
    u, v = idx[r[slots[:-1][ok]]], idx[r[slots[1:][ok]]]
    f, lengths = flags[ok], lengths[ok]
    a, b = f & 4 != 0, f & 8 != 0
    return (x[keep], y[keep], np.r_[u[a], v[b]], np.r_[v[a], u[b]],
            np.r_[lengths[a], lengths[b]], np.r_[f[a], f[b]])


def sample(path, graph, x, y, u, v, flags):
    """Frozen pair selection and independent full-graph distances, never shipped."""
    n, rng = len(x), np.random.default_rng(122912)
    nodes = np.flatnonzero((np.bincount(u, minlength=n) >= 3) &
                           (np.bincount(v, minlength=n) >= 3))
    priority = np.bincount(u[flags & 1 != 0], minlength=n) > 0
    pool = nodes[~priority[nodes]]
    pairs = []
    for i in rng.choice(pool, 20, replace=False):
        air = 111195 * np.hypot((x-x[i])*np.cos(np.radians((y+y[i])*.5)), y-y[i])
        eligible = pool[(air[pool] >= 50000) & (air[pool] <= 200000)]
        best, prev = dijkstra(graph, indices=i, return_predecessors=True)
        for j in rng.choice(eligible, 10, replace=False):
            line = []
            if np.isfinite(best[j]):
                k = j
                while k != i:
                    line.append([x[k], y[k]])
                    k = prev[k]
                    if k < 0:
                        raise ValueError('Missing reference path')
                line.append([x[i], y[i]])
                line.reverse()
            pairs.append(dict(start=[x[i], y[i]], end=[x[j], y[j]], airM=air[j],
                              expectedM=best[j] if line else None, referenceLine=line))
    path.write_text(json.dumps(pairs, allow_nan=False), encoding='utf8')


def pack(key, points, graph, port_ids=None):
    """Record header followed by aligned typed arrays. Targets are row-local."""
    n, m = graph.shape[0], graph.nnz
    if n > 65535 or not n or not np.all(graph.data > 0) or not np.isfinite(graph.data).all():
        raise ValueError('unrepresentable cell or invalid cost')
    out = bytearray(struct.pack('<4I', key, n, m, 0))
    out.extend(points.astype('<i4').tobytes())
    if port_ids is not None:
        out.extend(port_ids.astype('<i4').tobytes())
    out.extend(graph.indptr.astype('<u4').tobytes())
    out.extend(graph.indices.astype('<u2').tobytes())
    out.extend(bytes(-len(out) % 8))
    out.extend(graph.data.astype('<f8').tobytes())
    return out


def transit(local, terminals):
    """Distance-preserving subgraph between the boundary vertices of one cell.

    Find the directed arcs on at least one cheapest path between each pair.
    An original terminal stops the search. A synthetic copy starts it, so
    paths via other terminals are reconstructed as a sequence of shortcuts.
    """
    n = local.shape[0]
    p = np.flatnonzero(terminals)
    if len(p) < 2:
        return [], [], []
    inner = local.copy()
    for z in p:
        inner.data[inner.indptr[z]:inner.indptr[z+1]] = 0
    inner.eliminate_zeros()
    ext = vstack([inner, local[p, :]], format='csr')
    ext = hstack([ext, csr_matrix((ext.shape[0], len(p)))], format='csr')
    costs, pred = dijkstra(ext, indices=n+np.arange(len(p)), return_predecessors=True)
    a, b = np.where(np.isfinite(costs[:, p]) & ~np.eye(len(p), dtype=bool))
    if not len(b):
        return [], [], []
    b = p[b]
    pairs = []
    while len(b):
        prev = pred[a, b]
        remaining = prev < n
        # Synthetic source k maps back to original terminal p[k].
        row = np.where(remaining, prev, p[np.maximum(0, prev-n)])
        pairs.append(row.astype(np.int64)*n + b)
        a, b = a[remaining], prev[remaining]
    aa, bb = np.divmod(np.unique(np.concatenate(pairs)), n)
    weights = np.asarray(local[aa, bb]).ravel()
    outgoing, incoming, heap = {}, {}, []
    for i, j, cost in zip(aa.tolist(), bb.tolist(), weights.tolist()):
        outgoing.setdefault(i, {})[j] = cost
        incoming.setdefault(j, {})[i] = cost

    # Collapse pass-through nodes but keep hubs where all-to-all edges
    # would be more expensive than retaining the vertex in the overlay.
    def expansion(i):
        left = incoming.get(i, {})
        right = outgoing.get(i, {})
        loops = sum(j in right for j in left)
        return len(left)*len(right) - loops - len(left) - len(right)

    def queue(i):
        if not terminals[i]:
            heapq.heappush(heap, (expansion(i), i))

    for i in outgoing:
        queue(i)
    while heap:
        score, i = heapq.heappop(heap)
        if score > 4:
            break
        if i not in outgoing or score != expansion(i):
            continue
        left, right = incoming.pop(i), outgoing.pop(i)
        for j, v in left.items():
            del outgoing[j][i]
            for k, w in right.items():
                if j != k and outgoing[j].get(k, np.inf) > v+w:
                    outgoing[j][k] = incoming[k][j] = v+w
        for k in right:
            del incoming[k][i]
        for j in set(left) | set(right):
            queue(j)
    rows, cols, values = [], [], []
    for i, neighbors in outgoing.items():
        for j, cost in neighbors.items():
            rows.append(i)
            cols.append(j)
            values.append(cost)
    return rows, cols, values


def assemble(graph, x, y):
    """Retain all directed cut arcs and decompose local paths via visible hubs."""
    cells = (np.floor(x*82000/CELL) + np.floor(y*111195/CELL)*100000).astype(np.int64)
    points = np.rint(np.stack([x, y], axis=1)*1e7).astype(np.int32)
    ii, jj = graph.nonzero()
    crossing = cells[ii] != cells[jj]
    i, j = ii[crossing], jj[crossing]
    boundary = np.zeros(len(x), bool)
    boundary[i] = boundary[j] = True
    order = np.argsort(cells, kind='stable')
    rows, cols, weights = [i], [j], [np.asarray(graph[i, j]).ravel()]
    parts = []
    for nodes in np.split(order, np.flatnonzero(np.diff(cells[order]))+1):
        key = int(cells[nodes[0]])
        local = graph[nodes, :][:, nodes].tocsr()
        parts.append((key, nodes, local))
        a, b, cost = transit(local, boundary[nodes])
        if a:
            rows.append(nodes[a])
            cols.append(nodes[b])
            weights.append(np.asarray(cost))
    a, b = np.concatenate(rows), np.concatenate(cols)
    ports = np.unique(np.r_[a, b])
    port = np.full(len(x), -1, np.int32)
    port[ports] = np.arange(len(ports))
    core = csr_matrix((np.concatenate(weights), (port[a], port[b])),
                      shape=(len(ports), len(ports)))
    detail = [(key, pack(key, points[nodes], local, port[nodes]))
              for key, nodes, local in parts]
    return pack(0, points[ports], core), detail, len(ports), core.nnz


def write_asset(folder, name, body, kind, count):
    blob = gzip.compress(struct.pack('<4sIII', b'RAT1', kind, count, 0)+body,
                         compresslevel=6, mtime=0)
    # Python 3.12 inherits the host-specific gzip OS field from zlib. Pin
    # the v1 header used by the original Windows build, also on Linux CI.
    blob = blob[:9] + b'\x0a' + blob[10:]
    if len(blob) > 3*1024*1024 or len(body)+16 > 10*1024*1024:
        raise ValueError(f'{name} exceeds bounds: {len(blob)} / {len(body)+16}')
    (folder/name).write_bytes(blob)
    return dict(name=name, bytes=len(blob), sha256=hashlib.sha256(blob).hexdigest())


def changes(previous, meta):
    """Diff pinned payloads outside the published folder. Never mutate an old tag."""
    def files(info):
        entries = [info['index'], *info['parts']]
        mapping = {e['name']: (e['bytes'], e['sha256']) for e in entries}
        if len(entries) != len(mapping) or any(
                not re.fullmatch(r'atlas-ma-1(?:-[0-9]{3})?\.gz', name) or
                not re.fullmatch('[0-9a-f]{64}', sha) or not 0 < size <= 3*1024*1024
                for name, (size, sha) in mapping.items()):
            raise ValueError('Invalid atlas manifest')
        return mapping

    before, after = files(previous) if previous else {}, files(meta)
    if previous and previous['tag'] == meta['tag'] and (
            before != after or previous['sourceSHA256'] != meta['sourceSHA256'] or
            previous['cells'] != meta['cells']):
        raise ValueError('Changed snapshot requires a new release tag')
    updated = sorted(k for k in after if after[k] != before.get(k))
    return dict(tag=meta['tag'], previous=previous.get('tag'), changed=updated,
                removed=sorted(before.keys()-after.keys()),
                unchanged=sorted(after.keys()-set(updated)),
                changedBytes=sum(after[k][0] for k in updated))


def build(args):
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        raise ValueError('Build in an empty directory to exclude stale packs')
    for path in (args.index, args.benchmark, args.changes):
        if path and path.resolve().is_relative_to(out.resolve()):
            raise ValueError('Keep local build and QA files outside the release folder')
    old = json.loads(args.previous.read_text(encoding='utf8')) if args.previous else {}
    with args.pbf.open('rb') as source:
        digest = hashlib.file_digest(source, 'sha256').hexdigest()
    with osmium.io.Reader(str(args.pbf)) as reader:
        stamp = reader.header().get('osmosis_replication_timestamp')
    if not stamp or not re.fullmatch(r'road-atlas-ma-v[1-9][0-9]*', args.tag):
        raise ValueError('Missing source timestamp or invalid release tag')
    x, y, u, v, weights, flags = roads(str(args.pbf))
    # Preserve the minimum, not the sum, when parallel arcs share endpoints.
    order = np.lexsort((weights, v, u))
    src, dst = u[order], v[order]
    chosen = order[np.r_[True, (src[1:] != src[:-1]) | (dst[1:] != dst[:-1])]]
    graph = csr_matrix((weights[chosen], (u[chosen], v[chosen])), shape=(len(x), len(x)))
    if args.benchmark:
        sample(args.benchmark, graph, x, y, u, v, flags)
    root, detail, count, n_edges = assemble(graph, x, y)
    meta = dict(tag=args.tag, sourceUTC=stamp, sourceSHA256=digest, format=1)
    meta['index'] = write_asset(out, 'atlas-ma-1.gz', root, 1, 1)
    meta['parts'], meta['cells'] = [], {}
    batch, n = bytearray(), 0

    def emit():
        name = f"atlas-ma-1-{len(meta['parts']):03}.gz"
        meta['parts'].append(write_asset(out, name, batch, 2, n))

    for key, tile in detail:
        if batch and len(batch)+len(tile) > CHUNK:
            emit()
            batch, n = bytearray(), 0
        meta['cells'][str(key)] = len(meta['parts'])
        batch.extend(tile)
        n += 1
    if batch:
        emit()
    pair = sorted((p['bytes'] for p in meta['parts']), reverse=True)[:2]
    if meta['index']['bytes'] + sum(pair) > 2*1024*1024:
        raise ValueError('Worst-case initial read exceeds AtlasCache 2 MiB limit')
    diff = changes(old, meta)
    if args.changes:
        args.changes.write_text(json.dumps(diff, indent=2), encoding='utf8')
    args.index.write_text(
        '// Generated by tools/build-road-atlas.py. © OpenStreetMap contributors, ODbL.\n'
        '(function(root,index){\n'
        "    if(typeof module==='object'&&module.exports)module.exports=index;\n"
        '    else root.RoadAtlasIndex=index;\n'
        '})(globalThis,' + json.dumps(meta, separators=(',', ':')) + ');\n',
        encoding='utf8')
    info = dict(meta, portals=count, arcs=n_edges, nodes=len(x), sourceArcs=len(u),
                license='ODbL 1.0 — © OpenStreetMap contributors, https://www.openstreetmap.org/copyright',
                source='https://download.geofabrik.de/north-america/us/massachusetts.html',
                purpose='Directional geometric connectivity hints only. No turn or access certification.')
    (out/'atlas-manifest.json').write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding='utf8')
    print('Extract', stamp, 'vertices', len(x), 'portals', count, 'shortcuts+cut', n_edges,
          'index', meta['index']['bytes'], 'detail', sum(r['bytes'] for r in meta['parts']),
          'parts', len(meta['parts']), 'cells', len(detail))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('pbf', type=Path)
    cli.add_argument('out', type=Path)
    cli.add_argument('--tag', default='road-atlas-ma-v1')
    cli.add_argument('--benchmark', type=Path)
    cli.add_argument('--previous', type=Path, help='Last atlas-manifest.json to compare')
    cli.add_argument('--changes', type=Path, help='Write changed and reusable payload names')
    cli.add_argument('--index', type=Path, default=Path('js/road-atlas-index.js'))
    build(cli.parse_args())
