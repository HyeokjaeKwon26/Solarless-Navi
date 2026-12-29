"""Independent replay of reduced graph from JavaScript-selected cells.

Usage: python tools/check-atlas-123.py ASSETS CASES SELECTED_CELLS
No OSM or application files required other than the three local arguments.
All internal shortcuts are discarded and the original directed arcs between
cells are combined with the decompressed interiors of selected cells only.
"""
from pathlib import Path
import argparse
import gzip
import hashlib
import json
import struct

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra


def expect(ok):
    if not ok:
        raise ValueError('Atlas shape, checksum or reference distance mismatch')


def records(folder, asset, kind):
    data = (folder/asset['name']).read_bytes()
    expect(len(data) == asset['bytes'] and hashlib.sha256(data).hexdigest() == asset['sha256'])
    raw = gzip.decompress(data)
    magic, tag, count, zero = struct.unpack_from('<4sIII', raw)
    expect(magic == b'RAT1' and tag == kind and not zero)
    offset = 16

    def read(dtype, length):
        nonlocal offset
        result = np.frombuffer(raw, dtype=dtype, count=length, offset=offset)
        offset += result.nbytes
        return result

    for _ in range(count):
        key, n, m, reserved = struct.unpack_from('<4I', raw, offset)
        offset += 16
        expect(n > 0 and not reserved)
        xy = read('<i4', n*2).reshape(-1, 2)
        ports = read('<i4', n) if kind == 2 else None
        row, dst = read('<i4', n+1), read('<u2', m).astype(np.int32)
        offset += -offset % 8
        cost = read('<f8', m)
        expect(row[-1] == m and row[0] == 0 and np.all(dst < n))
        src = np.repeat(np.arange(n), np.diff(row))
        yield key, (xy, ports, src, dst, cost)
    expect(offset == len(raw))


def check(folder, cases, selected):
    info = json.loads((folder/'atlas-manifest.json').read_text(encoding='utf8'))
    [(key, (ports, _, ii, jj, cost))] = records(folder, info['index'], 1)
    expect(key == 0)
    cell = (np.floor(ports[:, 0]*1e-7*82000/5000) +
            np.floor(ports[:, 1]*1e-7*111195/5000)*100000)
    crosses = cell[ii] != cell[jj]
    ii, jj, cost = ii[crosses], jj[crosses], cost[crosses]
    # Used here as an in-memory audit cache, not as a device memory estimate.
    cache = {}
    for part, asset in enumerate(info['parts']):
        for ident, tile in records(folder, asset, 2):
            expect(ident not in cache and info['cells'][str(ident)] == part)
            cache[ident] = tile
    expect(len(cache) == len(info['cells']))
    found, unavailable, error = 0, 0, 0
    expect(len(cases) == len(selected) == 200)
    for case, cells in zip(cases, selected):
        if cells is None:
            expect(case['expectedM'] is None)
            unavailable += 1
            continue
        expect(len(cells) == len(set(cells)))
        n, link = 0, np.full(len(ports), -1, dtype=np.int64)
        rows, cols, vals, points = [], [], [], []
        for k in cells:
            xy, idx, src, dst, w = cache[k]
            active = np.flatnonzero(idx >= 0)
            expect(np.array_equal(xy[active], ports[idx[active]]))
            link[idx[active]] = n+active
            rows.append(src+n)
            cols.append(dst+n)
            vals.append(w)
            points.append(xy)
            n += len(xy)
        ok = (link[ii] >= 0) & (link[jj] >= 0)
        u, v = np.r_[np.concatenate(rows), link[ii[ok]]], np.r_[np.concatenate(cols), link[jj[ok]]]
        graph = csr_matrix((np.r_[np.concatenate(vals), cost[ok]], (u, v)), shape=(n, n))
        all_xy = np.concatenate(points)

        def locate(point):
            indices = np.flatnonzero(np.all(all_xy == np.rint(np.asarray(point)*1e7), axis=1))
            expect(indices.size > 0)
            return indices[0]

        distance = dijkstra(graph, indices=locate(case['start']))[locate(case['end'])]
        discrepancy = abs(distance-case['expectedM'])
        expect(discrepancy < 1e-5)
        found += 1
        error = max(discrepancy, error)
    print(json.dumps(dict(unpackedMatches=found, unavailable=unavailable,
                          maxErrorM=error, directedCutEdges=len(ii))))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    for field in ('folder', 'cases', 'selected'):
        cli.add_argument(field, type=Path)
    args = cli.parse_args()
    check(args.folder, json.loads(args.cases.read_text(encoding='utf8')),
          json.loads(args.selected.read_text(encoding='utf8')))
