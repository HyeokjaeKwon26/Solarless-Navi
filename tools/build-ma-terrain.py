"""Massachusetts LiDAR supplement. See docs/MA_TERRAIN_DATA.md for inputs and caveats."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import threading
import time
import warnings
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import rasterio
from rasterio.io import MemoryFile
from rasterio.windows import Window
from rasterio.errors import NotGeoreferencedWarning
from scipy.ndimage import map_coordinates, maximum_filter, minimum_filter
from pyproj import Transformer

URL = 'https://s3.us-east-1.amazonaws.com/download.massgis.digital.mass.gov/lidar/2021_LIDAR/Lidar_Elevation_2013to2021_jp2.zip'
SHA = 'd6f6f3ff7e5f04430b4f5275e0660ba4db7a5e721af0fe8925247406718d1b7e'
RASTER = 'Lidar_Elevation_2013to2021.jp2'
WIDTH, HEIGHT, BLOCK, REDUCE = 592010, 369697, 4096, 8
BX, BY = math.ceil(WIDTH / BLOCK), math.ceil(HEIGHT / BLOCK)
N = BLOCK // REDUCE
EMPTY = -32768


def source(work):
    archive = work / 'ma.zip'
    with archive.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != SHA:
            raise ValueError('Unexpected MassGIS archive')
    dst = work / RASTER
    with zipfile.ZipFile(archive) as z:
        if not dst.exists():
            z.extract(RASTER, work)
        crc = 0
        with dst.open('rb') as f:
            while chunk := f.read(8 << 20):
                crc = zlib.crc32(chunk, crc)
        if crc != z.getinfo(RASTER).CRC:
            raise ValueError('Unexpected JP2')
    with rasterio.open(dst) as f:
        assert f.crs.to_epsg() == 26919
        assert (f.width, f.height) == (WIDTH, HEIGHT)
        assert f.block_shapes == [(BLOCK, BLOCK)]
        print('JP2', f.crs, f.transform, flush=True)
    return dst


def packets(src):
    # Index the interleaved JPEG 2000 SOT/SOD tile-parts once. Feed a single
    # complete tile at a time to OpenJPEG instead of scanning all preceding tiles.
    with src.open('rb') as f:
        first = f.read(32000)
        soc = first.index(b'\xff\x4f\xff\x51')
        offset = first.index(b'\xff\x90', soc)
        header = first[soc:offset]
        assert struct.unpack_from('>8I', header, 8) == (WIDTH, HEIGHT, 0, 0, BLOCK, BLOCK, 0, 0)
        idx = {}
        while True:
            f.seek(offset)
            marker = f.read(12)
            if marker.startswith(b'\xff\xd9'):
                break
            tag, length, tile, size, part, _ = struct.unpack('>HHHI2B', marker)
            assert tag == 0xff90 and length == 10 and size > 0
            series = idx.setdefault(tile, [])
            assert part == len(series)
            series.append((offset, size))
            offset += size
    assert sorted(idx) == list(range(BX * BY))
    return header, idx


def read_tile(src, header, index, tile):
    x, y = tile % BX * BLOCK, tile // BX * BLOCK
    # Keep absolute pixel origins to preserve wavelet phase. Only the SIZ
    # rectangle and the tile ordinal change. Encoded samples stay untouched.
    rect = struct.pack('>8I', min(WIDTH, x+BLOCK), min(HEIGHT, y+BLOCK), x, y, BLOCK, BLOCK, x, y)
    chunks = [header[:8], rect, header[40:]]
    with src.open('rb') as f:
        for pos, size in index[tile]:
            f.seek(pos)
            packet = f.read(size)
            chunks.append(packet[:4]+b'\0\0'+packet[6:])
    chunks.append(b'\xff\xd9')
    size = (min(N, math.ceil((HEIGHT-y)/REDUCE)), min(N, math.ceil((WIDTH-x)/REDUCE)))
    with MemoryFile(b''.join(chunks), ext='.j2k') as buf, buf.open(driver='JP2OpenJPEG') as f:
        z = f.read(1, out_shape=size)
    return z


def extract(work, workers):
    start = time.monotonic()
    src = source(work)
    header, idx = packets(src)
    out = work / 'blocks'
    out.mkdir(exist_ok=True)
    warnings.filterwarnings('ignore', category=NotGeoreferencedWarning)
    os.environ['OPJ_NUM_THREADS'] = '1'
    os.environ['GDAL_NUM_THREADS'] = '1'

    def build(tile):
        path = out / f'{tile}.z'
        if path.exists():
            return
        raw = read_tile(src, header, idx, tile)
        z = np.full((N, N), EMPTY, dtype='<i2')
        z[:raw.shape[0], :raw.shape[1]] = raw
        temp = path.with_suffix('.tmp')
        temp.write_bytes(zlib.compress(z.tobytes(), 2))
        temp.replace(path)

    with ThreadPoolExecutor(workers) as pool:
        for i, _ in enumerate(pool.map(build, idx)):
            if (i+1) % 500 == 0:
                print(i+1, len(idx), round(time.monotonic()-start, 1), flush=True)
    print('Intermediate complete', len(idx), round(time.monotonic()-start, 1), flush=True)


# The reduced-resolution reversible 5/3 wavelet lattice is centred on even
# samples at every decomposition level, starting at the first pixel centre.
WEST, NORTH, SCALE, SPAN = -74, 43, 14400, 1800
TAG = 'terrain-ma-state-v1'
TRANSFORM = Transformer.from_crs(4326, 26919, always_xy=True)


def projected(u, v):
    x, y = TRANSFORM.transform(WEST+u/SCALE, NORTH-v/SCALE)
    return (x-126791.25)/4, (4750500.25-y)/4


def sample(work, i, j):
    size = SPAN+2
    x0, y0 = i*SPAN, j*SPAN
    # Interpolate the smooth geographic-to-UTM transformation, not the DEM,
    # on a coarser lattice aligned across adjacent geographic tiles.
    stride = 30
    grid = np.arange(-stride, SPAN+stride+1, stride)
    u, v = np.meshgrid(x0+grid, y0+grid)
    x, y = projected(u, v)
    a, b = max(0, math.floor(x.min())-10), max(0, math.floor(y.min())-10)
    c, d = min(BX*N, math.ceil(x.max())+10), min(BY*N, math.ceil(y.max())+10)
    if c <= a or d <= b:
        return
    src = np.full((d-b, c-a), EMPTY, dtype='<i2')
    for by in range(b//N, (d-1)//N+1):
        for bx in range(a//N, (c-1)//N+1):
            block = by*BX+bx
            raw = zlib.decompress((work/'blocks'/f'{block}.z').read_bytes())
            z = np.frombuffer(raw, '<i2').reshape(N, N)
            left, right = max(a, bx*N), min(c, bx*N+N)
            top, bottom = max(b, by*N), min(d, by*N+N)
            src[top-b:bottom-b, left-a:right-a] = z[top-by*N:bottom-by*N, left-bx*N:right-bx*N]
    invalid = (src < -40) | (src > 1070)
    if invalid.all():
        return
    # Suppress wavelet ringing near the 1099 no-data mask and abrupt edges.
    invalid |= maximum_filter(src, 3).astype('i4')-minimum_filter(src, 3) > 24
    elev = src.astype('f4')
    elev[maximum_filter(invalid, 7)] = np.nan
    q = np.full((size, size), EMPTY, dtype='<i2')
    idx = 1+(np.arange(size)-.5)/stride
    for start in range(0, size, 180):
        uv = np.meshgrid(idx[start:start+180], idx, indexing='ij')
        sx = map_coordinates(x, uv, order=1) - a
        sy = map_coordinates(y, uv, order=1) - b
        heights = map_coordinates(elev, [sy,sx], order=1, cval=np.nan)
        mask = np.isfinite(heights)
        q[start:start+180][mask] = (np.rint(heights[mask]*2)*2).astype('<i2')
    if (q[1:-1,1:-1]!=EMPTY).any():
        return q


def encode(q, level=6):
    delta = np.diff(q, axis=1, prepend=np.zeros((len(q), 1), dtype='<i2')).astype('<i2')
    return zlib.compress(delta.view('u1').reshape(-1, 2).T.tobytes(), level)


OUTLINE = 'https://s3.us-east-1.amazonaws.com/download.massgis.digital.mass.gov/shapefiles/state/outline25k.zip'
OUTLINE_SHA = 'eff47bbf86e3f2c38225e254af610519c011a3a7695142a6286a96068bb628ae'


def boundary(work):
    import shapefile
    import shapely
    import shapely.ops
    path = work/'outline25k.zip'
    if hashlib.sha256(path.read_bytes()).hexdigest() != OUTLINE_SHA:
        raise ValueError('Unexpected MassGIS outline')
    to_wgs = Transformer.from_crs(26986, 4326, always_xy=True)
    with shapefile.Reader(str(path)+'/OUTLINE25K_POLY.shp') as f:
        areas = [shapely.geometry.shape(s).buffer(-15, quad_segs=2) for s in f.iterShapes()]
    shape = shapely.ops.transform(to_wgs.transform, shapely.union_all(areas))
    shapely.prepare(shape)
    return shape


def generate(work, out, workers):
    import shapely
    from rasterio.features import rasterize
    start = time.monotonic()
    out.mkdir(parents=True, exist_ok=True)
    shape = boundary(work)
    shape_lock = threading.Lock()
    print('Bounds', shape.bounds, flush=True)

    def run(task):
        i, j = task
        left, top = WEST+(i*SPAN-1)/SCALE, NORTH-(j*SPAN-1)/SCALE
        width = (SPAN+2)/SCALE
        box = shapely.box(left, top-width, left+width, top)
        with shape_lock:
            if shape.disjoint(box):
                return
            clipped = None if shape.contains(box) else shape.intersection(box)
        q = sample(work, i, j)
        if q is None:
            return
        if clipped is not None:
            grid = rasterio.transform.from_origin(left, top, 1/SCALE, 1/SCALE)
            mask = rasterize([clipped], transform=grid, out_shape=q.shape)
            q[mask==0] = EMPTY
        if not (q[1:-1,1:-1]!=EMPTY).any():
            return
        data = encode(q)
        if len(data)>2000000:
            raise ValueError('Oversize file')
        (out/f'ma-{i}-{j}.bin').write_bytes(data)
        return len(data)

    tasks = [(i,j) for i in range(33) for j in range(15)]
    with ThreadPoolExecutor(workers) as pool:
        total = count = largest = 0
        for n, result in enumerate(pool.map(run, tasks)):
            if not result:
                continue
            total += result
            count += 1
            largest = max(largest, result)
            if count % 10 == 0:
                print(n, tasks[n], count, total, largest, round(time.monotonic()-start,1), flush=True)
    print('Generated', count, total, largest, round(time.monotonic()-start,1), flush=True)


def decode(data):
    side = SPAN + 2
    b = np.frombuffer(zlib.decompress(data), 'u1').reshape(2, side, side)
    delta = b[0].astype('<u2') + (b[1].astype('<u2') << 8)
    return np.cumsum(delta.view('<i2'), axis=1, dtype='<i2')


def verify_samples(work, out, cells):
    """Check independently decoded, original JP2 heights against the exported grid."""
    rng = np.random.default_rng(1977)
    errors = []
    nblocks = 0
    with rasterio.Env(GDAL_NUM_THREADS='1', OPJ_NUM_THREADS='1', GDAL_CACHEMAX=128_000_000):
        with rasterio.open(work/RASTER) as f:
            for k in np.linspace(0,len(cells)-1,32,dtype=int):
                i, j = cells[k]
                q = decode((out/f'ma-{i}-{j}.bin').read_bytes())
                rows, cols = np.where(q!=EMPTY)
                n = rng.integers(len(rows))
                u = cols[n] + rng.integers(-120,121,200)
                v = rows[n] + rng.integers(-120,121,200)
                keep = (u>=0)&(u<SPAN+2)&(v>=0)&(v<SPAN+2)
                u, v = u[keep], v[keep]
                mask = q[v,u]!=EMPTY
                u, v = u[mask], v[mask]
                if not len(u):
                    continue
                px, py = projected(i*SPAN+u-.5, j*SPAN+v-.5)
                a, b = np.rint(px*REDUCE).astype(int), np.rint(py*REDUCE).astype(int)
                bx, by = a[0]//BLOCK, b[0]//BLOCK
                inside = (a//BLOCK==bx)&(b//BLOCK==by)
                window = Window(bx*BLOCK,by*BLOCK,BLOCK,BLOCK)
                native = f.read(1, window=window)
                assert native.shape == (BLOCK, BLOCK)
                z = native[b[inside]%BLOCK,a[inside]%BLOCK]
                if (z == 1099).any():
                    raise ValueError('No-data leak')
                errors.extend((q[v[inside],u[inside]]/4-z).tolist())
                nblocks += 1
                if nblocks<=3:
                    overview = f.read(1, window=window, out_shape=(N,N))
                    block = zlib.decompress((work/'blocks'/f'{by*BX+bx}.z').read_bytes())
                    assert overview.astype('<i2').tobytes() == block
    t = np.abs(errors)
    return dict(blocks=nblocks, points=len(t), meanAbsM=round(float(t.mean()),4),
                p95AbsM=float(np.percentile(t,95)), maxAbsM=float(t.max()))


def verify_assets(out):
    entries = {}
    total = valid = seams = 0
    edges = {}
    for path in sorted(out.glob('ma-*.bin')):
        key = path.stem.removeprefix('ma-')
        i, j = map(int, key.split('-'))
        data = path.read_bytes()
        if len(data)>2000000:
            raise ValueError('Asset larger than budget')
        entries[key] = [len(data), hashlib.sha256(data).hexdigest()]
        q = decode(data)
        assert not (q%2).any()
        assert ((q==EMPTY)|((q>=-160)&(q<=4280))).all()
        valid += int(np.count_nonzero(q[1:-1,1:-1]!=EMPTY))
        edges[i,j] = tuple(a.copy() for a in (q[:,:2], q[:,-2:], q[:2,:], q[-2:,:]))
        total += len(data)
    # These counts describe the pinned source pair and projection. Refuse
    # partial exports and stale entries even when every remaining seam agrees.
    if len(entries) != 209 or valid != 470454296:
        raise ValueError('Unexpected terrain coverage')
    for (i,j),(west,east,north,south) in edges.items():
        for adjacent,a,side in (((i+1,j),east,0),((i,j+1),south,2)):
            if adjacent in edges:
                b = edges[adjacent][side]
                if not np.array_equal(a,b):
                    raise ValueError(f'Unexpected seam at {i}-{j} with {adjacent}: {np.count_nonzero(a!=b)}')
                seams += 1
    print('Verified',len(entries),total,valid,seams,flush=True)
    return entries, dict(tileCount=len(entries), bytes=total, validCells=valid, checkedSeams=seams)


def finalize(work, out, index_file, verify_only):
    entries, metrics = verify_assets(out)
    cells = sorted(tuple(map(int, key.split('-'))) for key in entries)
    stats = verify_samples(work, out, cells)
    print('JP2 sample comparison', stats, flush=True)
    index = dict(tag=TAG, west=WEST, north=NORTH, scale=SCALE, span=SPAN, units=4, entries=entries)
    metadata = dict(
        attribution='MassGIS (Bureau of Geographic Information), Commonwealth of Massachusetts EOTSS',
        source=URL, sourceSha256=SHA, outline=OUTLINE, outlineSha256=OUTLINE_SHA,
        sourceDate='2023-09-08', acquisition='2013–2021',
        sourceCrs='EPSG:26919', verticalDatum='NAVD88', nativeElevationUnit='integer metre',
        horizontalCrs='EPSG:4326', noData=EMPTY, nominalQuantizationM=.5,
        sampleCheckAgainstSource=stats, **metrics, **index)
    js = 'globalThis.MaTerrainIndex='+json.dumps(index,separators=(',',':'))+';\n'
    if verify_only:
        if json.loads((out/'manifest.json').read_text(encoding='utf-8')) != metadata:
            raise ValueError('Manifest mismatch')
        if index_file.read_text(encoding='utf-8') != js:
            raise ValueError('Runtime index mismatch')
        return
    (out/'manifest.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    index_file.write_text(js, encoding='utf-8')


def compare_reference(out, baseline, reference):
    """Matched public ground cells. Neither a route trace nor independent survey measurements."""
    from functools import lru_cache

    @lru_cache(maxsize=12)
    def unpack(path, span):
        raw = np.frombuffer(zlib.decompress(path.read_bytes()), 'u1').reshape(2,span+2,span+2)
        heights = np.cumsum((raw[0].astype('<u2')+(raw[1].astype('<u2')<<8)).view('<i2'), axis=1, dtype='<i2')
        return np.where(heights==EMPTY, np.nan, heights.astype('f4')/4)

    def interpolate(lon, lat, fine):
        if fine:
            folder, prefix, west, scale, span = out, 'ma', WEST, SCALE, SPAN
        else:
            folder, prefix, west, scale, span = baseline, 'dem', -72, 10800, 900
        u, v = (lon-west)*scale, (NORTH-lat)*scale
        i, j = np.floor(u/span).astype(int), np.floor(v/span).astype(int)
        result = np.full(lon.shape, np.nan)
        for a, b in set(zip(i.ravel(),j.ravel())):
            path = folder/f'{prefix}-{a}-{b}.bin'
            if not path.exists():
                continue
            take = (i==a)&(j==b)
            result[take] = map_coordinates(unpack(path, span), [v[take]-b*span+.5,u[take]-a*span+.5], order=1)
        return result

    to_wgs = Transformer.from_crs(26919, 4326, always_xy=True)
    rows = []
    for i in range(28,34):
        tile = reference/f'USGS_1M_19_x{i}y469_MA_CentralEastern_2021_B21.tif'
        with rasterio.open(tile) as f:
            x, y = np.meshgrid(np.arange(56,10006,100),np.arange(56,10006,100))
            x, y = np.array([x,x-30,x+30,x,x]), np.array([y,y,y,y-30,y+30])
            lon, lat = to_wgs.transform(*(f.transform*(x+.5,y+.5)))
            ref = f.read(1)[y,x].astype('f4')
            ref[ref==f.nodata] = np.nan
            rows.append(np.array([ref,interpolate(lon,lat,False),interpolate(lon,lat,True)]).reshape(3,5,-1))
    z = np.concatenate(rows,axis=2)
    for name, metric in [('metres',z[:,0]),('E-W degrees',np.degrees(np.arctan2(z[:,2]-z[:,1],60))),
                         ('N-S degrees',np.degrees(np.arctan2(z[:,3]-z[:,4],60)))]:
        ok = np.isfinite(metric).all(axis=0)
        err = np.abs(metric[1:,ok]-metric[0,ok])
        print(name, int(ok.sum()), '3DEP and MassGIS MAE', err.mean(axis=1),'P95',np.percentile(err,95,axis=1))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work', type=Path, default=Path('dist-release/ui78/ma-work'))
    parser.add_argument('--out', type=Path, default=Path('dist-release/ui78/ma-assets'))
    parser.add_argument('--index', type=Path, default=Path('js/ma-terrain-index.js'))
    parser.add_argument('--workers', type=int, default=6)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--verify-only', action='store_true', help='Check assets, metadata and runtime index')
    mode.add_argument('--compare', type=Path, nargs=2, metavar=('BASELINE', 'REFERENCE'),
                      help='Compare against the local 3DEP 10m grid and 1m TIFFs')
    args = parser.parse_args()
    if args.compare:
        compare_reference(args.out, *args.compare)
    else:
        if args.verify_only:
            source(args.work)
            boundary(args.work)
        else:
            extract(args.work, args.workers)
            generate(args.work, args.out, args.workers)
        finalize(args.work, args.out, args.index, args.verify_only)
