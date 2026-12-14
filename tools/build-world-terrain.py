"""Select, download and verify unmodified Mapzen Terrarium z12 tiles. Requires Pillow."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import hashlib
from http.client import IncompleteRead
from io import BytesIO
import json
import math
from pathlib import Path
import time
from urllib.request import urlopen

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / "dist-release/ui77/world-work"
OUT = WORK.with_name("world-assets")
INDEX = ROOT / "js/world-terrain-index.js"
TAG = "terrain-world-z12-v1"
SOURCE = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/{x}/{y}.png"
CITIES = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_populated_places_simple.geojson"
CREDITS = "https://raw.githubusercontent.com/tilezen/joerd/master/docs/attribution.md"
CITY_HASH = "fd3fa867a320cbd5c5b6bb5bc550afeec2939fb2cef688e508007282a55ac42f"
CREDIT_HASH = "2ce4d3414b4592d17ad56a5af57feb480686ddcfb0a3e4ea0b566d28cde13567"
TILE_LIMIT = 698  # Additional files: manifest.json, ATTRIBUTION.md


def sha(data):
    return hashlib.sha256(data).hexdigest()


def utc(date):
    return date.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def download(url):
    for attempt in range(5):
        try:
            with urlopen(url, timeout=25) as r:
                data = r.read()
                if r.status != 200 or len(data) != int(r.headers.get("Content-Length", len(data))):
                    raise ValueError(f"Incomplete response from {url}")
                return data, r.headers
        except (OSError, ValueError, IncompleteRead) as error:
            if attempt == 4 or getattr(error, "code", None) in (400, 403, 404):
                raise
            time.sleep(2 ** attempt)


def reference(name, url, digest, fetch):
    path = WORK / name
    if fetch and not path.exists():
        data, _ = download(url)
        if sha(data) != digest:
            raise ValueError(f"Source changed: {url}")
        path.write_bytes(data)
    data = path.read_bytes()
    if sha(data) != digest:
        raise ValueError(f"Invalid cache: {path}")
    return data.decode()


def project(point):
    lon, lat = point
    return ((lon + 180) / 360 * 4096,
            (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) * 2048)


def route_tiles(points):
    # Cover the entire segment bounding box and two pixels on all sides.
    # This also handles bilinear samples near adjacent tile boundaries.
    projected = list(map(project, points))
    pad = 2 / 256
    for (x0, y0), (x1, y1) in zip(projected, projected[1:]):
        for x in range(int(min(x0, x1) - pad), int(max(x0, x1) + pad) + 1):
            for y in range(int(min(y0, y1) - pad), int(max(y0, y1) + pad) + 1):
                yield x, y


def select_tiles(places):
    tiles = set()
    routes, cities = [], []
    for file, key in [("us-route-candidates.json", "routes"),
                      ("kr-scene-comparison-2026-10-27.json", "candidateArchive")]:
        raw = (ROOT / "docs/data" / file).read_bytes()
        groups = json.loads(raw)[key]
        for name, candidates in groups.items():
            coverage = set()
            for route in candidates:
                coverage.update(route_tiles(route["geometry"]["coordinates"]))
                for leg in route["legs"]:
                    for step in leg["steps"]:
                        coverage.update(route_tiles(step["geometry"]["coordinates"]))
            tiles.update(coverage)
            routes.append(dict(file=file, sha256=sha(raw), group=name, candidates=len(candidates),
                               tiles=[f"{x}-{y}" for x, y in sorted(coverage)]))
    print(f"{len(routes)} route groups, {sum(row['candidates'] for row in routes)} candidates, "
          f"{len(tiles)} route tiles", flush=True)

    def add_city(group, country, name, coords):
        x, y = map(int, project(coords))
        tiles.add((x, y))
        cities.append(dict(group=group, country=country, name=name, lonLat=coords, tile=f"{x}-{y}"))

    # Supplemental civic center absent from Natural Earth 5.1.2.
    add_city("Korea", "KOR", "Sejong", [127.289, 36.480])
    ranked = sorted(places, key=lambda f: -f["properties"]["pop_max"])
    for place in ranked:
        p = place["properties"]
        country, feature = p["adm0_a3"], p["featurecla"]
        if country == "USA" and feature in {"Admin-1 capital", "Admin-0 capital"}:
            group = "US capitals"
        elif country == "KOR":
            group = "Korea"
        elif feature.startswith("Admin-0"):
            group = "Admin-0"
        elif p["worldcity"]:
            group = "World city"
        else:
            continue
        add_city(group, country, p["name"], place["geometry"]["coordinates"])
    for place in ranked:
        if len(tiles) >= TILE_LIMIT:
            break
        coords = place["geometry"]["coordinates"]
        if tuple(map(int, project(coords))) not in tiles:
            p = place["properties"]
            add_city("Population", p["adm0_a3"], p["name"], coords)
    counts = Counter(c["group"] for c in cities)
    if (counts["US capitals"] != 51 or counts["Korea"] != 29 or len(tiles) != TILE_LIMIT
            or len(routes) != 15 or sum(row["candidates"] for row in routes) != 46):
        raise ValueError("Selection differs from v1. Review the input archives and use a new release tag.")
    print(f"{len(cities)} cities, {counts}, {len(tiles)} tiles total", flush=True)
    return sorted(tiles), routes, cities


def check_png(data):
    with Image.open(BytesIO(data)) as im:
        if im.format != "PNG" or im.size != (256, 256) or im.mode != "RGB" or data[24] != 8:
            raise ValueError(f"Invalid Terrarium tile: {im.format} {im.size} {im.mode}")
        im.verify()
    with Image.open(BytesIO(data)) as im:
        im.load()
        red, green, blue = im.getpixel((128, 128))
        return red * 256 + green + blue / 256 - 32768


def get_tile(pair, fetch):
    x, y = pair
    file = OUT / f"tile-{x}-{y}.png"
    meta = WORK / f"{x}-{y}.json"
    url = SOURCE.format(x=x, y=y)
    if fetch and not (file.exists() and meta.exists()):
        data, headers = download(url)
        modified = utc(parsedate_to_datetime(headers["Last-Modified"]))
        etag = headers["ETag"].strip('"')
        if hashlib.md5(data, usedforsecurity=False).hexdigest() != etag:
            raise ValueError(f"S3 ETag mismatch: {url}")
        row = dict(url=url, bytes=len(data), sha256=sha(data), etag=etag,
                   lastModified=modified, fetchedAt=utc(datetime.now(timezone.utc)),
                   centerPixelMeters=check_png(data))
        file.write_bytes(data)
        pending = meta.with_suffix(".tmp")
        pending.write_text(json.dumps(row), encoding="utf-8")
        pending.replace(meta)
    data = file.read_bytes()
    row = json.loads(meta.read_bytes())
    if (row["url"] != url or row["bytes"] != len(data) or row["sha256"] != sha(data)
            or row["etag"] != hashlib.md5(data, usedforsecurity=False).hexdigest()
            or row["centerPixelMeters"] != check_png(data)):
        raise ValueError(f"Corrupt tile: {file}")
    return f"{x}-{y}", row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="download missing sources and tiles")
    args = parser.parse_args()
    for path in [WORK, OUT]:
        path.mkdir(exist_ok=True, parents=True)
    places = json.loads(reference("places.json", CITIES, CITY_HASH, args.fetch))
    credits = reference("attribution.md", CREDITS, CREDIT_HASH, args.fetch)
    tiles, routes, cities = select_tiles(places["features"])
    entries = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for key, row in pool.map(lambda pair: get_tile(pair, args.fetch), tiles):
            entries[key] = row
            if len(entries) % 50 == 0:
                print(f"Verified {len(entries)} tiles", flush=True)
    expected = {f"tile-{key}.png" for key in entries} | {"manifest.json", "ATTRIBUTION.md"}
    if any(file.name not in expected for file in OUT.iterdir()):
        raise ValueError("Unexpected files in release folder")
    end = max(row["fetchedAt"] for row in entries.values())
    notices = credits.split("```")[3].strip()
    attribution = (
        "# Mapzen Terrain Tiles\n\n"
        f"Terrain Tiles was accessed on {end[:10]} UTC from https://registry.opendata.aws/terrain-tiles/.\n"
        "The PNGs are unchanged. The terrain is for estimating sunlight exposure only.\n\n"
        "https://github.com/tilezen/joerd/blob/master/docs/attribution.md\n\n"
        f"{notices}\n\n"
        "ETOPO1 credit: DOC/NOAA/NESDIS/NCEI > National Centers for Environmental Information, "
        "NESDIS, NOAA, U.S. Department of Commerce. ETOPO1 is not for navigation. "
        "US government material is not subject to copyright protection within the United States.\n\n"
        "City selection made with Natural Earth v5.1.2. https://www.naturalearthdata.com/\n"
    ).encode()
    manifest = dict(schema=1, tag=TAG, source=SOURCE, format="Terrarium", zoom=12, width=256,
                    height=256, mode="RGB", bitsPerChannel=8, count=len(entries),
                    bytes=sum(row["bytes"] for row in entries.values()),
                    attribution=dict(file="ATTRIBUTION.md", sha256=sha(attribution),
                                     source=CREDITS, sourceSha256=CREDIT_HASH),
                    places=dict(url=CITIES, sha256=CITY_HASH), routes=routes, cities=cities, entries=entries)
    index = dict(tag=TAG, entries={k: [v["bytes"], v["sha256"]] for k, v in entries.items()})
    js = "globalThis.WorldTerrainIndex=" + json.dumps(index, separators=(",", ":")) + ";\n"
    files = {INDEX: js.encode(), OUT / "ATTRIBUTION.md": attribution,
             OUT / "manifest.json": (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()}
    for path, data in files.items():
        if args.fetch and not path.exists():
            path.write_bytes(data)
        if path.read_bytes().replace(b"\r\n", b"\n") != data:
            raise ValueError(f"Mismatch with existing {path}. Check source and release version.")
        print(path.name, len(data), sha(data))
    print("PNG bytes", manifest["bytes"])


if __name__ == "__main__":
    main()
