# Public road and traffic data for the 1.3.91 time estimate

The app carries a compact road index for part of Greater Boston. It supports
the [travel-time model](ROAD_PRIOR_91.md) when a user has no history. The
index describes demand and road capacity. It cannot tell whether a road is
congested right now.

## Sources and scope

Both datasets credit the MassDOT Office of Transportation Planning and
Central Transportation Planning Staff. The ArcGIS item descriptions specify
public domain use. MassDOT disclaims liability for omissions, errors, and
positional accuracy. These records do not establish legal speed limits or
permitted movements. The app leaves route geometry and restrictions to the
routing engine.

| Data year | ArcGIS metadata and usage terms | Service | Item metadata updated (UTC) | Rows read |
| --- | --- | --- | --- | ---: |
| 2025 | [MassDOT Road Inventory](https://www.arcgis.com/sharing/rest/content/items/8229299cfba240b89fdbbca333db0a00?f=pjson) | [Year-end roads, layer 11](https://gis.massdot.state.ma.us/arcgis/rest/services/Roads/RoadInventoryYearEndFiles/FeatureServer/11) | 2026-10-14 18:39 | 34,327 |
| 2024 | [MassDOT Traffic Inventory](https://www.arcgis.com/sharing/rest/content/items/7d1b621999a94265b9a7d6516e68ca63?f=pjson) | [Year-end traffic, layer 1](https://gis.massdot.state.ma.us/arcgis/rest/services/Roads/TrafficInventoryYearEnd/FeatureServer/1) | 2025-09-24 19:44 | 17,303 with a year |

Fetched and checked 2026-12-16 UTC. These item dates are distinct from the
inventory years and the dates of individual observations. This build uses
the state source directly. No Boston MPO derivative, OSM extract, user
coordinates or validation archive is bundled in the index.

The rectangular coverage extends from 71.20°W to 71.03°W and 42.25°N to
42.40°N. It includes Brookline and portions of Boston and nearby cities.
Outside this area the lookup returns no evidence. There is no remote request,
credential or location upload. The bundle contains 28,858 road records,
8,611 of which have associated daily demand, in 2,199 spatial tiles. Only
the most recent 64 decoded tiles remain in the lookup cache. The compressed
size is about 402 KiB with raw DEFLATE.

## Interpretation and exclusions

- The [MassDOT road data dictionary](https://www.mass.gov/doc/road-inventory-data-dictionary/download)
  describes total lane count on undivided roads. On divided roads the index
  adds the opposite lane count when present. AADT is annual average daily
  traffic. Design-hour share K is stored as a fraction following the
  [FHWA HPMS definition](https://www.fhwa.dot.gov/policyinformation/hpms/fieldmanual/page05.cfm).
  A design hour is not a typical hour. Some AADT entries are grown or
  estimated. They must not be presented as current counts.
- The build omits records without a count year, the generic local-road
  modeled count (code 25), years before 2015, and implausible volumes.
  Daily totals join on the same state route ID, street name, class, lane
  count and at least 65% overlap by linear measure. Where opposite sides
  have different route IDs, the app does not copy across them.
- Class percentiles count each distinct combination of route ID, daily
  volume and effective lanes once within that class. At least 20 combinations
  are required. Classes 1–5 meet that threshold. A missing count stays
  missing in the data returned to the travel-time model.
- Lookup samples the route at intervals of at most 22 m. A nearby segment
  must agree in direction, including one-way constraints, and in street
  name if provided. Matching distances are limited to 14 m with a name
  and 8 m without. Similar competing features and steps under 20 m are
  omitted. Attribute coverage must reach 55% of the step. Speed values
  outside 5–85 mph, including 999, are excluded. Ambiguity, generalized
  geometry and grade separation can still affect matching.

## Rebuild and check

Run `node tools/build-road-demand.cjs` to query both layers, check metadata
and response counts, and replace the two identical web assets. For local
reproduction, pass a directory holding the downloaded `ri91.json` and
`ti91.json` responses. Verify the source terms separately when using local
files. Run `node --test tests/road-demand.test.js` after rebuilding. Review
the public fixture, response counts and thresholds before publishing updates.

| File | SHA-256 |
| --- | --- |
| ri91.json | `8d770ae9eebc194b3c5c76121b00405f30514a0db5cb6a2da7dbb88576e6d913` |
| ti91.json | `a2a311921ee5d3e4abfebd8e912cb36064fde8ee90fe821a187fadfebaea8fc1` |
| road-demand-data.js (LF) | `05e1b1bd0d5fc9c5621603f91574f40ea40d3be30f0702c76240d45ea6b97b5f` |
