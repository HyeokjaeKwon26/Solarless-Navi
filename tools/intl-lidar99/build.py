"""Build or verify SolarLess 6 m shade tiles from public LAS/LAZ collections."""

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
from urllib.parse import urlsplit
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import laspy
import numpy as np
from pyproj import Transformer
from scipy.ndimage import distance_transform_edt


STEP = 6
SIDE = 512
MIN_POINTS = 4
MAX_TILES = 249
MAX_BYTES = 60_000_000
CHUNK = 750_000


@contextmanager
def open_cloud(path):
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as archive:
            members = [m for m in archive.infolist() if m.filename.lower().endswith((".las", ".laz"))]
            if len(members) != 1:
                raise ValueError(f"Expected a single LAS/LAZ cloud in {path}")
            with archive.open(members[0]) as stream, laspy.open(stream, closefd=False) as reader:
                yield reader
    else:
        with laspy.open(path, laz_backend=laspy.LazBackend.LazrsParallel) as reader:
            yield reader


def fetch(raw, source):
    url = source["url"]
    file = raw / Path(urlsplit(url).path).name
    if not file.exists():
        pending = file.with_suffix(file.suffix + ".partial")
        subprocess.run([
            "curl", "--fail", "--location", "--silent", "--show-error",
            "--retry", "2", "--max-time", "180", url, "-o", str(pending),
        ], check=True)
        with open_cloud(pending) as reader:
            if not reader.header.point_count:
                raise ValueError(f"Empty LAS source {url}")
        pending.replace(file)
    with file.open("rb") as stream:
        sha = hashlib.file_digest(stream, "sha256").hexdigest()
    if source.get("sha256", sha).lower() != sha:
        raise ValueError(f"SHA-256 mismatch for {file}")
    return file, {**source, "sha256": sha, "bytes": file.stat().st_size}


def dimensions(bounds):
    west, south, east, north = bounds
    if not (-180 <= west < east <= 180 and -89 <= south < north <= 89):
        raise ValueError(f"Invalid bounding box {bounds}")
    dx = 111195 * math.cos(math.radians((south + north) / 2)) / STEP
    dy = 111195 / STEP
    return dx, dy, math.ceil((east - west) * dx), math.ceil((north - south) * dy)


def layers_from_points(counts, ground, peaks, h, w, z0):
    measured = counts[0] >= MIN_POINTS
    if not np.any(measured):
        raise ValueError("Region has no cell supported by four measured ground returns")
    ground /= np.maximum(1, counts[0])
    dist, index = distance_transform_edt((~measured).reshape(h, w), return_indices=True)
    terrain = ground[index[0] * w + index[1]].ravel()
    valid = (dist.ravel() <= 3) & (terrain >= z0) & (terrain <= z0 + 508)
    eligible = measured & valid
    z = np.where(valid, np.rint((terrain - z0) / 2) + 1, 0).astype("u1")
    obstacle = eligible.astype("u1")
    any_clearance = np.zeros(w * h, dtype=bool)
    # Height 4..27 m for unknown objects; do not invent heights for taller returns.
    # Classified roof/tree evidence supersedes unknown evidence within a cell.
    for i, (offset, maximum) in enumerate(((97, 27), (0, 99), (128, 100))):
        height = peaks[i] - terrain
        enough = valid & (counts[i + 1] >= MIN_POINTS) & (height >= 4)
        any_clearance |= enough
        use = enough & (height < maximum + 1)
        obstacle[use] = np.floor(height[use]).astype("u1") + offset
    # An out-of-range object is missing evidence, even if its ground was observed.
    obstacle[any_clearance & (obstacle == 1)] = 0
    return np.stack([z, obstacle, eligible]).reshape(3, h, w)


def build_region(region, raw):
    west, south, east, north = region["bounds"]
    dx, dy, w, h = dimensions(region["bounds"])
    z0 = region.get("z0", -10)
    if math.ceil(w / SIDE) * math.ceil(h / SIDE) > MAX_TILES:
        raise ValueError(f"Requested region is too large: {region['name']}")
    transformer = Transformer.from_crs(region["epsg"], 4326, always_xy=True)
    classes = region["classes"]
    groups = [classes.get(key, []) for key in ("ground", "unknown", "trees", "roofs")]
    if len(set(sum(groups, []))) != sum(map(len, groups)):
        raise ValueError("Point classes cannot be shared by two groups")
    counts = np.zeros((4, w * h), "i4")
    ground = np.zeros(w * h, "f8")
    peaks = np.full((3, w * h), -np.inf, "f4")
    histogram = np.zeros(256, dtype="i8")
    documents = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        sources = list(pool.map(lambda source: fetch(raw, source), region["sources"]))
    for path, meta in sources:
        print(region["name"], path.name, flush=True)
        documents.append(meta)
        with open_cloud(path) as reader:
            header_count = reader.header.point_count
            if meta.get("points", header_count) != header_count:
                raise ValueError(f"Unexpected header point count in {path}")
            meta["points"] = header_count
            seen = 0
            for chunk in reader.chunk_iterator(CHUNK):
                seen += len(chunk)
                kinds = np.asarray(chunk.classification)
                use = ~np.asarray(chunk.withheld, dtype=bool) & ~np.asarray(chunk.synthetic, dtype=bool)
                lon, lat = transformer.transform(np.asarray(chunk.x)[use], np.asarray(chunk.y)[use])
                in_bounds = (lon >= west) & (lon < east) & (lat >= south) & (lat < north)
                cx = np.floor((lon[in_bounds] - west) * dx).astype("i4")
                cy = np.floor((lat[in_bounds] - south) * dy).astype("i4")
                ids = cy * w + cx
                z = np.asarray(chunk.z)[use][in_bounds] * region.get("zScale", 1)
                kinds = kinds[use][in_bounds]
                histogram += np.bincount(kinds, minlength=256)
                for i, group in enumerate(groups):
                    choose = np.isin(kinds, group)
                    selected = ids[choose]
                    counts[i] += np.bincount(selected, minlength=w * h).astype("i4")
                    if i == 0:
                        ground += np.bincount(selected, weights=z[choose], minlength=w * h)
                    else:
                        np.maximum.at(peaks[i - 1], selected, z[choose])
            if seen != header_count:
                raise ValueError(f"Read {seen:,} of {header_count:,} header points in {path}")
    return layers_from_points(counts, ground, peaks, h, w, z0), {
        "west": west, "south": south, "w": w, "h": h, "dx": dx, "dy": dy, "z0": z0,
        "name": region["name"], "source": region["source"], "attribution": region["attribution"],
        "license": region["license"], "licenseUrl": region["licenseUrl"],
    }, {
        "points": {str(i): int(total) for i, total in enumerate(histogram) if total},
        "inputs": documents, "requestedBounds": region["bounds"],
        "horizontalEpsg": region["epsg"], "verticalDatum": region["verticalDatum"],
    }


def summarize(layers, west, south, dx, dy):
    z, obstacle, measured = layers
    active_rows, active_cols = np.nonzero(z)
    if not active_rows.size:
        raise ValueError("No output cells")
    return {
        "bounds": [west + int(active_cols.min()) / dx, south + int(active_rows.min()) / dy,
                   west + (int(active_cols.max()) + 1) / dx, south + (int(active_rows.max()) + 1) / dy],
        "ground": int(measured.sum()), "interpolated": int(((z > 0) & (measured == 0)).sum()),
        "trees": int(((obstacle >= 4) & (obstacle <= 99)).sum()),
        "roofs": int(((obstacle >= 132) & (obstacle <= 228)).sum()),
        "unknown": int(((obstacle >= 101) & (obstacle <= 124)).sum()),
    }


def build(config, work, raw):
    raw.mkdir(parents=True, exist_ok=True)
    out = work / "assets"
    out.mkdir(parents=True, exist_ok=True)
    regions, stats, entries = [], [], {}
    input_digest = hashlib.sha256()
    for i, region in enumerate(config):
        layers, meta, report = build_region(region, raw)
        regions.append(meta)
        for doc in report["inputs"]:
            input_digest.update(bytes.fromhex(doc["sha256"]))
        for row in range(0, meta["h"], SIDE):
            for col in range(0, meta["w"], SIDE):
                part = layers[:, row:row + SIDE, col:col + SIDE]
                if part[2].sum() < 128:
                    part[:] = 0
                    continue
                tile = np.zeros((3, SIDE, SIDE), dtype="u1")
                tile[:, :part.shape[1], :part.shape[2]] = part
                payload = tile[0].tobytes() + tile[1].tobytes() + np.packbits(tile[2], bitorder="little").tobytes()
                data = zlib.compress(payload, 9)
                key = f"{i}-{col // SIDE}-{row // SIDE}"
                atomic_write(out / f"shade-{key}.bin", data)
                entries[key] = [len(data), hashlib.sha256(data).hexdigest()]
        summary = summarize(layers, meta["west"], meta["south"], meta["dx"], meta["dy"])
        if not summary["trees"] + summary["roofs"] + summary["unknown"]:
            raise ValueError(f"Refusing to expose a ground-only shade region: {region['name']}")
        stats.append({**report, **summary})
    if len(entries) > MAX_TILES or sum(record[0] for record in entries.values()) >= MAX_BYTES:
        raise ValueError("Output exceeds deployment budget")
    meta = {
        "tag": "shade-intl-99", "source": "Public lidar source list in regions and stats",
        "hash": input_digest.hexdigest(), "step": STEP, "side": SIDE,
        "regions": regions, "stats": stats, "entries": entries,
    }
    atomic_write(out / "shade.json", (json.dumps(meta, indent=2, ensure_ascii=False) + "\n").encode())
    for path in out.glob("shade-*.bin"):
        if path.stem.removeprefix("shade-") not in entries:
            path.unlink()
    verify(out)


def atomic_write(path, content):
    temp = path.with_suffix(path.suffix + ".partial")
    temp.write_bytes(content)
    os.replace(temp, path)


def verify(out):
    meta = json.loads((out / "shade.json").read_text(encoding="utf-8"))
    totals = np.zeros((len(meta["regions"]), 5), dtype="i8")
    cells = SIDE * SIDE
    for key, (size, sha) in meta["entries"].items():
        blob = (out / f"shade-{key}.bin").read_bytes()
        assert len(blob) == size and hashlib.sha256(blob).hexdigest() == sha, key
        raw = zlib.decompress(blob)
        assert len(raw) == cells * 2 + cells // 8, key
        z = np.frombuffer(raw[:cells], "u1")
        obj = np.frombuffer(raw[cells:cells * 2], "u1")
        measured = np.unpackbits(np.frombuffer(raw[cells * 2:], "u1"), bitorder="little") > 0
        tree = (obj >= 4) & (obj <= 99)
        roof = (obj >= 132) & (obj <= 228)
        unknown = (obj >= 101) & (obj <= 124)
        assert np.all((obj == 0) | (obj == 1) | tree | roof | unknown), key
        assert not np.any(((obj != 0) | measured) & (z == 0)), key
        assert not np.any((obj == 1) & ~measured), key
        i, col, row = map(int, key.split("-"))
        region = meta["regions"][i]
        assert 0 <= col * SIDE < region["w"] and 0 <= row * SIDE < region["h"], key
        totals[i] += [measured.sum(), ((z > 0) & ~measured).sum(), tree.sum(), roof.sum(), unknown.sum()]
    for stats, actual in zip(meta["stats"], totals, strict=True):
        assert actual.tolist() == [stats[key] for key in ("ground", "interpolated", "trees", "roofs", "unknown")]
    print(f"Verified {len(meta['entries'])} tiles containing {sum(v[0] for v in meta['entries'].values()):,} bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=Path(__file__).with_name("regions.json"))
    parser.add_argument("--work", type=Path, default=Path("dist-release/shade99/intl"))
    parser.add_argument("--raw", type=Path, help="Source cache path (defaults to WORK/raw)")
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if args.verify:
        verify(args.work / "assets")
    else:
        build(json.loads(args.config.read_text(encoding="utf-8")), args.work, args.raw or args.work / "raw")


if __name__ == "__main__":
    main()
