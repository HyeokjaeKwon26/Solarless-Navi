"""Read an audited prefix of a Rockyweb LAZ without assuming coverage outside it."""

import hashlib
import re
import tempfile
from urllib.request import Request, urlopen

import laspy
import lazrs
from laspy.point.record import PackedPointRecord, ScaleAwarePointRecord


def get_range(url, first, last, etag=None):
    headers = {"Range": f"bytes={first}-{last}", "User-Agent": "SolarLess-Navi public lidar build"}
    if etag is not None:
        headers["If-Range"] = etag
    request = Request(url, headers=headers)
    with urlopen(request, timeout=20) as response:
        match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", response.headers.get("Content-Range", ""))
        received_etag = response.headers.get("ETag")
        if response.status != 206 or not match or not received_etag:
            raise ValueError(f"Unverified byte range from {url}")
        if tuple(map(int, match.groups()[:2])) != (first, last) or (etag and etag != received_etag):
            raise ValueError(f"Unexpected byte range or ETag from {url}")
        data = response.read()
        if len(data) != last-first+1:
            raise OSError(f"Truncated range from {url}")
        return data, int(match.group(3)), received_etag


def complete_chunks(table, budget):
    used_bytes = 0
    complete = []
    for points, size in table:
        if size <= 0 or points <= 0:
            raise ValueError("Invalid LAZ chunk table")
        if used_bytes + size > budget:
            break
        used_bytes += size
        complete.append((points, size))
    return complete, used_bytes


def sample_prefix(url, size, cache, active_path=None):
    cache.mkdir(parents=True, exist_ok=True)
    prefix_path = cache / f"prefix-{size}.bin"
    tail_path = cache / "tail.bin"
    stamp_path = cache / "etag.txt"
    header_bytes, full_size, etag = get_range(url, 0, 4095)
    if prefix_path.exists() and tail_path.exists() and stamp_path.exists() and stamp_path.read_text() == etag:
        prefix, tail = prefix_path.read_bytes(), tail_path.read_bytes()
    else:
        tail, _, _ = get_range(url, full_size-65_536, full_size-1, etag)
        if active_path and active_path.exists() and active_path.stat().st_size >= size:
            # Validate the immutable ETag and both ends of the prefix reused from
            # the in-progress same-URL download before reading its complete chunks.
            end, _, _ = get_range(url, size-4096, size-1, etag)
            with active_path.open("rb") as file:
                prefix = file.read(size)
            if prefix[:4096] != header_bytes or prefix[-4096:] != end:
                raise ValueError("In-progress LAZ differs from the current source ranges")
        else:
            prefix, _, _ = get_range(url, 0, size-1, etag)
        prefix_path.write_bytes(prefix)
        tail_path.write_bytes(tail)
        stamp_path.write_text(etag)
    if len(prefix) != size or prefix[:4096] != header_bytes or len(tail) != 65_536:
        raise ValueError(f"Cached partial LAZ length or header mismatch: {cache}")
    if full_size <= len(prefix) + len(tail):
        raise ValueError("Use the complete LAZ reader for a file this small")
    with tempfile.TemporaryFile() as stream:
        stream.write(prefix)
        stream.seek(full_size-len(tail))
        stream.write(tail)
        stream.seek(0)
        header = laspy.LasHeader.read_from(stream, read_evlrs=True)
        vlr = header.vlrs[header.vlrs.index("LasZipVlr")]
        stream.seek(header.offset_to_point_data)
        table_offset = int.from_bytes(stream.read(8), "little", signed=True)
        if not full_size-len(tail) <= table_offset < full_size:
            raise ValueError("LAZ chunk table lies outside the verified suffix")
        stream.seek(header.offset_to_point_data)
        table = lazrs.read_chunk_table(stream, lazrs.LazVlr(vlr.record_data))
        start = stream.tell()
    if start+sum(length for _, length in table) != table_offset:
        raise ValueError("LAZ chunk table size differs from compressed point data")
    complete, used = complete_chunks(table, len(prefix)-start)
    if not complete:
        raise ValueError("No complete compressed point chunks in prefix")
    point_count = sum(points for points, _ in complete)
    result = []
    for offset in range(0, len(complete), 10):
        batch = complete[offset:offset+10]
        length = sum(chunk_bytes for _, chunk_bytes in batch)
        count = sum(points for points, _ in batch)
        decoded = bytearray(count * header.point_format.size)
        lazrs.decompress_points_with_chunk_table(prefix[start:start+length], vlr.record_data, decoded, batch)
        packed = PackedPointRecord.from_buffer(decoded, header.point_format)
        result.append(ScaleAwarePointRecord(packed.array, header.point_format, header.scales, header.offsets))
        start += length
    evidence = dict(url=url, size=full_size, etag=etag, points=point_count, totalPoints=header.point_count,
                    chunks=len(complete), compressedBytes=used,
                    ranges=[dict(first=0, last=len(prefix)-1, sha256=hashlib.sha256(prefix).hexdigest()),
                            dict(first=full_size-len(tail), last=full_size-1, sha256=hashlib.sha256(tail).hexdigest())])
    evidence["sha256"] = hashlib.sha256(prefix+tail).hexdigest()
    return header, result, evidence
