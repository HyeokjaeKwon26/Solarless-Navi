"""Small public city windows from DTM COGs. Run with Python, rasterio and numpy.

The metadata cache under --work fixes a catalog snapshot. Start a fresh work
directory for a new release, use a fresh tag, and retain published assets.
Only --out, the generated JS index, and the build report are for publication.
"""
import argparse
import hashlib
import json
import math
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen
import zlib

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.warp import reproject, transform_bounds
from rasterio.windows import Window, from_bounds

CA = 'https://datacube.services.geo.ca/api/collections/hrdem-mosaic-1m/items?bbox=-140,39,-51,70&limit=800'
NZ = 'https://nz-elevation.s3.ap-southeast-2.amazonaws.com/new-zealand/new-zealand/dem_1m/2193/'
N = 2**22
T = 1024
M = math.pi * 6378137
NODATA = -32768
CITIES = {
    'ca1': [
        ('Toronto', -79.3832, 43.6532), ('Ottawa', -75.6972, 45.4215),
        ('Montreal', -73.5673, 45.5017), ('Vancouver', -123.1207, 49.2827),
        ('Calgary', -114.0719, 51.0447), ('Edmonton', -113.4909, 53.5444),
        ('Winnipeg', -97.1384, 49.8951), ('Quebec', -71.2080, 46.8139),
        ('Hamilton', -79.8711, 43.2557), ('Halifax', -63.5752, 44.6488),
        ('Victoria', -123.3656, 48.4284), ('London', -81.2453, 42.9849),
        ('Kitchener', -80.4890, 43.4516), ('Windsor', -83.0364, 42.3149),
        ('Saskatoon', -106.6700, 52.1332), ('Regina', -104.6189, 50.4452),
        ('Mississauga', -79.6441, 43.5890), ('Brampton', -79.7624, 43.7315),
        ('Markham', -79.3387, 43.8561), ('Surrey', -122.8482, 49.1895),
        ('Burnaby', -122.9805, 49.2488), ('Richmond', -123.1366, 49.1666),
        ('Laval', -73.7124, 45.6066), ('Longueuil', -73.5181, 45.5312),
        ('Gatineau', -75.7013, 45.4765), ('Waterloo', -80.5204, 43.4643),
        ('Guelph', -80.2482, 43.5448), ('Oshawa', -78.8658, 43.8971),
        ('Kelowna', -119.4960, 49.8880), ('Kingston', -76.4813, 44.2312),
        ('Sherbrooke', -71.8929, 45.4042), ('Barrie', -79.6903, 44.3894),
        ('Moncton', -64.7782, 46.0878), ('Saint John', -66.0633, 45.2733),
        ('Fredericton', -66.6431, 45.9636), ("St Johns", -52.7126, 47.5615),
        ('Charlottetown', -63.1267, 46.2382), ('Whitehorse', -135.0568, 60.7212),
        ('Yellowknife', -114.3718, 62.4540), ('Thunder Bay', -89.2477, 48.3809),
    ],
    'nz1': [
        ('Auckland', 174.7633, -36.8485), ('Wellington', 174.7762, -41.2866),
        ('Christchurch', 172.6362, -43.5321), ('Hamilton', 175.2793, -37.7870),
        ('Tauranga', 176.1651, -37.6860), ('Dunedin', 170.5028, -45.8788),
        ('Lower Hutt', 174.9081, -41.2127), ('Palmerston North', 175.6111, -40.3523),
        ('Napier', 176.9120, -39.4928), ('Rotorua', 176.2497, -38.1368),
        ('New Plymouth', 174.0806, -39.0556), ('Nelson', 173.2840, -41.2706),
        ('Queenstown', 168.6626, -45.0312), ('Invercargill', 168.3538, -46.4132),
        ('Whangarei', 174.3220, -35.7251), ('Hastings', 176.8450, -39.6400),
    ]
}


def catalog(url, path):
    if not path.is_file():
        with urlopen(url, timeout=25) as response:
            data = response.read(1024 * 1024)
        json.loads(data)
        path.write_bytes(data)
    return json.loads(path.read_bytes())


def intersects(a, b):
    return a[0] < b[2] and a[2] > b[0] and a[1] < b[3] and a[3] > b[1]


def sources(code, catalog_data, bounds):
    if code == 'ca1':
        for feature in catalog_data['features']:
            p = feature['properties']
            left, top = p['proj:transform'][2:6:3]
            if intersects(bounds, [left, top-500000, left+500000, top]):
                url = feature['assets']['dtm']['href']
                assert url.startswith('https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-mosaic-1m/')
                assert url.endswith('-dtm.tif')
                yield url, p['datetime']
    else:
        assert catalog_data['license'] == 'CC-BY-4.0'
        alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
        for t in catalog_data['links']:
            if t['rel'] != 'item':
                continue
            key = t['href'][2:6]
            x = 1756000 + (int(key[2:])-32) * 24000
            row = (alphabet.index(key[0])-1) * len(alphabet) + alphabet.index(key[1])
            y = 5946000 - row * 36000
            if intersects(bounds, [x, y-36000, x+24000, y]):
                yield NZ + key + '.tiff', catalog_data['updated']


def sample(code, city, data, work):
    name, lon, lat = city
    x = int((lon + 180) / 360 * N) - T//2
    y = int((1 - math.asinh(math.tan(math.radians(lat)))/math.pi)*N/2) - T//2
    key = f'{code}-{x}-{y}'
    crs = 'EPSG:3979' if code == 'ca1' else 'EPSG:2193'
    r = 2*M/N
    bbox = [x*r-M, M-(y+T)*r, (x+T)*r-M, M-y*r]
    bounds = transform_bounds('EPSG:3857', crs, *bbox, densify_pts=32)
    raw = work / (key + '.npy')
    upstream = list(sources(code, data, bounds))
    if raw.exists():
        values = np.load(raw)
    else:
        values = np.full((T,T), np.nan, dtype='float32')
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_HTTP_TIMEOUT='20',
                          GDAL_HTTP_MAX_RETRY='1', GDAL_HTTP_RETRY_DELAY='1'):
            for url, _ in upstream:
                with rasterio.open('/vsicurl/'+url) as src:
                    assert src.crs.to_string() == crs and src.res == (1,1)
                    assert intersects(src.bounds, bounds)
                    w = from_bounds(*bounds, transform=src.transform)
                    w = Window(int(w.col_off)-16, int(w.row_off)-16, int(w.width)+34, int(w.height)+34)
                    w = w.intersection(Window(0,0,src.width,src.height))
                    h, width = math.ceil(w.height/4), math.ceil(w.width/4)
                    z = src.read(1, window=w, out_shape=(h,width), masked=True,
                                 resampling=Resampling.bilinear).astype('float32').filled(np.nan)
                    tr = src.window_transform(w) * rasterio.Affine.scale(w.width/width,w.height/h)
                    reproject(z, values, src_transform=tr, src_crs=src.crs, src_nodata=np.nan,
                              dst_transform=from_origin(bbox[0],bbox[3],r,r), dst_crs='EPSG:3857',
                              dst_nodata=np.nan, init_dest_nodata=False, resampling=Resampling.bilinear)
        np.save(raw, values)
    valid = np.isfinite(values) & (np.abs(values)<3000)
    if valid.mean() < .10:
        print('NO DATA', code, name, flush=True)
        return
    height = np.where(valid, np.rint(values*10), NODATA).astype('<i2')
    delta = np.diff(height, axis=1, prepend=np.zeros((T,1), dtype='<i2')).view('<u2')
    payload = zlib.compress(delta.astype('u1').tobytes() + (delta >> 8).astype('u1').tobytes(), 7)
    assert len(payload) <= 1800000
    print(code, name, round(valid.mean(),3), len(payload), flush=True)
    return dict(key=key, name=name, center=[lon, lat], sources=upstream,
                validPixels=int(valid.sum()), bytes=len(payload), sha256=hashlib.sha256(payload).hexdigest()), payload


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--work', type=Path, default=Path('dist-release/ui78/regional-work'))
    p.add_argument('--out', type=Path, default=Path('dist-release/ui78/regional-assets'))
    p.add_argument('--index', type=Path, default=Path('js/regional-terrain-index.js'))
    p.add_argument('--tag', default='terrain-regional-v1')
    args = p.parse_args()
    args.work.mkdir(exist_ok=True, parents=True)
    args.out.mkdir(exist_ok=True, parents=True)
    catalogs = {'ca1':catalog(CA, args.work/'ca.json'), 'nz1':catalog(NZ+'collection.json',args.work/'nz.json')}
    jobs = [(code, city) for code in CITIES for city in CITIES[code]]
    def run(job):
        code, city = job
        try:
            return sample(code, city, catalogs[code], args.work)
        except Exception as e:
            print('FAIL', city, ascii(e), flush=True)
            return False
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(run, jobs))
    if any(result is False for result in results):
        raise SystemExit('Some requests failed. Rerun to retry missing extracts.')
    entries = {}
    report = []
    for result in results:
        if not result:
            continue
        metadata, payload = result
        key = metadata['key']
        report.append(metadata)
        entries[key] = [len(payload),metadata['sha256']]
        (args.out/(key+'.z')).write_bytes(payload)
    assert len(entries) == len(report) and set(key.split('-')[0] for key in entries) == set(CITIES)
    (args.out/'regional-manifest.json').write_text(json.dumps(report,indent=2)+'\n', encoding='utf8')
    args.index.write_text('globalThis.RegionalTerrainIndex='+json.dumps(dict(tag=args.tag,entries=entries),
                          separators=(',',':'))+';\n', encoding='utf8')


if __name__ == '__main__':
    main()
