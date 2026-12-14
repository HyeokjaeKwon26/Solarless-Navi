"""Extract sparse bridge elevations for ordered OSM bridge samples. See docs/BRIDGE_DECK_DATA.md."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from http.client import HTTPSConnection, HTTPException
import json
from pathlib import Path
from threading import local, Lock
from time import sleep

import laspy
import numpy as np
from scipy.spatial import cKDTree

SURVEY = "MA_CentralEastern_1_2021"
HOST = "usgs-lidar-public.s3.amazonaws.com"
RADIUS = 2.5  # metres on the ground
Z_RANGE = (-20, 300)


class Sources:
    """Keep an auditable, byte-limited cache of public EPT objects."""
    def __init__(self, directory, budget):
        self.directory = directory
        self.budget = budget
        self.lock = Lock()
        self.worker = local()
        self.files = {}

    def fetch(self, key):
        out = self.directory / key
        if not out.exists():
            out.parent.mkdir(parents=True, exist_ok=True)
            for attempt in range(4):
                if not self.budget:
                    raise ValueError(f"Missing cached {key} or download budget exhausted")
                if not hasattr(self.worker, "client"):
                    self.worker.client = HTTPSConnection(HOST, timeout=30)
                client = self.worker.client
                try:
                    client.request("GET", f"/{SURVEY}/{key}")
                    response = client.getresponse()
                    if response.status != 200:
                        raise OSError(f"{key} HTTP {response.status}")
                    size = int(response.getheader("Content-Length"))
                    with self.lock:
                        if size > self.budget:
                            raise ValueError(f"Download budget exhausted before {key}")
                        self.budget -= size
                    raw = response.read()
                    if len(raw) != size:
                        raise OSError(f"{key} truncated")
                    if key.endswith(".json"):
                        json.loads(raw)
                    elif raw[:4] != b"LASF":
                        raise ValueError(f"Invalid LAZ {key}")
                    tmp = out.with_suffix(".part")
                    tmp.write_bytes(raw)
                    tmp.replace(out)
                    break
                except (HTTPException, OSError):
                    client.close()
                    if attempt == 3:
                        raise
                    sleep(2 ** attempt)
        raw = out.read_bytes()
        with self.lock:
            self.files[key] = [len(raw), sha256(raw).hexdigest()]
        return out


def project(rows):
    lon, lat = np.radians(np.array([r[1:3] for r in rows], dtype=float).T / 1e6)
    xy = np.column_stack((lon, np.arcsinh(np.tan(lat)))) * 6378137
    return xy, np.cos(lat)


def plan(sources, xy, scales, depth, pool):
    ept = json.loads(sources.fetch("ept.json").read_bytes())
    if ept["srs"]["horizontal"] != "3857" or ept["dataType"] != "laszip":
        raise ValueError("Unexpected EPT format")
    x, y, z, east, _, _ = ept["bounds"]
    targets = []
    for level in range(depth + 1):
        width = (east - x) / 2**level
        # Include adjacent cells if a search circle crosses a boundary.
        margin = (RADIUS + .05) / scales[:, None]
        corners = [xy + margin * [a, b] for a in (-1, 1) for b in (-1, 1)]
        cells = np.floor((np.vstack(corners) - [x, y]) / width).astype(int)
        targets.append(set(map(tuple, cells)))
    todo, nodes = ["0-0-0-0"], {}
    while todo:
        pages = list(pool.map(sources.fetch, [f"ept-hierarchy/{k}.json" for k in todo]))
        todo = []
        for page in pages:
            for key, n in json.loads(page.read_bytes()).items():
                level, i, j, k = map(int, key.split("-"))
                if level > depth or (i, j) not in targets[level]:
                    continue
                width = (east - x) / 2**level
                if z + k * width > Z_RANGE[1] or z + (k + 1) * width < Z_RANGE[0]:
                    continue
                if n < 0:
                    todo.append(key)
                elif n:
                    nodes[key] = n
    return nodes


def read_decks(path, count):
    data = laspy.read(path, laz_backend=laspy.LazBackend.Lazrs)
    if len(data.points) != count:
        raise ValueError(f"LAZ point count mismatch in {path}")
    mask = (np.asarray(data.classification) == 17) & ~np.asarray(data.withheld, dtype=bool)
    return np.column_stack((data.x[mask], data.y[mask], data.z[mask]))


def save(path, obj):
    raw = (json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode()
    path.write_bytes(raw)
    return sha256(raw).hexdigest()


def check_depth11(work, rows, result, remaining):
    """Recheck the middle accepted point of up to ten ways per tile with unused returns."""
    tiles = {tuple(row[:3]): row[3] for row in rows}
    sample = []
    for tile in sorted(set(tiles.values())):
        subset = [p for p in result if tiles[tuple(p[:3])] == tile]
        ways = sorted({p[0] for p in subset}, key=lambda w: sha256(str(w).encode()).digest())
        for way in ways[:10]:
            candidates = [p for p in subset if p[0] == way]
            sample.append(candidates[len(candidates) // 2])
    if not sample:
        raise ValueError("No accepted elevations to check")
    xy, scales = project(sample)
    sources = Sources(work / "ept", remaining)
    with ThreadPoolExecutor(max_workers=6) as pool:
        nodes = plan(sources, xy, scales, 11, pool)
        keys = sorted(key for key in nodes if key.startswith("11-"))

        def load(key):
            return read_decks(sources.fetch(f"ept-data/{key}.laz"), nodes[key])

        clouds = list(pool.map(load, keys))
    cloud = np.vstack(clouds) if clouds else np.empty((0, 3))
    tree = cKDTree(cloud[:, :2])
    delta = []
    for i, ids in enumerate(tree.query_ball_point(xy, RADIUS / scales)):
        if len(ids) >= 8:
            delta.append(abs(np.median(cloud[ids, 2]) - sample[i][3] / 10))
    stats = {"sampled": len(sample), "compared": len(delta), "depth11Nodes": len(keys),
             "inputsSha256": save(work / "verify-inputs.json", sources.files),
             "absDiffMetersP50P95Max": np.round(np.percentile(delta, [50, 95, 100]), 3).tolist()
             if delta else None}
    save(work / "depth11-check.json", stats)
    print(json.dumps(stats, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("points", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("--tiles", nargs="+")
    parser.add_argument("--depth", type=int, default=10, choices=range(8, 12))
    parser.add_argument("--budget-mb", type=int, default=850, help="0 for offline use")
    parser.add_argument("--plan", action="store_true", help="stop after hierarchy selection")
    parser.add_argument("--check-depth11", action="store_true", help="compare with unused returns")
    args = parser.parse_args()
    if args.check_depth11 and args.depth != 10:
        parser.error("--check-depth11 requires --depth 10")
    work = args.work
    work.mkdir(parents=True, exist_ok=True)
    raw = args.points.read_bytes()
    rows = [row for row in json.loads(raw) if not args.tiles or row[3] in args.tiles]
    if not rows:
        raise ValueError("No bridge samples")
    xy, scales = project(rows)
    sources = Sources(work / "ept", args.budget_mb * 1000000)
    with ThreadPoolExecutor(max_workers=6) as pool:
        nodes = plan(sources, xy, scales, args.depth, pool)
        print(len(rows), "samples", len(nodes), "nodes", sum(nodes.values()), "returns", flush=True)
        print(Counter(int(k.split("-")[0]) for k in nodes), flush=True)
        if args.plan:
            return
        def load(key):
            file = sources.fetch(f"ept-data/{key}.laz")
            return read_decks(file, nodes[key])
        clouds = list(pool.map(load, sorted(nodes)))
    class17 = np.vstack(clouds) if clouds else np.empty((0, 3))
    result, stats = match(rows, xy, scales, class17)
    files_hash = save(work / "inputs.json", sources.files)
    metadata = {
        "survey": SURVEY, "source": f"https://{HOST}/{SURVEY}/ept.json",
        "catalog": "https://www.fisheries.noaa.gov/inport/item/69417/full-list",
        "credit": "USGS 3DEP public domain, OSM bridge samples © OpenStreetMap contributors ODbL",
        "acquisition": ["2021-03-20", "2021-04-24"],
        "vertical": "NAVD88 (GEOID18), EPSG:5703, decimetres",
        "method": "Median of nearby non-withheld LAS class 17 returns, see docs/BRIDGE_DECK_DATA.md",
        "maxDepth": args.depth, "nodes": len(nodes), "returns": sum(nodes.values()),
        "class17InNodes": len(class17), "inputBytesEPT": sum(f[0] for f in sources.files.values()),
        "inputsSha256": files_hash, "bridgePointsSha256": sha256(raw).hexdigest(),
        "decksSha256": save(work / "decks.json", result), **stats,
    }
    save(work / "metadata.json", metadata)
    print(json.dumps(metadata, indent=2))
    if args.check_depth11:
        check_depth11(work, rows, result, sources.budget)


def match(rows, xy, scales, cloud):
    """Filter local returns, then require a continuous run on the same bridge.

    >>> rows = [[100, 1, 2+i, "x32y469"] for i in range(3)]
    >>> xy = np.array([[10*i, 0] for i in range(3)])
    >>> cloud = np.array([[10*i+x, y, 100+i*.2] for i in range(3)
    ...                   for x in (-1,0,1) for y in (-1,0,1)])
    >>> def heights(returns):
    ...     return [p[3] for p in match(rows, xy, np.ones(3), returns)[0]]
    >>> heights(cloud)
    [1000, 1002, 1004]
    >>> heights(np.vstack([cloud, [10, 0, 109]]))  # conflicting deck
    []
    >>> heights(cloud[2:])  # sparse first point, too short a run
    []
    """
    tree = cKDTree(cloud[:, :2])
    # A 10 m segment can pass through the search circle even if its endpoints
    # fall outside it. Exclude close, potentially stacked bridge ways.
    nearby = cKDTree(xy).query_ball_point(xy, 5.8 / scales)
    z = np.full(len(rows), np.nan)
    reasons = ["sparse"] * len(rows)
    for i, ids in enumerate(tree.query_ball_point(xy, RADIUS / scales)):
        if any(rows[j][0] != rows[i][0] for j in nearby[i]):
            reasons[i] = "anotherBridgeWay"
            continue
        if len(ids) < 8:
            continue
        near = cloud[ids]
        offsets = (near[:, :2] - xy[i]) * scales[i]
        if np.min(np.linalg.norm(offsets, axis=1)) > 1:
            reasons[i] = "offset"
            continue
        heights = near[:, 2]
        if np.ptp(heights) > .60 or min(heights) < Z_RANGE[0] or max(heights) > Z_RANGE[1]:
            reasons[i] = "verticalSpread"
            continue
        z[i] = np.median(heights)
        reasons[i] = "discontinuous"

    # Rows are in OSM way order. Never join across an unsupported sample.
    start, length = 0, 0.
    for i in range(1, len(rows) + 1):
        if i < len(rows) and rows[i][0] == rows[i-1][0]:
            gap = np.linalg.norm(xy[i] - xy[i-1]) * scales[i]
            if gap <= 10.3 and abs(z[i] - z[i-1]) <= .10 * gap + .12:
                length += gap
                continue
        if i - start >= 3 and length >= 10:
            reasons[start:i] = ["accepted"] * (i - start)
        start, length = i, 0.

    result = [row[:3] + [int(round(z[i] * 10))] for i, row in enumerate(rows)
              if reasons[i] == "accepted"]
    stats = {"candidatePoints": len(rows), "candidateWays": len(set(row[0] for row in rows)),
             "deckPoints": len(result), "deckWays": len(set(row[0] for row in result)),
             "pointStatus": Counter(reasons),
             "perTile": {tile: Counter(status for row, status in zip(rows, reasons) if row[3] == tile)
                         for tile in sorted(set(row[3] for row in rows))}}
    return result, stats


if __name__ == "__main__":
    main()
