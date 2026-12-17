"""Compare regenerated tiles and monitored providers against the pinned public catalog."""
import hashlib
import json
from pathlib import Path
import zlib

from catalog import BASE, compare


def read(file):
    return json.loads((BASE / file).read_bytes())


def fingerprints(provider):
    def digest(items):
        return hashlib.sha256(json.dumps(sorted(items), separators=(",", ":")).encode()).hexdigest()
    regions = {}
    for entry in provider["sourceHeaders"]:
        # Some sites only support a four-byte range probe. Do not treat this as full file verification.
        regions.setdefault(entry["area"], []).append([entry["url"], entry.get("etag"), entry.get("lastModified"),
                                                      entry.get("length"), entry.get("rangeRead")])
    return {"ept": {k: digest(v) for k, v in provider["eptMatches"].items()},
            "headers": {k: digest(v) for k, v in regions.items()},
            "swiss": {"catalog": digest(provider["swissItems"])}}


def changed_sources(previous, current):
    return {group: sorted(k for k in set(previous[group]) | set(current[group])
                          if previous[group].get(k) != current[group].get(k)) for group in current}


def main():
    shipped = read("verified-tiles/sources.json")
    index = read("verified-tiles/shade.json")
    provider = read("monitor.json")
    reference = json.loads(Path(__file__).with_name("source-reference.json").read_bytes())
    different = changed_sources(reference["fingerprints"], fingerprints(provider))
    candidate = read("ma/assets/shade.json")
    coords = {r["name"]: r for r in shipped["inputs"]}
    old = shipped["source"]["ma"]["canopy"]
    new = candidate["canopyUpdate"]
    if old["municipality"] != new["municipality"] or new["license"] != "PDDL 1.0":
        raise ValueError("unapproved input")
    changed = []
    for k in candidate["entries"]:
        name = "shade-" + k + ".bin"
        if k not in index["entries"]:
            raise ValueError("new coverage requires comparison")
        after = zlib.decompress((BASE / "ma/assets" / name).read_bytes())
        before = zlib.decompress((BASE / "verified-tiles" / name).read_bytes())
        if after != before:
            changed.append(k)
    pending = [r["name"] for r in provider["nationalMap"] if r["status"] != "checked"
               or any(v["newFile"] or v["status"] == "review quality and license" for v in r.get("samples", []))]
    current = {f["url"]: f for r in coords.values() if r["group"] == "intl" for f in r["records"]["inputs"]}
    unstable = [v["area"] for v in provider["sourceHeaders"] if v["status"] != 200 or v["url"] not in current or
                (v.get("length") and int(v["length"]) != current[v["url"]]["bytes"])]
    change = new["inputSha256"] != old["inputSha256"]
    status = compare(old["year"], new["year"], classified=new["sourceCrownCount"] > 0, licensed=True,
                     support=new["observed2024TreeCells"], minimum=old["observed2024TreeCells"])
    lacking = {r["name"]: sum(1 for v in r.get("samples", []) if not v["captureEnd"]) for r in provider["nationalMap"]}
    report = dict(checkedAt=provider["checkedAt"], needsReviewTNM=pending,
                  missingAcquisitionCounts={k: v for k, v in lacking.items() if v},
                  referenceDate=reference["checkedAt"], sourceChanges=different,
                  newOrMissingInternational=sorted(set(unstable)), cambridgeSourceChanged=change,
                  cambridgeChangedTiles=changed, acquisitionStatus=status,
                  eptProjects=provider["eptCount"], swissAssets=len(provider["swissItems"]),
                  bostonSchemaValid=provider["bostonFields"], promoted=False)
    output = json.dumps(report, indent=2, ensure_ascii=False)
    (BASE / "review.json").write_text(output+"\n", encoding="utf-8")
    print(output)
    if len(candidate["entries"]) != 47 or not provider["bostonFields"] or not provider["swissItems"] or unstable:
        raise SystemExit("Check providers before shipping a new dataset")


if __name__ == "__main__":
    main()
