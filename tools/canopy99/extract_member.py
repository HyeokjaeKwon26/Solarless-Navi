"""Extract and CRC-check one deflated member obtained with a ZIP byte range."""

import argparse
import struct
import zipfile
import zlib
from pathlib import Path


def extract(source: Path, destination: Path, directory: Path):
    with zipfile.ZipFile(directory) as archive:
        entries = [info for info in archive.infolist() if Path(info.filename).name == destination.name]
    if len(entries) != 1:
        raise ValueError("Expected one matching entry in the central directory")
    info = entries[0]
    partial = destination.with_suffix(destination.suffix + ".part")
    with source.open("rb") as compressed, partial.open("wb") as output:
        header = struct.unpack("<4s5H3I2H", compressed.read(30))
        signature, _, flags, method, _, _, _, _, _, name, extra = header
        if signature != b"PK\x03\x04" or flags & 1 or method != zipfile.ZIP_DEFLATED:
            raise ValueError("Expected an unencrypted, deflated ZIP member")
        entry = compressed.read(name).decode("utf-8")
        if entry != info.filename:
            raise ValueError(f"Unexpected ZIP member name: {entry}")
        compressed.seek(extra, 1)
        decoder = zlib.decompressobj(-15)
        remaining, written, checksum = info.compress_size, 0, 0
        while remaining:
            block = compressed.read(min(1 << 20, remaining))
            if not block:
                raise ValueError("Truncated input")
            remaining -= len(block)
            decoded = decoder.decompress(block)
            written += output.write(decoded)
            checksum = zlib.crc32(decoded, checksum)
        if not decoder.eof or decoder.unused_data or written != info.file_size or checksum != info.CRC:
            raise ValueError("Invalid ZIP deflate stream or checksum")
    partial.replace(destination)
    print(f"{destination.name}: {written} bytes, CRC32 {checksum:08x}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("directory", type=Path, help="ZIP tail containing the central directory")
    arguments = parser.parse_args()
    extract(arguments.source, arguments.destination, arguments.directory)
