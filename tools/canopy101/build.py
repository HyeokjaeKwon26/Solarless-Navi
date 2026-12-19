"""Join PDDL Cambridge street-tree inventory to verified 2024 crown cells."""

from pathlib import Path
import hashlib
import json
import zipfile
import zlib
import numpy as np
import pyogrio.raw
import pyproj
import shapely

OUT = Path('dist-release/canopy101')
TILES = Path('dist-release/shade99/verified-tiles')
CROWNS = Path('dist-release/shade99/ma/raw/cambridge-crowns.zip')
INVENTORY = OUT / 'trees.zip'
INVENTORY_HASH = '0cfbbc322cefc060990d77c5947163be7d0ecd800b48795983d8e5ea664c8ba8'
CROWNS_HASH = '2d68e102b99acd794d4cb5a285e85762b402e0dcb2945a878fc9001f4a3b3123'
ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
# Exact scientific names only. Unknown, genus-only and ambiguous entries abstain.
DECIDUOUS = {
    'Acer platanoides', 'Acer rubrum', 'Acer saccharum', 'Betula nigra',
    'Celtis occidentalis', 'Cercis canadensis', 'Cornus florida', 'Cornus kousa',
    'Fraxinus americana', 'Fraxinus pennsylvanica', 'Ginkgo biloba',
    'Gleditsia triacanthos', 'Gymnocladus dioicus', 'Liquidambar styraciflua',
    'Liriodendron tulipifera', 'Nyssa sylvatica', 'Platanus occidentalis',
    'Platanus x acerifolia', 'Prunus serrulata', 'Pyrus calleryana',
    'Quercus bicolor', 'Quercus palustris', 'Quercus rubra', 'Tilia americana',
    'Tilia cordata', 'Ulmus americana', 'Zelkova serrata',
}
EVERGREEN = {
    'Abies concolor', 'Juniperus chinensis', 'Juniperus virginiana',
    'Picea abies', 'Picea glauca', 'Picea pungens', 'Pinus nigra',
    'Pinus resinosa', 'Pinus rigida', 'Pinus strobus', 'Pseudotsuga menziesii',
    'Thuja occidentalis', 'Thuja plicata', 'Tsuga canadensis',
}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def encode(cells):
    encoded = []
    previous = 0
    for cell in sorted(cells):
        number = 2 * (cell - previous) + cells[cell] - 1
        if not previous <= cell < 2**30 or cells[cell] not in (1, 2):
            raise ValueError('invalid class or cell')
        previous = cell
        while number >= 32:
            encoded.append(ALPHABET[(number & 31) | 32])
            number >>= 5
        encoded.append(ALPHABET[number])
    return ''.join(encoded)


def verified_centers(index, region):
    n = index['side']
    total = n * n
    plane = (total + 7) // 8
    xs, ys = [], []
    for key, (length, sha) in index['entries'].items():
        area, tx, ty = map(int, key.split('-'))
        if area != 0:
            continue
        data = (TILES / f'shade-{key}.bin').read_bytes()
        if len(data) != length or hashlib.sha256(data).hexdigest() != sha:
            raise ValueError('shade tile hash mismatch')
        raw = np.frombuffer(zlib.decompress(data), np.uint8)
        if len(raw) == 2 * total + plane:
            continue
        if len(raw) != 2 * total + 2 * plane:
            raise ValueError('unexpected canopy plane size')
        new = np.unpackbits(raw[-plane:], bitorder='little')[:total]
        code = raw[total:2*total]
        i, = np.where((new == 1) & (raw[:total] > 0) & (code >= 4) & (code <= 100))
        xs.append(i % n + n * tx)
        ys.append(i // n + n * ty)
    x, y = np.concatenate(xs), np.concatenate(ys)
    if len(x) != 109888 or max(x) >= region['w'] or max(y) >= region['h']:
        raise ValueError('expected Cambridge 2024 cells in shade-world-v1')
    return x, y


def main():
    for path, sha in [(INVENTORY, INVENTORY_HASH), (CROWNS, CROWNS_HASH)]:
        if digest(path) != sha or zipfile.ZipFile(path).testzip():
            raise ValueError(f'check changed inputs before replacing the inventory: {path}')
    index = json.loads((TILES / 'shade.json').read_text(encoding='utf8'))
    r = index['regions'][0]
    x, y = verified_centers(index, r)
    names = ['SiteType', 'Scientific', 'ScheduledR', 'PlantDate', 'RemovalDat']
    meta, _, geoms, attrs = pyogrio.raw.read(INVENTORY, columns=names)
    fields = dict(zip(meta['fields'], attrs))
    # A tree planted after imagery may be a replacement. Use an earlier cutoff
    # because Cambridge provides a survey year rather than the day per crown.
    active = ((fields['SiteType'] == 'Tree') & (fields['ScheduledR'] == 0) &
              np.isnat(fields['RemovalDat']) &
              (np.isnat(fields['PlantDate']) | (fields['PlantDate'] < np.datetime64('2024-01-01'))))
    pts = shapely.from_wkb(geoms[active])
    types = np.array([1 if name in DECIDUOUS else 2 if name in EVERGREEN else 0
                      for name in fields['Scientific'][active]], dtype=np.uint8)
    crown_meta, _, polygon_wkb, _ = pyogrio.raw.read(CROWNS, columns=[])
    crs = pyproj.CRS.from_user_input(meta['crs'])
    if crs != pyproj.CRS.from_user_input(crown_meta['crs']) or not np.isclose(
            crs.axis_info[0].unit_conversion_factor, 1200/3937):
        raise ValueError('expected two MA Mainland US survey foot datasets')
    polys = shapely.from_wkb(polygon_wkb)
    tree = shapely.STRtree(polys)
    transform = pyproj.Transformer.from_crs('EPSG:4326', crs, always_xy=True)
    centers = shapely.points(*transform.transform(r['west']+(x+.5)/r['dx'], r['south']+(y+.5)/r['dy']))
    trunk, crown = tree.query(pts, predicate='within')
    cell, canopy = tree.query(centers, predicate='within')
    # One trunk per crown, one crown per trunk, one crown per cell.
    valid = ((np.bincount(crown)[crown] == 1) & (np.bincount(trunk)[trunk] == 1)
             & (types[trunk] != 0))
    assigned = np.full(len(polys), -1, dtype=np.int32)
    assigned[crown[valid]] = trunk[valid]
    keep = (np.bincount(cell)[cell] == 1) & (assigned[canopy] >= 0)
    i, j = cell[keep], assigned[canopy[keep]]
    nearby = shapely.distance(centers[i], pts[j]) * (1200 / 3937) <= 6
    i, j = i[nearby], j[nearby]
    cells = dict(zip((y[i]*r['w']+x[i]).tolist(), types[j].tolist()))
    encoded = encode(cells)
    grid = {key: r[key] for key in ('west', 'south', 'dx', 'dy', 'w')}
    grid.update(count=len(cells), x0=int(min(x[i])), x1=int(max(x[i])),
                y0=int(min(y[i])), y1=int(max(y[i])))
    report = dict(grid=grid, input=len(geoms), eligible=int(active.sum()),
                  classified=int((types != 0).sum()), confirmedCenters=len(x),
                  usedTrunks=len(set(j)), deciduous=int((types[j] == 1).sum()),
                  evergreen=int((types[j] == 2).sum()), encodedBytes=len(encoded),
                  sha256=hashlib.sha256(encoded.encode()).hexdigest())
    print(json.dumps(report, indent=2))
    (OUT / 'classes.json').write_text(json.dumps(cells, sort_keys=True), encoding='utf8')
    (OUT / 'report.json').write_text(json.dumps(report, indent=2), encoding='utf8')
    source = Path('js/canopy-light.js')
    text = source.read_text(encoding='utf8')
    start, end = text.index('    const grid = '), text.index('    // CAMBRIDGE-END')
    compact = json.dumps(grid, separators=(',', ':'))
    pieces = [repr(encoded[i:i+110]) for i in range(0, len(encoded), 110)]
    value = ' +\n        '.join(pieces)
    section = f'    const grid = {compact};\n    const encoded =\n        {value};\n'
    for file in [source, Path('www') / source]:
        file.write_text(text[:start]+section+text[end:], encoding='utf8', newline='\n')


if __name__ == '__main__':
    main()
