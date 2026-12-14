"""Build the MA v1 road terrain packs from public USGS and OSM data."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
from pathlib import Path
from urllib.request import urlopen
from shutil import copyfileobj
import zlib

import numpy as np
from numba import njit, prange
import osmium
from pyproj import Proj, Transformer
import rasterio

PBF = "massachusetts-261213.osm.pbf"
TAG = "terrain-roads-ma-v1"
DECK_SHA = "f593ca6996e8a3e9da2f98a219adf431f87e449281b29866630e2ff95c90b3f1"
OSM_URL = "https://download.geofabrik.de/north-america/us/massachusetts/"
DEM_URL = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/MA_CentralEastern_2021_B21/TIFF/"
HASHES = {
    PBF: "fec12804ac6850217c119871e0c2afd50c31161c2f5d3fc46806fab1bbbfa696",
    28: "b5a4ba7d29e477f37c4002ed2c29ba3c1153fa3682c7544f385879fc828372ad",
    29: "39916e561027be60afa22a7ba6cfa3a98155f7977750a4f1604a01612f79b085",
    30: "36d29f744b82a9539ab42283f9b99dc5d6a4e514832ce7a8f2404c4d4646800e",
    31: "e27cd38919e44bacdb11403e7e4768dd8bbea50b70c501027256dcde8aa088c6",
    32: "1878d218cf242f39bb8afcf2323e07484d54915de8765d9ddc4f1d439b8e4a1a",
    33: "4639ca8a4647a4889954a1552ad9271e645aef760b44fcb5794e0a35220d4cd3",
}
DEM = "USGS_1M_19_x{}y469_MA_CentralEastern_2021_B21.tif"
X0, Y0 = 280000, 4690000
WIDTH, HEIGHT = 60000, 10000
UTM = Transformer.from_crs(4326, 26919, always_xy=True)
LL = Transformer.from_crs(26919, 4326, always_xy=True)
HIGHWAYS = set("""
    motorway trunk primary secondary tertiary motorway_link trunk_link
    primary_link secondary_link tertiary_link residential unclassified
    living_street service road
""".split())
RADII = np.r_[np.arange(1., 21.), np.arange(22., 51., 2.), np.arange(55., 201., 5.)]


def read_dem(work):
    # Trim overlapping 6m margins. Published origins vary by <0.5 mm.
    dem = np.empty((HEIGHT, WIDTH), dtype=np.float32)
    for x in range(28, 34):
        with rasterio.open(work / DEM.format(x)) as src:
            target = rasterio.transform.from_origin(x * 10000 - 6, Y0 + 6, 1, 1)
            if src.crs.to_epsg() != 26919 or not src.transform.almost_equals(target, 0.001):
                raise ValueError(f"Unexpected DEM grid {src.name}")
            col = x * 10000 - X0
            data = src.read(1, window=rasterio.windows.Window(6, 6, 10000, HEIGHT))
            data[data == src.nodata] = np.nan
            dem[:, col:col + 10000] = data
    return dem


@njit(inline="always")
def elevation(dem, u, v):
    if u < 0 or v < 0 or u >= dem.shape[1] - 1 or v >= dem.shape[0] - 1:
        return np.nan
    i, j = int(u), int(v)
    a, b = u - i, v - j
    top = dem[j, i] * (1 - a) + dem[j, i + 1] * a
    bottom = dem[j + 1, i] * (1 - a) + dem[j + 1, i + 1] * a
    return top * (1 - b) + bottom * b


@njit(parallel=True)
def horizons(dem, u, v, height, convergence, scale):
    out = np.full((len(u), 36), -900, dtype=np.int16)
    for i in prange(len(u)):
        if not np.isfinite(height[i]):
            continue
        for j in range(36):
            angle = math.radians(10 * j - convergence[i])
            du = math.sin(angle) * scale[i]
            dv = -math.cos(angle) * scale[i]
            slope = -np.inf
            for d in RADII:
                z = elevation(dem, u[i] + d * du, v[i] + d * dv)
                if not np.isfinite(z):
                    slope = np.nan
                    break
                slope = max(slope, (z - height[i] - 1.5) / d)
            if np.isfinite(slope):
                out[i, j] = round(math.degrees(math.atan(slope)) * 10)
    return out


def classify(tags):
    if tags.get("tunnel", "no") != "no":
        return 2
    if tags.get("bridge", "no") != "no":
        return 1
    if (tags.get("layer", "0") != "0" or tags.get("level", "0") != "0"
            or tags.get("location", "surface") != "surface"
            or tags.get("covered", "no") != "no" or tags.get("ford", "no") != "no"):
        return 3
    return 0


def road_edges(pbf):
    ways = (osmium.FileProcessor(pbf).with_locations()
            .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
            .with_filter(osmium.filter.KeyFilter("highway")))
    for way in ways:
        tags = way.tags
        if tags["highway"] not in HIGHWAYS or tags.get("area") == "yes":
            continue
        access = next((tags[k] for k in ("motorcar", "motor_vehicle", "vehicle", "access")
                       if k in tags), None)
        if access in ("no", "private") or tags.get("service") in ("driveway", "parking_aisle"):
            continue
        if len(way.nodes) < 2:
            continue
        nodes = [(n.lon, n.lat) for n in way.nodes]
        if not any(-71.8 < lon < -70.8 and 42.1 < lat < 42.5 for lon, lat in nodes):
            continue
        nodes = [a for i, a in enumerate(nodes) if i == 0 or a != nodes[i-1]]
        flag = classify(tags)
        for i, (a, b) in enumerate(zip(nodes, nodes[1:])):
            yield *a, *b, way.id, flag, i == len(nodes) - 2


def sample_roads(edges):
    lon1, lat1, lon2, lat2, way, flag, last = edges.T
    x1, y1 = UTM.transform(lon1, lat1)
    x2, y2 = UTM.transform(lon2, lat2)
    dx, dy = x2 - x1, y2 - y1
    n = np.ceil(np.hypot(dx, dy) / 10).astype(int)
    counts = n + last.astype(int)
    i = np.repeat(np.arange(len(n)), counts)
    t = (np.arange(len(i)) - (np.cumsum(counts) - counts)[i]) / n[i]
    x = x1[i] + t * dx[i]
    y = y1[i] + t * dy[i]
    keep = (X0 <= x) & (x < X0 + WIDTH) & (Y0 - HEIGHT < y) & (y <= Y0)
    x, y, i = x[keep], y[keep], i[keep]
    lon, lat = LL.transform(x, y)
    return np.column_stack((np.rint(lon * 1e6), np.rint(lat * 1e6), way[i], flag[i],
                            np.degrees(np.arctan2(dx[i], dy[i])), x, y))


def prepare(work):
    edges = np.asarray(list(road_edges(work / PBF)))
    points = sample_roads(edges)
    rows = [[int(way), int(lon), int(lat), f"x{int(x // 10000)}y469"]
            for lon, lat, way, _, _, x, _ in points[points[:, 3] == 1]]
    (work / "bridge-points.json").write_text(json.dumps(rows), encoding="utf8")
    print(len(edges), "edges", len(points), "samples", len(rows), "bridge samples")
    return points


@njit
def ground_heights(dem, u, v):
    return np.array([elevation(dem, u[i], v[i]) for i in range(len(u))])


def refine(points, dem):
    # Only consecutive, on-ground samples in the same way can be subdivided.
    for _ in range(2):
        lon, lat, way, flags, grid, x, y = points.T
        distance = np.hypot(np.diff(x), np.diff(y))
        z = ground_heights(dem, x - X0 - .5, Y0 - y - .5)
        i = np.flatnonzero((np.diff(way) == 0) & (flags[:-1] == 0)
                           & (distance > 4) & (distance <= 10.001))
        mid = points[i].copy()
        mid[:, 5:7] = (points[i, 5:7] + points[i + 1, 5:7]) / 2
        zm = ground_heights(dem, mid[:, 5] - X0 - .5, Y0 - mid[:, 6] - .5)
        add = np.abs(zm - (z[i] + z[i+1]) * .5) > .1
        if not add.any():
            break
        mid = mid[add]
        mid[:, :2] = np.rint(np.column_stack(LL.transform(mid[:, 5], mid[:, 6])) * 1e6)
        points = np.insert(points, i[add] + 1, mid, axis=0)
    return points


def uncertain_ground(points, height):
    # Reject both ends of implausible steps, including cuttings and misaligned ramps.
    way, flags, _, x, y = points[:, 2:].T
    d = np.hypot(np.diff(x), np.diff(y))
    bad = (np.diff(way) == 0) & (d <= 10.001) & (np.abs(np.diff(height)) > np.maximum(.6, d * .2))
    return (flags == 0) & ((height < -8) | ~np.isfinite(height)
                           | np.r_[bad, False] | np.r_[False, bad])


def terrain(points, dem, decks):
    lon, lat, way, flags, grid, x, y = points.T
    factors = Proj(26919).get_factors(lon / 1e6, lat / 1e6)
    conv = factors.meridian_convergence
    bearing = np.rint(grid + conv).astype(int) % 360
    u, v = x - X0 - 0.5, Y0 - y - 0.5
    height = ground_heights(dem, u, v)
    flags[uncertain_ground(points, height)] = 3
    height[flags != 0] = np.nan
    for i in np.flatnonzero(flags == 1):
        key = (int(way[i]), int(lon[i]), int(lat[i]))
        if key in decks:
            height[i] = decks[key] / 10
    rays = horizons(dem, u, v, height, conv, factors.meridional_scale)
    return bearing, height, rays


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def inputs(work, fetch):
    work.mkdir(exist_ok=True, parents=True)
    files = {}
    for source, expected in HASHES.items():
        name = PBF if source == PBF else DEM.format(source)
        path = work / name
        url = (OSM_URL if source == PBF else DEM_URL) + name
        if not path.exists() and fetch:
            tmp = path.with_suffix(".part")
            print("Downloading", url, flush=True)
            with urlopen(url, timeout=180) as response, tmp.open("wb") as f:
                copyfileobj(response, f)
            if sha256(tmp) != expected:
                raise ValueError(f"Source has changed: {url}")
            tmp.replace(path)
        if sha256(path) != expected:
            raise ValueError(f"Unexpected digest: {path}")
        files[name] = dict(url=url, sha256=expected, bytes=path.stat().st_size)
    return files


def load_decks(work, bridge):
    meta = json.loads((bridge / "metadata.json").read_bytes())
    path = bridge / "decks.json"
    if (meta["decksSha256"] != DECK_SHA or sha256(path) != DECK_SHA
            or meta["bridgePointsSha256"] != sha256(work / "bridge-points.json")):
        raise ValueError("Deck data and road sample hashes do not match")
    return meta, {(w, lon, lat): z for w, lon, lat, z in json.loads(path.read_bytes())}


def compact(obj):
    return json.dumps(obj, separators=(",", ":"), allow_nan=False)


def write_cells(out, points, bearing, height, rays):
    lon, lat, way, flags = points[:, :4].astype(np.int64).T
    ix = (lon + 72000000) // 25000
    iy = (43000000 - lat) // 25000
    cells = ix * 1000 + iy
    indices = np.argsort(cells, kind="stable")
    groups = np.split(indices, np.flatnonzero(np.diff(cells[indices])) + 1)
    z = np.rint(np.nan_to_num(height) * 10).astype(np.int64)

    def encode(group):
        i = group[0]
        key = f"{ix[i]}-{iy[i]}"
        rows = []
        for i in group:
            known = np.isfinite(height[i])
            rows.append([int(lon[i]), int(lat[i]), int(z[i]) if known else None,
                         int(bearing[i]), int(flags[i]), int(way[i]),
                         rays[i].tolist() if known else None])
        payload = compact(dict(v=1, key=key, points=rows)).encode()
        data = zlib.compress(payload, level=7)
        (out / f"road-{key}.bin").write_bytes(data)
        return key, [len(data), hashlib.sha256(data).hexdigest()]

    out.mkdir(exist_ok=True, parents=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        entries = dict(pool.map(encode, groups))
    return entries


def manifest(entries, files, timestamp, bridge, points, height, rays, added):
    ix, iy = np.array([list(map(int, k.split("-"))) for k in entries]).T
    flags = points[:, 3].astype(int)
    valid = np.isfinite(height)
    stats = dict(
        cells=len(entries), bytes=sum(v[0] for v in entries.values()),
        maxCellBytes=max(v[0] for v in entries.values()), points=len(points),
        adaptivePoints=added, ways=len(np.unique(points[:, 2])),
        pointsByFlag=np.bincount(flags, minlength=4).tolist(),
        validHeights=int(valid.sum()), deckHeights=int((valid & (flags == 1)).sum()),
        validDirections=int((rays != -900).sum()),
        missingDirectionsAtKnownHeight=int((rays[valid] == -900).sum()),
    )
    if stats["deckHeights"] != bridge["deckPoints"]:
        raise ValueError("Unmatched deck samples")
    return {
        "v": 1, "tag": TAG,
        "credit": "© OpenStreetMap contributors via Geofabrik, USGS 3DEP (public domain)",
        "license": "ODbL 1.0", "licenseUrl": "https://opendatacommons.org/licenses/odbl/1-0/",
        "osm": {"copyright": "https://www.openstreetmap.org/copyright",
                "extractTimestamp": timestamp, "highway": sorted(HIGHWAYS)},
        "dem": {"project": "MA_CentralEastern_2021_B21", "resolutionM": 1,
                "catalog": "https://data.usgs.gov/datacatalog/data/USGS%3A77ae0551-c61e-4979-aedd-d797abdcde0e",
                "crs": "EPSG:26919", "boundsWSEN": [X0, Y0 - HEIGHT, X0 + WIDTH, Y0]},
        "inputs": files, "bridge": bridge,
        "grid": {"key": "floor((lon+72)*40)-floor((43-lat)*40)",
                 "ixRange": [int(ix.min()), int(ix.max())], "iyRange": [int(iy.min()), int(iy.max())]},
        "file": "road-{key}.bin", "encoding": "zlib UTF-8 JSON {v,key,points}",
        "point": ["lngE6", "latE6", "zDmOrNull", "bearingTrueDeg", "flag", "osmWayId", "horizonOrNull"],
        "z": "NAVD88 decimetres, positive up. Ground for flag 0, supported deck only for 1, else null.",
        "bearing": "OSM way order, true north clockwise, degrees",
        "flags": {"0": "ground", "1": "bridge", "2": "tunnel", "3": "uncertain or unavailable"},
        "horizon": {"values": "max sampled bare-earth angle in signed tenths of a degree",
                    "azimuthTrueDeg": list(range(0, 360, 10)), "missing": -900,
                    "eyeHeightM": 1.5, "radiiM": RADII.astype(int).tolist()},
        "limits": [
            "Selected roads inside six 10 km DEM tiles. Cell edges may have partial coverage.",
            "Road and terrain dates differ. Position, surface and class errors are possible.",
            "No lane heights, structures or vegetation in horizon rays. No data beyond 200 m.",
            "Do not infer visibility from null, incomplete rays or absence of road points.",
        ],
        "stats": stats, "entryFields": ["bytes", "sha256"], "entries": entries,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Parent of terrain-work, bridge and terrain-assets")
    parser.add_argument("--fetch", action="store_true", help="Download missing PBF and DEM sources")
    parser.add_argument("--prepare", action="store_true", help="Stop after writing bridge-points.json")
    parser.add_argument("--index", type=Path, default=Path("js/road-terrain-index.js"))
    args = parser.parse_args()
    work = args.directory / "terrain-work"
    out = args.directory / "terrain-assets"
    files = inputs(work, args.fetch)
    with osmium.io.Reader(work / PBF) as reader:
        timestamp = reader.header().get("osmosis_replication_timestamp")
    points = prepare(work)
    if args.prepare:
        return
    bridge, decks = load_decks(work, args.directory / "bridge")
    dem = read_dem(work)
    initial = len(points)
    points = refine(points, dem)
    bearing, height, rays = terrain(points, dem, decks)
    entries = write_cells(out, points, bearing, height, rays)
    meta = manifest(entries, files, timestamp, bridge, points, height, rays, len(points) - initial)
    (out / "manifest.json").write_bytes((json.dumps(meta, indent=2, ensure_ascii=False) + "\n").encode())
    js = "globalThis.RoadTerrainIndex=" + compact(dict(tag=TAG, entries=entries)) + ";\n"
    args.index.write_bytes(js.encode())
    print(meta["stats"])


if __name__ == "__main__":
    main()
