import json
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

import numpy as np

from build import Grid, SIDE, grid_tiles
from native_sample import complete_chunks
from sources import eligible_tnm_url, ept_inputs, ept_projects


class GridTests(unittest.TestCase):
    def test_ground_obstacles_and_unknown(self):
        grid = Grid((-71.8, 42, -71.797, 42.003))
        w = grid.region["w"]
        indices = np.arange(128)
        grid.counts[0, indices] = 4
        grid.ground[indices] = 4 * 1650
        grid.counts[1, 1] = 4
        grid.peaks[0, 1] = 1664
        grid.counts[2, 2] = 4
        grid.peaks[1, 2] = 1672
        grid.counts[4, 3] = 5
        grid.peaks[3, 3] = 1668
        grid.counts[0, 4] = 3
        layer, sample = grid.layers()
        self.assertEqual(grid.region["z0"], 1650)
        self.assertEqual(layer[:, 0, 1].tolist(), [1, 14, 1])
        self.assertEqual(layer[:, 0, 2].tolist(), [1, 150, 1])
        self.assertEqual(layer[0, 0, 3], 0)
        self.assertEqual(layer[2, 0, 3], 0)
        self.assertEqual(layer[:, 0, 4].tolist(), [1, 0, 0])
        self.assertEqual(layer[0, 10, 4], 0)
        self.assertEqual(layer[2].sum(), 126)
        self.assertEqual(sample["unknown"], 1)
        self.assertTrue(w > 10)
        self.assertEqual(list(grid_tiles(layer)), [])
        grid.counts[0, 128:130] = 4
        grid.ground[128:130] = 4 * 1650
        layer, _ = grid.layers()
        [(key, body)] = grid_tiles(layer)
        self.assertEqual(key, "0-0")
        raw = zlib.decompress(body)
        self.assertEqual(len(raw), SIDE*SIDE*17//8)
        self.assertEqual(raw[1], 1)
        self.assertEqual(raw[SIDE*SIDE+2], 150)
        self.assertEqual(raw[SIDE*SIDE*2] & 0b11111, 0b00111)

    def test_only_complete_chunks(self):
        self.assertEqual(complete_chunks([(50_000, 220), (50_000, 280), (50_000, 310)], 809),
                         ([(50_000, 220), (50_000, 280)], 500))
        with self.assertRaises(ValueError):
            complete_chunks([(50_000, 0)], 100)


class SourceTests(unittest.TestCase):
    def test_catalog_filter_and_no_requester_pays(self):
        in_box = {"bbox": [-79, 41, -75, 43]}
        out_box = {"bbox": [10, 12, 11, 13]}
        self.assertEqual(ept_projects({"features": [out_box, in_box]}, (-77, 42, -76, 43)), [in_box])
        self.assertTrue(eligible_tnm_url("https://rockyweb.usgs.gov/point.laz"))
        self.assertFalse(eligible_tnm_url("https://usgs-lidar.s3.amazonaws.com/point.laz"))
        self.assertFalse(eligible_tnm_url("https://rockyweb.usgs.gov.evil.invalid/point.laz"))

    def test_in_bounds_ept_hierarchy_pages_and_counts(self):
        base = "https://usgs-lidar-public.s3.amazonaws.com/fixture"
        pages = {
            "ept.json": {"bounds": [0, 0, 0, 1024, 1024, 1024], "span": 128,
                         "srs": {"authority": "EPSG", "horizontal": "3857"}, "dataType": "laszip"},
            "0-0-0-0.json": {"0-0-0-0": 18, "1-0-0-0": -1, "1-1-1-0": 99},
            "1-0-0-0.json": {"1-0-0-0": 23, "2-0-0-0": 45, "4-0-0-0": 98},
        }
        with (tempfile.TemporaryDirectory() as temp,
              patch("sources.json_from", side_effect=lambda url, _: pages[url.rsplit("/", 1)[1]])):
            crs, z_factor, found = ept_inputs(base+"/ept.json", [0, 0, .001, .001], Path(temp), 2.2)
        self.assertEqual(crs.to_epsg(), 3857)
        self.assertEqual(z_factor, 1)
        self.assertEqual([item[2] for item in found], [18, 23, 45])


if __name__ == "__main__":
    unittest.main()
