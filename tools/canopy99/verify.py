"""Verify tile hashes, source preservation and exact canopy provenance."""

import argparse
import json
import zlib
from pathlib import Path

import numpy as np
import shapely

from build import Crop, municipal_boundaries, read_tile, sha


def verify(baseline, output, raw_dir):
    original = json.loads((baseline / "shade.json").read_text())
    updated = json.loads((output / "shade.json").read_text())
    report = json.loads((output.parent / "canopy-report.json").read_text())
    side = original["side"]
    cells = side * side
    for property_name in ("step", "side", "dx", "dy", "regions"):
        assert original[property_name] == updated[property_name], property_name
    assert set(original["entries"]) == set(updated["entries"])
    assert len(list(output.glob("shade-*.bin"))) == len(updated["entries"])

    crop = Crop(**report["provenance"]["crop"])
    packed = (output.parent / "canopy-provenance.bin").read_bytes()
    assert sha(packed) == report["provenance"]["sha256"]
    provenance = np.frombuffer(zlib.decompress(packed), dtype="u1").reshape(crop.shape)
    assert np.count_nonzero(provenance == 1) == report["observed2024TreeCells"]
    assert np.count_nonzero(provenance == 2) == report["removedTreeCells"]
    assert np.all(provenance <= 2)

    boundaries = municipal_boundaries(raw_dir, original)
    others = [name for name in boundaries if name != report["municipality"].upper()]
    decoded_changes = 0
    for key, expected in original["entries"].items():
        filename = f"shade-{key}.bin"
        old, terrain, obstacle, measured = read_tile(baseline / filename, expected, side)
        compressed = (output / filename).read_bytes()
        assert [len(compressed), sha(compressed)] == updated["entries"][key], key
        new = zlib.decompress(compressed)
        assert len(new) in (len(old), len(old) + cells // 8), key
        assert old[:cells] == new[:cells] and old[-cells // 8:] == new[2 * cells:len(old)], key
        layer = np.frombuffer(new[cells:2 * cells], dtype="u1").reshape(side, side)
        changed = layer != obstacle
        assert np.array_equal(obstacle[obstacle >= 128], layer[obstacle >= 128]), key
        assert np.all(terrain[changed] > 0), key
        region, col, row = map(int, key.split("-"))
        overlap = crop.overlap(col * side, row * side, side) if region == 0 else None
        expected_mask = np.zeros((side, side), dtype=bool)
        if overlap:
            local, grid = overlap
            expected_mask[local] = provenance[grid] > 0
            gone = provenance[grid] == 2
            assert np.array_equal(layer[local][gone], measured[local][gone]), key
        assert np.all(~changed | expected_mask), key
        if expected_mask.any():
            if report["tileProvenancePlane"]:
                plane = np.unpackbits(np.frombuffer(new[len(old):], dtype="u1"), bitorder="little")
                assert np.array_equal(plane.reshape(side, side), expected_mask), key
            y, x = np.nonzero(expected_mask)
            gx, gy = col * side + x + 0.5, row * side + y + 0.5
            assert shapely.contains_xy(boundaries[report["municipality"].upper()][0], gx, gy).all(), key
            assert all(not shapely.contains_xy(boundaries[city][0], gx, gy).any() for city in others), key
        else:
            assert expected == updated["entries"][key], key
        decoded_changes += np.count_nonzero(changed)
    assert decoded_changes == report["effectiveChanges"]
    print(f"{report['municipality']}: {len(updated['entries'])} tiles verified; "
          f"{decoded_changes} canopy codes changed; terrain and roofs identical")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--baseline", type=Path, default=Path("dist-release/shade98/assets"))
    parser.add_argument("--raw", type=Path, default=Path("dist-release/shade99/ma/raw"))
    args = parser.parse_args()
    verify(args.baseline, args.output, args.raw)
