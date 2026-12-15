# Road controls · road-controls-v1

Starting with 1.3.86, [typed speed hump data](SPEED_HUMPS.md) supplements these controls. The two datasets overlap. Their point counts must not be added.

© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). This derived database is available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The individual contents are available under the [Database Contents License](https://opendatacommons.org/licenses/dbcl/1-0/).

[Download cells and manifest](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/road-controls-v1). The 188 compressed cells total 2,522,874 bytes. They contain 251,346 mapped approach features, including 118,663 traffic signal nodes, 14,471 all-way stop nodes, 12,161 other stop nodes, 7,794 yield nodes, 19,737 level crossings, 77,312 traffic calming points, 1,207 mini roundabouts and one end-of-priority sign. Multiple nodes can refer to one intersection. Counts describe the extract, not verified physical signs or a live signal feed.

## Input and format

- [Geofabrik](https://download.geofabrik.de/) Massachusetts, Georgia and South Korea extracts have PBF replication timestamps of 2026-12-13 21:20:59 UTC.
- [BBBike](https://download.bbbike.org/osm/bbbike/) Berlin, Chicago, Dallas, London, Los Angeles, San Francisco, Seattle and Tokyo city extracts have PBF replication timestamps of 2026-12-12 00:00:00 UTC. See `controls.json` for input SHA-256 values and individual counts.
- Use Python 3.11+ and pyosmium. Run `python tools/build-road-controls.py OUTPUT INPUT1.osm.pbf INPUT2.osm.pbf ...` in the repository root. Append a disjoint extract with `--extend`. The script writes the compressed data and a separate JS checksum index.
- For each longitude and latitude, the key is `floor(lon*2)_floor(lat*2)`. The bytes of `controls-KEY.bin` are zlib-compressed UTF-8 JSON. Each row holds integer longitude and latitude in millionths of a degree, a zero-based kind index into the manifest, and one or more inbound bearings clockwise from north. An offset of 360 indicates a major approach.
- The app checks each cell's size and SHA-256 and uses its existing terrain cache. It requests at most five cells and 760,000 bytes per candidate batch, without a precise location query to GitHub. The selected cells reveal an approximate region. With data saver on, a missing cell, or an unconfirmed direction, the app may omit cues. The existing local Overpass lookup is a secondary source.
- The database does not encode signal state, wait measurements or legal permission to proceed. Verify the posted signs. Country-specific tag support in the app does not imply that every sign type is present in these files.
