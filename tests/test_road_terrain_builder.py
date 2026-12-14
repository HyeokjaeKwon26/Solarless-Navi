"""Synthetic geometry checks and optional full audit of the MA v1 terrain files."""
import hashlib
import json
from pathlib import Path
import runpy
import sys
import unittest
import zlib

import numpy as np
from pyproj import Geod

ROOT = Path(__file__).resolve().parents[1]
BUILD = runpy.run_path(str(ROOT / "tools/build-road-terrain.py"))


class BuilderTests(unittest.TestCase):
    def test_structure_precedence(self):
        classify = BUILD["classify"]
        self.assertEqual(classify({}), 0)
        self.assertEqual(classify({"bridge": "yes", "layer": "1"}), 1)
        self.assertEqual(classify({"tunnel": "yes", "layer": "-1"}), 2)
        self.assertEqual(classify({"covered": "yes"}), 3)

    def test_flat_and_missing(self):
        dem = np.zeros((500, 500), dtype=np.float32)
        u, v = np.array([250., 1., 250.]), np.full(3, 250.)
        z = np.array([0., 0., np.nan])
        h = BUILD["horizons"](dem, u, v, z, np.zeros(3), np.ones(3))
        np.testing.assert_array_equal(h[0], -4)
        self.assertEqual(h[1, 27], -900)
        self.assertEqual(h[1, 9], -4)
        np.testing.assert_array_equal(h[2], -900)

    def test_true_north_and_gap(self):
        dem = np.zeros((500, 500), dtype=np.float32)
        dem[250, 260] = 11.5
        dem[240, 250] = np.nan
        p = np.array([250.])
        h = BUILD["horizons"](dem, p, p, p * 0, np.array([-10.]), np.ones(1))
        self.assertEqual(h[0, 8], 450)
        self.assertEqual(h[0, 35], -900)

    def test_steps_require_same_road(self):
        points = np.zeros((4, 7))
        points[:, 2] = [1, 1, 2, 2]
        points[:, 5] = [0, 5, 10, 15]
        h = np.array([0., 2., 4., 4.5])
        np.testing.assert_array_equal(BUILD["uncertain_ground"](points, h),
                                      [True, True, False, False])


def audit(directory):
    assets = directory / "terrain-assets"
    work = directory / "terrain-work"
    manifest = json.loads((assets / "manifest.json").read_bytes())
    entries = manifest["entries"]
    assert {p.name for p in assets.iterdir()} == {"manifest.json"} | {
        f"road-{k}.bin" for k in entries}
    points = valid = missing = 0
    counts = [0] * 4
    decks = {(way, lon, lat): z for way, lon, lat, z in
             json.loads((directory / "bridge/decks.json").read_bytes())}
    expected = "globalThis.RoadTerrainIndex=" + BUILD["compact"](
        dict(tag=manifest["tag"], entries=entries)) + ";"
    assert (ROOT / "js/road-terrain-index.js").read_text().strip() == expected
    ids = set()
    controls = []
    for key, (size, digest) in entries.items():
        raw = (assets / f"road-{key}.bin").read_bytes()
        assert len(raw) == size and hashlib.sha256(raw).hexdigest() == digest
        obj = json.loads(zlib.decompress(raw))
        assert obj["key"] == key and obj["v"] == 1 and obj["points"]
        picked = False
        for lon, lat, z, bearing, flag, way, rays in obj["points"]:
            points += 1
            ids.add(way)
            assert f"{(lon+72000000)//25000}-{(43000000-lat)//25000}" == key
            assert way > 0 and 0 <= bearing < 360 and flag in (0, 1, 2, 3)
            counts[flag] += 1
            if flag == 1:
                assert z == decks.pop((way, lon, lat), None)
            if z is None:
                assert flag != 0 and rays is None
                continue
            valid += 1
            assert flag in (0, 1) and isinstance(z, int)
            assert len(rays) == 36 and min(rays) >= -900 and max(rays) <= 900
            missing += rays.count(-900)
            if not picked and flag == 0 and min(rays) > -900:
                controls.append([lon, lat, z, *rays])
                picked = True
    stats = manifest["stats"]
    assert not decks and counts == stats["pointsByFlag"]
    assert missing == stats["missingDirectionsAtKnownHeight"]
    assert 36 * valid - missing == stats["validDirections"]
    assert (points, len(ids), valid) == (stats["points"], stats["ways"], stats["validHeights"])
    print(len(entries), "files", points, "points", len(ids), "ways", valid, "heights")
    check_geodesic(work, np.asarray(controls))


def check_geodesic(work, controls):
    # Reproject endpoints of WGS84 geodesics, independently of UTM azimuth corrections.
    from scipy.ndimage import map_coordinates
    dem = BUILD["read_dem"](work)

    def at(lon, lat):
        x, y = BUILD["UTM"].transform(lon, lat)
        return map_coordinates(dem, [BUILD["Y0"] - .5 - y, x - BUILD["X0"] - .5],
                               order=1, cval=np.nan)

    lon, lat, dm = controls[:, :3].T
    z = at(lon / 1e6, lat / 1e6)
    radii = BUILD["RADII"]
    size = len(controls) * 36 * len(radii)
    x, y, _ = Geod(ellps="WGS84").fwd(
        np.repeat(lon / 1e6, 36 * len(radii)), np.repeat(lat / 1e6, 36 * len(radii)),
        np.tile(np.repeat(np.arange(0., 360., 10.), len(radii)), len(controls)),
        np.tile(radii, size // len(radii)))
    slopes = (at(x, y).reshape(len(z), 36, -1) - z[:, None, None] - 1.5) / radii
    angles = np.degrees(np.arctan(slopes.max(axis=2)))
    dz, da = abs(z - dm / 10), abs(angles - controls[:, 3:] / 10)
    print(len(dz), "elevations, m", np.percentile(dz, [50, 95, 100]))
    print(da.size, "rays, deg", np.percentile(da, [50, 95, 100]))
    assert len(dz) > 100 and np.percentile(dz, 95) < .10 and np.percentile(da, 95) < .10


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--audit":
        audit(Path(sys.argv[2]))
    else:
        unittest.main()
