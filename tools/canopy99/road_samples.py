"""Sample fixed road centreline positions for a same-geometry ray replay."""

import argparse
import json
from pathlib import Path

import numpy as np
import shapely
from pyproj import Geod, Transformer

from build import US_FOOT_M, read_vector, sha_file


def road_lines(path):
    crs, vectors, (streets,) = read_vector(path, columns=["Street"])
    lines = [part for vector, name in zip(vectors, streets) if name and vector is not None
             for part in shapely.get_parts(vector)]
    return crs, lines


def archived_routes(path, municipality):
    records = json.loads(path.read_text(encoding="utf-8"))["routes"]
    coverage = shapely.geometry.shape(json.loads(municipality.read_text(encoding="utf-8"))["geometry"])
    lines = [shapely.geometry.shape(candidate["geometry"]) for name, candidates in records.items()
             if name.startswith("NE-") for candidate in candidates]
    crs = 2249
    projection = Transformer.from_crs(4326, crs, always_xy=True)
    clipped = [part for line in lines for part in shapely.get_parts(line.intersection(coverage))
               if part.geom_type == "LineString" and not part.is_empty]
    return crs, shapely.transform(clipped, projection.transform, interleaved=False)


def sample_roads(crs, lines):
    transform = Transformer.from_crs(crs, 4326, always_xy=True).transform
    geodesic = Geod(ellps="WGS84")
    result = []
    for line in lines:
        spacing = 24 / US_FOOT_M
        if line.length <= 0:
            continue
        at = np.arange(spacing / 2, line.length, spacing)
        if not len(at):
            at = np.array([line.length / 2])
        center = shapely.get_coordinates(shapely.line_interpolate_point(line, at))
        before = shapely.get_coordinates(shapely.line_interpolate_point(line, np.maximum(at - 5, 0)))
        after = shapely.get_coordinates(shapely.line_interpolate_point(line, np.minimum(at + 5, line.length)))
        heading, _, _ = geodesic.inv(*transform(*before.T), *transform(*after.T))
        lng, lat = transform(*center.T)
        result.extend(zip(lng, lat, heading % 360))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roads", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--clip-archive", type=Path, help="read archived NE routes, clipped to this GeoJSON")
    args = parser.parse_args()
    geometry = archived_routes(args.roads, args.clip_archive) if args.clip_archive else road_lines(args.roads)
    samples = sample_roads(*geometry)
    args.output.write_text(json.dumps({"sourceSha256": sha_file(args.roads), "points": samples}),
                           encoding="utf-8")
    print(f"{len(samples)} sample points")
