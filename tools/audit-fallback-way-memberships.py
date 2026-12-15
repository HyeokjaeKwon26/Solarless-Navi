#!/usr/bin/env python3
"""Identify every relation that references a candidate fallback outer way."""
import hashlib
import json
import sys
from pathlib import Path
import osmium


def main(pbf, audit_arg):
    pbf, audit = Path(pbf), Path(audit_arg)
    expected = json.loads((audit / 'source-manifest.json').read_text(encoding='utf-8'))['osmPbfSha256']
    digest = hashlib.sha256()
    with pbf.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise RuntimeError('OSM extract differs from relation audit')
    rows = json.loads((audit / 'fallback-overlap-audit.json').read_text(encoding='utf-8'))['details']
    wanted = {r['way'] for r in rows if r.get('closed') and r.get('relativeExteriorDifference', 1) <= 1e-9
              and r.get('wayTags', {}).get('building') and not r.get('wayTags', {}).get('building:part')}
    matches = {i: [] for i in wanted}
    for relation in osmium.FileProcessor(str(pbf), osmium.osm.RELATION):
        for member in relation.members:
            if member.type == 'w' and member.ref in wanted:
                matches[member.ref].append({'relation': relation.id, 'role': member.role, 'type': relation.tags.get('type')})
    output = audit / 'way-relation-memberships.json'
    with output.open('x', encoding='utf-8') as target:
        json.dump({'pbfSha256': expected, 'ways': matches}, target, separators=(',', ':'))
    print(json.dumps({'candidateWays': len(wanted), 'sharedOrMissing': sum(len(v) != 1 for v in matches.values())}), flush=True)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Expected PBF and audit directory')
    main(*sys.argv[1:])
