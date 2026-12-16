"""Offline only. Use NHTSA FARS public National CSV ZIPs in YEAR.zip, 2015–24.
No trip data, names, case IDs, exact coordinates or dates in the shipped index.
"""
import csv
import hashlib
import io
import json
import pathlib
import sys
import zipfile

def rows(archive, table):
    name = next(n for n in archive.namelist() if n.lower().split('/')[-1] == table + '.csv')
    with archive.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding='cp1252', errors='replace'))

def build(folder):
    cells = set()
    provenance = []
    for year in range(2015, 2025):
        file = folder / f'{year}.zip'
        with zipfile.ZipFile(file) as archive:
            cases = {r['ST_CASE'] for r in rows(archive, 'vision')
                     if r.get('VISION', r.get('MVISOBSC')) == '2'
                     and 'glare' in r.get('VISIONNAME', r.get('MVISOBSCNAME', '')).lower()}
            if not cases:
                raise ValueError(f'Check vision codes in {year}')
            count = 0
            for r in rows(archive, 'accident'):
                if r['ST_CASE'] not in cases or r['LGT_COND'] != '1':
                    continue
                lat, lon, hour = float(r['LATITUDE']), float(r['LONGITUD']), int(r['HOUR'])
                if not (17 <= lat <= 72 and -180 <= lon <= -64 and 0 <= hour < 24):
                    continue
                cells.add((round(lat * 1000), round(lon * 1000), hour))
                count += 1
            provenance.append([year, len(cases), count, hashlib.sha256(file.read_bytes()).hexdigest()])
    print(json.dumps(provenance, indent=1))
    print(len(cells), 'distinct daylight cell/hour combinations')
    return '/* NHTSA FARS 2015-24. See docs/SOLAR_1.3.96.md. */\nwindow.GlareHistory=' + json.dumps(sorted(cells),separators=(',', ':')) + ';\n'

if __name__ == '__main__':
    result = build(pathlib.Path(sys.argv[1]))
    pathlib.Path('js/glare-history.js').write_bytes(result.encode())
