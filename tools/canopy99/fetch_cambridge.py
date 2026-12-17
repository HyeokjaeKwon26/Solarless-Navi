"""Download Cambridge's public GIS releases and the MassGIS boundary archive."""

import argparse
import hashlib
import json
import shutil
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen


CAMBRIDGE_SHP = "https://gis.cambridgema.gov/download/shp/"
MASSGIS_SHP = "https://s3.us-east-1.amazonaws.com/download.massgis.digital.mass.gov/shapefiles/state/"
SOURCES = {
    "cambridge-crowns.zip": (CAMBRIDGE_SHP + "ENVIRONMENTAL_TreeCanopy2024.shp.zip",
                            "ENVIRONMENTAL_TreeCanopy2024"),
    "cambridge-change.zip": (CAMBRIDGE_SHP + "ENVIRONMENTAL_TreeCanopyChange_2018_2024.shp.zip",
                            "ENVIRONMENTAL_TreeCanopyChange_2018_2024"),
    "municipalities.zip": (MASSGIS_SHP + "townssurvey_shp.zip", "TOWNSSURVEY_POLYM"),
}
ROADS = {"cambridge-roads.zip": (CAMBRIDGE_SHP + "TRANS_Centerlines.shp.zip", "TRANS_Centerlines")}


def download(destination, include_roads):
    destination.mkdir(parents=True, exist_ok=True)
    sources = {**SOURCES, **ROADS} if include_roads else SOURCES
    manifest = {}
    with tempfile.TemporaryDirectory(prefix="cambridge-", dir=destination) as staging:
        temp = Path(staging)
        for name, (url, stem) in sources.items():
            request = Request(url, headers={"User-Agent": "SolarLess-Navi canopy source check"})
            target = temp / name
            with urlopen(request, timeout=90) as response, target.open("wb") as stream:
                shutil.copyfileobj(response, stream, 1 << 20)
                modified = response.headers.get("Last-Modified")
                etag = response.headers.get("ETag")
            with zipfile.ZipFile(target) as archive:
                expected = {f"{stem.lower()}.{suffix}" for suffix in ("shp", "shx", "dbf", "prj")}
                files = {Path(member).name.lower() for member in archive.namelist()}
                if not expected.issubset(files) or archive.testzip() is not None:
                    raise ValueError(f"Invalid shapefile archive from {url}")
            with target.open("rb") as stream:
                sha256 = hashlib.file_digest(stream, "sha256").hexdigest()
            manifest[name] = {
                "url": url,
                "checkedAtUtc": datetime.now(timezone.utc).isoformat(),
                "lastModified": modified,
                "etag": etag,
                "bytes": target.stat().st_size,
                "sha256": sha256,
            }
            print(f"{name}: {sha256}", flush=True)
        provenance = "cambridge-upstream.json"
        (temp / provenance).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        for name in [*sources, provenance]:
            (temp / name).replace(destination / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", nargs="?", type=Path, default=Path("dist-release/shade99/ma/raw"))
    parser.add_argument("--roads", action="store_true", help="download centerlines for replay")
    args = parser.parse_args()
    download(args.destination, args.roads)
