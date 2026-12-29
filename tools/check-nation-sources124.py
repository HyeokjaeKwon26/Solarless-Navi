"""Check Geofabrik inputs and prepare a review-only national atlas candidate."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path('qa-nation')
RAW = ROOT / 'raw'
CANDIDATE = ROOT / 'candidate'
SOURCES = {
    'kr': 'asia/south-korea', 'ak': 'north-america/us/alaska',
    'hi': 'north-america/us/hawaii', 'ne': 'north-america/us-northeast',
    'midwest': 'north-america/us-midwest', 'west': 'north-america/us-west',
    'south': 'north-america/us-south',
}


def fetch(url, out, timeout):
    subprocess.run(['curl', '--fail', '--silent', '--show-error', '--location',
                    '--proto', '=https', '--retry', '3', '--connect-timeout', '30',
                    '--max-time', str(timeout), '--output', str(out), url], check=True)


def upstream(key):
    return f'https://download.geofabrik.de/{SOURCES[key]}-latest.osm.pbf'


def digest(path, algorithm='sha256'):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, algorithm).hexdigest()


def read(path):
    return json.loads(path.read_text('utf8'))


def index(path):
    return json.loads(subprocess.check_output(
        ['node', '-p', f'JSON.stringify(require("./{path}"))'], encoding='utf8'))


def plan():
    ROOT.mkdir(exist_ok=True)
    pinned = index('js/nation-index.js')
    tag = pinned['tag']
    match = re.fullmatch(r'road-atlas-nation-v([1-9][0-9]*)', tag)
    if not match:
        raise ValueError('Invalid pinned tag')
    path = ROOT / 'previous.json'
    fetch(f"https://github.com/{os.environ['GITHUB_REPOSITORY']}/releases/download/"
          f"{tag}/nation-manifest.json", path, 90)
    previous = read(path)
    if previous['tag'] != tag or previous['regions'] != pinned['regions']:
        raise ValueError('Release and checked-in region metadata disagree')
    checksums, changed = {}, []
    for key in SOURCES:
        md5 = ROOT / (key + '.md5')
        fetch(upstream(key) + '.md5', md5, 90)
        checksum = md5.read_text('ascii').split()[0].lower()
        if not re.fullmatch('[a-f0-9]{32}', checksum):
            raise ValueError(f'Invalid upstream checksum for {key}')
        checksums[key] = checksum
        if previous['sources'][key].get('md5') != checksum:
            changed.append(key)
    (ROOT / 'checksums.json').write_text(json.dumps(checksums, sort_keys=True), 'utf8')
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf8') as out:
        print(f"Checked all seven Geofabrik sources against {tag}.", file=out)
        print('Changed or unrecorded sources include ' + ', '.join(changed) if changed else
              'All checksums match. Skipped downloads and candidate generation.', file=out)
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf8') as out:
        print('build=' + ('yes' if changed else 'no'), file=out)
        print(f'next=road-atlas-nation-v{int(match[1])+1}', file=out)


def reusable(key, checksum, previous):
    path, binary = RAW / (key + '.json'), RAW / (key + '.bin')
    if not path.is_file() or not binary.is_file():
        return False
    info = read(path)
    return (info.get('sourceMD5') == checksum and info['area'] == key
            and info['crossingSegments'] * 17 == binary.stat().st_size
            and info['sha256'] == digest(binary)
            and (previous.get('md5') != checksum or
                 previous['sha256'] == info['sourceSHA256']))


def prepare():
    RAW.mkdir(exist_ok=True)
    previous = read(ROOT / 'previous.json')['sources']
    for key, checksum in read(ROOT / 'checksums.json').items():
        if reusable(key, checksum, previous[key]):
            print('Reusing verified crossings', key, flush=True)
            continue
        # The PBF and libosmium's temporary index are gone before the next area.
        with tempfile.TemporaryDirectory() as scratch:
            pbf = Path(scratch) / (key + '.osm.pbf')
            fetch(upstream(key), pbf, 2400)
            if digest(pbf, 'md5') != checksum:
                raise ValueError(f'PBF changed during download or is incomplete for {key}')
            subprocess.run([sys.executable, 'tools/extract-grid124.py', key, pbf, RAW],
                           check=True, env=dict(os.environ, TMPDIR=scratch))
            path = RAW / (key + '.json')
            info = read(path)
            info['sourceMD5'] = checksum
            path.write_text(json.dumps(info, sort_keys=True, indent=2) + '\n', 'utf8')
            if not reusable(key, checksum, previous[key]):
                raise ValueError(f'Source or crossing checksum mismatch for {key}')


def verify():
    manifest = read(CANDIDATE / 'assets/nation-manifest.json')
    new = index('qa-nation/candidate/nation-index.js')
    if new['tag'] != os.environ['NEXT_TAG'] or any(
            new[k] != manifest[k] for k in ('format', 'tag', 'regions')):
        raise ValueError('Candidate index does not match manifest')
    previous = read(ROOT / 'previous.json')['sources']
    checksums = read(ROOT / 'checksums.json')
    for key in SOURCES:
        src = manifest['sources'][key]
        if src['md5'] != checksums[key] or src['time'] < previous[key]['time']:
            raise ValueError(f'Unexpected source or older PBF for {key}')
    for region in new['regions'].values():
        for entry in region['files'].values():
            path = CANDIDATE / 'assets' / entry['name']
            if path.stat().st_size != entry['bytes'] or digest(path) != entry['sha256']:
                raise ValueError(f'Bad candidate asset {path.name}')


if __name__ == '__main__':
    commands = {'plan': plan, 'prepare': prepare, 'verify': verify}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=commands)
    commands[parser.parse_args().command]()
