"""Unit checks for directed cell reduction and immutable release manifests."""
from pathlib import Path
from tempfile import TemporaryDirectory
import gzip
import runpy
import unittest

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra


BUILDER = runpy.run_path(str(Path(__file__).with_name('build-road-atlas.py')))


class RoadAtlasTests(unittest.TestCase):
    def test_terminal_distances_include_disconnected_and_oneway_pairs(self):
        # Try sparse disconnected cells, near-grid cells and dense hubs.
        rng = np.random.default_rng(123)
        for density in (.025, .08, .22):
            for _ in range(12):
                matrix = rng.integers(1, 90, size=(42, 42), dtype=np.int64)
                matrix[rng.random((42, 42)) >= density] = 0
                np.fill_diagonal(matrix, 0)
                original = csr_matrix(matrix, dtype=np.float64)
                terminal = rng.random(42) <= .34
                u, v, cost = BUILDER['transit'](original, terminal)
                reduced = csr_matrix((cost, (u, v)), shape=matrix.shape)
                ids = np.flatnonzero(terminal)
                np.testing.assert_array_equal(dijkstra(original, indices=ids)[:, ids],
                                              dijkstra(reduced, indices=ids)[:, ids])

    def test_rebuilding_is_idempotent_and_changing_a_pinned_asset_is_rejected(self):
        with TemporaryDirectory() as work:
            out = Path(work)
            name = 'atlas-ma-1.gz'
            def build(body):
                return dict(tag='road-atlas-ma-v1', sourceSHA256='0'*64, cells={}, parts=[],
                            index=BUILDER['write_asset'](out, name, body, 1, 1))
            before = build(b'first')
            payload = (out/name).read_bytes()
            self.assertEqual(payload[4:8], bytes(4))
            self.assertEqual(payload[9], 10)
            self.assertEqual(gzip.decompress(payload)[16:], b'first')
            same = BUILDER['changes'](before, build(b'first'))
            self.assertEqual(same['changedBytes'], 0)
            self.assertEqual(same['unchanged'], [name])
            after = build(b'second')
            with self.assertRaises(ValueError):
                BUILDER['changes'](before, after)
            after['tag'] = 'road-atlas-ma-v2'
            diff = BUILDER['changes'](before, after)
            self.assertEqual(diff['changed'], [name])
            self.assertEqual(diff['changedBytes'], (out/name).stat().st_size)


if __name__ == '__main__':
    unittest.main()
