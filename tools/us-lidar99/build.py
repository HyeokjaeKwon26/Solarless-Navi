"""Convert audited USGS point cloud windows to SolarLess Navi shade tiles."""

import argparse
import hashlib
import json
import math
import re
import shutil
import zlib
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np
from pyproj import Transformer
from scipy.ndimage import distance_transform_edt

from native_sample import sample_prefix
from sources import (CATALOG, cached_tnm, download, eligible_tnm_url, ept_inputs,
                     ept_projects, file_hash, json_from, native_crs, open_points)


STEP = 6
SIDE = 512
CLASSES = (2, 5, 6, 0, 1)


class Grid:
    def __init__(self, bbox):
        west, south, east, north = bbox
        if not (-180 <= west < east <= 180 and -85 <= south < north <= 85):
            raise ValueError(f"Invalid WGS84 bbox {bbox}")
        dx = 111195 * math.cos(math.radians((south+north)/2)) / STEP
        dy = 111195 / STEP
        w = math.ceil((east-west)*dx)
        h = math.ceil((north-south)*dy)
        if w*h > 4_000_000:
            raise ValueError(f"Window has {w*h} cells; split it into smaller regions.")
        self.bbox = bbox
        self.region = dict(west=west, south=south, w=w, h=h, dx=dx, dy=dy)
        self.shape = (h, w)
        self.counts = np.zeros((5, w*h), dtype=np.int32)
        self.ground = np.zeros(w*h)
        self.peaks = np.full((4, w*h), -np.inf, dtype=np.float32)

    def add(self, points, transform, z_factor):
        kinds = np.asarray(points.classification)
        sel = np.isin(kinds, CLASSES) & ~np.asarray(points.withheld, dtype=bool)
        x, y = transform.transform(np.asarray(points.x)[sel], np.asarray(points.y)[sel])
        z = np.asarray(points.z)[sel] * z_factor
        west, south, east, north = self.bbox
        region = self.region
        inside = (x >= west) & (x < east) & (y >= south) & (y < north) & np.isfinite(z)
        col = np.floor((x[inside]-west)*region["dx"]).astype(np.int32)
        row = np.floor((y[inside]-south)*region["dy"]).astype(np.int32)
        ids = row*region["w"]+col
        kinds, z = kinds[sel][inside], z[inside]
        for index, kind in enumerate(CLASSES):
            match = kinds == kind
            cells, heights = ids[match], z[match]
            np.add.at(self.counts[index], cells, 1)
            if kind == 2:
                np.add.at(self.ground, cells, heights)
            else:
                np.maximum.at(self.peaks[index-1], cells, heights)

    def layers(self):
        measured = self.counts[0] >= 4
        if not measured.any():
            raise ValueError("No ground cells with at least four class 2 points")
        ground = self.ground / np.maximum(self.counts[0], 1)
        lo, hi = ground[measured].min(), ground[measured].max()
        z0 = -10 if lo >= -10 and hi <= 498 else math.floor(lo / 2) * 2
        if hi > z0 + 508:
            raise ValueError(f"Elevation span {lo:.1f}–{hi:.1f} m does not fit the format")
        if z0 != -10:
            self.region["z0"] = z0
        distance, cells = distance_transform_edt((~measured).reshape(self.shape), return_indices=True)
        terrain = ground.reshape(self.shape)[tuple(cells)].ravel()
        valid = distance.ravel() <= 3
        obstacle = np.where(measured, 1, 0).astype(np.uint8)
        for i in range(2):
            height = self.peaks[i] - terrain
            usable = valid & (self.counts[i+1] >= 4) & (height >= 4) & (height <= 100)
            obstacle[usable] = np.floor(height[usable]).astype(np.uint8) + 128*i
        # Unlabeled elevated returns may belong to structures or vegetation.
        # Leave such cells unknown when there is no supported labeled obstacle.
        unknown = valid & (obstacle < 4) & ((self.counts[3] + self.counts[4]) >= 4)
        unknown &= (np.maximum(self.peaks[2], self.peaks[3]) - terrain) >= 4
        valid &= ~unknown
        layer = np.stack([np.where(valid, np.rint((terrain-z0)/2)+1, 0).astype(np.uint8),
                          obstacle, measured & valid]).reshape((3, *self.shape))
        return layer, dict(points=dict(zip(map(str, CLASSES), self.counts.sum(axis=1).tolist())),
                           measured=int(layer[2].sum()), unknown=int(unknown.sum()),
                           trees=int(((obstacle >= 4) & (obstacle < 128)).sum()),
                           roofs=int((obstacle >= 132).sum()))


def pack(layer):
    return zlib.compress(layer[0].tobytes() + layer[1].tobytes()
                         + np.packbits(layer[2], bitorder="little").tobytes(), 9)


def grid_tiles(layer):
    for row in range(0, layer.shape[1], SIDE):
        for col in range(0, layer.shape[2], SIDE):
            part = layer[:, row:row+SIDE, col:col+SIDE]
            if part[2].sum() < 128:
                continue
            tile = np.zeros((3, SIDE, SIDE), dtype=np.uint8)
            tile[:, :part.shape[1], :part.shape[2]] = part
            yield f"{col//SIDE}-{row//SIDE}", pack(tile)


def process(spec, work, network, spacing):
    name = spec["name"]
    print(f"Starting {name}", flush=True)
    window = Grid(spec["bbox"])
    cache = work / "cache" / name
    fixed_crs = None
    if "ept" in spec:
        fixed_crs, fixed_z, inputs = ept_inputs(spec["ept"], spec["bbox"], cache, spacing)
    else:
        urls = spec.get("laz")
        if urls is None:
            products = list(cached_tnm(spec["bbox"], cache / "tnm"))
            urls = [prod["downloadURL"] for prod in products if spec["project"] in prod["title"]]
        if not all(map(eligible_tnm_url, urls)):
            raise ValueError(f"{name} includes non-public or non-USGS LAZ URLs")
        inputs = [(url, cache / "laz" / url.rsplit("/", 1)[1], None) for url in sorted(set(urls))]
    if len(inputs) > spec.get("maxFiles", 3600):
        raise ValueError(f"{name} intersects {len(inputs)} files; split into smaller windows.")
    print(f"{name}: {len(inputs)} LAZ files", flush=True)
    sources = []
    total_bytes = 0
    if spec.get("prefixBytes"):
        for url, path, _ in inputs:
            active = work / "cache" / spec["reusePrefixFrom"] / "laz" / f"{path.name}.part" if "reusePrefixFrom" in spec else None
            header, batches, evidence = sample_prefix(url, spec["prefixBytes"], cache / path.stem, active)
            crs, z_factor = native_crs(header, spec.get("crs"), spec.get("zFactor"))
            transform = Transformer.from_crs(crs, 4326, always_xy=True)
            for points in batches:
                window.add(points, transform, z_factor)
            sources.append(dict(evidence, crs=crs.to_string(), zFactor=z_factor))
        inputs = []
    for start in range(0, len(inputs), 96):
        batch = inputs[start:start+96]
        downloads = [network.submit(download, url, path) for url, path, _ in batch]
        for (url, _, count), promise in zip(batch, downloads):
            path = promise.result()
            total_bytes += path.stat().st_size
            with open_points(path) as las:
                if count is not None and count != las.header.point_count:
                    raise ValueError(f"EPT count mismatch: {path}")
                crs, z_factor = ((fixed_crs, spec.get("zFactor", fixed_z)) if fixed_crs
                                 else native_crs(las.header, spec.get("crs"), spec.get("zFactor")))
                transform = Transformer.from_crs(crs, 4326, always_xy=True)
                for points in las.chunk_iterator(250_000):
                    window.add(points, transform, z_factor)
                sources.append(dict(url=url, size=path.stat().st_size, sha256=file_hash(path),
                                    points=las.header.point_count, crs=crs.to_string(), zFactor=z_factor))
        if start == 0 or start % 384 == 0:
            print(f"{name}: {min(start+96,len(inputs))}/{len(inputs)} ({total_bytes:,} bytes)", flush=True)
    layer, stats = window.layers()
    if stats["trees"] + stats["roofs"] < 100:
        raise ValueError(f"Only {stats['trees']} tree and {stats['roofs']} roof cells: {stats}")
    tmp = work / "windows" / name
    tmp.mkdir(parents=True, exist_ok=True)
    entries = {}
    for key, data in grid_tiles(layer):
        (tmp / f"{key}.bin").write_bytes(data)
        entries[key] = [len(data), hashlib.sha256(data).hexdigest()]
    if not entries:
        raise ValueError("No tile reached the minimum number of directly measured points")
    metadata = dict(region=dict(window.region, name=name, source=spec.get("ept", spec.get("project")),
                                acquisition=spec.get("acquisition")),
                    stats=stats, entries=entries, sources=sources, requestedBbox=spec["bbox"],
                    specification=dict(spec, spacing=spacing))
    pending = tmp / "result.json.part"
    pending.write_text(json.dumps(metadata, indent=2)+"\n", encoding="utf-8")
    pending.replace(tmp / "result.json")
    print(f"Completed {name}: {len(entries)} tiles {stats}", flush=True)
    return metadata


def assemble(specs, work, spacing):
    assets = work / "assets"
    assets.mkdir(exist_ok=True)
    old_index = assets / "shade.json"
    owned = set()
    if old_index.exists():
        old = json.loads(old_index.read_bytes())
        if old["tag"] != "shade-us-v99":
            raise ValueError(f"Use a separate work directory from {old['tag']}")
        owned = set(old["entries"])
    regions, provenance, stats = [], [], []
    entries, digest = {}, hashlib.sha256()
    batch = []
    for spec in specs:
        directory = work / "windows" / spec["name"]
        path = directory / "result.json"
        if not path.exists():
            continue
        result = json.loads(path.read_text(encoding="utf-8"))
        if result["specification"] != dict(spec, spacing=spacing):
            continue
        i = len(regions)
        regions.append(result["region"])
        stats.append(result["stats"])
        for name, entry in result["entries"].items():
            key = f"{i}-{name}"
            entries[key] = entry
            batch.append((directory / f"{name}.bin", assets / f"shade-{key}.bin", entry))
        for item in result["sources"]:
            digest.update(bytes.fromhex(item["sha256"]))
        provenance.append(result)
    size = sum(item[0] for item in entries.values())
    if not entries or len(entries) >= 450 or size >= 100_000_000:
        raise ValueError(f"Unusable asset count or byte budget: {len(entries)} tiles, {size} bytes")
    for origin, target, entry in batch:
        if origin.stat().st_size != entry[0] or file_hash(origin) != entry[1]:
            raise ValueError(f"Corrupted build output: {origin}")
        shutil.copyfile(origin, target)
    for key in owned - entries.keys():
        if re.fullmatch(r"\d+-\d+-\d+", key):
            (assets / f"shade-{key}.bin").unlink(missing_ok=True)
    index = dict(tag="shade-us-v99", source=CATALOG, hash=digest.hexdigest(), step=STEP, side=SIDE,
                 dx=regions[0]["dx"], dy=regions[0]["dy"], regions=regions, entries=entries, stats=stats)
    (assets / "shade.json").write_text(json.dumps(index, indent=2)+"\n", encoding="utf-8")
    (work / "sources.json").write_text(json.dumps(provenance, indent=2)+"\n", encoding="utf-8")
    print(f"Assembled {len(regions)} regions, {len(entries)} tiles, {size:,} bytes", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--work", type=Path, default=Path("dist-release/shade99/us"))
    parser.add_argument("--origin-spacing", type=float, default=1.8,
                        help="Upper bound on EPT node grid spacing in meters")
    parser.add_argument("--jobs", type=int, default=6)
    parser.add_argument("--network-jobs", type=int, default=32)
    parser.add_argument("--only", action="append")
    parser.add_argument("--assemble", action="store_true", help="Assemble completed windows without new downloads")
    parser.add_argument("--no-assemble", action="store_true", help="Only write individual window results")
    parser.add_argument("--discover", action="store_true", help="List EPT projects by bbox before building")
    parser.add_argument("--strict", action="store_true", help="Fail if a selected window cannot be built")
    args = parser.parse_args()
    if not math.isfinite(args.origin_spacing) or args.origin_spacing <= 0:
        parser.error("Origin spacing must be a positive finite number")
    specs = json.loads(args.plan.read_text(encoding="utf-8"))
    names = [spec["name"] for spec in specs]
    if len(set(names)) != len(names) or any(not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name) for name in names):
        parser.error("Each window needs a unique lowercase name with only letters, digits and hyphens")
    if args.only and set(args.only).difference(names):
        parser.error("Unknown --only window name")
    chosen = [spec for spec in specs if not args.only or spec["name"] in args.only]
    if args.discover:
        catalog = json_from(CATALOG, args.work / "ept-catalog.json")
        for spec in chosen:
            print(spec["name"], [f["id"] for f in ept_projects(catalog, spec["bbox"])])
        return
    if not args.assemble:
        failures = []
        with (ThreadPoolExecutor(args.network_jobs) as network, ThreadPoolExecutor(args.jobs) as regions):
            pending = {regions.submit(process, spec, args.work, network, args.origin_spacing): spec
                       for spec in chosen}
            for job in as_completed(pending):
                try:
                    job.result()
                except Exception as exc:
                    name = pending[job]["name"]
                    failures.append(name)
                    print(f"Skipped {name}: {type(exc).__name__}: {exc}", flush=True)
        if args.strict and failures:
            raise SystemExit("Failed windows: " + ", ".join(sorted(failures)))
    if not args.no_assemble:
        assemble(specs, args.work, args.origin_spacing)


if __name__ == "__main__":
    main()
