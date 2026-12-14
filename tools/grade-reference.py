"""Read route samples on stdin, return only aggregate reconstruction errors."""
import json
from pathlib import Path
import sys
import numpy as np
import rasterio
from rasterio.warp import transform


def elevations(route, distances, files):
    points = np.array(route['line']).T
    ll = [np.interp(distances, route['axis'], t) for t in points]
    result = np.full(len(distances), np.nan)
    for path in files:
        with rasterio.open(path) as src:
            e, n = map(np.asarray, transform('EPSG:4326', src.crs, *ll))
            col, row = (~src.transform) * (e, n)
            use = ((col > 1) & (row > 1) & (col < src.width - 1) &
                   (row < src.height - 1) & ~np.isfinite(result))
            for i in np.flatnonzero(use):
                u, v = col[i] - .5, row[i] - .5
                z = src.read(1, window=((int(v), int(v)+2), (int(u), int(u)+2)), masked=True)
                if not np.ma.getmaskarray(z).any():
                    result[i] = np.array([1-v % 1, v % 1]) @ z.data @ np.array([1-u % 1, u % 1])
    return result


def summary(rows):
    if not rows:
        return {'matched': 0}
    stats = {'matched': len(rows)}
    for key, arr in zip(['previous', 'current'], np.array(rows).T):
        stats[key] = dict(zip(['median', 'p95', 'maximum'], np.percentile(arr, [50, 95, 100]).round(5).tolist()))
    return stats


def main():
    files = sorted(Path(sys.argv[1]).glob('*.tif'))
    if not files:
        raise ValueError('Supply the original 1m USGS GeoTIFFs under terrain-work')
    rows, bins = [], {}
    for route_id, route in enumerate(json.load(sys.stdin)):
        d, h, a, b = np.array(route['samples']).T
        lo, hi = np.split(elevations(route, np.r_[d-h, d+h], files), 2)
        reference = np.rad2deg(np.arctan2(hi-lo, 2*h))
        for i in np.flatnonzero(np.isfinite(reference)):
            pair = [abs(reference[i]-a[i]), abs(reference[i]-b[i])]
            rows.append(pair)
            bins.setdefault((route_id, int(d[i]//10)), pair)
    print(json.dumps({'degrees': summary(rows), 'firstPer10m': summary(list(bins.values()))}))


if __name__ == '__main__':
    main()
