"""Offline tests for US 3DEP discovery, byte ranges and published tile geometry."""
import hashlib
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlparse, parse_qs
import zlib

import numpy as np
import rasterio

ROOT = Path(__file__).resolve().parents[1]
B = runpy.run_path(str(ROOT / 'tools/build-us-terrain.py'))


def unpack(blob):
    planes = np.frombuffer(zlib.decompress(blob), dtype=np.uint8).reshape(2, -1)
    delta = (planes[0].astype(np.uint16) | (planes[1].astype(np.uint16) << 8)).view(np.int16)
    return np.cumsum(delta.reshape(902, 902), axis=1, dtype=np.int16)


class TerrainBuilderTests(unittest.TestCase):
    def test_degree_boundary_and_existing_priority(self):
        self.assertEqual(B['cell_name'](108 * 12, 47 * 12), 'n43w072')
        self.assertEqual(B['cell_name'](109 * 12, 47 * 12), 'n43w071')
        routes = {'A': [{'geometry': {'coordinates': [[-71.01, 42.9], [-70.99, 42.9]]}}]}
        groups, sources = B['route_cells'](routes)
        self.assertEqual(len(groups['A']['cells']), 2)
        self.assertEqual(sources, {'n43w071': {(1308, 565)}})

    def test_catalog_pagination(self):
        pages = [
            b'<ListBucketResult xmlns="urn:example"><CommonPrefixes><Prefix>dem/one/</Prefix>'
            b'</CommonPrefixes><IsTruncated>true</IsTruncated><NextContinuationToken>a/+</NextContinuationToken></ListBucketResult>',
            b'<ListBucketResult xmlns="urn:example"><CommonPrefixes><Prefix>dem/two/</Prefix>'
            b'</CommonPrefixes><IsTruncated>false</IsTruncated></ListBucketResult>'
        ]
        mock = Mock(side_effect=pages)
        with patch.dict(B['prefixes'].__globals__, request=mock):
            self.assertEqual(B['prefixes']('dem/'), ['one', 'two'])
        self.assertEqual(parse_qs(urlparse(mock.call_args.args[0]).query)['continuation-token'], ['a/+'])

    def test_tnm_utm_names_and_ambiguous_tiles(self):
        row = {'boundingBox': {'minX': -87.98, 'maxX': -87.86, 'minY': 42.81, 'maxY': 42.90}}
        for prefix in ('USGS_1M_16', 'USGS_one_meter', 'USGS_1m'):
            row['downloadURL'] = f'{prefix}_x42y475_WI.tif'
            self.assertEqual(B['project_cell'](row), (16, 42, 475))
        row['downloadURL'] = 'USGS_one_meter_x99y475_WI.tif'
        self.assertIsNone(B['project_cell'](row))

    def test_tnm_absent_download_urls_do_not_truncate_pages(self):
        row = {'downloadURL': B['S3'] + B['PROJECTS'] + 'WI/TIFF/USGS_1M_16_x42y475_WI.tif',
               'sourceId': 'example', 'publicationDate': None, 'lastUpdated': None, 'sizeInBytes': None}
        mock = Mock(side_effect=[{'total': 101, 'items': []}, {'total': 101, 'items': [row]}])
        with patch.dict(B['project_lookup'].__globals__, project_page=mock):
            r = B['project_lookup']([{'geometry': {'coordinates': [[-87.92, 42.85]]}}], None)
        self.assertIn('offset=100', mock.call_args.args[0])
        self.assertEqual(r['matchedVertices'], 1)
        self.assertIsNone(r['sources']['example']['sizeInBytes'])

    def test_changed_etag_and_corrupt_cache(self):
        block = B['object_part']
        with tempfile.TemporaryDirectory() as work, patch.dict(
                block.__globals__, request=Mock(side_effect=[b'ABC', b'DEF'])):
            work = Path(work)
            source = {'url': 'https://prd-tnm.s3.amazonaws.com/sample.tif', 'etag': '"a"'}
            self.assertEqual(block(source, 0, 3, work, True), b'ABC')
            self.assertEqual(block(source, 0, 3, work, True), b'ABC')
            next(work.rglob('*.part')).write_bytes(b'XYZ')
            with self.assertRaises(ValueError):
                block(source, 0, 3, work, False)
            source['etag'] = '"b"'
            with self.assertRaises(ValueError):
                block(source, 0, 3, work, False)
            self.assertEqual(block(source, 0, 3, work, True), b'DEF')

    def test_invalid_samples_and_quantization(self):
        ds = Mock()
        samples = np.ma.zeros((902, 902), np.float32)
        samples[0, :5] = [-0.51, 3.121, np.nan, 80.2, 0]
        samples[0, 4] = np.ma.masked
        ds.read.return_value = samples
        blob, count = B['quantize'](ds, 1308, 565)
        self.assertEqual(count, 2)
        self.assertEqual(unpack(blob)[0, :6].tolist(), [-2, 12, -32768, 321, -32768, 0])
        self.assertEqual(ds.read.call_args.kwargs['window'].flatten(), (5, 905, 902, 902))
        samples[:] = np.ma.masked
        with self.assertRaises(ValueError):
            B['quantize'](ds, 1308, 565)

    def test_index_matches_public_corpus(self):
        routes = json.loads((ROOT / B['ROUTES']).read_bytes())['routes']
        _, sources = B['route_cells'](routes)
        index = (ROOT / 'js/us-terrain-index.js').read_text(encoding='utf-8')
        data = json.loads(index.split('=', 1)[1].strip().removesuffix(';'))
        self.assertEqual(set(data), {'tag', 'entries'})
        self.assertNotIn('n43w072', sources)
        self.assertEqual(set(data['entries']), {f'u{x}-{y}' for xy in sources.values() for x, y in xy})


def check_source(cells, manifest, work):
    """Compare app-grid interpolation to the native affine transform and raw floats."""
    points = {}
    for routes in json.loads((ROOT / B['ROUTES']).read_bytes())['routes'].values():
        for route in routes:
            for x, y in route['geometry']['coordinates']:
                degree = 'n%02dw%03d' % (int(np.ceil(y)), int(np.ceil(-x)))
                if degree != B['EXISTING']:
                    points.setdefault(degree, []).append((x, y))

    def interpolate(z, x, y):
        dx, dy = x % 1, y % 1
        return float(np.array([1 - dy, dy]) @ z @ np.array([1 - dx, dx]))

    errors = []
    for key, obj in manifest['sourceObjects'].items():
        with tempfile.TemporaryDirectory(dir=work) as tmp:
            raw = Path(tmp) / 'source.tif'
            with raw.open('wb') as out:
                for pos, size, digest in obj['ranges']:
                    part = B['object_part'](obj, pos, size, work, False)
                    assert hashlib.sha256(part).hexdigest() == digest
                    out.seek(pos)
                    out.write(part)
            with rasterio.open(raw) as ds:
                for x, y in points[key]:
                    i, j = ~ds.transform * (x, y)
                    i, j = i - .5, j - .5
                    native = ds.read(1, window=((int(j), int(j)+2), (int(i), int(i)+2)))
                    u, v = (180 + x) * 10800, (90 - y) * 10800
                    cx, cy = int(u // 900), int(v // 900)
                    r, s = u - cx * 900 + .5, v - cy * 900 + .5
                    tile = cells[cx, cy][int(s):int(s)+2, int(r):int(r)+2] / 4
                    errors.append(abs(interpolate(native, i, j) - interpolate(tile, r, s)))
    assert len(errors) == sum(map(len, points.values())) and max(errors) <= .125001
    print(len(errors), 'samples, mean absolute/p95/max quantization error in metres',
          np.mean(errors), np.percentile(errors, 95), max(errors))


def audit(path, work=None):
    manifest = json.loads((path / 'manifest.json').read_bytes())
    index = (ROOT / 'js/us-terrain-index.js').read_text(encoding='utf-8')
    assert {k: manifest[k] for k in ('tag', 'entries')} == json.loads(index.split('=', 1)[1].strip().removesuffix(';'))
    assert {p.name for p in path.iterdir()} == {'manifest.json'} | {f'dem-{key}.bin' for key in manifest['entries']}
    cells = {}
    for key, (size, digest) in manifest['entries'].items():
        blob = (path / f'dem-{key}.bin').read_bytes()
        assert len(blob) == size and hashlib.sha256(blob).hexdigest() == digest
        z = unpack(blob)
        assert int((z == -32768).sum()) == manifest['nodataCount'][key]
        xy = tuple(map(int, key[1:].split('-')))
        cells[xy] = z
    inside, across, max_error = 0, 0, 0
    for (x, y), z in cells.items():
        for neighbor in ((x + 1, y), (x, y + 1)):
            if neighbor not in cells:
                continue
            if neighbor[0] != x:
                a, b = z[:, -2:], cells[neighbor][:, :2]
            else:
                a, b = z[-2:, :], cells[neighbor][:2, :]
            if B['cell_name'](x, y) == B['cell_name'](*neighbor):
                np.testing.assert_array_equal(a, b)
                inside += 1
            else:
                across += 1
                max_error = max(max_error, float(np.abs(a.astype(float) - b).max() / 4))
    print(f'{len(cells)} tiles, {inside} identical internal overlaps, {across} degree seams, max seam difference {max_error:g} m')
    if work:
        check_source(cells, manifest, work)


if __name__ == '__main__':
    if len(sys.argv) in (3, 4) and sys.argv[1] == '--audit':
        audit(*map(Path, sys.argv[2:]))
    else:
        unittest.main()
