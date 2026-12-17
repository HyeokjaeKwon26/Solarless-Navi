"""Monitor official catalogs without sending trip information or promoting unchecked inputs."""
import csv
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from xml.etree import ElementTree

BASE = Path("dist-release/shade99")
US = "https://usgs-lidar-stac.s3-us-west-2.amazonaws.com/ept/item_collection.json"
SWISS = ("https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swisssurface3d/items"
         "?bbox=8.51,47.35,8.57,47.40&limit=100")
BOSTON = "https://gisportal.boston.gov/arcgis/rest/services/BPRD/Tree_Canopy_Data_2024/FeatureServer/12?f=json"


def read(url, limit=6_000_000):
    with urlopen(Request(url, headers={"User-Agent": "SolarLess-Navi catalog QA"}), timeout=30) as f:
        data = f.read(limit+1)
    if len(data) > limit:
        raise ValueError("catalog too large")
    return data


def acquisition(xml):
    # FGDC temporal extent, not the citation or XML publication date.
    if b"<html" in xml[:2000].lower():
        return None
    if b"<!ENTITY" in xml:
        raise ValueError("unexpected XML entity")
    root = ElementTree.fromstring(xml)
    for node in root.iter():
        node.tag = node.tag.split("}")[-1]
    for key in (".//idinfo/timeperd/timeinfo/rngdates/enddate",
                ".//idinfo/timeperd/timeinfo/sngdate/caldate", ".//TimePeriod/endPosition"):
        value = root.findtext(key, "").strip()[:10]
        if re.fullmatch(r"\d{4}-?\d{2}-?\d{2}", value):
            return date.fromisoformat(value).isoformat()
    return None


def compare(old, new, *, classified=False, licensed=False, support=0, minimum=0):
    if not new:
        return "unknown acquisition"
    if not old:
        return "check baseline"
    if new <= old:
        return "same or older"
    if not licensed or not classified or not support or support < minimum:
        return "review quality and license"
    return "eligible for paired QA"


def checked(call, default):
    try:
        return call()
    except Exception as exc:
        print(type(exc).__name__, str(exc)[:120])
        return default


def evaluate(entry):
    name, rows = entry
    url = rows[0]["sample_query"]
    assert url.startswith("https://tnmaccess.nationalmap.gov/api/v1/products?")
    obj = checked(lambda: json.loads(read(url)), None)
    known = {r["download_url"]: r["xml_end"] for r in rows}
    ref = max((date.fromisoformat(v).isoformat() for v in known.values() if v), default=None)
    if obj is None:
        return dict(name=name, status="offline", verifiedBaseline=ref)
    results = []
    for item in obj["items"]:
        path = item.get("downloadURL", "")
        if not path.endswith((".laz", ".LAZ")):
            continue
        metadata = item.get("vendorMetaUrl") or item.get("metaUrl") or ""
        year = known.get(path)
        stamp = date.fromisoformat(year).isoformat() if year else None
        if not stamp and urlparse(metadata).hostname in {"thor-f5.er.usgs.gov", "rockyweb.usgs.gov",
                                                        "www.sciencebase.gov", "prd-tnm.s3.amazonaws.com"}:
            stamp = checked(lambda: acquisition(read(metadata, 2_000_000)), None)
        results.append(dict(url=path, published=item.get("publicationDate"), captureEnd=stamp,
                            newFile=path not in known, status=compare(ref, stamp)))
    return dict(name=name, verifiedBaseline=ref, total=obj["total"], samples=results,
                status="partial" if obj["total"] > len(results) else "checked")


def check_source(item):
    name, source = item
    url = source["url"]
    assert url.startswith("https://")
    result = dict(area=name, url=url)
    try:
        with urlopen(Request(url, method="HEAD"), timeout=15) as f:
            result.update(status=f.status, lastModified=f.headers.get("Last-Modified"),
                          etag=f.headers.get("ETag"), length=f.headers.get("Content-Length"))
    except OSError as e:
        # IGN's object store may reject HEAD on publicly readable LAS files.
        try:
            reply = subprocess.run(["curl", "--silent", "--fail", "--range", "0-3", "--max-filesize",
                                    "4", "--max-time", "20", url], check=True, capture_output=True)
            if reply.stdout not in (b"LASF", b"PK\x03\x04"):
                raise OSError("unexpected magic")
            result.update(status=200, rangeRead=True)
        except (OSError, subprocess.CalledProcessError):
            result["status"] = str(e)[:90]
    return result


def main():
    BASE.mkdir(exist_ok=True, parents=True)
    cities = {}
    with open("docs/lidar-us-samples-2026-12-17.csv", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            cities.setdefault(row["area"], []).append(row)
    plan = json.loads(Path("tools/us-lidar99/plan.json").read_bytes())
    areas = json.loads(Path("tools/intl-lidar99/regions.json").read_bytes())
    sources = [(a["name"], v) for a in areas for v in a["sources"]]
    catalog = checked(lambda: json.loads(read(US, 50_000_000))["features"], [])
    reference = {}
    for box in plan:
        w, s, e, n = box["bbox"]
        reference[box["name"]] = [v["id"] for v in catalog if v["bbox"][0] < e and v["bbox"][1] < n
                                  and v["bbox"][2] > w and v["bbox"][3] > s]
    with ThreadPoolExecutor(4) as pool:
        points = list(pool.map(evaluate, cities.items()))
        remote = list(pool.map(check_source, sources))
    swiss = checked(lambda: json.loads(read(SWISS))["features"], [])
    boston = checked(lambda: json.loads(read(BOSTON)), {})
    fields = [f["name"].lower() for f in boston.get("fields", [])]
    report = dict(checkedAt=datetime.now(timezone.utc).isoformat(), eptCount=len(catalog), eptMatches=reference,
                  nationalMap=points, swissItems=[v["id"] for v in swiss], sourceHeaders=remote,
                  bostonFields=all(k in fields for k in ("height", "radius")))
    path = BASE / "monitor.json"
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False)+"\n", encoding="utf-8")
    print(len(catalog), "EPT projects,", len(points), "TNM sample boxes,", len(swiss), "Swiss items,",
          sum(v["status"] == 200 for v in remote), "/", len(remote), "HEAD responses")
    if not catalog or any(p["status"] == "offline" for p in points):
        raise SystemExit("One or more catalogs were not reachable, see monitor.json")


if __name__ == "__main__":
    main()
