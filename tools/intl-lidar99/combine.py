"""Combine independently built international shade regions, preserving their attribution."""

import argparse
import hashlib
import json
from pathlib import Path

from build import MAX_BYTES, MAX_TILES, SIDE, STEP, atomic_write, verify


def combine(inputs, out):
    out.mkdir(parents=True, exist_ok=True)
    regions, stats, entries, copies = [], [], {}, []
    digest = hashlib.sha256()
    for source in inputs:
        verify(source)
        meta = json.loads((source / "shade.json").read_text(encoding="utf-8"))
        if meta["side"] != SIDE or meta["step"] != STEP:
            raise ValueError(f"Incompatible tile geometry in {source}")
        start = len(regions)
        for key, entry in meta["entries"].items():
            local, x, y = key.split("-")
            destination = f"{start + int(local)}-{x}-{y}"
            entries[destination] = entry
            copies.append((source / f"shade-{key}.bin", out / f"shade-{destination}.bin"))
        regions.extend(meta["regions"])
        stats.extend(meta["stats"])
        for report in meta["stats"]:
            for doc in report["inputs"]:
                digest.update(bytes.fromhex(doc["sha256"]))
    if len(entries) > MAX_TILES or sum(entry[0] for entry in entries.values()) >= MAX_BYTES:
        raise ValueError("Combined output exceeds deployment budget")
    for source, destination in copies:
        if source.resolve() != destination.resolve():
            atomic_write(destination, source.read_bytes())
    merged = {
        "tag": "shade-intl-99", "source": "Public lidar source list in regions and stats",
        "hash": digest.hexdigest(), "step": STEP, "side": SIDE,
        "regions": regions, "stats": stats, "entries": entries,
    }
    atomic_write(out / "shade.json", (json.dumps(merged, indent=2, ensure_ascii=False) + "\n").encode())
    verify(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("inputs", nargs="+", type=Path)
    args = parser.parse_args()
    if any(p.resolve() == args.output.resolve() for p in args.inputs[1:]):
        parser.error("Use a new output directory or put the existing output directory first")
    combine(args.inputs, args.output)
