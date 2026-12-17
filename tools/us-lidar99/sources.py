"""Anonymous USGS catalog, EPT and National Map LAZ readers."""

import hashlib
import json
import math
import time
from pathlib import Path
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

import laspy
from pyproj import CRS, Transformer


CATALOG = "https://usgs-lidar-stac.s3-us-west-2.amazonaws.com/ept/item_collection.json"
TNM = "https://tnmaccess.nationalmap.gov/api/v1/products"
USGS_EPT = "usgs-lidar-public.s3.amazonaws.com"
NOAA_EPT = "noaa-nos-coastal-lidar-pds.s3.amazonaws.com"


def download(url, path, max_bytes=256_000_000):
    if path.is_file() and path.stat().st_size > 0:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(path.suffix + ".part")
    for attempt in range(3):
        try:
            request = Request(url, headers={"User-Agent": "SolarLess-Navi public lidar build"})
            with urlopen(request, timeout=12) as response, partial.open("wb") as output:
                expected = int(response.headers.get("Content-Length", 0))
                if expected > max_bytes:
                    raise ValueError(f"Download exceeds {max_bytes} bytes: {url}")
                size = 0
                while block := response.read(1024 * 1024):
                    size += len(block)
                    if size > max_bytes:
                        raise ValueError(f"Download exceeds {max_bytes} bytes: {url}")
                    output.write(block)
            if not size or (expected and expected != size):
                raise OSError(f"Incomplete download: {size}/{expected} bytes")
            with partial.open("rb") as source:
                if path.suffix == ".laz" and source.read(4) != b"LASF":
                    raise ValueError(f"Invalid LAZ: {url}")
                if path.suffix == ".json":
                    json.load(source)
            partial.replace(path)
            return path
        except ValueError:
            raise
        except OSError:
            if attempt == 2:
                raise
            time.sleep(0.5 * (2 ** attempt))
        finally:
            partial.unlink(missing_ok=True)


def json_from(url, path):
    return json.loads(download(url, path).read_bytes())


def overlaps(a, b):
    return a[0] < b[2] and a[2] > b[0] and a[1] < b[3] and a[3] > b[1]


def ept_projects(catalog, bbox):
    return [f for f in catalog["features"] if overlaps(f["bbox"], bbox)]


def cached_tnm(bbox, cache):
    """Page the public point-cloud catalog; never select a project by publication date."""
    parameters = {"datasets": "Lidar Point Cloud (LPC)", "bbox": ",".join(map(str, bbox)),
                  "outputFormat": "JSON", "max": 100}
    offset = 0
    while True:
        query = urlencode(dict(parameters, offset=offset))
        result = json_from(f"{TNM}?{query}", cache / f"{hashlib.sha256(query.encode()).hexdigest()}.json")
        items = result["items"]
        yield from (item for item in items if eligible_tnm_url(item.get("downloadURL", "")))
        offset += parameters["max"]
        if offset >= result["total"]:
            break


def eligible_tnm_url(url):
    parsed = urlparse(url)
    return (parsed.scheme == "https" and parsed.hostname == "rockyweb.usgs.gov"
            and parsed.path.lower().endswith(".laz"))


def ept_inputs(url, bbox, cache, spacing):
    """Return selected EPT LAZ nodes and CRS without downloading the LAZ bodies."""
    parsed = urlparse(url)
    public = (parsed.hostname == USGS_EPT
              or (parsed.hostname == "s3-us-west-2.amazonaws.com" and parsed.path.startswith("/usgs-lidar-public/"))
              or (parsed.hostname == NOAA_EPT and parsed.path.startswith("/entwine/")))
    if parsed.scheme != "https" or not public or not parsed.path.endswith("/ept.json"):
        raise ValueError(f"Unrecognized free public EPT URL: {url}")
    info = json_from(url, cache / "ept.json")
    if info["dataType"] != "laszip":
        raise ValueError("Only laszip EPT payloads are supported")
    srs = info["srs"]
    crs = CRS.from_authority(srs["authority"], srs["horizontal"])
    if not crs.is_projected:
        raise ValueError(f"EPT sampling requires a projected CRS: {crs}")
    to_native = Transformer.from_crs(4326, crs, always_xy=True)
    target = to_native.transform_bounds(*bbox, densify_pts=21)
    xs, ys, _, xe, ye, _ = info["bounds"]
    span = info["span"]
    native_unit = crs.axis_info[0].unit_conversion_factor
    inflate = 1 / max(0.1, math.cos(math.radians(max(abs(bbox[1]), abs(bbox[3]))))) if crs.to_epsg() == 3857 else 1
    max_depth = max(0, math.ceil(math.log2(max(xe-xs, ye-ys) * native_unit / (span * spacing * inflate))))
    base = url.rsplit("/", 1)[0]
    nodes = {}

    def walk(page):
        hierarchy = json_from(f"{base}/ept-hierarchy/{page}.json", cache / "hierarchy" / f"{page}.json")
        for key, count in hierarchy.items():
            depth, i, j, _ = map(int, key.split("-"))
            if depth > max_depth:
                continue
            dx, dy = (xe - xs) / (2 ** depth), (ye - ys) / (2 ** depth)
            if not overlaps((xs+i*dx, ys+j*dy, xs+(i+1)*dx, ys+(j+1)*dy), target):
                continue
            if count == -1 and key != page:
                walk(key)
            elif count > 0:
                nodes[key] = count

    walk("0-0-0-0")
    z_factor = 1.0
    if srs.get("vertical"):
        vertical = CRS.from_authority(srs["authority"], srs["vertical"])
        z_factor = vertical.axis_info[0].unit_conversion_factor
    return crs, z_factor, [
        (f"{base}/ept-data/{key}.laz", cache / "data" / f"{key}.laz", count)
        for key, count in sorted(nodes.items())
    ]


def native_crs(header, override=None, vertical_override=None):
    crs = CRS.from_user_input(override) if override else header.parse_crs()
    if crs is None:
        raise ValueError("LAS header is missing its CRS. Check its metadata and provide an override.")
    z_factor = vertical_override
    if z_factor is None and crs.is_compound:
        z_factor = crs.sub_crs_list[-1].axis_info[0].unit_conversion_factor
    if z_factor is None and len(crs.axis_info) >= 3:
        z_factor = crs.axis_info[2].unit_conversion_factor
    if z_factor is None:
        raise ValueError("LAS header is missing vertical units. Check metadata and provide zFactor.")
    return crs.to_2d(), z_factor


def open_points(path):
    return laspy.open(path, laz_backend=laspy.LazBackend.Lazrs)


def file_hash(path):
    with Path(path).open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()
