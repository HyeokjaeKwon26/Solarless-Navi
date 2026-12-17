"""Update v1.3.98 Massachusetts shade tiles using observed municipal crowns."""

import argparse
import hashlib
import json
import math
import shutil
import zlib
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pyogrio.raw
import rasterio
import shapely
from affine import Affine
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.vrt import WarpedVRT


US_FOOT_M = 1200 / 3937
SUBCELLS = 3
CAMBRIDGE = "CAMBRIDGE"
BOSTON = "BOSTON"
MASSGIS_CREDIT = "Bureau of Geographic Information (MassGIS), Commonwealth of Massachusetts, Executive Office of Technology and Security Services"
SOURCES = {
    CAMBRIDGE: {
        "year": 2024,
        "credit": "City of Cambridge GIS",
        "license": "PDDL 1.0",
        "crowns": "https://www.cambridgema.gov/gis/gisdatadictionary/environmental/environmental_treecanopy2024",
        "loss": "https://www.cambridgema.gov/gis/gisdatadictionary/environmental/environmental_treecanopychange_2018_2024",
        "lossStartYear": 2018,
    },
    BOSTON: {
        "year": 2024,
        "credit": "City of Boston; University of Vermont Spatial Analysis Laboratory",
        "license": "Internal use pending confirmation of redistribution rights",
        "crowns": "https://data.boston.gov/dataset/tree-canopy-change-assessment",
        "loss": "https://data.boston.gov/dataset/tree-canopy-change-assessment",
        "lossStartYear": 2019,
    },
}


@dataclass(frozen=True)
class Crop:
    x: int
    y: int
    w: int
    h: int

    @property
    def shape(self):
        return (self.h, self.w)

    @property
    def transform(self):
        return Affine.translation(self.x, self.y)

    def overlap(self, col, row, side):
        x0, y0 = max(self.x, col), max(self.y, row)
        x1, y1 = min(self.x + self.w, col + side), min(self.y + self.h, row + side)
        if x0 < x1 and y0 < y1:
            return (np.s_[y0 - row:y1 - row, x0 - col:x1 - col],
                    np.s_[y0 - self.y:y1 - self.y, x0 - self.x:x1 - self.x])
        return None


def project_to_grid(geometries, crs, meta):
    transform = Transformer.from_crs(crs, 4326, always_xy=True)
    region = meta["regions"][0]

    def apply(coords):
        lng, lat = transform.transform(coords[:, 0], coords[:, 1])
        return np.column_stack(((lng - region["west"]) * meta["dx"],
                                (lat - region["south"]) * meta["dy"]))

    return shapely.transform(geometries, apply)


def burn_shapes(shapes, crop, subcells=1):
    return rasterize(shapes, out_shape=(crop.h * subcells, crop.w * subcells),
                     transform=crop.transform * Affine.scale(1 / subcells),
                     dtype=np.uint8, skip_invalid=False)


def grid_crop(bounds, meta):
    x, y = max(0, math.floor(bounds[0])), max(0, math.floor(bounds[1]))
    opposite_x = min(meta["regions"][0]["w"], math.ceil(bounds[2]))
    opposite_y = min(meta["regions"][0]["h"], math.ceil(bounds[3]))
    return Crop(x, y, opposite_x - x, opposite_y - y)


def read_vector(path, **options):
    meta, _, raw, fields = pyogrio.raw.read(path, **options)
    return meta["crs"], shapely.from_wkb(raw), fields


def municipal_boundaries(raw, meta):
    crs, geoms, (names,) = read_vector(
        raw / "municipalities.zip", layer="TOWNSSURVEY_POLYM", columns=["TOWN"],
        where="TOWN IN ('BOSTON','CAMBRIDGE','BROOKLINE')",
    )
    wgs84 = shapely.transform(geoms, Transformer.from_crs(crs, 4326, always_xy=True).transform,
                              interleaved=False)
    grids = project_to_grid(geoms, crs, meta)
    result = dict(zip(names, zip(grids, wgs84)))
    if set(result) != {BOSTON, CAMBRIDGE, "BROOKLINE"}:
        raise ValueError("MassGIS boundaries did not include all three municipalities")
    return result


def quantize_heights(feet):
    meters = np.asarray(feet, dtype=float) * US_FOOT_M
    # Observed crowns lacking a usable height still disqualify a loss.
    return np.where(np.isfinite(meters) & (meters >= 4) & (meters <= 100),
                    meters, 1).astype("uint8")


def crown_grid(polygons, feet, crs, crop, meta):
    heights = quantize_heights(feet)
    order = np.flatnonzero((heights > 0) & ~shapely.is_empty(polygons) & ~shapely.is_missing(polygons))
    order = order[np.argsort(heights[order], kind="stable")]
    if not len(order):
        return np.zeros(crop.shape, dtype="uint8")
    grid_polygons = project_to_grid(polygons[order], crs, meta)
    return burn_shapes(zip(grid_polygons, heights[order]), crop)


def cambridge_crowns(raw, crop, meta):
    crs, crowns, (feet,) = read_vector(raw / "cambridge-crowns.zip", columns=["Height_ft"])
    return crown_grid(crowns, feet, crs, crop, meta), len(crowns)


def boston_crowns(raw, crop, meta):
    import ijson
    import orjson

    heights = np.zeros(crop.shape, dtype="uint8")
    geometries, feet = [], []
    count = 0
    with (raw / "TreeTops2024.geojson").open("rb") as stream:
        for feature in ijson.items(stream, "features.item", use_float=True):
            geometries.append(orjson.dumps(feature["geometry"]).decode("utf-8"))
            height = feature["properties"]["Height"]
            try:
                feet.append(float(height))
            except (TypeError, ValueError):
                feet.append(float("nan"))
            if len(geometries) == 25000:
                np.maximum(heights, crown_grid(shapely.from_geojson(geometries), feet,
                                               2249, crop, meta), out=heights)
                count += len(geometries)
                print(f"Boston crowns processed: {count}", flush=True)
                geometries.clear()
                feet.clear()
    if geometries:
        np.maximum(heights, crown_grid(shapely.from_geojson(geometries), feet,
                                       2249, crop, meta), out=heights)
    return heights, count + len(geometries)


def loss_grid(classes, crop):
    axes = (1, 3)
    return (classes == 3).reshape(crop.h, SUBCELLS, crop.w, SUBCELLS).sum(axis=axes) >= 5


def cambridge_change(raw, crop, meta):
    crs, polygons, (labels,) = read_vector(raw / "cambridge-change.zip", columns=["Class_name"])
    classes = np.zeros(len(labels), dtype="uint8")
    for value, label in enumerate(("No Change", "Gain", "Loss"), 1):
        classes[labels == label] = value
    if np.any(classes == 0):
        raise ValueError("Unrecognized Cambridge canopy change class")
    print("Cambridge change features:", dict(Counter(labels)), flush=True)
    grid_geoms = project_to_grid(polygons, crs, meta)
    return burn_shapes(zip(grid_geoms, classes), crop, SUBCELLS)


def boston_change(raw, crop, meta):
    region = meta["regions"][0]
    transform = Affine(
        1 / (meta["dx"] * SUBCELLS), 0, region["west"] + crop.x / meta["dx"],
        0, -1 / (meta["dy"] * SUBCELLS), region["south"] + (crop.y + crop.h) / meta["dy"],
    )
    with rasterio.open(raw / "treecanopychange_2019_2024.tif") as source:
        with WarpedVRT(source, crs="EPSG:4326", transform=transform, src_nodata=0, nodata=0,
                       width=crop.w * SUBCELLS, height=crop.h * SUBCELLS,
                       resampling=Resampling.nearest) as warped:
            return warped.read(1)[::-1]


def update_obstacles(old, terrain, measured, crowns, loss, inside):
    tree_before = (old >= 4) & (old < 128)
    eligible = inside & (terrain > 0) & (old < 128)
    observed = eligible & (crowns >= 4)
    removed = eligible & tree_before & loss & (crowns == 0)
    new = old.copy()
    new[observed] = crowns[observed]
    new[removed] = measured[removed].astype("uint8")
    return new, observed, removed


def sha(data):
    return hashlib.sha256(data).hexdigest()


def sha_file(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_tile(path, expected, side):
    data = path.read_bytes()
    if [len(data), sha(data)] != expected:
        raise ValueError(f"Source tile does not match index: {path}")
    raw = zlib.decompress(data)
    cells = side * side
    if len(raw) != 2 * cells + cells // 8:
        raise ValueError(f"Unexpected tile length: {path}")
    layers = np.frombuffer(raw, dtype="uint8", count=2 * cells).reshape(2, side, side)
    measured = np.unpackbits(np.frombuffer(raw, dtype="uint8", offset=2 * cells),
                             bitorder="little").reshape(side, side).astype(bool)
    return raw, layers[0], layers[1], measured


def build(args):
    meta = json.loads((args.baseline / "shade.json").read_text())
    side = meta["side"]
    boundaries = municipal_boundaries(args.raw, meta)
    city = BOSTON if args.boston_internal else CAMBRIDGE
    shape, outline = boundaries[city]
    crop = grid_crop(shape.bounds, meta)
    # Only cells whose entire footprint stands inside the surveyed municipality.
    inside = burn_shapes([(shape.buffer(-math.sqrt(0.5)), 1)], crop).astype(bool)
    print(f"{city}: {crop}, {np.count_nonzero(inside)} municipal cells", flush=True)
    crowns_fn, change_fn, inputs = (
        (boston_crowns, boston_change, ["TreeTops2024.geojson", "treecanopychange_2019_2024.tif"])
        if args.boston_internal else
        (cambridge_crowns, cambridge_change, ["cambridge-crowns.zip", "cambridge-change.zip"])
    )
    crowns, count = crowns_fn(args.raw, crop, meta)
    class_grid = change_fn(args.raw, crop, meta)
    loss = loss_grid(class_grid, crop)
    # At the 2 m subcell center, count source evidence only inside eligible municipal footprint.
    evidence = class_grid[np.repeat(np.repeat(inside, SUBCELLS, axis=0), SUBCELLS, axis=1)]
    evidence_counts = np.bincount(evidence, minlength=4).tolist()
    if len(evidence_counts) != 4 or count == 0 or not np.any(crowns > 0) or not np.any(loss):
        raise ValueError("Crown or change data are empty or unexpected")
    print("Municipal change samples (uncategorized, unchanged, gain, loss):", evidence_counts, flush=True)

    out = args.output
    out.mkdir(parents=True, exist_ok=True)
    base_hash = meta["hash"]
    stats = Counter()
    affected = []
    provenance = np.zeros(crop.shape, dtype="uint8")
    same = set()
    for key, expected in meta["entries"].items():
        region_id, col, row = map(int, key.split("-"))
        filename = f"shade-{key}.bin"
        path = args.baseline / filename
        raw, terrain, old, measured = read_tile(path, expected, side)
        overlap = crop.overlap(side * col, side * row, side) if region_id == 0 else None
        if not overlap:
            same.add(key)
            shutil.copyfile(path, out / filename)
            continue
        local, grid = overlap
        adjusted, observed, removed = update_obstacles(
            old[local], terrain[local], measured[local], crowns[grid], loss[grid], inside[grid],
        )
        before = old[local]
        scope = inside[grid]
        tree_before = (before >= 4) & (before < 128)
        tree_after = (adjusted >= 4) & (adjusted < 128)
        changed = adjusted != before
        stats.update({
            "municipalCellsWithTile": int(np.count_nonzero(scope)),
            "treeCellsBefore": int(np.count_nonzero(scope & tree_before)),
            "treeCellsAfter": int(np.count_nonzero(scope & tree_after)),
            "newTreeCells": int(np.count_nonzero(~tree_before & tree_after)),
            "adjustedTreeHeights": int(np.count_nonzero(changed & tree_before & tree_after)),
            "raisedTreeHeights": int(np.count_nonzero(changed & tree_before & tree_after & (adjusted > before))),
            "loweredTreeHeights": int(np.count_nonzero(changed & tree_before & tree_after & (adjusted < before))),
            "lossEvidenceCells": int(np.count_nonzero(scope & loss[grid])),
            "removedTreeCells": int(np.count_nonzero(removed)),
            "unquantizedCrownCells": int(np.count_nonzero(scope & (crowns[grid] == 1))),
            "observed2024TreeCells": int(np.count_nonzero(observed)),
            "oldTreeCellsRetained": int(np.count_nonzero(tree_before & scope & ~observed & ~removed)),
            "effectiveChanges": int(np.count_nonzero(changed)),
        })
        provenance[grid] = np.where(observed, 1, np.where(removed, 2, 0))
        with_provenance = not args.boston_internal and np.any(observed | removed)
        if not np.any(changed) and not with_provenance:
            same.add(key)
            shutil.copyfile(path, out / filename)
            continue
        obstacle = old.copy()
        obstacle[local] = adjusted
        payload = raw[:side * side] + obstacle.tobytes() + raw[2 * side * side:]
        if with_provenance:
            known = np.zeros((side, side), dtype=bool)
            known[local] = observed | removed
            payload += np.packbits(known, bitorder="little").tobytes()
        data = zlib.compress(payload, 9)
        (out / filename).write_bytes(data)
        meta["entries"][key] = [len(data), sha(data)]
        affected.append(key)

    meta["stats"][0]["trees"] += stats["newTreeCells"] - stats["removedTreeCells"]
    input_hashes = {filename: sha_file(args.raw / filename) for filename in [*inputs, "municipalities.zip"]}
    meta["hash"] = sha(json.dumps(list(meta["entries"].items())).encode())
    meta["baseHash"] = base_hash
    summary = {
        **SOURCES[city],
        "municipality": city.title(),
        "inputSha256": input_hashes,
        "changedTiles": affected,
        "identicalTiles": len(same),
        "sourceCrownCount": count,
        "sampledChangeClasses": evidence_counts,
        "boundaryCredit": MASSGIS_CREDIT,
        "boundarySource": "https://www.mass.gov/info-details/massgis-data-municipalities",
        "tileProvenancePlane": not args.boston_internal,
        **stats,
    }
    meta["canopyUpdate"] = summary
    (out / "shade.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    coverage = {
        "type": "Feature",
        "properties": {"municipality": city.title(), "year": 2024, "boundaryCredit": MASSGIS_CREDIT},
        "geometry": shapely.geometry.mapping(outline),
    }
    (out.parent / "municipal-boundary.geojson").write_text(json.dumps(coverage), encoding="utf-8")
    packed = zlib.compress(provenance.tobytes(), 9)
    (out.parent / "canopy-provenance.bin").write_bytes(packed)
    summary["provenance"] = {
        "tileRegion": 0,
        "crop": vars(crop),
        "encoding": "zlib, one u8 per cell, rows south to north, row-major",
        "values": {"0": "baseline or unknown", "1": "2024 crown used", "2": "source loss evidence used"},
        "sha256": sha(packed),
    }
    (out.parent / "canopy-report.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, default=Path("dist-release/shade98/assets"))
    parser.add_argument("--raw", type=Path, default=Path("dist-release/shade99/ma/raw"))
    parser.add_argument("--output", type=Path)
    parser.add_argument("--boston-internal", action="store_true")
    args = parser.parse_args()
    if args.boston_internal and args.output:
        parser.error("--boston-internal writes only to its separate internal directory")
    if not args.output:
        root = Path("dist-release/shade99/ma")
        args.output = root / "internal" / "assets" if args.boston_internal else root / "assets"
    if args.output.resolve() == args.baseline.resolve():
        parser.error("The baseline and output must differ")
    build(args)


if __name__ == "__main__":
    main()
