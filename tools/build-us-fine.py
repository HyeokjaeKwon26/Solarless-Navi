"""Build sparse, metre-scale USGS 3DEP grids along the public US route corpus.

See docs/US_FINE_TERRAIN.md for catalog discovery, replay and verification.
Only public USGS assets and docs/data/us-route-candidates.json are inputs.
"""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import runpy
import struct
import tempfile
import zlib

import numpy as np
import rasterio
import rasterio.warp
from rasterio.io import MemoryFile
from rasterio.windows import Window


BASE = runpy.run_path(str(Path(__file__).with_name('build-us-terrain.py')))
ROUTES = BASE['ROUTES']
sha, save, encode = (BASE[k] for k in ('sha', 'save', 'encode'))
SCALE, SPAN, UNITS = 108000, 2160, 16
STEP, PAD = 24, 3
PER_TILE = SPAN // STEP
NODATA = -32768
MAX_BYTES = 2_000_000
LAYOUT = dict(scale=SCALE, span=SPAN, units=UNITS, prefix='f', west=-180, north=90)


def catalog(path):
    data = json.loads(path.read_bytes())
    if not data.get('metadataOnly') or data['routesSha256'] != sha(ROUTES.read_bytes()):
        raise ValueError('Expected metadata for this public route corpus')
    rows = {k: v for g in data['groups'].values() for k, v in g['sources'].items()}
    for key, row in rows.items():
        url = row['downloadURL']
        if not re.fullmatch(r'[0-9a-f]{24}', key) or not url.startswith(BASE['S3'] + BASE['PROJECTS']):
            raise ValueError('Unexpected USGS product reference')
    return rows


def vintage(row):
    """Prefer a year in the project name over a later catalog re-publication."""
    project = row['downloadURL'].split('/')[-3]
    years = re.findall(r'(?<!\d)(?:19|20)\d{2}(?!\d)', project)
    code = re.search(r'_([ABCD])(\d{2})(?:_|$)', project)
    if years:
        return int(max(years)), 'name'
    if code:
        return 2000 + int(code.group(2)), 'project-code'
    return int(row['publicationDate'][:4]), 'publication'


def read_header(work, key, row, online, refresh):
    """Recheck the ETag on refresh. Use only bytes tied to that object version."""
    url = row['downloadURL']
    meta = work / 'headers' / (key + '.json')
    data = meta.with_suffix('.part')
    old = json.loads(meta.read_bytes()) if meta.exists() else None
    if old and old['url'] != url:
        old = None
    obj = BASE['request'](url, head=True) if refresh else old
    if old and obj['etag'] == old['etag'] and data.exists() and sha(data.read_bytes()) == old['sha256']:
        return old
    if not online:
        raise ValueError(f'No verified header for {key}. Use --online.')
    obj = obj or BASE['request'](url, head=True)
    body = BASE['request'](url, length=65536, etag=obj['etag'])
    obj['sha256'] = sha(body)
    save(data, body)
    save(meta, encode(obj))
    return obj


def raster_metadata(ds):
    code = ds.crs.to_epsg()
    tx = ds.transform
    west, north = int(round(tx.c + 6)), int(round(tx.f - 6))
    target = rasterio.Affine(1, 0, west - 6, 0, -1, north + 6)
    if (ds.shape != (10012, 10012) or ds.dtypes != ('float32',)
            or not code or not 26901 <= code <= 26923
            or not tx.almost_equals(target, precision=.01)
            or max(abs(tx.a - 1), abs(tx.b), abs(tx.d), abs(tx.e + 1)) > 1e-8
            or west % 10000 or north % 10000 or ds.nodata is None):
        raise ValueError('Unexpected 3DEP project CRS, native grid bounds or nodata policy')
    return code, tx.c + 6, tx.f - 6


def open_header(mem, work, key, obj, online):
    """Legacy files can put the TIFF IFD at the end instead of the beginning."""
    first = (work / 'headers' / (key + '.part')).read_bytes()
    if first[:4] not in (b'II*\0', b'MM\0*'):
        raise ValueError('Only classic TIFF is supported')
    ifd = struct.unpack_from('<I' if first[:2] == b'II' else '>I', first, 4)[0]
    mem.write(first)
    ranges = [[0, len(first), sha(first)]]
    if ifd >= len(first):
        size = obj['size'] - ifd
        if not 0 < size <= 4_000_000:
            raise ValueError('Unsupported remote TIFF directory')
        data = BASE['object_part'](obj, ifd, size, work, online)
        mem.seek(ifd)
        mem.write(data)
        ranges.append([ifd, size, sha(data)])
    mem.seek(0)
    return ranges


def corridor(routes):
    """Public polylines sampled no farther apart than about 8 m, plus a buffer."""
    occupied = set()
    for alternatives in routes.values():
        for row in alternatives:
            xy = np.array(row['geometry']['coordinates'], dtype=np.float64)
            if (not np.isfinite(xy).all() or not np.all((xy[:,0] > -126) & (xy[:,0] < -65)
                    & (xy[:,1] > 24) & (xy[:,1] < 50))):
                raise ValueError('Expected continental US public coordinates')
            uv = (xy - [-180, 90]) * [SCALE, -SCALE]
            for start, end in zip(uv[:-1], uv[1:]):
                delta = end - start
                count = int(np.hypot(*delta) // 7) + 1
                for k in range(count + 1):
                    u, v = start + delta * (k / count)
                    occupied.add((int(u // STEP), int(v // STEP)))
    expanded = {(x + i, y + j) for x, y in occupied for i in range(-PAD, PAD+1) for j in range(-PAD, PAD+1)}
    return np.array(sorted(expanded), dtype=np.int32), occupied


def projection(blocks, epsg):
    """Fit locally at 24-pixel intervals instead of transforming every pixel."""
    lon = -180 + (blocks[:, 0] + .5) * STEP / SCALE
    lat = 90 - (blocks[:, 1] + .5) * STEP / SCALE
    meridian = (epsg - 26900) * 6 - 183
    good = np.flatnonzero(abs(lon - meridian) <= 8)
    xy = np.full((len(blocks), 2), np.nan)
    xy[good] = np.asarray(rasterio.warp.transform('EPSG:4326', f'EPSG:{epsg}', lon[good], lat[good])).T
    return xy


def choose(points, origin, z):
    _, west, north = origin
    x, y = points.T
    idx = np.flatnonzero((x > west-20) & (x < west+10020) & (y < north+20) & (y > north-10020))
    return idx[(z[idx] == NODATA).any(axis=(1, 2))]


def tiff_plan(ds, centers, obj):
    """Collect compressed blocks including the interpolation halo, coalesce adjacent ranges."""
    bh, bw = ds.block_shapes[0]
    x, y = centers.T
    px = x - ds.transform.c
    py = ds.transform.f - y
    if min(bh, bw) < 64:
        raise ValueError('Unsupported small TIFF blocks')
    blocks = set()
    for i in (-20, 20):
        for j in (-20, 20):
            cols = (np.clip(px+i, 0, ds.width-1) // bw).astype(int)
            rows = (np.clip(py+j, 0, ds.height-1) // bh).astype(int)
            blocks.update(zip(map(int, cols), map(int, rows)))
    spans = []
    for col, row in blocks:
        offset, count = (int(ds.get_tag_item(f'BLOCK_{tag}_{col}_{row}', 'TIFF', bidx=1))
                         for tag in ('OFFSET', 'SIZE'))
        if not 0 < offset < offset + count <= obj['size']:
            raise ValueError('Invalid TIFF offset')
        spans.append((offset, offset + count))
    merged = []
    for start, stop in sorted(spans):
        if merged and 0 <= start - merged[-1][1] < 16384 and stop - merged[-1][0] < 6_000_000:
            merged[-1] = (merged[-1][0], stop)
        else:
            merged.append((start, stop))
    return sorted(blocks), merged


def read_blocks(ds, blocks):
    """Keep only the necessary native blocks. Missing neighbors fail closed."""
    bh, bw = ds.block_shapes[0]
    lookup = np.full(((ds.height+bh-1)//bh, (ds.width+bw-1)//bw), -1, dtype=np.int32)
    data = np.full((len(blocks), bh, bw), np.nan, dtype=np.float32)
    for i, (col, row) in enumerate(blocks):
        lookup[row, col] = i
        part = ds.read(1, window=Window(col*bw, row*bh, bw, bh), masked=True).filled(np.nan)
        data[i, :part.shape[0], :part.shape[1]] = part

    def read(x, y):
        indices = lookup[y // bh, x // bw]
        if np.any(indices < 0):
            raise ValueError('Missing native block')
        return data[indices, y % bh, x % bw]
    return read


def native_pixels(blocks, origin):
    """Bilinear approximation to NAD83/UTM within each ~24 m square."""
    epsg, west, north = origin
    u, v = blocks.T
    x, y = u * STEP, v * STEP
    xs = np.stack([x, x+STEP, x, x+STEP], axis=1)
    ys = np.stack([y, y, y+STEP, y+STEP], axis=1)
    east, northing = rasterio.warp.transform('EPSG:4326', f'EPSG:{epsg}',
                -180 + xs.reshape(-1) / SCALE, 90 - ys.reshape(-1) / SCALE)
    axis = (np.arange(STEP) + .5) / STEP
    def plane(corners):
        a, b, c, d = corners.reshape(-1,4).T
        top = a[:,None] + (b-a)[:,None] * axis
        bot = c[:,None] + (d-c)[:,None] * axis
        return top[:,None,:] + (bot-top)[:,None,:] * axis[None,:,None]
    return plane(np.asarray(east)-west+5.5), plane(north-np.asarray(northing)+5.5)


def sample(ds, blocks, indices, origin, grid, windows):
    read = read_blocks(ds, windows)
    count = 0
    for start in range(0,len(indices),512):
        sub = indices[start:start+512]
        px, py = native_pixels(blocks[sub], origin)
        z = grid[sub]
        good = ((px >= 0) & (py >= 0) & (px < ds.width-1) & (py < ds.height-1) & (z == NODATA))
        xx, yy = px[good], py[good]
        x, y = xx.astype(np.int32), yy.astype(np.int32)
        a, b, c, d = read(x,y), read(x+1,y), read(x,y+1), read(x+1,y+1)
        dx, dy = xx - x, yy - y
        value = (a + (b-a)*dx)*(1-dy) + (c + (d-c)*dx)*dy
        valid = np.isfinite(value)
        if np.any(valid & ((value < -500) | (value > 2047))):
            raise ValueError('Height out of representable range')
        out = np.full(len(value), NODATA, dtype='<i2')
        out[valid] = np.rint(value[valid] * UNITS).astype('<i2')
        count += int(valid.sum())
        z[good] = out
        grid[sub] = z
    return count


def populate(routes, rows, options):
    work = options.work
    blocks, occupied = corridor(routes)
    grid = np.full((len(blocks), STEP, STEP), NODATA, dtype='<i2')
    print(f'{len(blocks)} local blocks, {len(occupied)} on routes, {grid.nbytes:,} bytes', flush=True)
    objects = {}
    order = sorted(rows, key=lambda k: (vintage(rows[k])[0], rows[k]['publicationDate'], k), reverse=True)

    def header(key):
        return read_header(work, key, rows[key], options.online, options.refresh)

    with ThreadPoolExecutor(max_workers=options.jobs) as pool:
        headers = dict(zip(order, pool.map(header, order)))
        projections = {}
        total = 0
        for j, key in enumerate(order):
            obj = headers[key]
            with MemoryFile() as mem:
                meta = open_header(mem, work, key, obj, options.online)
                with mem.open() as ds:
                    origin = raster_metadata(ds)
                    if origin[0] not in projections:
                        projections[origin[0]] = projection(blocks, origin[0])
                    centers = projections[origin[0]]
                    ids = choose(centers, origin, grid)
                    # Discard unfilled pixels outside this source's own footprint.
                    border = centers[ids] - np.array([origin[1]+5000, origin[2]-5000])
                    edge = np.flatnonzero((np.abs(border) >= 4980).any(axis=1))
                    if len(edge):
                        xx, yy = native_pixels(blocks[ids[edge]], origin)
                        needed = ((xx >= 0) & (xx < ds.width-1) & (yy >= 0) & (yy < ds.height-1)
                                  & (grid[ids[edge]] == NODATA)).any(axis=(1,2))
                        ids = np.delete(ids, edge[~needed])
                    windows, ranges = tiff_plan(ds, centers[ids], obj) if len(ids) else ([], [])

                def fetch(bounds):
                    a, b = bounds
                    return a, BASE['object_part'](obj, a, b-a, work, options.online)

                for offset, part in pool.map(fetch, ranges):
                    mem.seek(offset)
                    mem.write(part)
                    meta.append([offset, len(part), sha(part)])
                total += sum(p[1] for p in meta)
                added = 0
                if len(ids):
                    mem.seek(0)
                    with mem.open() as ds:
                        added = sample(ds, blocks, ids, origin, grid, windows)
                objects[key] = {**obj, 'vintage': vintage(rows[key]), 'grid': origin,
                                'samples': added, 'ranges': meta}
                print(f'{j+1}/{len(order)} {key} {origin} {len(ranges)} ranges, '
                      f'{total:,} cumulative bytes, {added:,} new samples', flush=True)
    np.save(work/'blocks.npy', blocks)
    np.save(work/'grid.npy', grid)
    save(work/'sources.json', encode({'sources': objects, 'routeBlocks': len(occupied),
                                      'candidates': rows, 'routesSha256': sha(ROUTES.read_bytes()),
                                      'pad': PAD, 'step': STEP, **LAYOUT}))
    return blocks, grid


def get_args():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--work', type=Path, default=Path('dist-release/ui79/us-fine-work'))
    p.add_argument('--out', type=Path, default=Path('dist-release/ui79/us-fine-assets'))
    p.add_argument('--index', type=Path, default=Path('js/us-fine-index.js'))
    p.add_argument('--tag', default='terrain-us-fine-v1')
    p.add_argument('--candidates', type=Path, help='trusted project-candidates-*.json from build-us-terrain.py')
    p.add_argument('--pinned', type=Path, help='trusted manifest to reproduce and compare')
    p.add_argument('--online', action='store_true', help='retrieve missing USGS headers and ranges')
    p.add_argument('--refresh', action='store_true', help='refresh TNM and all USGS source ETags')
    p.add_argument('--jobs', type=int, default=6)
    p.add_argument('--prepare', action='store_true', help='stop after building the sparse source grid')
    p.add_argument('--pack', action='store_true', help='use a local prepared grid, verify it against the public corpus')
    args = p.parse_args()
    if not re.fullmatch(r'terrain-us-fine-v[1-9][0-9]*', args.tag) or not 1 <= args.jobs <= 12:
        p.error('Expected versioned tag and 1..12 concurrent requests')
    if args.refresh and (args.pinned or args.pack or args.candidates):
        p.error('--refresh discovers new candidates and cannot reuse a previous snapshot')
    args.online |= args.refresh
    args.work.mkdir(parents=True, exist_ok=True)
    return args


def select_sources(routes, options):
    snapshot = options.work/'catalog.json'
    if options.pinned:
        pin = json.loads(options.pinned.read_bytes())
        if pin['routesSha256'] != sha(ROUTES.read_bytes()) or pin['tag'] != options.tag:
            raise ValueError('Wrong pinned release or public route inputs')
        rows = pin['candidates']
    elif options.refresh:
        with tempfile.TemporaryDirectory(dir=options.work) as subdir:
            BASE['project_audit'](routes, Path(subdir))
            latest, = Path(subdir).glob('project-candidates-*.json')
            rows = catalog(latest)
            save(options.work/latest.name, latest.read_bytes())
    elif options.candidates:
        rows = catalog(options.candidates)
    elif snapshot.exists():
        rows = json.loads(snapshot.read_bytes())
    else:
        raise ValueError('Initial build requires --refresh, --candidates, or --pinned')
    for key, row in rows.items():
        if (not re.fullmatch(r'[0-9a-f]{24}', key)
                or not row['downloadURL'].startswith(BASE['S3'] + BASE['PROJECTS'])):
            raise ValueError('Unexpected terrain product URL')
    save(snapshot, encode(rows))
    return rows


def cell_key(xy):
    return f'f{xy[0]}-{xy[1]}'


def presence(blocks, grid):
    """9 by 9 occupancy mask to avoid fetching packs for distant roads in the same tile."""
    codes = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    masks = defaultdict(int)
    for x,y in (blocks[np.any(grid != NODATA, axis=(1,2))] // (PER_TILE//9)).tolist():
        masks[cell_key((x//9,y//9))] |= 1 << ((y%9)*9 + x%9)
    return {key: ''.join(codes[(bits >> i) & 63] for i in range(0,81,6)) for key,bits in masks.items()}


def tile_groups(blocks):
    """Share a one-pixel interpolation halo across adjacent published grids."""
    grouped = defaultdict(list)
    for i, (x,y) in enumerate(blocks.tolist()):
        for col in range((x-1)//PER_TILE, (x+1)//PER_TILE + 1):
            for row in range((y-1)//PER_TILE, (y+1)//PER_TILE + 1):
                grouped[col,row].append(i)
    return grouped


def make_cell(xy, ids, blocks, grid):
    n = PER_TILE + 2
    data = np.full((n*STEP, n*STEP), NODATA, dtype='<i2')
    x, y = (blocks[ids] - np.asarray(xy) * PER_TILE + 1).T
    data.reshape(n,STEP,n,STEP)[y,:,x,:] = grid[ids]
    image = data[STEP-1:1-STEP, STEP-1:1-STEP]
    count = int(np.count_nonzero(image[1:-1,1:-1] != NODATA))
    if not count:
        return None, 0
    delta = np.empty_like(image, order='C')
    delta[:,0] = image[:,0]
    np.subtract(image[:,1:], image[:,:-1], out=delta[:,1:])
    return zlib.compress(delta.view('u1').reshape(-1,2).T.tobytes(), 6), count


def group_packs(sizes):
    """Prefer neighbouring tiles and avoid mixing distant cities in one transfer."""
    if not sizes or max(sizes.values()) > MAX_BYTES:
        raise ValueError('Empty or oversized cell')
    for target in range(800_000, MAX_BYTES+1, 50_000):
        remaining = set(sizes)
        packs = []
        while remaining:
            x, y = min(remaining)
            members, available = [], target
            while remaining:
                candidates = [(abs(i-x)+abs(j-y), i, j) for i,j in remaining
                              if sizes[i,j] <= available and abs(i-x)+abs(j-y) <= 6]
                if not candidates:
                    if members:
                        break
                    # One cell may exceed the target but never the hard limit.
                    candidates = [(0, x, y)]
                _, x, y = min(candidates)
                remaining.remove((x,y))
                available -= sizes[x,y]
                members.append((x,y))
            packs.append(members)
        if len(packs) < 99:
            return packs
    raise ValueError(f'Cannot fit {sum(sizes.values())} bytes into the pack budget')


def write_release(options, stage, manifest, index):
    if options.pinned and encode(json.loads(options.pinned.read_bytes())) != encode(manifest):
        raise ValueError('Different pinned source or output')
    options.out.mkdir(parents=True, exist_ok=True)
    previous = options.out / 'manifest.json'
    if previous.exists() and previous.read_bytes() != encode(manifest):
        raise ValueError('Refusing to overwrite a different release. Use a new --tag and --out.')
    allowed = {'manifest.json'} | {f'fine-{name}.bin' for name in index['entries']}
    if any(p.name not in allowed for p in options.out.iterdir()):
        raise ValueError('Unexpected files. Use a fresh release directory.')
    for name, (_, digest) in index['entries'].items():
        dest = options.out / f'fine-{name}.bin'
        if not dest.exists() or sha(dest.read_bytes()) != digest:
            save(dest, (stage/dest.name).read_bytes())
    save(previous, encode(manifest))
    save(options.index, b'globalThis.UsFineIndex=' + encode(index).strip() + b';\n')


def release_coverage(routes, blocks, grid):
    lookup = {tuple(xy):i for i,xy in enumerate(blocks.tolist())}
    result = {}
    for group, alternatives in routes.items():
        coverage = []
        for row in alternatives:
            valid = 0
            line = row['geometry']['coordinates']
            for lon, lat in line:
                u, v = int((180+lon)*SCALE - .5), int((90-lat)*SCALE - .5)
                if all((k := lookup.get((i//STEP, j//STEP))) is not None
                       and grid[k, j%STEP, i%STEP] != NODATA
                       for i in (u,u+1) for j in (v,v+1)):
                    valid += 1
            coverage.append([valid,len(line)])
        result[group] = coverage
    return result


def publish(options, routes, blocks, grid):
    meta = json.loads((options.work/'sources.json').read_bytes())
    if (meta['routesSha256'] != sha(ROUTES.read_bytes()) or meta['step'] != STEP
            or meta['pad'] != PAD or any(meta[k] != v for k,v in LAYOUT.items())
            or meta['candidates'] != json.loads((options.work/'catalog.json').read_bytes())
            or grid.shape != (len(blocks),STEP,STEP)
            or np.count_nonzero(grid != NODATA) != sum(v['samples'] for v in meta['sources'].values())):
        raise ValueError('Incompatible prepared data')
    coverage = release_coverage(routes, blocks, grid)
    for group, rows in coverage.items():
        print(group, rows, flush=True)
        if any(valid < total*.98 for valid,total in rows):
            raise ValueError(f'Insufficient coverage in {group}')
    index = {'tag':options.tag, **LAYOUT, 'entries':{}, 'cells':{}, 'presence':presence(blocks, grid)}
    with tempfile.TemporaryDirectory(dir=options.work) as stage:
        stage = Path(stage)
        groups = tile_groups(blocks)
        def cell(xy):
            body, samples = make_cell(xy, groups[xy], blocks, grid)
            if body is not None:
                (stage/cell_key(xy)).write_bytes(body)
                return xy,len(body),samples
            return xy,0,0
        with ThreadPoolExecutor(max_workers=min(3,options.jobs)) as pool:
            rows = list(pool.map(cell, sorted(groups)))
        samples = sum(row[2] for row in rows)
        if samples != np.count_nonzero(grid != NODATA):
            raise ValueError('Tile partition lost samples')
        sizes = {xy:size for xy,size,_ in rows if size}
        print(len(sizes),'cells,', samples, 'valid heights,',sum(sizes.values()),'compressed bytes', flush=True)
        for n,group in enumerate(group_packs(sizes), 1):
            key = f'p{n:03d}'
            buf = bytearray()
            for xy in group:
                name = cell_key(xy)
                index['cells'][name] = [key, len(buf), sizes[xy]]
                buf.extend((stage/name).read_bytes())
            index['entries'][key] = [len(buf), sha(buf)]
            (stage/f'fine-{key}.bin').write_bytes(buf)
        manifest = {**index, **meta, 'version':1, 'samples':samples,
                    'source':'USGS 3DEP 1 metre DEM, NAD83 UTM, elevations in metres NAVD88',
                    'url':'https://data.usgs.gov/datacatalog/data/USGS%3A77ae0551-c61e-4979-aedd-d797abdcde0e',
                    'cellFields':['pack','offset','size'], 'rangeFields':['offset','size','sha256'],
                    'vertexCoverage':coverage, 'vertexFields':['valid','total']}
        write_release(options, stage, manifest, index)
        print(len(index['entries']), 'packs, manifest SHA-256',sha(encode(manifest)))


def main():
    options = get_args()
    routes = json.loads(ROUTES.read_bytes())['routes']
    rows = select_sources(routes, options)
    if options.pack:
        blocks = np.load(options.work/'blocks.npy')
        grid = np.load(options.work/'grid.npy')
    else:
        blocks, grid = populate(routes, rows, options)
    if not options.prepare:
        publish(options, routes, blocks, grid)


if __name__ == '__main__':
    main()
