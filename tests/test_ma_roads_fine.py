"""Road supplement checks. Network is only used with --controls."""

import argparse
import hashlib
import json
import re
import runpy
import sys
import unittest
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODULE = runpy.run_path(str(ROOT / "tools/build-ma-roads.py"))


class FineRoadTests(unittest.TestCase):
    def test_keep_v1_deck_and_road_corridor_separate(self):
        from shapely.geometry import box

        ll = MODULE["LL"][19]
        groups = {}
        edges = []
        for x in (269000, 279999, 280001, 330000, 339999, 340001):
            a = ll.transform(x, 4685245)
            b = ll.transform(x, 4685250)
            edges.append((*a, *b, x, 0, True))
        MODULE["project"](edges, box(-74, 41, -69, 43), groups)
        pts = np.concatenate([a for blocks in groups.values() for a in blocks])
        self.assertEqual(set(pts["id"]), {269000, 279999, 340001})
        self.assertEqual(set(groups), {"19-x26y469", "19-x27y469", "19-x34y469"})

    def test_discard_steps_and_preserve_explicit_structures(self):
        pts = np.zeros(8, dtype=MODULE["DTYPE"])
        pts["lat"] = 42200000 + np.arange(8) * 40
        pts["flag"] = [0, 0, 0, 0, 1, 2, 3, 0]
        pts["id"] = [1, 1, 2, 2, 3, 3, 3, 4]
        z = np.array([1, 1.5, 8, 9.5, np.nan, np.nan, np.nan, np.nan])
        np.testing.assert_array_equal(MODULE["flag_heights"](pts, z), [0, 0, 3, 3, 1, 2, 3, 3])

    def test_unsigned_index_and_stable_adjoining_cells(self):
        pts = np.zeros(3, dtype=MODULE["DTYPE"])
        pts["lon"] = [-73000001, -73000000, -72999999]
        pts["lat"] = 42000000
        ids = MODULE["cell_ids"](pts)
        np.testing.assert_array_equal(ids, [40 * 165 + 39, 40 * 165 + 40, 40 * 165 + 40])
        groups = MODULE["groups"](ids, target=2)
        self.assertEqual(sorted(map(len, groups)), [1, 1])
        self.assertEqual(len({MODULE["hilbert"](k) for k in range(165 * 74)}), 165 * 74)

    def test_range_budget_skips_unrequested_blocks(self):
        class Page:
            dataoffsets = (1000, 2000, 2200, 500000, 15000000)
            databytecounts = (1000, 200, 1000, 12000, 2000)

        self.assertEqual(
            MODULE["intervals"](Page(), [4, 0, 2]), [[1000, 3200, [0, 2]], [15000000, 15002000, [4]]]
        )

    def test_cog_zero_padding_never_creates_a_horizon(self):
        pts = np.zeros(2, dtype=MODULE["DTYPE"])
        for n, x in enumerate((299998, 295000)):
            lon, lat = MODULE["LL"][19].transform(x, 4676873)
            pts["lon"][n] = round(lon * 1e6)
            pts["lat"][n] = round(lat * 1e6)
        rays = np.full((2, 36), 42)
        MODULE["mask_tile_edges"](pts, rays, "19-x29y468")
        self.assertEqual(rays[0, 9], -900)
        self.assertEqual(rays[0, 27], 42)
        self.assertTrue((rays[1] == 42).all())

    def test_height_without_horizon_returns_null_rays(self):
        pts = np.zeros(2, dtype=MODULE["DTYPE"])
        pts["flag"] = [0, 1]
        q = MODULE["encode"]("m001", np.arange(2), pts, np.array([87, 0]), np.full((2, 36), -900))
        packet = json.loads(zlib.decompress(q))
        self.assertEqual(packet["key"], "m001")
        self.assertEqual(packet["points"][0][2], 87)
        self.assertIsNone(packet["points"][0][-1])
        self.assertIsNone(packet["points"][1][2])


def controls_for_assets(records):
    """Read a single unmodified public GeoTIFF window using the GDAL decoder."""
    import rasterio
    from pyproj import Geod
    from rasterio.windows import Window
    from scipy.ndimage import map_coordinates

    cell, row, info = records
    lon, lat, z, _, _, _, rays = row
    lon /= 1e6
    lat /= 1e6
    zone = int(cell.split("-")[0])
    transform = MODULE["UTM"][zone]
    x, y = transform.transform(lon, lat)
    distances = MODULE["BASE"]["RADII"]
    azimuth = np.repeat(np.arange(36, dtype=float) * 10, len(distances))
    radius = np.tile(distances, 36)
    a, b, _ = Geod(ellps="WGS84").fwd(np.full_like(radius, lon), np.full_like(radius, lat), azimuth, radius)
    sx, sy = transform.transform(a, b)
    for source in info["inputs"]:
        url = "https://prd-tnm.s3.amazonaws.com/" + source["Key"]
        with (
            rasterio.Env(
                GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
                GDAL_HTTP_TIMEOUT="30",
                GDAL_HTTP_MAX_RETRY="2",
                CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
            ),
            rasterio.open("/vsicurl/" + url) as src,
        ):
            assert src.crs.to_epsg() == 26900 + zone
            u, v = (~src.transform) * (x, y)
            win = Window(int(u) - 204, int(v) - 204, 409, 409).intersection(
                Window(0, 0, src.width, src.height)
            )
            g = src.window_transform(win)
            data = src.read(1, window=win, masked=True).filled(np.nan)
        i, j = (~g) * (np.r_[x, sx], np.r_[y, sy])
        heights = map_coordinates(data.astype("f8"), [j - 0.5, i - 0.5], order=1, cval=np.nan)
        if not np.isfinite(heights[0]):
            continue
        slopes = (heights[1:].reshape(36, -1) - heights[0] - 1.5) / distances
        angles = np.degrees(np.arctan(slopes.max(axis=1)))
        assert np.isfinite(angles).all(), cell
        return np.abs(heights[0] - z / 10), np.abs(angles - np.array(rays) / 10)
    raise ValueError("No independent height at " + cell)


def load_sources(folder, manifest):
    compressed = (folder / "sources.json.zlib").read_bytes()
    assert hashlib.sha256(compressed).hexdigest() == manifest["dem"]["sha256"]
    inventory = json.loads(zlib.decompress(compressed))
    assert len(inventory) == manifest["dem"]["utmSquares"]
    for key, item in inventory.items():
        zone, col, row = map(int, re.findall(r"[0-9]+", key))
        assert not (zone == 19 and 28 <= col <= 33 and row == 469)
        for source in item["inputs"]:
            assert source["Key"].startswith("StagedProducts/Elevation/1m/Projects/")
            last = 0
            for start, end, sha in source["ranges"]:
                assert 0 <= last <= start < end <= int(source["Size"])
                assert len(sha) == 64 and len(bytes.fromhex(sha)) == 32
                last = end
    return inventory


def audit(folder, index, check):
    import orjson

    manifest = json.loads((folder / "manifest.json").read_bytes())
    entries = manifest["entries"]
    coverage = manifest["grid"]["coverage"]
    assert len(entries) == len(coverage) < 218
    assert index.read_text(encoding="utf-8") == MODULE["js_index"](entries, coverage)
    assert {p.name for p in folder.iterdir()} == {"manifest.json", "sources.json.zlib"} | {
        f"road-{k}.bin" for k in entries
    }
    inventory = load_sources(folder, manifest)
    counts = [0] * 4
    rays = full = valid = 0
    ids = set()
    bucket = {}
    samples = []
    for n, (key, (size, digest)) in enumerate(entries.items()):
        data = (folder / f"road-{key}.bin").read_bytes()
        assert 0 < len(data) == size <= 1800000 and hashlib.sha256(data).hexdigest() == digest
        packet = orjson.loads(zlib.decompress(data))
        assert packet["key"] == key and packet["v"] == 1 and 0 < len(packet["points"]) <= 80000
        found = set()
        selected = 0
        for row in packet["points"]:
            lon, lat, z, bearing, flag, way, view = row
            cell = ((43000000 - lat) // 25000) * 165 + (lon + 74000000) // 25000
            found.add(cell)
            assert way > 0 and 0 <= bearing < 360 and 0 <= flag <= 3
            ids.add(way)
            counts[flag] += 1
            if flag:
                assert z is None and view is None
                continue
            assert isinstance(z, int) and -80 <= z <= 11000
            if view is not None:
                assert len(view) == 36 and min(view) >= -900 and max(view) < 900
                rays += 1
                missing = view.count(-900)
                full += int(missing == 0)
                valid += 36 - missing
                if not missing and selected < 10:
                    samples.append(row)
                    selected += 1
        assert set(coverage[n]) == found
        for cell in found:
            assert cell not in bucket
            bucket[cell] = key
    stats = manifest["stats"]
    assert stats["pointsByFlag"] == counts and stats["points"] == sum(counts)
    assert stats["validHeights"] == counts[0] == sum(item["heights"] for item in inventory.values())
    assert stats["points"] == sum(item["samples"] for item in inventory.values())
    assert stats["ways"] == len(ids) and stats["cells"] == len(bucket)
    assert (stats["anyHorizon"], stats["fullHorizon"], stats["validDirections"]) == (rays, full, valid)
    print("All packs verified", stats, flush=True)
    if check:
        unique = {}
        for row in samples:
            zone = 19 if row[0] >= -72000000 else 18
            x, y = MODULE["UTM"][zone].transform(row[0] / 1e6, row[1] / 1e6)
            key = f"{zone}-x{int(x // 10000)}y{int(np.ceil(y / 10000))}"
            if key not in inventory:
                raise ValueError("Unexpected source area " + key)
            if key not in unique:
                unique[key] = (key, row, inventory[key])
        keys = sorted(unique)
        picks = {keys[k] for k in np.linspace(0, len(keys) - 1, min(len(keys), 40), dtype=int)}
        picks.update(k for k in keys if re.match("19-x(39|40|41)y45[78]$", k))
        with ThreadPoolExecutor(4) as pool:
            diff = list(pool.map(controls_for_assets, [unique[k] for k in sorted(picks)]))
        heights, angles = zip(*diff)
        for label, values in [("m", np.array(heights)), ("degrees", np.ravel(angles))]:
            print(len(values), label, "median / p95 / max", np.percentile(values, [50, 95, 100]), flush=True)
            assert max(values) < 0.06


if __name__ == "__main__":
    if "--audit" in sys.argv:
        parser = argparse.ArgumentParser()
        parser.add_argument("--audit", type=Path, required=True)
        parser.add_argument("--index", type=Path, default=ROOT / "js/ma-roads-index.js")
        parser.add_argument("--controls", action="store_true")
        args = parser.parse_args()
        audit(args.audit, args.index, args.controls)
    else:
        unittest.main()
