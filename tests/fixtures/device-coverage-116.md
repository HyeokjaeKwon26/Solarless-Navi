# Device routing benchmark data

The two extracts contain public road data only. They are test inputs and do not ship in the APK.

**© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).** The OSM data in these fixtures is available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

## Provenance

The two queries use the same historical OSM snapshot of 2026-12-16 23:40:05 UTC via [Overpass API](https://overpass-api.de/api/interpreter). Washington uses the public extract from the earlier device coverage audit. Boston was extracted for this test. The Overpass database base timestamps were 2026-12-24 00:13:00 UTC and 01:11:40 UTC respectively. The query date selects the older snapshot for comparison.

```overpass
[out:json][timeout:35][date:"2026-12-16T23:40:05Z"];
way[highway~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)(_link)?$"](S,W,N,E)->.roads;
(.roads;rel(bw.roads)[type~"^restriction"];);
(._;>;);
out body;
```

| City | Query bounds S,W,N,E | Base test rectangle S,W,N,E | Elements before / after |
| --- | --- | --- | --- |
| Washington, DC | 38.886,-77.0568,38.9097,-77.0071 | 38.89,-77.0516,38.9057,-77.0123 | 6,248 / 7,541 |
| Boston | 42.342,-71.090,42.360,-71.058 | 42.344,-71.087,42.358,-71.061 | 4,263 / 5,727 |

Expand each test rectangle by approximately 120 m on all sides. Divide 120 by 111,195 for latitude and by 86,500 (DC) or 82,200 (Boston) for longitude. Apply `clip` from [the benchmark](../../tools/device-coverage-116.cjs) to each returned element array. Select whole roads with at least one node inside the rectangle, omitting service roads as seeds. Keep restriction relations mentioning a selected road and retain their member roads and nodes. Preserve Overpass order by node, way and relation, then by ID.

* `dc-20261216-pad120.osm.json.gz` contains only the 1,293 additional elements identified by type and ID. The runner merges these with the unchanged `dc-20261216.osm.json.gz` and checks that cropping restores every original element.
* `boston-20261216-roads120.osm.json.gz` contains the expanded Boston rectangle. The runner crops the base rectangle and checks its element digest.

## Running the comparison

Run `node tools/device-coverage-116.cjs` with Node 24 and a local Git history containing `app-v1.3.115` (commit `a04911845fa879e25c2fa3d155ac61ceee621e74`). The runner loads the previous release's unmodified CommonJS modules from Git in a temporary directory. Each city uses the same fixed origin and destination points for all four combinations of planner and rectangle. No location logs or network access are needed.

Origins and destinations are midpoints of directed, non-service edges of the 1.3.115 base graph with both endpoints inside the base rectangle. The straight-line distance must be 400–1,300 m. The 200 DC pairs reproduce the published sample using seed 1138. The second DC sample uses seed 773991 and excludes the original directed pairs. Its 1,000 pairs still share the same city and road network. The separate 200 Boston pairs use seed 611602. All runs use the sampled start edge heading, fastest mode, automatic detour policy, a fixed UTC time and no alternative street search. The current planner uses expanded search and endpoint access. The old planner ignores those flags.

Use `--timings` to warm each combination with 20 calls and report median, p95 and counts above 215 ms for the planner call alone. This excludes graph construction, the verification pass and any map downloads. Host-dependent timings never determine pass or failure.

The gate checks minimum aggregate results and each pair previously served on each map. It allows two kinds of regression on the 1,000-pair DC test. For samples 7 and 575, the larger map includes a government-only street with contradictory access tags. The previous planner accepted it on the larger map. The current planner must reject those conflicting ways. For sample 938, comparing the small map with the larger one gives a different reference path through an ambiguous traffic circle. The previous route is over 60 seconds slower than that reference. This last case also fails on the older planner with the larger map.

The reported rate measures how often a planner returns a route for those sampled inputs. The additional rectangle models available road data, not a guarantee of live download success. The sample does not measure real trip coverage, GPS quality, ETA error or phone battery life. The independent Dijkstra pass uses each build's own graph and permitted turn states. A separate path check reads directions and restriction members from the underlying OSM records. These checks can detect inconsistencies within this extract but cannot certify road conditions outside the map.
