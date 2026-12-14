"""Build an MA road supplement outside the original 60 x 10 km road project."""

from __future__ import annotations

import argparse
import hashlib
import io
import itertools
import json
import math
import re
import runpy
import threading
import time
import xml.etree.ElementTree as ET
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import osmium
from pyproj import Transformer

BASE = runpy.run_path(str(Path(__file__).with_name("build-road-terrain.py")))
MA = runpy.run_path(str(Path(__file__).with_name("build-ma-terrain.py")))
UTM = {z: Transformer.from_crs(4326, 26900 + z, always_xy=True) for z in (18, 19)}
LL = {z: Transformer.from_crs(26900 + z, 4326, always_xy=True) for z in (18, 19)}
DTYPE = [("lon", "<i4"), ("lat", "<i4"), ("id", "<i8"), ("flag", "u1"), ("bearing", "<u2")]
SOURCE = "https://prd-tnm.s3.amazonaws.com/"
PROJECTS = ("MA_Western_B24", "MA_CentralEastern_2021_B21")
ISLAND_PROJECTS = ("MA_NE_CMGP_Sandy_Z19_A3_2015", "MA_NE_CMGP_Sandy_Z19_2013")
TAG = "terrain-ma-roads-v2"


def edges(pbf):
    ways = (
        osmium.FileProcessor(pbf)
        .with_locations()
        .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
        .with_filter(osmium.filter.KeyFilter("highway"))
    )
    for way in ways:
        tags = way.tags
        if tags["highway"] not in BASE["HIGHWAYS"] or tags.get("area") == "yes":
            continue
        access = next(
            (tags[k] for k in ("motorcar", "motor_vehicle", "vehicle", "access") if k in tags), None
        )
        if access in ("no", "private") or tags.get("service") in ("driveway", "parking_aisle"):
            continue
        nodes = [(n.lon, n.lat) for n in way.nodes]
        nodes = [a for i, a in enumerate(nodes) if i == 0 or a != nodes[i - 1]]
        flag = BASE["classify"](tags)
        for i, (a, b) in enumerate(itertools.pairwise(nodes)):
            yield *a, *b, way.id, flag, i == len(nodes) - 2


def project(block, shape, groups):
    import shapely

    lon1, lat1, lon2, lat2, way, flag, last = np.asarray(block).T
    dx = (lon2 - lon1) * 111320 * np.cos(np.radians((lat1 + lat2) * 0.5))
    dy = (lat2 - lat1) * 111132
    n = np.maximum(1, np.ceil(np.hypot(dx, dy) / 9.95)).astype(int)
    counts = n + last.astype(int)
    i = np.repeat(np.arange(len(n)), counts)
    t = (np.arange(len(i)) - (np.cumsum(counts) - counts)[i]) / n[i]
    lon = np.rint((lon1[i] + (lon2[i] - lon1[i]) * t) * 1e6).astype("i4")
    lat = np.rint((lat1[i] + (lat2[i] - lat1[i]) * t) * 1e6).astype("i4")
    bearing = np.rint(np.degrees(np.arctan2(dx[i], dy[i]))).astype(int) % 360
    ok = shapely.contains_xy(shape, lon / 1e6, lat / 1e6)
    for z in (18, 19):
        take = ok & ((lon < -72000000) if z == 18 else (lon >= -72000000))
        x, y = UTM[z].transform(lon[take] / 1e6, lat[take] / 1e6)
        tile = (np.floor(x / 10000) * 1000 + np.ceil(y / 10000)).astype(int)
        pts = np.empty(int(take.sum()), dtype=DTYPE)
        pts["lon"], pts["lat"] = lon[take], lat[take]
        pts["flag"], pts["id"], pts["bearing"] = flag[i[take]], way[i[take]], bearing[take]
        order = np.argsort(tile, kind="stable")
        for batch in np.split(order, np.flatnonzero(np.diff(tile[order])) + 1):
            if not len(batch):
                continue
            col, row = divmod(int(tile[batch[0]]), 1000)
            if z == 19 and 28 <= col <= 33 and row == 469:
                continue
            groups.setdefault(f"{z}-x{col}y{row}", []).append(pts[batch])


def prepare(work, pbf, mask_dir):
    if BASE["sha256"](pbf) != BASE["HASHES"][BASE["PBF"]]:
        raise ValueError("Unexpected OSM extract")
    shape = MA["boundary"](mask_dir)
    groups = {}
    batch = []
    for edge in edges(pbf):
        batch.append(edge)
        if len(batch) >= 90000:
            project(batch, shape, groups)
            batch.clear()
    if batch:
        project(batch, shape, groups)
    dest = work / "roads"
    dest.mkdir(parents=True, exist_ok=True)
    count = 0
    for key, parts in sorted(groups.items()):
        pts = np.concatenate(parts)
        count += len(pts)
        np.save(dest / (key + ".npy"), pts)
    print("Road samples", count, "in", len(groups), "UTM squares", flush=True)


def major_roads(work, pbf):
    ways = (
        osmium.FileProcessor(pbf)
        .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
        .with_filter(osmium.filter.KeyFilter("highway"))
    )
    heavy = {"motorway", "trunk", "primary", "secondary", "tertiary"}
    heavy |= {k + "_link" for k in heavy}
    ids = np.array([w.id for w in ways if w.tags["highway"] in heavy], dtype="i8")
    np.save(work / "major.npy", np.sort(ids))
    print(len(ids), "through-road identifiers", flush=True)


connections = threading.local()


def fetch(record, bounds):
    """HTTP persistent connections. Every subrequest uses the exact S3 object ETag."""
    import http.client

    begin, end = bounds
    for trial in range(5):
        conn = getattr(connections, "s3", None)
        if conn is None:
            conn = connections.s3 = http.client.HTTPSConnection("prd-tnm.s3.amazonaws.com", timeout=38)
        try:
            conn.request(
                "GET",
                "/" + record["Key"],
                headers={
                    "Range": f"bytes={begin}-{end - 1}",
                    "If-Match": record["ETag"],
                    "User-Agent": "SolarLess-MA-Terrain-Builder/2",
                },
            )
            r = conn.getresponse()
            if (
                r.status != 206
                or r.getheader("ETag") != record["ETag"]
                or r.getheader("Content-Range") != f"bytes {begin}-{end - 1}/{record['Size']}"
            ):
                raise OSError(f"{r.status} COG changed or range invalid")
            data = r.read()
            if len(data) != end - begin:
                raise OSError("Truncated range")
            return data
        except Exception:
            conn.close()
            connections.s3 = None
            if trial == 4:
                raise
            time.sleep(0.35 * 2**trial)


def intervals(page, ids):
    result = []
    for block in sorted(map(int, ids)):
        start = page.dataoffsets[block]
        end = start + page.databytecounts[block]
        if result and start - result[-1][1] <= 340000 and end - result[-1][0] <= 12 * 1024**2:
            result[-1][1] = end
            result[-1][2].append(block)
        else:
            result.append([start, end, [block]])
    return result


def source_tile(record, z, x0, y0, tx, ty, pool):
    import tifffile

    head = fetch(record, (0, 16384))
    src = tifffile.TiffFile(io.BytesIO(head))
    page = src.pages[0]
    t = page.geotiff_tags
    width = page.tilewidth
    assert width in (256, 512) and page.tilelength == width and page.shape == (10012, 10012)
    across = math.ceil(10012 / width)
    assert int(t["ProjectedCSTypeGeoKey"]) == 26900 + z and t["ModelPixelScale"][:2] == [1.0, 1.0]
    x, y = t["ModelTiepoint"][3:5]
    assert abs(x - x0 + 6) < 0.01 and abs(y - y0 - 6) < 0.01
    u, v = tx - x - 0.5, y - ty - 0.5
    ids = np.unique(
        np.concatenate(
            [((u + dx) // width + across * ((v + dy) // width)).astype(int) for dx in (0, 1) for dy in (0, 1)]
        )
    )
    chunks = intervals(page, ids)
    ranges = [(0, 16384, hashlib.sha256(head).hexdigest())]
    dem = np.full((10240, 10240), np.nan, dtype="f4")
    jobs = [pool.submit(fetch, record, (a, b)) for a, b, _ in chunks]
    for (a, b, blocks), job in zip(chunks, jobs):
        data = job.result()
        ranges.append((a, b, hashlib.sha256(data).hexdigest()))
        for block in blocks:
            offset = page.dataoffsets[block] - a
            buf = data[offset : offset + page.databytecounts[block]]
            tile = page.decode(buf, block)[0].reshape(width, width)
            col, row = block % across, block // across
            dem[row * width : (row + 1) * width, col * width : (col + 1) * width] = np.where(
                tile == page.nodata, np.nan, tile
            )
    src.close()
    # COG boundary blocks can be zero-filled to a multiple of 256/512.
    # Artificial padding is not terrain at sea level.
    dem[10012:, :] = np.nan
    dem[:, 10012:] = np.nan
    return dem, u, v, dict(record, ranges=ranges, blocks=len(ids))


def lookup(records):
    lookup = {}
    for record in records:
        name = record["Key"].split("/")[-1]
        if any(name.endswith("_" + p + ".tif") for p in ISLAND_PROJECTS):
            m = re.search(r"_x(39|40|41)y(457|458)_", name)
            if m:
                lookup.setdefault(f"19-x{m[1]}y{m[2]}", []).append(record)
            continue
        if not any(name.endswith("_" + p + ".tif") for p in PROJECTS):
            continue
        m = re.search(r"1M_(1[89])_x([0-9]+)y([0-9]+)", name)
        if m:
            lookup.setdefault(f"{m[1]}-x{m[2]}y{m[3]}", []).append(record)
    for values in lookup.values():
        values.sort(key=lambda r: ("2013.tif" in r["Key"], -int(r["Size"])))
    return lookup


def process(work, path, choices, major, pool):
    from pyproj import Proj

    z, col, row = map(int, re.findall(r"[0-9]+", path.stem))
    points = np.load(path)
    tx, ty = UTM[z].transform(points["lon"] / 1e6, points["lat"] / 1e6)
    height = np.full(len(points), np.nan)
    rays = np.full((len(points), 36), -900, dtype="i2")
    heavy = np.isin(points["id"], major, kind="sort") & (points["flag"] == 0)
    meta = []
    for record in choices:
        want = ~np.isfinite(height) & (points["flag"] == 0)
        if not want.any():
            break
        dem, u, v, info = source_tile(record, z, col * 10000, row * 10000, tx[want], ty[want], pool)
        h = BASE["ground_heights"](dem, u, v)
        valid = np.isfinite(h) & (h >= -8) & (h < 1100)
        take = np.flatnonzero(want)[valid]
        height[take] = h[valid]
        info["valid"] = len(take)
        meta.append(info)
        sel = heavy[want] & valid
        if sel.any():
            ids = np.flatnonzero(want)[sel]
            factors = Proj(26900 + z).get_factors(points["lon"][ids] / 1e6, points["lat"][ids] / 1e6)
            rays[ids] = BASE["horizons"](
                dem, u[sel], v[sel], h[sel], factors.meridian_convergence, factors.meridional_scale
            )
        del dem
    out = work / "processed"
    temp = out / (path.stem + ".part.npz")
    np.savez_compressed(temp, height=height, rays=rays, metadata=np.array(json.dumps(meta)))
    temp.replace(out / (path.stem + ".npz"))
    return sum(b - a for src in meta for a, b, _ in src["ranges"]), int(np.isfinite(height).sum())


def produce(work, workers):
    sources = lookup(json.loads((work / "catalog.json").read_text()))
    major = np.load(work / "major.npy")
    out = work / "processed"
    out.mkdir(exist_ok=True)
    tasks = [p for p in (work / "roads").glob("*.npy") if not (out / (p.stem + ".npz")).exists()]
    tasks.sort(key=lambda p: (-p.stat().st_size, p.stem))
    t = time.monotonic()
    total = n = 0
    print(len(tasks), "source cells", flush=True)
    with ThreadPoolExecutor(workers) as pool, ThreadPoolExecutor(2) as dec:
        futs = []
        for p in tasks:
            futs.append(dec.submit(process, work, p, sources[p.stem], major, pool))
        errors = []
        for i, f in enumerate(futs):
            if exc := f.exception():
                print("Failed cell", tasks[i].stem, repr(exc), flush=True)
                errors.append(tasks[i].stem)
                continue
            size, count = f.result()
            total += size
            n += count
            dt = time.monotonic() - t
            print(
                i + 1,
                tasks[i].stem,
                count,
                n,
                round(total / 1e6),
                round(dt, 2),
                round(total / 1e6 / dt, 1),
                "MB/s",
                flush=True,
            )
        if errors:
            raise RuntimeError(f"Failed USGS cells, retry the acquisition step: {errors}")


def list_projects(work):
    """Get only metadata. A published inventory can be used instead to replay fixed inputs."""
    records = []
    for project in PROJECTS + ISLAND_PROJECTS:
        prefix = "StagedProducts/Elevation/1m/Projects/" + project + "/TIFF/"
        with urlopen(SOURCE + "?list-type=2&prefix=" + prefix + "&delimiter=/", timeout=30) as response:
            xml = ET.fromstring(response.read())
        if xml.findtext("{*}IsTruncated") != "false":
            raise ValueError("Incomplete USGS project list")
        for item in xml.findall("{*}Contents"):
            row = {name: item.findtext("{*}" + name) for name in ("Key", "LastModified", "ETag", "Size")}
            if row["Key"].endswith(".tif"):
                records.append(row)
    (work / "catalog.json").write_text(json.dumps(records, indent=1))


def cell_ids(points):
    """0.025 degree dispatch grid. Use integer arithmetic at exact E6 boundaries."""
    col = (points["lon"] + 74000000) // 25000
    row = (43000000 - points["lat"]) // 25000
    if not ((0 <= col) & (col < 165) & (0 <= row) & (row < 74)).all():
        raise ValueError("Outside MA extent")
    return row * 165 + col


def hilbert(cell):
    """Keep each file spatially compact with a Hilbert traversal of occupied cells."""
    y, x = divmod(int(cell), 165)
    index = 0
    for k in (128, 64, 32, 16, 8, 4, 2, 1):
        rx, ry = int(bool(x & k)), int(bool(y & k))
        index += k * k * ((3 * rx) ^ ry)
        if not ry:
            if rx:
                x, y = k - 1 - x, k - 1 - y
            x, y = y, x
    return index


def groups(cells, target=57000):
    count = np.bincount(cells)
    ordered = sorted(map(int, np.flatnonzero(count)), key=hilbert)
    chunks = []
    current = []
    total = 0
    for key in ordered:
        size = int(count[key])
        if size > target:
            raise ValueError("Dense road cell needs subdivision")
        if total + size > target:
            chunks.append(current)
            current = []
            total = 0
        current.append(key)
        total += size
    if current:
        chunks.append(current)
    return chunks


def flag_heights(points, height):
    """Keep structures explicit, never replace a deck by bare earth."""
    flags = points["flag"].copy()
    lon, lat = points["lon"], points["lat"]
    dx = np.diff(lon) * 0.111320 * np.cos(np.radians(lat[:-1] * 1e-6))
    dy = np.diff(lat) * 0.111132
    step = np.hypot(dx, dy)
    bad = (
        (np.diff(points["id"]) == 0)
        & (step <= 10.15)
        & (np.abs(np.diff(height)) > np.maximum(0.6, step * 0.2))
    )
    invalid = (
        (~np.isfinite(height)) | (height < -8) | (height >= 1100) | np.r_[bad, False] | np.r_[False, bad]
    )
    flags[(flags == 0) & invalid] = 3
    return flags


def mask_tile_edges(points, rays, key):
    """Independently reject rays leaving the 10,012 m survey raster.

    The six-metre survey overlap is part of the file. Allow another metre
    inside its true boundary for bilinear support and subpixel offsets.
    """
    from pyproj import Proj

    zone, col, row = map(int, re.findall(r"[0-9]+", key))
    ids = np.flatnonzero((rays != -900).any(axis=1))
    if not len(ids):
        return
    lon, lat = points["lon"][ids] / 1e6, points["lat"][ids] / 1e6
    x, y = UTM[zone].transform(lon, lat)
    u, v = x - col * 10000 + 5.5, row * 10000 - y + 5.5
    edge = (u < 205) | (u > 9806) | (v < 205) | (v > 9806)
    if not edge.any():
        return
    factors = Proj(26900 + zone).get_factors(lon[edge], lat[edge])
    azimuth = np.radians(np.arange(0, 360, 10) - factors.meridian_convergence[:, None])
    length = 200 * factors.meridional_scale[:, None]
    sx = u[edge, None] + length * np.sin(azimuth)
    sy = v[edge, None] - length * np.cos(azimuth)
    off = (sx < 1) | (sx > 10010) | (sy < 1) | (sy > 10010)
    rays[ids[edge]] = np.where(off, -900, rays[ids[edge]])


def combine(work, files):
    """One pass over the per-square products. A missing square aborts publication."""
    count = sum(len(np.load(p, mmap_mode="r")) for p in files)
    pts = np.empty(count, dtype=DTYPE)
    z = np.zeros(count, dtype="i2")
    rays = np.full((count, 36), -900, dtype="i2")
    inventory = {}
    offset = 0
    for p in files:
        points = np.load(p)
        region = slice(offset, offset + len(points))
        pts[region] = points
        with np.load(work / "processed" / (p.stem + ".npz")) as item:
            heights = item["height"]
            checks = flag_heights(points, heights)
            pts["flag"][region] = checks
            good = checks == 0
            z[region][good] = np.rint(heights[good] * 10).astype("i2")
            subset = item["rays"]
            subset[~good, :] = -900
            mask_tile_edges(points, subset, p.stem)
            rays[region] = subset
            inventory[p.stem] = {
                "samples": len(points),
                "heights": int(good.sum()),
                "inputs": json.loads(str(item["metadata"])),
            }
        offset += len(points)
    return pts, z, rays, inventory


def encode(key, indices, pts, z, rays):
    """Compatible with v1 RoadTerrain.reader. Null rays use the standard terrain fallback."""
    import orjson

    p = pts[indices]
    r = rays[indices]
    values = np.column_stack((p["lon"], p["lat"], z[indices], p["bearing"], p["flag"], p["id"])).tolist()
    available = (r != -900).any(axis=1)
    for i, row in enumerate(values):
        if row[4]:
            row[2] = None
        row.append(r[i].tolist() if available[i] else None)
    raw = orjson.dumps({"v": 1, "key": key, "points": values})
    return zlib.compress(raw, 6)


def js_index(entries, coverage):
    # One sparse run per contiguous row fragment, expanded to a 12 KiB typed
    # array on load. No OSM identifiers or individual road points in the APK.
    grid = np.zeros(165 * 74, dtype="u1")
    for i, cells in enumerate(coverage, 1):
        grid[cells] = i
    starts = np.r_[0, np.flatnonzero(np.diff(grid)) + 1, len(grid)]
    runs = [[int(a), int(b), int(grid[a])] for a, b in itertools.pairwise(starts) if grid[a]]
    compact = BASE["compact"]
    return f"""// Generated by tools/build-ma-roads.py.
globalThis.MaRoadsIndex=(()=>{{
    const grid=new Uint8Array(165*74);
    for(const [start,end,id] of {compact(runs)})grid.fill(id,start,end);
    function keyFor(lon,lat){{
        if(!Number.isFinite(lon)||!Number.isFinite(lat))return null;
        const x=Math.floor((lon+74)*40+1e-10),y=Math.floor((43-lat)*40+1e-10);
        if(x<0||x>=165||y<0||y>=74)return null;
        const id=grid[y*165+x];
        return id?'m'+String(id-1).padStart(3,'0'):null;
    }}
    return {{tag:'{TAG}',keyFor,entries:{compact(entries)}}};
}})();
"""


def pack(work, out, index, workers, files=None):
    import orjson

    full = files is None
    if full:
        files = sorted((work / "roads").glob("*.npy"))
        if len(files) != 283:
            raise ValueError("Incomplete road set")
    pts, z, rays, inventory = combine(work, files)
    if full and len(pts) != 10546406:
        raise ValueError("Road set differs from the pinned source and boundary")
    if any(not info["heights"] for info in inventory.values()):
        print("No ground coverage:", [k for k, v in inventory.items() if not v["heights"]], flush=True)
    cells = cell_ids(pts)
    coverage = groups(cells)
    if len(coverage) > 217:
        raise ValueError("Too many files")
    dispatch = np.zeros(165 * 74, dtype="u1")
    for i, group in enumerate(coverage):
        dispatch[group] = i
    chunks = dispatch[cells]
    order = np.argsort(chunks, kind="stable")
    slices = np.split(order, np.flatnonzero(np.diff(chunks[order])) + 1)
    print("Packing", len(pts), "samples in", len(slices), "chunks", flush=True)
    out.mkdir(exist_ok=True, parents=True)
    entries = {}

    def write(task):
        i, ids = task
        key = f"m{i:03d}"
        data = encode(key, ids, pts, z, rays)
        if len(data) > 1800000 or len(ids) > 80000:
            raise ValueError(f"Excessive size {key} {len(data)}")
        (out / f"road-{key}.bin").write_bytes(data)
        return key, [len(data), hashlib.sha256(data).hexdigest()]

    with ThreadPoolExecutor(workers) as pool:
        for k, entry in pool.map(write, enumerate(slices)):
            entries[k] = entry
    inputs = orjson.dumps(inventory, option=orjson.OPT_SORT_KEYS)
    compressed = zlib.compress(inputs, 9)
    if len(compressed) > 2000000:
        raise ValueError("Source log too large")
    (out / "sources.json.zlib").write_bytes(compressed)
    rayCount = np.count_nonzero(rays != -900, axis=1)
    stats = {
        "points": len(pts),
        "ways": len(np.unique(pts["id"])),
        "pointsByFlag": np.bincount(pts["flag"], minlength=4).tolist(),
        "validHeights": int(np.count_nonzero(pts["flag"] == 0)),
        "anyHorizon": int(np.count_nonzero(rayCount > 0)),
        "fullHorizon": int(np.count_nonzero(rayCount == 36)),
        "validDirections": int(rayCount.sum()),
        "cells": len(np.unique(cells)),
        "assets": len(entries),
        "bytes": sum(e[0] for e in entries.values()),
        "largest": max(e[0] for e in entries.values()),
    }
    manifest = {
        "v": 1,
        "tag": TAG,
        "credit": "© OpenStreetMap contributors via Geofabrik, USGS 3DEP (public domain), MassGIS (Bureau of Geographic Information), Commonwealth of Massachusetts EOTSS",
        "license": "ODbL 1.0",
        "licenseUrl": "https://opendatacommons.org/licenses/odbl/1-0/",
        "osm": {
            "url": BASE["OSM_URL"] + BASE["PBF"],
            "sha256": BASE["HASHES"][BASE["PBF"]],
            "extractTimestamp": "2026-12-13T21:20:59Z",
            "copyright": "https://www.openstreetmap.org/copyright",
        },
        "boundary": {"url": MA["OUTLINE"], "sha256": MA["OUTLINE_SHA"], "insetM": 15},
        "dem": {
            "root": SOURCE,
            "crs": [26918, 26919],
            "verticalDatum": "NAVD88",
            "resolutionM": 1,
            "sourceLog": "sources.json.zlib",
            "sha256": hashlib.sha256(compressed).hexdigest(),
            "rangeConvention": "half-open bytes",
            "utmSquares": len(inventory),
        },
        "excludes": {
            "tag": BASE["TAG"],
            "crs": 26919,
            "west": 280000,
            "east": 340000,
            "south": 4680000,
            "north": 4690000,
        },
        "horizon": {
            "eyeM": 1.5,
            "radiiM": BASE["RADII"].astype(int).tolist(),
            "azimuthStepDeg": 10,
            "missing": -900,
        },
        "stats": stats,
        "entries": entries,
        "grid": {"west": -74, "north": 43, "scale": 40, "columns": 165, "rows": 74, "coverage": coverage},
    }
    (out / "manifest.json").write_bytes(
        orjson.dumps(manifest, option=orjson.OPT_INDENT_2 | orjson.OPT_APPEND_NEWLINE)
    )
    index.write_text(js_index(entries, coverage), encoding="utf-8", newline="\n")
    print(stats, flush=True)


def replay_catalog(work, published):
    manifest = json.loads((published / "manifest.json").read_bytes())
    blob = (published / "sources.json.zlib").read_bytes()
    if hashlib.sha256(blob).hexdigest() != manifest["dem"]["sha256"]:
        raise ValueError("Public source inventory checksum mismatch")
    inventory = json.loads(zlib.decompress(blob))
    records = []
    for tile in inventory.values():
        for item in tile["inputs"]:
            records.append({k: item[k] for k in ("Key", "LastModified", "ETag", "Size")})
    (work / "catalog.json").write_text(json.dumps(records, indent=1))
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, default=Path("dist-release/ui79/ma-roads-work"))
    parser.add_argument("--out", type=Path, default=Path("dist-release/ui79/ma-roads-assets"))
    parser.add_argument("--index", type=Path, default=Path("js/ma-roads-index.js"))
    parser.add_argument("--pbf", type=Path, default=Path("dist-release/ui77/terrain-work") / BASE["PBF"])
    parser.add_argument("--boundary-dir", type=Path, default=Path("dist-release/ui78/ma-work"))
    parser.add_argument("--stage", choices=["all", "prepare", "acquire", "pack"], default="all")
    parser.add_argument(
        "--published", type=Path, help="Replay the pinned source log in this release directory"
    )
    parser.add_argument("--connections", type=int, default=9, choices=range(1, 13))
    args = parser.parse_args()
    work = args.work
    work.mkdir(exist_ok=True, parents=True)
    pinned = replay_catalog(work, args.published) if args.published else None
    if args.stage in ("all", "prepare"):
        prepare(work, args.pbf, args.boundary_dir)
        major_roads(work, args.pbf)
    if args.stage in ("all", "acquire"):
        if not pinned:
            list_projects(work)
        produce(work, args.connections)
    if args.stage in ("all", "pack"):
        pack(work, args.out, args.index, 4)
        if pinned and json.loads((args.out / "manifest.json").read_bytes()) != pinned:
            raise ValueError("Public inventory, source ranges or resulting assets differ from the release")


if __name__ == "__main__":
    main()
