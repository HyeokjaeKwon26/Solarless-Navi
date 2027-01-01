/* Small pure helpers for guarding route results against stale input state. */
(function attachRouteState(root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.RouteState = factory();
})(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : globalThis), function createRouteState() {
    'use strict';

    function coordinatePart(point) {
        if (!point || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lng))) return 'invalid';
        return `${Number(point.lat).toFixed(6)},${Number(point.lng).toFixed(6)}`;
    }

    function normalizeTimeToken(timeToken) {
        // Real-time routes remain valid across a minute boundary.  The route
        // calculation uses the current time for solar estimates, but a clock
        // tick alone must not make an otherwise unchanged road route unusable.
        if (timeToken === 'realtime') return 'realtime';
        return Number.isFinite(Number(timeToken)) ? String(Number(timeToken)) : 'time-unknown';
    }

    function createRouteRequestKey(start, end, mode, tollFree, timeToken) {
        return [
            coordinatePart(start),
            coordinatePart(end),
            String(mode || ''),
            tollFree ? 'toll-free' : 'standard',
            normalizeTimeToken(timeToken)
        ].join('|');
    }

    function isRouteRequestKeyCurrent(key, start, end, mode, tollFree, timeToken) {
        return !!key && key === createRouteRequestKey(start, end, mode, tollFree, timeToken);
    }

    function inverseRotateScreenDelta(dx, dy, angleDeg) {
        const x = Number(dx);
        const y = Number(dy);
        const radians = (Number(angleDeg) || 0) * Math.PI / 180;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: 0, y: 0 };
        return {
            x: x * Math.cos(radians) - y * Math.sin(radians),
            y: x * Math.sin(radians) + y * Math.cos(radians)
        };
    }

    function manualMapRotationFromTouchAngles(startOffsetDeg, currentTouchAngleDeg, startTouchAngleDeg) {
        const offset = Number(startOffsetDeg);
        const current = Number(currentTouchAngleDeg);
        const start = Number(startTouchAngleDeg);
        if (![offset, current, start].every(Number.isFinite)) return Number.isFinite(offset) ? offset : 0;
        const touchDelta = ((current - start + 540) % 360) - 180;
        // Screen touch angles increase clockwise because clientY grows
        // downward. The map DOM is rendered with CSS rotate(-mapBearing), so
        // the manual bearing offset must use the opposite sign for the map to
        // visually follow the two-finger gesture instead of opposing it.
        return offset - touchDelta;
    }

    function screenPointToRotatedLayout(clientX, clientY, centerX, centerY, layoutWidth, layoutHeight, angleDeg) {
        const x = Number(clientX);
        const y = Number(clientY);
        const cx = Number(centerX);
        const cy = Number(centerY);
        const width = Number(layoutWidth);
        const height = Number(layoutHeight);
        if (![x, y, cx, cy, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
            return { x: 0, y: 0 };
        }
        const delta = inverseRotateScreenDelta(x - cx, y - cy, angleDeg);
        return { x: width / 2 + delta.x, y: height / 2 + delta.y };
    }

    function rotatedLayoutPointToScreen(layoutX, layoutY, centerX, centerY, layoutWidth, layoutHeight, angleDeg) {
        const x = Number(layoutX);
        const y = Number(layoutY);
        const cx = Number(centerX);
        const cy = Number(centerY);
        const width = Number(layoutWidth);
        const height = Number(layoutHeight);
        if (![x, y, cx, cy, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
            return { x: 0, y: 0 };
        }
        const radians = (Number(angleDeg) || 0) * Math.PI / 180;
        const dx = x - width / 2;
        const dy = y - height / 2;
        // The map DOM uses CSS rotate(-angle). This is the exact forward
        // transform paired with screenPointToRotatedLayout's +angle inverse.
        return {
            x: cx + dx * Math.cos(radians) + dy * Math.sin(radians),
            y: cy - dx * Math.sin(radians) + dy * Math.cos(radians)
        };
    }

    function rectsOverlap(a, b, gap = 0) {
        if (!a || !b) return false;
        const clearance = Math.max(0, Number(gap) || 0);
        return a.left < b.right - clearance && a.right > b.left + clearance &&
            a.top < b.bottom - clearance && a.bottom > b.top + clearance;
    }

    function findRectIntersections(rects, gap = 0) {
        const entries = Object.entries(rects || {}).filter(([, rect]) => rect);
        const overlaps = [];
        for (let i = 0; i < entries.length; i++) {
            for (let j = i + 1; j < entries.length; j++) {
                if (rectsOverlap(entries[i][1], entries[j][1], gap)) {
                    overlaps.push([entries[i][0], entries[j][0]]);
                }
            }
        }
        return overlaps;
    }

    function createDebouncedScheduler(task, delayMs = 300) {
        let timer = null;
        let generation = 0;
        const schedule = (...args) => {
            generation += 1;
            const currentGeneration = generation;
            if (timer !== null) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                if (currentGeneration === generation) task(...args);
            }, Math.max(0, Number(delayMs) || 0));
        };
        schedule.flush = (...args) => {
            generation += 1;
            if (timer !== null) clearTimeout(timer);
            timer = null;
            task(...args);
        };
        schedule.cancel = () => {
            generation += 1;
            if (timer !== null) clearTimeout(timer);
            timer = null;
        };
        return schedule;
    }

    function shouldRefreshRoadRules(now, state = {}, context = {}, config = {}) {
        const lastPosition = state.lastPosition;
        if (!lastPosition) return true;
        if ((context.routeKey ?? null) !== (state.lastRouteKey ?? null)) return true;
        const distanceMeters = typeof config.distanceMeters === 'function'
            ? config.distanceMeters(lastPosition.lat, lastPosition.lng, context.lat, context.lng)
            : Infinity;
        const minMoveMeters = Number(config.minMoveMeters || 65);
        const headingDelta = state.lastHeading == null || context.heading == null
            ? (state.lastHeading == null && context.heading == null ? 0 : Infinity)
            : Math.abs(((Number(context.heading) - Number(state.lastHeading) + 540) % 360) - 180);
        const segmentChanged = context.segmentIndex !== null && context.segmentIndex !== undefined &&
            context.segmentIndex !== state.lastSegment;
        const ttlExpired = Number(now) - Number(state.lastFetchAt || 0) >= Number(config.maxAgeMs || 30000);
        return ttlExpired || segmentChanged || distanceMeters >= minMoveMeters ||
            headingDelta >= Number(config.headingDelta || 25);
    }

    function requestGeolocationPosition(geolocation, options) {
        return new Promise((resolve, reject) => {
            if (!geolocation || typeof geolocation.getCurrentPosition !== 'function') {
                const error = new Error('Geolocation is unavailable.');
                error.code = 'UNAVAILABLE';
                reject(error);
                return;
            }
            geolocation.getCurrentPosition(resolve, reject, options);
        });
    }

    async function acquireInitialPosition(geolocation, config = {}) {
        const quickOptions = {
            enableHighAccuracy: false,
            timeout: Number(config.quickTimeoutMs || 8000),
            maximumAge: Number(config.quickMaximumAgeMs || 5000)
        };
        const preciseOptions = {
            enableHighAccuracy: true,
            timeout: Number(config.preciseTimeoutMs || 12000),
            maximumAge: Number(config.preciseMaximumAgeMs || 2000)
        };
        const quickAccuracyMeters = Number(config.quickAccuracyMeters || 30);
        const maxInitialAccuracyMeters = Number(config.maxInitialAccuracyMeters || 50);
        const maxRouteFixAgeMs = Number(config.maxRouteFixAgeMs || 2000);
        const now = Number(config.nowMs || Date.now());
        const accuracyOf = position => Number(position && position.coords && position.coords.accuracy);
        const timestampOf = position => Number(position && position.timestamp);
        const hasCoordinates = position => Number.isFinite(Number(position && position.coords && position.coords.latitude)) &&
            Number.isFinite(Number(position && position.coords && position.coords.longitude));
        const isFresh = position => {
            const timestamp = timestampOf(position);
            return Number.isFinite(timestamp) && timestamp > 0 && Math.max(0, now - timestamp) <= maxRouteFixAgeMs;
        };
        const isReliable = position => {
            const accuracy = accuracyOf(position);
            return Number.isFinite(accuracy) && accuracy > 0 && accuracy <= maxInitialAccuracyMeters;
        };
        const bestAvailable = (...positions) => positions.filter(hasCoordinates).sort((a, b) => {
            const freshnessDifference = Number(isFresh(b)) - Number(isFresh(a));
            if (freshnessDifference) return freshnessDifference;
            const aAccuracy = accuracyOf(a);
            const bAccuracy = accuracyOf(b);
            const aRank = Number.isFinite(aAccuracy) && aAccuracy > 0 ? aAccuracy : Infinity;
            const bRank = Number.isFinite(bAccuracy) && bAccuracy > 0 ? bAccuracy : Infinity;
            if (aRank !== bRank) return aRank - bRank;
            return (timestampOf(b) || 0) - (timestampOf(a) || 0);
        })[0] || null;
        const acquirePrecise = async fallback => {
            try {
                const precise = await requestGeolocationPosition(geolocation, preciseOptions);
                if (isReliable(precise) && isFresh(precise)) return precise;
                // A coarse but valid coordinate is enough to calculate an
                // approximate road origin. The live guidance filter still
                // rejects low-confidence movement/reroute updates until a more
                // reliable fix arrives, so startup is not needlessly blocked.
                const available = bestAvailable(precise, fallback);
                if (available) return available;
                const unavailable = new Error('Location did not contain usable coordinates.');
                unavailable.code = 'UNAVAILABLE';
                throw unavailable;
            } catch (error) {
                // Any valid quick fix remains usable as an approximate origin
                // when the bounded high-accuracy follow-up fails.
                if (hasCoordinates(fallback)) return fallback;
                throw error;
            }
        };
        let quick;
        try {
            quick = await requestGeolocationPosition(geolocation, quickOptions);
        } catch (error) {
            // Permission denial must be surfaced immediately. A timeout or an
            // unavailable cached/network fix gets one bounded GPS attempt.
            if (Number(error && error.code) === 1 || error && error.code === 'UNAVAILABLE') throw error;
            return acquirePrecise(null);
        }
        if (isReliable(quick) && isFresh(quick) && accuracyOf(quick) <= quickAccuracyMeters) return quick;
        return acquirePrecise(quick);
    }

    function isProvisionalRouteOrigin(position, nowMs = Date.now(), config = {}) {
        const lat = Number(position && position.lat);
        const lng = Number(position && position.lng);
        const accuracy = Number(position && position.accuracy);
        const timestamp = Number(position && position.timestamp);
        const now = Number(nowMs);
        const maxAccuracyMeters = Number(config.maxAccuracyMeters || 50);
        const maxAgeMs = Number(config.maxAgeMs || 2000);
        if (![lat, lng, now].every(Number.isFinite)) return true;
        if (!Number.isFinite(accuracy) || accuracy <= 0 || accuracy > maxAccuracyMeters) return true;
        if (!Number.isFinite(timestamp) || timestamp <= 0 || Math.max(0, now - timestamp) > maxAgeMs) return true;
        return false;
    }

    function vehicleMarkerAnimationDurationMs(speedKmh, gapMeters, sampleIntervalMs = 250) {
        const speed = Math.max(0, Number(speedKmh) || 0);
        const gap = Math.max(0, Number(gapMeters) || 0);
        // Follow the actual location cadence instead of finishing early at
        // higher speeds.  The old speed-only duration could complete in
        // 60-100 ms while native GPS arrived every 250 ms, producing a
        // visible move-stop-move rhythm.  A small overlap lets the next fix
        // rebase an animation that is still moving.
        const cadence = Math.max(120, Math.min(1000, Number(sampleIntervalMs) || 250));
        let duration = cadence * 1.15;
        const speedMetersPerSecond = speed / 3.6;
        const expectedGap = speedMetersPerSecond * cadence / 1000;
        // A genuine discontinuity should catch up promptly instead of
        // animating a bad/late fix for a full second.
        if (gap > Math.max(15, expectedGap * 2.5 + 8)) duration = Math.min(duration, 180);
        return Math.max(120, Math.min(1150, Math.round(duration)));
    }

    function navigationCameraFrameIntervalMs(vectorMapActive, batterySaverActive) {
        if (batterySaverActive) return 50; // Smooth 20 fps, not GPS-tick jumps.
        return vectorMapActive ? 33 : 16; // Vector 30 fps; raster up to 60 fps.
    }

    function headingMapOverscanPixels(width, height, marginPixels = 192) {
        const w = Math.max(0, Number(width) || 0);
        const h = Math.max(0, Number(height) || 0);
        const margin = Math.max(0, Number(marginPixels) || 0);
        if (w <= 0 || h <= 0) return 0;
        // A square whose side is the viewport diagonal covers every rotation.
        // Add a small tile buffer instead of rendering a fixed 150vmax square.
        return Math.ceil(Math.hypot(w, h) + margin);
    }

    function formatArrivalDateTime(nowMs, remainingSec, locale = 'en-US') {
        const nowValue = Number(nowMs);
        const now = new Date(Number.isFinite(nowValue) ? nowValue : Date.now());
        const seconds = Math.max(0, Number(remainingSec) || 0);
        const arrival = new Date(now.getTime() + seconds * 1000);
        const sameDay = now.getFullYear() === arrival.getFullYear() &&
            now.getMonth() === arrival.getMonth() && now.getDate() === arrival.getDate();
        const options = { hour: 'numeric', minute: '2-digit' };
        if (!sameDay) {
            options.month = 'short';
            options.day = 'numeric';
            if (now.getFullYear() !== arrival.getFullYear()) options.year = 'numeric';
        }
        return arrival.toLocaleString(locale || undefined, options);
    }

    function formatRemainingDuration(remainingSec, isKorean = false) {
        const totalMinutes = Math.max(1, Math.round(Math.max(0, Number(remainingSec) || 0) / 60));
        const days = Math.floor(totalMinutes / (24 * 60));
        const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
        const minutes = totalMinutes % 60;
        if (days > 0) return isKorean ? `${days}일 ${hours}시간` : `${days}d ${hours}h`;
        if (hours > 0) return isKorean ? `${hours}시간 ${minutes}분` : `${hours}h ${minutes}min`;
        return isKorean ? `${minutes}분` : `${minutes} min`;
    }

    function shouldRestartRouteForGpsFix(pendingKey, currentKey, hasDestination, liveNavigationActive) {
        return !!hasDestination && !liveNavigationActive && !!pendingKey && !!currentKey && pendingKey !== currentKey;
    }

    function evaluateNavigationFix(previous, candidate, distanceMeters, config = {}) {
        const lat = Number(candidate && candidate.lat);
        const lng = Number(candidate && candidate.lng);
        const timestamp = Number(candidate && candidate.timestamp);
        const accuracy = Number(candidate && candidate.accuracy);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || !Number.isFinite(timestamp)) {
            return { accepted: false, reason: 'INVALID_FIX' };
        }
        if (Number.isFinite(config.nowMs) && (config.nowMs - timestamp > 10000 || timestamp - config.nowMs > 2000)) {
            return { accepted: false, reason: 'STALE_FIX' };
        }

        // A coarse indoor/network fix is useful for showing an uncertainty
        // circle, but is not safe enough to move turn guidance or trigger a
        // road reroute. Waiting for a better fix is safer than manufacturing
        // a route from a position that may be in another block.
        const maxAccuracyMeters = Number(config.maxAccuracyMeters || 50);
        if (!Number.isFinite(accuracy) || accuracy <= 0 || accuracy > maxAccuracyMeters) {
            return { accepted: false, reason: 'LOW_ACCURACY', accuracy };
        }

        if (!previous) return { accepted: true, reason: 'FIRST_RELIABLE_FIX', distanceMeters: 0, impliedSpeedKmh: 0 };
        const previousTimestamp = Number(previous.timestamp);
        const dtSeconds = (timestamp - previousTimestamp) / 1000;
        if (!Number.isFinite(previousTimestamp) || dtSeconds <= 0) {
            return { accepted: false, reason: 'STALE_FIX' };
        }

        const distance = typeof distanceMeters === 'function'
            ? Number(distanceMeters(Number(previous.lat), Number(previous.lng), lat, lng))
            : Infinity;
        const impliedSpeedKmh = Number.isFinite(distance) ? distance / dtSeconds * 3.6 : Infinity;
        if (impliedSpeedKmh > Number(config.maxPlausibleSpeedKmh || 220)) {
            return { accepted: false, reason: 'IMPLAUSIBLE_JUMP', distanceMeters: distance, impliedSpeedKmh };
        }

        const reportedSpeedKmh = Number(candidate.reportedSpeedKmh);
        const previousAccuracy = Number(previous.accuracy);
        const uncertaintyMeters = Math.max(
            Number(config.stationaryJumpMeters || 60),
            ((Number.isFinite(previousAccuracy) ? previousAccuracy : accuracy) + accuracy) * 2
        );
        if (Number.isFinite(reportedSpeedKmh) && reportedSpeedKmh <= Number(config.stationarySpeedKmh || 3.5) &&
            dtSeconds <= Number(config.stationaryWindowSeconds || 8) && distance > uncertaintyMeters) {
            return { accepted: false, reason: 'STATIONARY_JUMP', distanceMeters: distance, impliedSpeedKmh };
        }

        return { accepted: true, reason: 'RELIABLE_FIX', distanceMeters: distance, impliedSpeedKmh };
    }

    function evaluateAutoFreeDriveSample(state = {}, candidate = {}, distanceMeters, config = {}) {
        const lat = Number(candidate.lat);
        const lng = Number(candidate.lng);
        const timestamp = Number(candidate.timestamp);
        const accuracy = Number(candidate.accuracy);
        const reportedSpeedKmh = Number(candidate.reportedSpeedKmh);
        const minimumSpeedKmh = Number(config.minimumSpeedKmh || 15);
        const maximumAccuracyMeters = Number(config.maximumAccuracyMeters || 50);
        const minimumSamples = Math.max(2, Number(config.minimumSamples || 3));
        const minimumElapsedMs = Number(config.minimumElapsedMs || 3000);
        const minimumDistanceMeters = Number(config.minimumDistanceMeters || 25);
        const maximumSampleGapMs = Number(config.maximumSampleGapMs || 15000);
        const reset = reason => ({ state: {}, shouldStart: false, reason });

        if (![lat, lng, timestamp].every(Number.isFinite)) return reset('INVALID_FIX');
        if (!Number.isFinite(accuracy) || accuracy <= 0 || accuracy > maximumAccuracyMeters) {
            return reset('LOW_ACCURACY');
        }

        const previous = state.last;
        let distance = 0;
        let elapsedMs = 0;
        let computedSpeedKmh = 0;
        if (previous) {
            elapsedMs = timestamp - Number(previous.timestamp);
            if (!Number.isFinite(elapsedMs) || elapsedMs <= 0 || elapsedMs > maximumSampleGapMs) {
                return reset('STALE_OR_GAPPED_FIX');
            }
            distance = typeof distanceMeters === 'function'
                ? Number(distanceMeters(Number(previous.lat), Number(previous.lng), lat, lng))
                : 0;
            computedSpeedKmh = Number.isFinite(distance) ? distance / (elapsedMs / 1000) * 3.6 : 0;
        }

        // Some Android providers report an initial numeric zero instead of
        // null while their speed estimate warms up.  A zero/near-zero value
        // must not permanently mask sustained movement visible in consecutive
        // accurate fixes; the sample-count, distance, accuracy and plausible-
        // speed gates below still prevent a single GPS jump from auto-starting.
        const providerSpeedIsMoving = Number.isFinite(reportedSpeedKmh) &&
            reportedSpeedKmh > Number(config.providerStationarySpeedKmh || 3.5);
        const speedKmh = providerSpeedIsMoving ? reportedSpeedKmh : computedSpeedKmh;
        if (!Number.isFinite(speedKmh) || speedKmh > Number(config.maximumSpeedKmh || 220)) {
            return reset('IMPLAUSIBLE_SPEED');
        }
        if (speedKmh < minimumSpeedKmh) {
            // Android providers commonly return coords.speed=null. Preserve a
            // reliable baseline fix so the next sample can derive speed from
            // distance/time instead of discarding every first sample forever.
            return {
                state: { last: { lat, lng, timestamp, accuracy, speedKmh } },
                shouldStart: false,
                reason: previous ? 'NOT_CONFIRMED_DRIVING' : 'BASELINE_FIX',
                speedKmh
            };
        }

        const continuingDrivingRun = !!state.first && Number(state.consecutiveSamples || 0) > 0;
        const first = continuingDrivingRun ? state.first : { lat, lng, timestamp };
        const totalDistanceMeters = continuingDrivingRun
            ? Number(state.totalDistanceMeters || 0) + Math.max(0, Number(distance) || 0)
            : 0;
        const consecutiveSamples = Number(state.consecutiveSamples || 0) + 1;
        const totalElapsedMs = timestamp - Number(first.timestamp);
        const nextState = {
            first,
            last: { lat, lng, timestamp, accuracy, speedKmh },
            totalDistanceMeters,
            consecutiveSamples
        };
        return {
            state: nextState,
            shouldStart: consecutiveSamples >= minimumSamples &&
                totalElapsedMs >= minimumElapsedMs && totalDistanceMeters >= minimumDistanceMeters,
            reason: 'DRIVING_SAMPLE',
            speedKmh,
            totalElapsedMs,
            totalDistanceMeters,
            consecutiveSamples
        };
    }

    function estimateGpsEtaUncertainty(accuracyMeters, remainingMeters, remainingSeconds, options = {}) {
        const accuracy = Number(accuracyMeters);
        const distance = Number(remainingMeters);
        const duration = Number(remainingSeconds);
        if (![accuracy, distance, duration].every(Number.isFinite) || accuracy <= 0 || distance <= 0 || duration <= 0) {
            return { seconds: null, confidenceLevel: null, scope: 'unavailable' };
        }
        const reportedConfidence = Number(options && options.confidenceLevel);
        const confidenceLevel = Number.isFinite(reportedConfidence) && reportedConfidence > 0 && reportedConfidence < 1
            ? reportedConfidence : null;
        const accuracySource = String(options && options.accuracySource || 'unspecified');
        // Propagate the provider-reported horizontal accuracy radius through
        // the current route-average speed. Web Geolocation defines a 95%
        // radius, while Android Location.getAccuracy() uses a 68th-percentile
        // radius; callers must provide that metadata rather than this helper
        // silently labelling every provider as W3C 95%.
        //
        // This is GPS-position uncertainty only. It deliberately excludes
        // traffic and OSRM speed-profile error and is not a full ETA CI.
        const routeAverageMetersPerSecond = distance / duration;
        return {
            // Do not cap the computed effect at the remaining duration. If the
            // radius exceeds remaining distance, that is useful evidence that
            // the fix cannot constrain arrival time to the nominal trip time.
            seconds: accuracy / routeAverageMetersPerSecond,
            confidenceLevel,
            scope: 'gps-position-only',
            accuracyMeters: accuracy,
            accuracySource,
            routeAverageMetersPerSecond
        };
    }

    // Confirm departure from a known junction by motion, not just distance from a GPS ray.
    function observeFork(previous, choice, fix) {
        const {lat,lng,accuracy,speedKmh,timestamp,distanceMeters}=fix;
        if(fix.uncertain || ![lat,lng,accuracy,speedKmh,timestamp,distanceMeters].every(Number.isFinite) ||
            accuracy<=0 || accuracy>18 || speedKmh<8)return null;
        let state=previous;
        if(state && (timestamp<=state.last || timestamp-state.last>3500 || timestamp-state.armed>25000))state=null;
        function relative(node) {
            const x=(lng-node.location[0])*111195*Math.cos(lat*Math.PI/180),y=(lat-node.location[1])*111195;
            return {r:Math.hypot(x,y),angle:Math.atan2(x,y)*180/Math.PI};
        }
        const diff=(a,b)=>(a-b+900)%360-180;
        if(choice && choice.reach>=25 && fix.matched){
            const p=relative(choice);
            if(p.r>=8 && p.r<=60 && Math.abs(diff(p.angle,(choice.incoming+180)%360))<=23)
                return {choice,last:timestamp,armed:timestamp,count:0};
        }
        if(!state)return null;
        const p=relative(state.choice);
        if(p.r>state.choice.reach)return null;
        const arm=state.choice.arms.reduce((best,a)=>Math.abs(diff(p.angle,a))<Math.abs(diff(p.angle,best))?a:best);
        const separation=diff(arm,state.choice.out);
        const side=Math.sign(separation), error=diff(p.angle,arm);
        const hasCourse=Number.isFinite(fix.heading) && fix.heading>=0 && fix.heading<360;
        const course=hasCourse ? diff(fix.heading,arm) : null;
        const straight=Math.abs(error)<=Math.min(18,Math.abs(separation)*.38) &&
            p.r*Math.abs(Math.sin(error*Math.PI/180))<=Math.max(5,accuracy);
        // A peeling ramp bends farther to the same side. Require a measured travel
        // bearing consistent with the bend, and a fix near the initial exit ray.
        const nearExit=hasCourse && p.r<=25 && side*error>=0 && side*error<=10 &&
            side*course>=side*error-2 && side*course<=20;
        const aligned=state.aligned===arm || (p.r>=5 && p.r<=50 && (straight||nearExit));
        const bending=aligned && hasCourse && Math.abs(separation)<=70 &&
            side*error>=0 && side*error<=30 && side*course>=side*error-4 && side*course<=45;
        const diverging=!hasCourse || (!fix.followsRouteCourse && Math.abs(course)<=45 &&
            side*diff(fix.heading,state.choice.out)>=Math.min(25,Math.abs(separation)*.55));
        const outside=distanceMeters>Math.max(9,accuracy*1.35) && p.r>=14 && diverging && (straight||bending);
        const continuing=outside && state.arm===arm && state.count>0 && p.r>state.range+.3;
        const since=continuing?state.since:timestamp;
        const fromOffset=continuing?state.fromOffset:distanceMeters;
        const fromRange=continuing?state.fromRange:p.r;
        const travel=p.r-fromRange;
        const growth=travel*Math.sin(Math.min(90,Math.abs(separation))*Math.PI/180)*.28;
        // A persistent lateral bias can intersect a fork ray for several seconds.
        // Require net movement away from the selected road across the evidence window.
        const confirmed=continuing && timestamp-since>=1000 && travel>=2 &&
            distanceMeters-fromOffset>=Math.max(.55,Math.min(4,growth));
        return {choice:state.choice,armed:state.armed,last:timestamp,arm,range:p.r,aligned:aligned?arm:null,
            since,fromOffset,fromRange,count:outside?(continuing?state.count+1:1):0,confirmed};
    }
    // In the gap between snap tolerance and ordinary deviation, require a
    // coherent moving track. Never snap the driver onto an inferred road.
    function sideTrack(prev,s) {
        const {lat,lng,accuracy:a,heading:h,distanceMeters:d,speedKmh:v,fixAt:t}=s;
        if(s.matchReason!=='unmatched'||s.uncertain||![lat,lng,a,h,d,v,t].every(Number.isFinite)||
            !(a>0&&a<=9&&d>=Math.max(20,3*a)&&d-a<=45&&h>=0&&h<360&&v>=5&&v<=75)||
            s.timestamp-t>3500||s.timestamp<t-300)return null;
        const first={lat,lng,h,t,start:t,y:lat,x:lng,n:1,travel:0};
        if(!prev||t<=prev.t||t-prev.t>3500||t-prev.start>15000)return first;
        const dx=(lng-prev.lng)*111195*Math.cos(lat*Math.PI/180),dy=(lat-prev.lat)*111195;
        const step=Math.hypot(dx,dy),gap=(t-prev.t)/1000;
        const delta=b=>Math.abs((h-b+540)%360-180);
        if(step>Math.max(v/3.6*gap*2+6,12)||delta(prev.h)>40||
            (step>2&&delta(Math.atan2(dx,dy)*180/Math.PI)>43))return first;
        const net=Math.hypot(lat-prev.y,(lng-prev.x)*Math.cos(lat*Math.PI/180))*111195;
        const travel=prev.travel+step,n=prev.n+1;
        return {...prev,lat,lng,t,h,n,travel,confirmed:n>=5&&t-prev.start>=5000&&
            net>=Math.max(22,4*a)&&net>=.88*travel};
    }
    function evaluateOffRoute(state = {}, sample = {}) {
        const now = Number(sample.timestamp);
        const distance = Number(sample.distanceMeters);
        const accuracy = Number(sample.accuracy);
        const reliable = sample.uncertain !== true && [now, distance, accuracy].every(Number.isFinite) && accuracy > 0 && accuracy <= 50;
        // A stationary phone may drift to a parallel road and report an
        // arbitrary heading. Keep normal moving evidence at its original cadence.
        const parked=Number.isFinite(sample.speedKmh)&&sample.speedKmh<3;
        // Reject an isolated heading reversal while the GPS position has barely
        // moved. Distinct fork/parallel-road evidence has its own fast path.
        const reverse=sample.oppositeDirection===true&&accuracy<=20&&!(sample.speedKmh<7);
        const outside = reliable && (!parked || distance-accuracy>120) && (distance - accuracy > 45 ||
            reverse);
        const continuous = outside && state.count > 0 && Number.isFinite(state.since) &&
            Number.isFinite(state.lastAt) && now > state.lastAt && now - state.lastAt <= 5000;
        const since = outside ? (continuous ? state.since : now) : null;
        const count = outside ? (continuous ? state.count + 1 : 1) : 0;
        const anchor=continuous&&state.anchor?state.anchor:
            Number.isFinite(sample.lat)&&Number.isFinite(sample.lng)?[sample.lat,sample.lng]:null;
        const stationaryReversal=reverse&&distance-accuracy<=45&&anchor&&
            Math.hypot(sample.lat-anchor[0],(sample.lng-anchor[1])*Math.cos(sample.lat*Math.PI/180))*111195<Math.min(9,Math.max(4,accuracy*.65));
        const side=sideTrack(state.side,sample);
        const confirmed = (reliable && (sample.forkConfirmed===true||side?.confirmed===true) && !parked) || (outside && !stationaryReversal && count >= 3 && now - since >= 2000);
        const lastAttempt = Number.isFinite(state.lastAttempt) ? state.lastAttempt : -Infinity;
        const moved=Number.isFinite(state.attemptLat)&&Number.isFinite(state.attemptLng)&&Number.isFinite(sample.lat)&&Number.isFinite(sample.lng)
            ? Math.hypot(sample.lat-state.attemptLat,(sample.lng-state.attemptLng)*Math.cos(sample.lat*Math.PI/180))*111195 : Infinity;
        const sameSpot=moved<30&&now-lastAttempt<60000;
        const wait=sameSpot?Math.min(32000,8000*2**Math.min(2,state.repeats||0)):8000;
        // A successful change of route can be followed immediately by a
        // different missed fork. Only new, moving, high-quality fixes qualify.
        const newFork=sample.forkConfirmed===true && accuracy<=12 && sample.speedKmh>=18 &&
            Number.isFinite(moved)&&moved>=60 && !sameSpot && !sample.oppositeDirection;
        const shouldReroute = confirmed && sample.online !== false && !sample.pending && now - lastAttempt >= (newFork?4000:wait);
        return { since, count, ...(side?{side}:{}), ...(anchor&&outside?{anchor}:{}), lastAt: now, lastAttempt: shouldReroute ? now : lastAttempt,
            attemptLat:shouldReroute?sample.lat:state.attemptLat,attemptLng:shouldReroute?sample.lng:state.attemptLng,
            repeats:shouldReroute?(sameSpot?(state.repeats||0)+1:0):state.repeats,
            confirmed, shouldReroute };
    }

    // A fast pass by the road endpoint is not a confirmed arrival. Allow the
    // first recovery immediately. Only debounce subsequent uncertain requests.
    function arrivalZone(){
        let until=0,recovered=false,waitingSince=null,holdUntil=0;
        function reset(){until=holdUntil=0;waitingSince=null;recovered=false;}
        function observe(now,distance,remaining,accuracy,speed,snapped){
            if(now>=until||distance>250)reset();
            if(snapped&&accuracy>0&&accuracy<=12&&distance<=25&&remaining<=55&&speed>=20){
                until=now+120000;
            }
            if(!recovered||now>=until||!(accuracy>0)||accuracy<=15&&speed>=7){
                waitingSince=null;holdUntil=0;return false;
            }
            waitingSince??=now;
            holdUntil=Math.min(until,waitingSince+12000);
            return now<holdUntil;
        }
        function ready(now){if(now<until){recovered=true;waitingSince=null;holdUntil=0;}}
        return {reset,observe,ready,holding:now=>now<holdUntil,near:now=>now<until};
    }
    const rerouteVoiceDelayMs=1000;
    function deferRerouteVoice(signal,notify){
        let pending=true;
        function cancel(){pending=false;clearTimeout(timer);signal.removeEventListener('abort',cancel);}
        const timer=setTimeout(()=>{
            if(!pending||signal.aborted)return;
            cancel();notify();
        },rerouteVoiceDelayMs);
        signal.addEventListener('abort',cancel,{once:true});
        if(signal.aborted)cancel();
        return cancel;
    }
    // Leaving a through road at an unannounced side street. Require three
    // independent fixes and a growing lateral separation, not just a bad heading.
    function observeDeparture(prev,f){
        const angle=(a,b)=>Math.abs((a-b+540)%360-180);
        const {at,lat,lng,speed,heading,roadHeading,offset,accuracy}=f;
        if(f.hold||f.aligned||![at,lat,lng,speed,heading,roadHeading,offset,accuracy].every(Number.isFinite)||
           accuracy<=0||accuracy>10||speed<12||offset<Math.max(8,accuracy*1.4)||offset>45||
           angle(heading,roadHeading)<38||angle(heading,roadHeading)>135)return null;
        const dt=prev?(at-prev.at)/1000:0;
        const travel=prev?111195*Math.hypot(lat-prev.lat,(lng-prev.lng)*Math.cos(lat*Math.PI/180)):0;
        const continuous=prev&&dt>=.45&&dt<=2.5&&travel>=dt*2&&travel<=dt*speed/2+accuracy&&
            offset-prev.offset>=dt*2&&offset-prev.offset<=travel+2&&angle(heading,prev.heading)<24&&
            angle(roadHeading,prev.roadHeading)<25;
        const count=continuous?prev.count+1:1,start=continuous?prev.start:at;
        const moved=continuous?prev.moved+travel:0,first=continuous?prev.first:offset;
        return {at,lat,lng,heading,roadHeading,offset,start,count,first,moved,
            confirmed:count>=3&&at-start>=1900&&moved>=10&&offset-first>=9&&offset>=Math.max(24,accuracy*3)};
    }
    function canConfirmArrival(distanceMeters, remainingMeters, accuracy, speedKmh, pending=[]) {
        if(pending.some(m=>m.distanceFromCar>0&&!['arrive','depart','new name','notification'].includes(m.type)&&
           !(m.type==='continue'&&(!m.modifier||m.modifier==='straight'))))return false;
        // Passing the destination on a nearby/parallel road must not finish a trip.
        return [distanceMeters, remainingMeters, accuracy, speedKmh].every(Number.isFinite) &&
            accuracy > 0 && accuracy <= 25 && distanceMeters >= 0 && remainingMeters >= 0 &&
            distanceMeters <= 35 && remainingMeters <= 65 && speedKmh >= 0 && speedKmh < 20 &&
            (speedKmh < 15 || (distanceMeters <= 10 && remainingMeters <= 15 && accuracy <= 12));
    }

    function maneuverLaneGuidance(step) {
        // Only the intersection AT this maneuver describes its approach lanes.
        // Later intersections in the step must not be attributed to this turn.
        const first = step && Array.isArray(step.intersections) && step.intersections[0];
        const location = step && step.maneuver && step.maneuver.location;
        if (!first || !Array.isArray(location) || !Array.isArray(first.location) ||
            ![location[0], location[1], first.location[0], first.location[1]].every(Number.isFinite) ||
            Math.abs(first.location[0] - location[0]) > 0.0001 ||
            Math.abs(first.location[1] - location[1]) > 0.0001 || !Array.isArray(first.lanes)) return null;
        const lanes = first.lanes;
        if (lanes.length < 2 || lanes.length > 12 || lanes.some(lane => typeof lane.valid !== 'boolean')) return null;
        const valid = lanes.flatMap((lane, index) => lane.valid ? [index + 1] : []);
        if (!valid.length || valid.length === lanes.length) return null;
        const result = { total: lanes.length, valid };
        const known = new Set(['straight','slight left','left','sharp left','slight right','right','sharp right','uturn']);
        if (lanes.some(lane => Array.isArray(lane.indications))) result.indications = lanes.map(lane =>
            (Array.isArray(lane.indications) ? lane.indications : []).filter(value => known.has(value)));
        return result;
    }

    return {
        evaluateOffRoute,
        arrivalZone, deferRerouteVoice, rerouteVoiceDelayMs,
        canConfirmArrival, observeDeparture,
        maneuverLaneGuidance, observeFork,
        createRouteRequestKey,
        isRouteRequestKeyCurrent,
        inverseRotateScreenDelta,
        manualMapRotationFromTouchAngles,
        screenPointToRotatedLayout,
        rotatedLayoutPointToScreen,
        normalizeTimeToken,
        rectsOverlap,
        findRectIntersections,
        createDebouncedScheduler,
        shouldRefreshRoadRules,
        acquireInitialPosition,
        isProvisionalRouteOrigin,
        vehicleMarkerAnimationDurationMs,
        navigationCameraFrameIntervalMs,
        headingMapOverscanPixels,
        shouldRestartRouteForGpsFix,
        evaluateNavigationFix,
        evaluateAutoFreeDriveSample,
        estimateGpsEtaUncertainty,
        formatArrivalDateTime,
        formatRemainingDuration
    };
});
