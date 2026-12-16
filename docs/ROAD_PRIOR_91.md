# Road travel times in 1.3.91

The initial estimate starts with the routing engine's step times. RoadTiming
places intersection delays at the point of crossing and estimates running
time separately. It uses the resulting clock for both candidate comparison
and the time at which glare and shade are evaluated.

## Evidence order

1. Offline routes and routes with live traffic use their existing clocks.
2. If the driver has enabled local history and a matched approach has enough
   independent days, retain its existing learned wait. No public increment is
   applied to that step.
3. A directionally matched historical time must cover at least 60% of a step.
   Only the excess over the covered share of the existing estimate, including
   stops, can be added. The increment is capped at 55% of that share. A
   matching historical estimate suppresses the demand estimate for the step.
4. Otherwise use eligible public road-demand evidence or a signal with
   explicit lane restrictions. With neither, keep the original model.

## Estimating congestion without a previous drive

The road-demand pack supplies road class, two-way lanes, annual average daily
traffic, design-hour share where available, and regional per-lane percentiles.
Usable volume is divided by the effective lane count. The demand score blends
an absolute load estimate (70%) and standing within the same functional class
(30%). A class needs at least 15 observations. If direct volume is missing,
the class median can contribute at one-third strength. Multiplying by the
matched share limits the effect of partial coverage. Local streets and
controlled-access roads are excluded from this specific increment.

The model uses the squared peak weight at estimated passage. The running
component is at most 20% of moving time and deducts the existing road
correction. A separate allowance for missing a signal cycle rises with demand,
and only the matched signal gets an additional lane constraint weight. It is
discounted for nearby heads and prior delay, and limited to the smaller of
24 seconds and 85% of the junction's original expected wait. Outside regional
coverage, the lane rule requires a mapped signal within 45 m, four or more
arms and a single valid lane among at least three lanes. Lane information
does not determine the vehicle's current lane.

The score, thresholds, peak weights and bounds are model assumptions.
Design-hour flow and road class cannot reveal current directional volume,
signal phases, or the actual number of missed cycles. The scenario margin
combines a running-time allowance, variability at distinct signals and half
of the additional prior, capped at 30% of the estimate. It has no calibrated
confidence level. Validate on separate arrival-confirmed trips before
reporting expected coverage.

## Diagnostics and replay

| Field | Interpretation |
| --- | --- |
| `priorSec` | Incremental running and extra-cycle seconds together |
| `cycleSec` | Cycle component already included in `priorSec` and `controlSec` |
| `typicalSec` | Additional seconds from directly matched historical times |
| `demandCoverage` | Route length fraction with usable road-demand evidence |
| `volumeCoverage` | Fraction with directly matched volume |
| `pooledCoverage` | Fraction using class-level pooling in place of direct volume |
| `typicalCoverage` | Fraction with matched historical times, including zero top-ups |
| `uncertaintySec` | Scenario half-width in seconds |

The recorded time components are diagnostic subsets. Do not add them again
to the final ETA. `RoadTiming.reprice` accepts pre-1.3.91 saved step clocks
and controls, returns the incremental time in `extra` and does not change
the input. Old records omit step names, complete lane metadata and some
original geometry. A name-free match uses a stricter geometric test and can
differ from one with street names. Missing original clocks cannot be scored.
Comparing a plan to a different actual itinerary measures a trip-level
forecast gap rather than travel time on the initially proposed roads.

Run `node --test tests/road-prior.test.js tests/urban82.test.js tests/guidance81.test.js`.

## Comparing against 1.3.90 locally

With the tag `app-v1.3.90` present, run
`node tools/compare-eta-releases.cjs drive1.zip drive2.zip` from the repository
root. Use `--series` to include elapsed time and signed errors at the sampled
points. Keep those data local. The tool checks the original estimator hash,
uses the same recorded GPS and base clock for each variant, and compares
the original delay model, revised delay model, and revised model plus
reconstructed road priors. No historical web query is made during replay.

Each valid update is fed to the trackers. The aggregate weights one point
per occupied ten-second interval, across confirmed arrivals only. A positive
error means a late predicted arrival. For manually stopped or redirected
legs, the closest valid fix within 100 metres can supply a descriptive proxy
only. The share of the initial plan within 25 metres of the recorded trace
is geometric, ignores direction and skips GPS gaps over four seconds.
It cannot establish why a route changed. The comparison holds the driven
path fixed and cannot estimate the outcome of choosing a different route.
