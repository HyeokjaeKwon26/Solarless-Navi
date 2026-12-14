"""USGS fine grid tests. --audit accepts release assets and optional source cache."""
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch
import zlib

import numpy as np
import rasterio
import rasterio.warp
from rasterio.io import MemoryFile

ROOT = Path(__file__).resolve().parents[1]
B = runpy.run_path(str(ROOT/'tools/build-us-fine.py'))
STEP, SCALE, SPAN = (B[k] for k in ('STEP','SCALE','SPAN'))
MISSING = B['NODATA']


def unpack(data):
    planes = np.frombuffer(zlib.decompress(data), dtype='u1').reshape(2,-1)
    v = planes[0].astype('<u2') | (planes[1].astype('<u2') << 8)
    return np.cumsum(v.view('<i2').reshape(SPAN+2,SPAN+2), axis=1, dtype='<i2')


class FineTerrainTests(unittest.TestCase):
    def test_year_before_publication(self):
        def vintage(name):
            return B['vintage']({'publicationDate':'2025-08-31', 'downloadURL':f'/{name}/TIFF/a.tif'})
        self.assertEqual(vintage('IL_4_County_QL1_LiDAR_2016_B16'), (2016,'name'))
        self.assertEqual(vintage('IL_MidNorth_D22'), (2022,'project-code'))
        self.assertEqual(vintage('CA'), (2025,'publication'))
        self.assertEqual(vintage('CA_2025LosAngelesPostWildfire_C25'), (2025,'name'))

    def test_utm_approximation(self):
        # Compare all interior samples to independent per-pixel PROJ transforms.
        for lon,lat,epsg in [(-118.1,34.1,26911),(-87.9,42.5,26916),(-71.1,42.3,26919),(-83.8,33.5,26917)]:
            a,b = int((180+lon)*SCALE/STEP), int((90-lat)*SCALE/STEP)
            x,y = np.meshgrid(a*STEP+np.arange(STEP)+.5,b*STEP+np.arange(STEP)+.5)
            east,north = rasterio.warp.transform('EPSG:4326',f'EPSG:{epsg}',
                                x.ravel()/SCALE-180,90-y.ravel()/SCALE)
            u,v = B['native_pixels'](np.array([[a,b]]),(epsg,0,0))
            np.testing.assert_allclose(u.ravel(),np.array(east)+5.5,atol=.0001,rtol=0)
            np.testing.assert_allclose(v.ravel(),5.5-np.array(north),atol=.0001,rtol=0)

    def test_fill_only_nodata(self):
        ds = type('Dataset',(),{'width':10012,'height':10012})()
        height = np.full((1,STEP,STEP),MISSING,dtype='<i2')
        height[0,0,0] = 512
        old = np.ones_like(height,dtype=float)
        old[0,0,1] = .5
        def read(x,y):
            return np.where(x < 1,np.nan,7.3125)
        sample = B['sample']
        with patch.dict(sample.__globals__, native_pixels=lambda *_:(old,old), read_blocks=lambda *_:read):
            count = sample(ds, np.array([[1,2]]), np.array([0]), None, height, None)
        self.assertEqual(count,STEP*STEP-2)
        self.assertEqual(height[0,0,:3].tolist(), [512,MISSING,117])

    def test_neighbor_halo(self):
        n = B['PER_TILE']
        blocks = np.array([[n-1,1],[n,1]])
        values = np.stack([np.full((STEP,STEP),v,dtype='<i2') for v in (-20,45)])
        parts = {}
        for key, ids in B['tile_groups'](blocks).items():
            data, count = B['make_cell'](key,ids,blocks,values)
            self.assertEqual(count,STEP*STEP)
            parts[key] = unpack(data)
        np.testing.assert_array_equal(parts[0,0][:,-2:],parts[1,0][:,:2])
        self.assertEqual(parts[0,0][STEP+1,-2:].tolist(),[-20,45])

    def test_bounded_deterministic_packs(self):
        sizes = {(x,42):190000 for x in range(30)}
        packs = B['group_packs'](sizes)
        self.assertEqual(packs, B['group_packs'](dict(reversed(list(sizes.items())))))
        self.assertEqual(sorted(xy for p in packs for xy in p), sorted(sizes))
        self.assertTrue(all(sum(sizes[k] for k in p) <= 2_000_000 for p in packs))
        with self.assertRaises(ValueError):
            B['group_packs']({(0,0):2_000_001})


def native_check(manifest, work, points, quantized):
    """At each public vertex's nearest grid centre, compare to native raw floats."""
    origin_order = sorted(manifest['sources'], key=lambda k: (
        manifest['sources'][k]['vintage'][0],manifest['candidates'][k]['publicationDate'],k), reverse=True)
    lon = (points[:,0]+.5)/SCALE-180
    lat = 90-(points[:,1]+.5)/SCALE
    ref = np.full(len(points),np.nan)
    transforms = {}
    for key in origin_order:
        src = manifest['sources'][key]
        epsg,west,north = src['grid']
        if epsg not in transforms:
            valid = np.abs(lon - ((epsg-26900)*6-183)) <= 8
            xy = np.full((len(points),2),np.nan)
            xy[valid] = np.array(rasterio.warp.transform('EPSG:4326',f'EPSG:{epsg}',lon[valid],lat[valid])).T
            transforms[epsg] = xy.T
        east,northing = transforms[epsg]
        px, py = east-west+5.5, north-northing+5.5
        hits = np.flatnonzero(np.isnan(ref) & (px>=0) & (px<10011) & (py>=0) & (py<10011))
        with MemoryFile() as mem:
            for offset,size,digest in src['ranges']:
                if offset == 0:
                    data = (work/'headers'/(key+'.part')).read_bytes()
                else:
                    data = B['BASE']['object_part'](src,offset,size,work,False)
                assert len(data) == size and hashlib.sha256(data).hexdigest() == digest
                if hits.size and src['samples']:
                    mem.seek(offset)
                    mem.write(data)
            if not hits.size or not src['samples']:
                continue
            mem.seek(0)
            with mem.open() as ds:
                for i in hits:
                    x,y = ~ds.transform * (east[i],northing[i])
                    a,b = int(x-.5),int(y-.5)
                    dx,dy = x-.5-a,y-.5-b
                    z = ds.read(1,window=((b,b+2),(a,a+2)),masked=True)
                    if not np.ma.getmaskarray(z).any():
                        ref[i] = np.array([1-dy,dy]) @ z.data @ np.array([1-dx,dx])
    valid = quantized != MISSING
    assert np.isfinite(ref[valid]).all()
    err = np.abs(ref[valid] - quantized[valid]/B['UNITS'])
    print(len(err), 'native comparisons: mean, p95, max (m)', np.mean(err), np.percentile(err,95), np.max(err))
    assert np.max(err) < .032


def audit(assets, work=None):
    manifest = json.loads((assets/'manifest.json').read_bytes())
    index = json.loads((ROOT/'js/us-fine-index.js').read_text(encoding='utf8').split('=',1)[1].strip().removesuffix(';'))
    assert index == {k:manifest[k] for k in index}
    assert len(index['entries']) < 99
    assert {p.name for p in assets.iterdir()} == {'manifest.json'} | {f'fine-{k}.bin' for k in index['entries']}
    raw = (ROOT/B['ROUTES']).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == manifest['routesSha256']
    vertices = np.array([p for alts in json.loads(raw)['routes'].values() for row in alts
                         for p in row['geometry']['coordinates']])
    points = ((vertices-[-180,90])*[SCALE,-SCALE]).astype(np.int32)
    jobs = defaultdict(list)
    for i,(x,y) in enumerate(points // SPAN):
        jobs[int(x),int(y)].append(i)
    quantized = np.full(len(vertices),MISSING,dtype=np.int16)
    edges = {}
    samples = 0
    for name,(size,digest) in index['entries'].items():
        data = (assets/f'fine-{name}.bin').read_bytes()
        assert len(data) == size <= B['MAX_BYTES'] and hashlib.sha256(data).hexdigest() == digest
        cells = sorted((i,n,key) for key,(p,i,n) in index['cells'].items() if p == name)
        start = 0
        for i,n,key in cells:
            assert i == start
            start += n
            z = unpack(data[i:i+n])
            samples += np.count_nonzero(z[1:-1,1:-1] != MISSING)
            x,y = map(int,key[1:].split('-'))
            edges[x,y] = (z[:,:2].copy(),z[:,-2:].copy(),z[:2,:].copy(),z[-2:,:].copy())
            sel = jobs[x,y]
            u,v = (points[sel] % SPAN + 1).T
            quantized[sel] = z[v,u]
        assert start == size
    assert samples == manifest['samples']
    seams = 0
    for (x,y),(_,right,_,bottom) in edges.items():
        for target,side,other in [((x+1,y),right,0),((x,y+1),bottom,2)]:
            if target in edges:
                np.testing.assert_array_equal(side,edges[target][other])
                seams += 1
    print(len(edges),'cells,',seams,'identical seams,',samples,'valid samples')
    if work:
        native_check(manifest,work,points,quantized)


if __name__ == '__main__':
    if len(sys.argv) in (3,4) and sys.argv[1] == '--audit':
        audit(*map(Path, sys.argv[2:]))
    else:
        unittest.main()
