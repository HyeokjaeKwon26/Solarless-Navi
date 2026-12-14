"""Discover USGS 3DEP 1 m products and build 1/3-arcsecond US corridor cells.

From the repository root run python tools/build-us-terrain.py --refresh
to populate or update the local source cache, then omit --refresh to
rebuild offline. See docs/US_TERRAIN_DATA.md. No private tracks are used.
"""
import argparse
import concurrent.futures
import datetime
import hashlib
import json
import math
from pathlib import Path
import re
import sqlite3
import tempfile
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zlib

import numpy as np
import rasterio
import rasterio.warp
from rasterio.windows import Window

S3 = 'https://prd-tnm.s3.amazonaws.com/'
TNM = 'https://tnmaccess.nationalmap.gov/api/v1/products?'
ROOT = 'StagedProducts/Elevation/'
DEMS = ROOT + '13/TIFF/current/'
PROJECTS = ROOT + '1m/Projects/'
SEAMLESS = ROOT + 'S1M/FullExtentSpatialMetadata/S1M_Products.gpkg'
ROUTES = Path('docs/data/us-route-candidates.json')
SIDELEN = 902
SOURCE_HEAD = 65536
EXISTING = 'n43w072'


def sha(blob):
    return hashlib.sha256(blob).hexdigest()


def encode(obj):
    return (json.dumps(obj, ensure_ascii=True, sort_keys=True, separators=(',', ':')) + '\n').encode()


def save(path, blob):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.pending')
    tmp.write_bytes(blob)
    tmp.replace(path)


def request(url, *, head=False, start=0, length=None, etag=None):
    base = TNM if url.startswith(TNM) else S3
    if not url.startswith(base):
        raise ValueError('Only public USGS endpoints are supported')
    headers = {'User-Agent': 'SolarLess-Navi-public-terrain-audit/1.0'}
    if etag:
        headers['If-Match'] = etag
    if length:
        headers['Range'] = f'bytes={start}-{start+length-1}'
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=headers, method='HEAD' if head else 'GET')
            with urllib.request.urlopen(req, timeout=45) as response:
                if not response.url.startswith(base):
                    raise ValueError('Unexpected host')
                if etag and etag != response.headers['ETag']:
                    raise ValueError('Source changed during transfer')
                if head:
                    h = response.headers
                    if not h.get('ETag'):
                        raise ValueError('Missing ETag')
                    return {'url': url, 'etag': h['ETag'], 'size': int(h['Content-Length']),
                            'modified': h['Last-Modified']}
                if length and (response.status != 206 or not
                        response.headers.get('Content-Range', '').startswith(f'bytes {start}-{start+length-1}/')):
                    raise ValueError('Invalid HTTP range')
                data = response.read((length or 64000000)+1)
                if (len(data) > (length or 64000000) or (length and len(data) != length)
                        or len(data) != int(response.headers.get('Content-Length',len(data)))):
                    raise ValueError('Incomplete download')
                return data
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(2**attempt)


def prefixes(key):
    folders, token = set(), ''
    while True:
        q = {'list-type': '2', 'prefix': key, 'delimiter': '/'}
        if token:
            q['continuation-token'] = token
        root = ET.fromstring(request(S3+'?'+urllib.parse.urlencode(q, safe='/')))
        for e in root.findall('./{*}CommonPrefixes/{*}Prefix'):
            if not e.text.startswith(key):
                raise ValueError('Bad prefix')
            folders.add(e.text[len(key):].rstrip('/'))
        if root.findtext('{*}IsTruncated') != 'true':
            break
        token = root.findtext('{*}NextContinuationToken')
        if not token:
            raise ValueError('Missing continuation token')
    if not folders:
        raise ValueError('Empty USGS folder listing')
    return sorted(folders)


def cell_name(x, y):
    lon, lat = x//12-180, 90-y//12
    return ('n' if lat >= 0 else 's') + f'{abs(lat):02d}' + ('e' if lon >= 0 else 'w') + f'{abs(lon):03d}'


def source_url(degree):
    return f'{S3}{DEMS}{degree}/USGS_13_{degree}.tif'


def project_cell(row):
    filename = row['downloadURL'].split('/')[-1]
    match = re.fullmatch(r'USGS_1M_(\d+)_x(\d+)y(\d+)_.+\.tif', filename, re.I)
    if match:
        return tuple(map(int, match.groups()))
    # Older products omit their UTM zone. Use the catalog bounding box only
    # when its center independently resolves the named 10 km cell.
    old = re.fullmatch(r'USGS_(?:one_meter|1m)_x(\d+)y(\d+)_.+\.tif', filename, re.I)
    if not old:
        return None
    col, north_edge = map(int, old.groups())
    bounds = row['boundingBox']
    lon = (bounds['minX'] + bounds['maxX']) / 2
    lat = (bounds['minY'] + bounds['maxY']) / 2
    guess = int((lon + 180) // 6) + 1
    candidates = []
    for zone in range(max(1,guess-1), min(23,guess+1)+1):
        x,y = rasterio.warp.transform('EPSG:4326', f'EPSG:{26900+zone}', [lon], [lat])
        if x[0]//10000 == col and y[0]//10000+1 == north_edge:
            candidates.append((zone,col,north_edge))
    return candidates[0] if len(candidates) == 1 else None


def project_page(url, work):
    snapshot = work / 'tnm' / (sha(url.encode())+'.json')
    if snapshot.exists() and 0 <= time.time() - snapshot.stat().st_mtime < 86400:
        return json.loads(snapshot.read_bytes())
    for attempt in range(3):
        page = json.loads(request(url))
        if isinstance(page.get('total'), int) and isinstance(page.get('items'), list) and not page.get('errors'):
            save(snapshot,encode(page))
            return page
        if attempt == 2:
            raise ValueError(f'USGS project metadata unavailable for {url}: {str(page)[:200]}')
        time.sleep(5 * (attempt+1))


def project_lookup(alternatives, work):
    """Match *public* route vertices with the USGS NAD83 UTM project grid.

    A match locates a potential source. It cannot establish valid lidar data
    at the sample without checking the individual TIFF and its nodata mask.
    """
    points = [pt for row in alternatives for pt in row['geometry']['coordinates']]
    x, y = zip(*points)
    bbox = [min(x), min(y), max(x), max(y)]
    query = {'bbox': ','.join(map(str, bbox)), 'datasets': 'Digital Elevation Model (DEM) 1 meter',
             'max': 100, 'outputFormat': 'JSON'}
    total, offset = None, 0
    candidates, projections, matched = {}, {}, set()
    ignored = 0
    while total is None or offset < total:
        page = project_page(TNM + urllib.parse.urlencode({**query, 'offset': offset}), work)
        if total is not None and page['total'] != total:
            raise ValueError('USGS 1 m project catalog changed or returned errors')
        total = page['total']
        for row in page['items']:
            url = row['downloadURL']
            match = project_cell(row)
            if not match or not url.startswith(S3 + PROJECTS):
                ignored += 1
                continue
            zone, col, north_edge = match
            if zone not in projections:
                east, north = rasterio.warp.transform('EPSG:4326', f'EPSG:{26900+zone}', x, y)
                projections[zone] = (np.floor(np.array(east)/10000), np.floor(np.array(north)/10000)+1)
            cols, north_edges = projections[zone]
            indices = np.flatnonzero((col == cols) & (north_edge == north_edges))
            if not indices.size:
                continue
            matched.update(map(int, indices))
            candidates[row['sourceId']] = {k: row[k] for k in
                    ('downloadURL','publicationDate','lastUpdated','sizeInBytes')}
        # TNM applies its missing-URL filter *after* slicing each result page.
        offset += query['max']
    return {'bbox':bbox, 'catalogHits':total, 'unrecognized':ignored,
            'vertices':len(points), 'matchedVertices':len(matched), 'sources':candidates}


def project_audit(routes, work):
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        groups = dict(zip(routes, pool.map(lambda rows: project_lookup(rows, work), routes.values())))
    unique = {k: row for g in groups.values() for k, row in g['sources'].items()}
    audit = {'api': TNM, 'routesSha256':sha(ROUTES.read_bytes()), 'groups':groups,
             'metadataOnly':True, 'uniqueSources':len(unique),
             'missingByteCounts':sum(row['sizeInBytes'] is None for row in unique.values()),
             'knownBytesBeforeOverlapRemoval':sum(row['sizeInBytes'] or 0 for row in unique.values())}
    path = work / ('project-candidates-' + sha(encode(audit)) + '.json')
    if not path.exists():
        save(path, encode(audit))
    for key, g in groups.items():
        print(key, g['matchedVertices'], 'of', g['vertices'], 'vertices,', len(g['sources']),
              'candidate files,', g['unrecognized'], 'unrecognized products')
    print(path, len(unique), 'sources,', audit['knownBytesBeforeOverlapRemoval'],
          'known bytes before overlap removal,', audit['missingByteCounts'], 'unknown sizes')


def grid(points):
    result = set()
    for first, last in zip(points, points[1:]):
        # Cover entire bounding box per short edge. At grid corners, include
        # both cells even if the segment intersects for under a metre.
        x1,x2 = sorted(math.floor((p[0]+180)*12) for p in (first,last))
        y1,y2 = sorted(math.floor((90-p[1])*12) for p in (first,last))
        if x2-x1>20 or y2-y1>20:
            raise ValueError('Unusually large edge')
        result.update((x,y) for x in range(x1,x2+1) for y in range(y1,y2+1))
    return result


def route_cells(routes):
    groups, source_cells = {}, {}
    for origin, alternatives in routes.items():
        points = [row['geometry']['coordinates'] for row in alternatives]
        cells = set().union(*(grid(line) for line in points))
        groups[origin] = {'candidates':len(points), 'cells':[f'u{x}-{y}' for x,y in sorted(cells)]}
        for x,y in cells:
            if cell_name(x,y) != EXISTING:
                source_cells.setdefault(cell_name(x,y), set()).add((x,y))
    return groups,source_cells


def object_part(source, start, size, work, refresh):
    """Keep exact byte ranges by ETag. Never assemble one tile from different object versions."""
    key = sha(encode([source['url'],source['etag']]))
    path = work/'ranges'/key/f'{start}-{size}.part'
    digest = path.with_suffix('.sha256')
    if path.exists() and digest.exists():
        blob = path.read_bytes()
        if len(blob)==size and sha(blob)==digest.read_text(encoding='ascii'):
            return blob
    if not refresh:
        raise ValueError(f'Missing or corrupt cache entry {path}. Refresh required.')
    blob = request(source['url'],start=start,length=size,etag=source['etag'])
    save(path,blob)
    save(digest,sha(blob).encode())
    return blob


def directory(params, work, sources):
    catalog = work/'catalog.json'
    old = json.loads(catalog.read_text()) if catalog.exists() else {}
    if not params.refresh:
        if not old:
            raise ValueError('Initial build requires --refresh')
        return old
    folders = prefixes(DEMS)
    projects = prefixes(PROJECTS)
    if set(sources)-set(folders):
        raise ValueError(f'Missing source folders: {set(sources)-set(folders)}')
    one = request(S3+SEAMLESS,head=True)
    pkg = work/('products-'+sha(one['etag'].encode())+'.gpkg')
    if (not pkg.exists() or old.get('seamless',{}).get('sha256')!=sha(pkg.read_bytes())):
        data = request(one['url'],etag=one['etag'])
        if len(data)!=one['size']:
            raise ValueError('Incomplete S1M index')
        save(pkg,data)
    one['sha256'] = sha(pkg.read_bytes())
    def head(k):
        return request(source_url(k),head=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        headers = dict(zip(sorted(sources),pool.map(head,sorted(sources))))
    result = {'projects':projects, 'projectPrefix':S3+PROJECTS, 'oneDegree':folders,
              'oneDegreePrefix':S3+DEMS, 'seamless':one, 'objects':headers}
    # A no-op refresh must not change the release manifest.
    if old and {k:v for k,v in old.items() if k!='discoveredUtc'} == result:
        return old
    result['discoveredUtc'] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
    save(catalog,encode(result))
    return result


def indexes(catalog, work, routes):
    s = catalog['seamless']
    pkg = work/('products-'+sha(s['etag'].encode())+'.gpkg')
    if sha(pkg.read_bytes())!=s['sha256']:
        raise ValueError('S1M index checksum')
    with sqlite3.connect(pkg.resolve().as_uri()+'?mode=ro&immutable=1',uri=True) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        rows=db.execute('SELECT x_nwcorner,y_nwcorner,tile,production_date,pub_date,dataset_link,'
                        'horiz_crs_epsg,vert_crs_epsg FROM current').fetchall()
    products={(x,y):[tile,prod,pub,url,h,v] for x,y,tile,prod,pub,url,h,v in rows}
    if len(products)!=len(rows):
        raise ValueError('Unexpected duplicated active S1M cell')
    result={'count':len(rows), 'crs':'EPSG:6350', 'fields':['tile','productionDate','publicationDate','url','horizontalEPSG','verticalEPSG'],
            'groups':{},'matched':{}}
    for oid,alts in routes.items():
        points=[p for row in alts for p in row['geometry']['coordinates']]
        east,north=rasterio.warp.transform('EPSG:4326','EPSG:6350',*zip(*points))
        keys={(e//10000*10000,n//10000*10000+10000) for e,n in zip(east,north)}
        matches=sorted(keys & products.keys())
        result['groups'][oid]={'cells':len(keys),'matched':[products[k][0] for k in matches]}
        for k in matches:
            row=products[k]
            if not row[3].startswith(S3+ROOT+'S1M/') or row[4]!=6350 or row[5]!=5703:
                raise ValueError('Unexpected S1M tile record')
            result['matched'][row[0]]=row
    return result


def read_ranges(path, cells, source):
    ranges = set()
    with rasterio.open(path) as ds:
        if ds.shape!=(10812,10812) or ds.crs.to_epsg()!=4269 or ds.dtypes!=('float32',) or ds.count!=1:
            raise ValueError('Unexpected USGS raster format')
        name = cell_name(*cells[0])
        origin_x = int(name[4:]) * (-1 if name[3]=='w' else 1)
        origin_y = int(name[1:3]) * (-1 if name[0]=='s' else 1)
        expected = rasterio.Affine(1/10800,0,origin_x-6/10800,0,-1/10800,origin_y+6/10800)
        if not ds.transform.almost_equals(expected,precision=2e-8):
            raise ValueError('Unrecognized origin or resolution')
        bh,bw=ds.block_shapes[0]
        for x,y in cells:
            for by in range((5+y%12*900)//bh,(906+y%12*900)//bh+1):
                for bx in range((5+x%12*900)//bw,(906+x%12*900)//bw+1):
                    start,size=[int(ds.get_tag_item(f'BLOCK_{tag}_{bx}_{by}','TIFF',bidx=1)) for tag in ('OFFSET','SIZE')]
                    if not 0<start<start+size<=source['size']:
                        raise ValueError('Invalid range')
                    ranges.add((start,start+size))
    merged=[]
    for start,stop in sorted(ranges):
        if merged and 0<=start-merged[-1][1]<512 and stop-merged[-1][0]<6_000_000:
            merged[-1]=(merged[-1][0],stop)
        else:
            merged.append((start,stop))
    return merged


def quantize(ds,x,y):
    raw=ds.read(1,window=Window(5+x%12*900,5+y%12*900,SIDELEN,SIDELEN),masked=True)
    invalid=np.ma.getmaskarray(raw)|~np.isfinite(raw.data)
    z=np.where(invalid,0,raw.data)
    if np.any((z<-500)|(z>8000)) or invalid.all():
        raise ValueError(f'Out-of-bounds terrain in cell {x},{y}')
    q=np.rint(z*4).astype('<i2')
    q[invalid]=-32768
    delta=np.diff(q,axis=1,prepend=np.zeros((SIDELEN,1),dtype='<i2')).astype('<i2')
    data=zlib.compress(delta.view('u1').reshape(-1,2).T.tobytes(),6)
    decoded=np.frombuffer(zlib.decompress(data),dtype='u1').reshape(2,-1).T.copy().view('<i2').reshape(q.shape)
    if not np.array_equal(np.cumsum(decoded,axis=1,dtype='<i2'),q):
        raise ValueError('Decoder mismatch')
    return data,int(invalid.sum())


def convert(work,source,cells,refresh):
    cells=sorted(cells)
    metadata=[]
    def load(pair):
        a,b=pair
        raw=object_part(source,a,b-a,work,refresh)
        return a,raw,sha(raw)
    results={}
    with tempfile.TemporaryDirectory(dir=work) as tmp:
        path=Path(tmp)/'partial.tif'
        _,head,digest=load((0,SOURCE_HEAD))
        metadata.append([0,SOURCE_HEAD,digest])
        path.write_bytes(head)
        ranges=read_ranges(path,cells,source)
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool, path.open('r+b') as fp:
            for offset,raw,digest in pool.map(load,ranges):
                fp.seek(offset)
                fp.write(raw)
                metadata.append([offset,len(raw),digest])
        with rasterio.open(path) as ds:
            for x,y in cells:
                results[f'u{x}-{y}']=quantize(ds,x,y)
    return results,metadata


def load_pins(path, tag, sources):
    """Reuse discovery results and insist on the exact source bytes in a trusted manifest."""
    manifest = json.loads(path.read_bytes())
    if (manifest['version'] != 1 or manifest['tag'] != tag
            or manifest['routesSha256'] != sha(ROUTES.read_bytes())
            or set(manifest['sourceObjects']) != set(sources)):
        raise ValueError('Wrong manifest version, tag, or route corpus')
    for key, obj in manifest['sourceObjects'].items():
        if obj['url'] != source_url(key) or not obj['etag']:
            raise ValueError('Unexpected pinned USGS object')
    return manifest


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--refresh',action='store_true',help='check the USGS catalogs and download missing byte ranges')
    parser.add_argument('--pinned',type=Path,help='reproduce a trusted manifest (add --refresh to fetch missing ranges)')
    parser.add_argument('--project-audit',action='store_true',help='only query TNM for 1 m project metadata matching public routes')
    parser.add_argument('--work',type=Path,default=Path('dist-release/ui78/us-work'))
    parser.add_argument('--out',type=Path,default=Path('dist-release/ui78/us-assets'))
    parser.add_argument('--index',type=Path,default=Path('js/us-terrain-index.js'))
    parser.add_argument('--tag',default='terrain-us-v1')
    params=parser.parse_args()
    if not re.fullmatch(r'terrain-us-v[1-9][0-9]*',params.tag):
        raise ValueError('Use a versioned terrain release tag')
    work=params.work
    work.mkdir(parents=True,exist_ok=True)
    routes=json.loads(ROUTES.read_bytes())['routes']
    if params.project_audit:
        if params.refresh or params.pinned:
            parser.error('--project-audit runs separately from terrain builds')
        project_audit(routes,work)
        return
    groups,sources=route_cells(routes)
    pins=load_pins(params.pinned,params.tag,sources) if params.pinned else None
    if pins:
        # The live S1M catalog changes independently of the 10 m terrain.
        catalog={**pins['catalog'],'objects':pins['sourceObjects']}
        lookup=pins['oneMeterCandidates']
    else:
        catalog=directory(params,work,sources)
        lookup=indexes(catalog,work,routes)
    objects={}
    nodata={}
    entries={}
    print(f"{len(catalog['projects'])} 1m project folders, {len(catalog['oneDegree'])} 10m folders, {lookup['count']} S1M products")
    print(sum(map(len,sources.values())), 'output cells')
    with tempfile.TemporaryDirectory(dir=work) as stage:
        stage=Path(stage)
        for key,xy in sorted(sources.items()):
            source=catalog['objects'][key]
            parts,ranges=convert(work,source,xy,params.refresh)
            objects[key]={**source,'ranges':ranges}
            for cell,(data,invalid) in sorted(parts.items()):
                nodata[cell]=invalid
                entries[cell]=[len(data),sha(data)]
                (stage/f'dem-{cell}.bin').write_bytes(data)
            print(key,len(xy),len(ranges),sum(t[1] for t in ranges),flush=True)
        index={'tag':params.tag,'entries':entries}
        manifest={**index, 'version':1, 'data':'USGS 3DEP 1/3 arc-second, approximately 10 metres, metre units',
                  'catalog':{k:v for k,v in catalog.items() if k!='objects'},'sourceObjects':objects,
                  'rangeFields':['byteOffset','byteCount','sha256'],'oneMeterCandidates':lookup,
                  'routesSha256':sha(ROUTES.read_bytes()), 'routes':groups, 'excludedExistingDegree':EXISTING,
                  'nodataCount':nodata, 'metadataDates':'Object modification and catalog dates are not survey dates',
                  'source':'https://data.usgs.gov/datacatalog/data/USGS%3A3a81321b-c153-416f-98b7-cc8e5f0e17c3'}
        if pins and pins!=manifest:
            raise ValueError('Result differs from pinned terrain or byte ranges')
        params.out.mkdir(parents=True,exist_ok=True)
        previous=params.out/'manifest.json'
        if previous.exists() and json.loads(previous.read_bytes()) != manifest:
            raise ValueError('Refusing to overwrite an existing release. Use a fresh --out and --tag.')
        if set(p.name for p in params.out.glob('*.bin')) - set(p.name for p in stage.glob('*.bin')):
            raise ValueError('Unrelated tiles in output. Use a fresh output directory.')
        for cell,entry in entries.items():
            dest=params.out/f'dem-{cell}.bin'
            if not dest.exists() or sha(dest.read_bytes())!=entry[1]:
                save(dest,(stage/dest.name).read_bytes())
        save(params.out/'manifest.json',encode(manifest))
        save(params.index,b'globalThis.UsTerrainIndex='+encode(index).strip()+b';\n')
    print(len(entries),'tiles',sum(v[0] for v in entries.values()),'bytes',sha(encode(manifest)))


if __name__=='__main__':
    main()
