/**
 * ShadowRouter - solar exposure/glare possibility estimation over real OSRM routes.
 * Travel times use OSRM profile durations, not live traffic data.
 * Shade and exposure values are experimental; optional scene data adds bounded
 * building, tunnel, and terrain sun-ray checks, with a heuristic fallback.
 */

window.ShadowRouter = (function () {

    function createApiError(code, messageKey, details, cause) {
        const error = new Error(code);
        error.code = code;
        error.messageKey = messageKey;
        error.details = details || '';
        if (cause) error.cause = cause;
        return error;
    }

    function routeContainsToll(route) {
        return !!(route && route.legs && route.legs.some(leg => (leg.steps || []).some(step => {
            if (step.toll === true || (Array.isArray(step.classes) && step.classes.includes('toll'))) return true;
            return (step.intersections || []).some(intersection =>
                Array.isArray(intersection.classes) && intersection.classes.includes('toll')
            );
        })));
    }

    function areValidRouteCoordinates(start, end) {
        return [start, end].every(point => point &&
            Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng)) &&
            Number(point.lat) >= -90 && Number(point.lat) <= 90 &&
            Number(point.lng) >= -180 && Number(point.lng) <= 180);
    }

    async function fetchJsonWithTimeout(url, options = {}) {
        const timeoutMs = options.timeoutMs || 10000;
        const externalSignal = options.signal || null;
        const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        let timeoutId = null;
        let timedOut = false;
        let abortHandler = null;

        if (controller) {
            timeoutId = setTimeout(() => {
                timedOut = true;
                controller.abort(new DOMException('Routing timeout','TimeoutError'));
            }, timeoutMs);
            if (externalSignal) {
                abortHandler = () => controller.abort();
                if (externalSignal.aborted) controller.abort();
                else externalSignal.addEventListener('abort', abortHandler, { once: true });
            }
        }

        try {
            const request = window.RouteDetours?.routingFetch || fetch;
            const response = await request(url, controller ? { signal: controller.signal } : {}, options.urgent===true);
            if (!response.ok) {
                throw createApiError('HTTP_ERROR', 'routeNetworkError', String(response.status));
            }
            try {
                return await response.json();
            } catch (e) {
                throw createApiError('INVALID_JSON', 'routeNetworkError', 'routing', e);
            }
        } catch (e) {
            if (externalSignal && externalSignal.aborted) throw e;
            if (timedOut || (e && e.name === 'AbortError')) {
                throw createApiError('TIMEOUT', 'routeNetworkError', 'routing', e);
            }
            if (e && e.code) throw e;
            throw createApiError('NETWORK_ERROR', 'routeNetworkError', 'routing', e);
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
            if (externalSignal && abortHandler) externalSignal.removeEventListener('abort', abortHandler);
        }
    }

    function getTimeOfDayAdjustment(dateObj) {
        // Keep the global factor neutral. RoadTiming estimates local delays
        // with the time at each approach, not a blanket rush-hour multiplier.
        void dateObj;
        return 1.0;
    }

    function calculateBearing(lat1, lon1, lat2, lon2) {
        if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return 0;
        const toRad = Math.PI / 180;
        const toDeg = 180 / Math.PI;

        const phi1 = lat1 * toRad;
        const phi2 = lat2 * toRad;
        const deltaLambda = (lon2 - lon1) * toRad;

        const y = Math.sin(deltaLambda) * Math.cos(phi2);
        const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(deltaLambda);

        let theta = Math.atan2(y, x) * toDeg;
        return (theta + 360) % 360;
    }

    function calculateDistanceMeters(lat1, lon1, lat2, lon2) {
        if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return 0;
        const R = 6371000;
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                  Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                  Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    }

    function projectPointToSegment(carLat, carLng, a, b) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return Infinity;
        if (![carLat, carLng, a[1], a[0], b[1], b[0]].every(Number.isFinite)) return Infinity;

        // Use a local equirectangular projection for the short road segments
        // returned by OSRM. Both off-route distance and road snapping use this
        // same projection so their thresholds cannot disagree.
        const latScale = 111320;
        const lngScale = latScale * Math.max(0.01, Math.cos(Number(carLat) * Math.PI / 180));
        const ax = (Number(a[0]) - carLng) * lngScale;
        const ay = (Number(a[1]) - carLat) * latScale;
        const bx = (Number(b[0]) - carLng) * lngScale;
        const by = (Number(b[1]) - carLat) * latScale;
        const dx = bx - ax;
        const dy = by - ay;
        const lengthSq = dx * dx + dy * dy;
        const t = lengthSq > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSq)) : 0;
        const projectedLng = Number(a[0]) + (Number(b[0]) - Number(a[0])) * t;
        const projectedLat = Number(a[1]) + (Number(b[1]) - Number(a[1])) * t;
        return { t, lat: projectedLat, lng: projectedLng };
    }

    function pointToSegmentDistanceMeters(carLat, carLng, a, b) {
        const projected = projectPointToSegment(carLat, carLng, a, b);
        if (!projected || projected === Infinity) return Infinity;
        const projectedLat = projected.lat;
        const projectedLng = projected.lng;
        return calculateDistanceMeters(carLat, carLng, projectedLat, projectedLng);
    }

    function distanceToRoute(carLat, carLng, coordinates) {
        if (!coordinates || coordinates.length < 2) return 0;
        let minDistance = Infinity;

        for (let i = 0; i < coordinates.length - 1; i++) {
            minDistance = Math.min(minDistance, pointToSegmentDistanceMeters(carLat, carLng, coordinates[i], coordinates[i + 1]));
        }

        return Number.isFinite(minDistance) ? minDistance : 0;
    }

    function snapPositionAndHeadingToRoad(carLat, carLng, rawHeading, coordinates, options = {}) {
        if (!coordinates || coordinates.length < 2) {
            return { lat: carLat, lng: carLng, heading: rawHeading, isSnapped: false, segmentIndex: 0, t: 0, distMeters: 0 };
        }

        let minDistance = Infinity;
        let bestRawDistance = Infinity;
        let bestSnappedPoint = { lat: carLat, lng: carLng };
        let bestRoadBearing = rawHeading;
        let bestIndex = 0;
        let bestT = 0;
        const previousSegmentIndex = Number.isFinite(Number(options.previousSegmentIndex))
            ? Math.max(0, Number(options.previousSegmentIndex)) : null;
        const maxBacktrackSegments = Number.isFinite(Number(options.maxBacktrackSegments))
            ? Math.max(0, Number(options.maxBacktrackSegments)) : 1;
        const hasHeading = Number.isFinite(Number(rawHeading)) && Number(rawHeading) >= 0;

        for (let i = 0; i < coordinates.length - 1; i++) {
            const aLat = coordinates[i][1];
            const aLng = coordinates[i][0];
            const bLat = coordinates[i + 1][1];
            const bLng = coordinates[i + 1][0];

            const projection = projectPointToSegment(carLat, carLng, coordinates[i], coordinates[i + 1]);
            if (!projection || projection === Infinity) continue;
            const t = projection.t;
            const projLat = projection.lat;
            const projLng = projection.lng;
            const distMeters = calculateDistanceMeters(carLat, carLng, projLat, projLng);
            const candidateProgress = i + t;
            if (previousSegmentIndex !== null && candidateProgress < previousSegmentIndex - maxBacktrackSegments) continue;
            let candidateScore = distMeters;
            if (previousSegmentIndex !== null && candidateProgress < previousSegmentIndex) {
                candidateScore += 25 + (previousSegmentIndex - candidateProgress) * 10;
            }
            if (previousSegmentIndex !== null && hasHeading) {
                const roadBearing = calculateBearing(aLat, aLng, bLat, bLng);
                let headingDiff = Math.abs(Number(rawHeading) - roadBearing);
                if (headingDiff > 180) headingDiff = 360 - headingDiff;
                // Prefer the segment in front of the vehicle. A reverse
                // segment remains possible only when no forward segment is
                // close enough (a genuine U-turn case).
                if (headingDiff > 110) candidateScore += 35;
            }

            if (candidateScore < minDistance) {
                minDistance = candidateScore;
                bestSnappedPoint = { lat: projLat, lng: projLng };
                bestRawDistance = distMeters;
                bestRoadBearing = calculateBearing(aLat, aLng, bLat, bLng);
                bestIndex = i;
                bestT = t;
            }
        }

        if (bestRawDistance <= 40) {
            let angleDiff = Math.abs(rawHeading - bestRoadBearing);
            if (angleDiff > 180) angleDiff = 360 - angleDiff;
            const finalHeading = (angleDiff < 75 || rawHeading === 0) ? bestRoadBearing : rawHeading;

            return {
                lat: bestSnappedPoint.lat,
                lng: bestSnappedPoint.lng,
                heading: finalHeading,
                isSnapped: true,
                distMeters: bestRawDistance,
                segmentIndex: bestIndex,
                t: bestT
            };
        }

        return { lat: carLat, lng: carLng, heading: rawHeading, isSnapped: false, distMeters: bestRawDistance, segmentIndex: bestIndex, t: bestT };
    }

    function buildRemainingDistanceLookup(coordinates) {
        if (!Array.isArray(coordinates) || coordinates.length === 0) return [];
        const lookup = new Array(coordinates.length).fill(0);
        for (let i = coordinates.length - 2; i >= 0; i--) {
            lookup[i] = lookup[i + 1] + calculateDistanceMeters(
                coordinates[i][1], coordinates[i][0],
                coordinates[i + 1][1], coordinates[i + 1][0]
            );
        }
        return lookup;
    }

    function calculateRemainingRouteDistance(carLat, carLng, coordinates, segmentIndex, existingLookup = null) {
        if (!coordinates || coordinates.length < 2) return 0;
        const startIndex = Math.max(0, Math.min(coordinates.length - 2, segmentIndex || 0));

        // Distance from current position to next route waypoint
        let total = calculateDistanceMeters(carLat, carLng, coordinates[startIndex + 1][1], coordinates[startIndex + 1][0]);

        if (Array.isArray(existingLookup) && existingLookup.length === coordinates.length &&
            Number.isFinite(Number(existingLookup[startIndex + 1]))) {
            return total + Number(existingLookup[startIndex + 1]);
        }

        // Remaining route segments to destination
        for (let i = startIndex + 1; i < coordinates.length - 1; i++) {
            total += calculateDistanceMeters(
                coordinates[i][1], coordinates[i][0],
                coordinates[i + 1][1], coordinates[i + 1][0]
            );
        }
        return total;
    }

    function calculateRemainingRouteDuration(coordinates, steps, totalDurationSec, segmentIndex, segmentT = 0, existingLookup = null) {
        const duration = Number(totalDurationSec);
        const validCoordinates = Array.isArray(coordinates) && coordinates.length >= 2 && coordinates.every(point =>
            Array.isArray(point) && point.length >= 2 && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1]))
        );
        if (!validCoordinates || !Number.isFinite(duration) || duration <= 0) return 0;
        const rawIndex = Number(segmentIndex);
        const index = Number.isFinite(rawIndex)
            ? Math.max(0, Math.min(coordinates.length - 2, Math.floor(rawIndex)))
            : 0;
        const rawFraction = Number(segmentT);
        const fraction = Number.isFinite(rawFraction) ? Math.max(0, Math.min(1, rawFraction)) : 0;
        // Navigation updates can arrive several times per second. Reuse the
        // route's immutable lookup when supplied instead of rebuilding the
        // O(coordinates x steps) mapping on every accepted GPS fix.
        const lookup = existingLookup && existingLookup.length === coordinates.length
            ? existingLookup
            : buildStepTimeLookup(coordinates, steps, duration);
        const startElapsed = Number(lookup[index]);
        const endElapsed = Number(lookup[index + 1]);
        if (!Number.isFinite(startElapsed) || !Number.isFinite(endElapsed)) return 0;
        const elapsed = startElapsed + (endElapsed - startElapsed) * fraction;
        return Math.max(0, Math.min(duration, duration - elapsed));
    }

    function snapHeadingToRoad(carLat, carLng, rawHeading, coordinates) {
        return snapPositionAndHeadingToRoad(carLat, carLng, rawHeading, coordinates).heading;
    }

    /**
     * Compatibility 0..1 clear-sky direct-horizontal factor.
     *
     * This is deliberately not called a UV dose: real UV requires spectral
     * irradiance and erythemal weighting. Route analysis below uses the NREL
     * Bird model in SolarPhysics and integrates W/m² over time. This helper is
     * retained for older UI/cache fields and for a no-SolarPhysics fallback.
     */
    function calculateSolarUvIntensity(altitudeDeg) {
        if (!Number.isFinite(altitudeDeg)) return 0;
        return altitudeDeg > 0 ? Math.max(0, Math.min(1, Math.sin(altitudeDeg * Math.PI / 180))) : 0;
    }

    function calculateSegmentGlare(segmentHeading, sunPosition, irradiance = null, occlusionRatio = 0) {
        // Guard: invalid inputs
        if (!sunPosition || !isFinite(sunPosition.altitude) || !isFinite(sunPosition.azimuth)) return 0;
        if (!isFinite(segmentHeading)) return 0;
        if (window.SolarPhysics && typeof window.SolarPhysics.disabilityGlare === 'function') {
            const clearSky = irradiance || {
                // Geometry-only fallback for callers such as the live HUD.
                // Route analysis always supplies Bird DNI.
                dni: 1000 * calculateSolarUvIntensity(Number(sunPosition.altitude))
            };
            return window.SolarPhysics.drivingGlare(segmentHeading, sunPosition, clearSky, occlusionRatio).glareRisk;
        }
        if (sunPosition.altitude <= 0) return 0;
        const angleDiff = Math.abs(((segmentHeading - sunPosition.azimuth) % 360 + 540) % 360 - 180);
        return angleDiff < 90 ? Math.max(0, Math.cos(angleDiff * Math.PI / 180) * Math.cos(sunPosition.altitude * Math.PI / 180)) : 0;
    }

    function calculateDirectSolarExposure(sunIntensity, occlusionRatio = null) {
        const intensity = Number(sunIntensity);
        if (!Number.isFinite(intensity) || intensity <= 0) return 0;
        const occlusion = Number.isFinite(Number(occlusionRatio))
            ? Math.max(0, Math.min(1, Number(occlusionRatio)))
            : 0;
        return Math.max(0, Math.min(1, intensity)) * (1 - occlusion);
    }

    function estimateSegmentShade(p1, p2, sunPosition) {
        // Guard: invalid sun position
        if (!sunPosition || !isFinite(sunPosition.altitude) || !isFinite(sunPosition.azimuth)) return 0.5;
        if (sunPosition.altitude <= -6.0) return 1.0;
        const sunElevationDeg = sunPosition.altitude;
        const sunAzimuthDeg = sunPosition.azimuth;

        const heading = calculateBearing(p1[0], p1[1], p2[0], p2[1]);
        // 360° periodic minimum angular difference
        let diff = Math.abs(((heading - sunAzimuthDeg) % 360 + 540) % 360 - 180);

        // Perpendicular factor: Road perpendicular to sun azimuth receives lateral building/tree shadow across lanes
        const perpFactor = Math.sin(diff * Math.PI / 180);

        if (sunElevationDeg <= -0.833) {
            // Twilight: Ambient diffuse light, structural shade baseline
            return 0.85;
        } else if (sunElevationDeg < 25) {
            // Low sun: Long shadows cast by buildings and roadside trees
            return 0.35 + Math.abs(perpFactor) * 0.50;
        } else if (sunElevationDeg < 55) {
            // Mid sun: Moderate building/tree canyon shadows
            return 0.22 + Math.abs(perpFactor) * 0.42;
        } else {
            // High solar noon (>55 deg): East-West streets with southern high-rises/structures have substantial shade
            return 0.18 + Math.abs(perpFactor) * 0.38;
        }
    }

    /**
     * Build a cumulative time lookup from OSRM step durations.
     * Returns an array mapping coordinate index → elapsed seconds from route start.
     * Falls back to uniform speed assumption if steps data is unavailable.
     */
    function buildStepTimeLookup(coordinates, steps, totalDurationSec, localizeWaits=true) {
        if (!Array.isArray(coordinates) || coordinates.length === 0) return new Float64Array(0);
        const n = coordinates.length;
        const normalizedDuration = Number.isFinite(Number(totalDurationSec))
            ? Math.max(0, Number(totalDurationSec)) : 0;
        const timeLookup = new Float64Array(n); // timeLookup[i] = elapsed seconds at coordinate i
        // Build cumulative route distance once. Step geometry is often a
        // simplified/different point list, so coordinate indexes must not be
        // used as a substitute for spatial matching.
        const routeDistances = [0];
        let routeTotalDistance = 0;
        for (let i = 0; i < n - 1; i++) {
            routeTotalDistance += calculateDistanceMeters(
                coordinates[i][1], coordinates[i][0],
                coordinates[i + 1][1], coordinates[i + 1][0]
            );
            routeDistances.push(routeTotalDistance);
        }

        const uniformFallback = () => {
            for (let i = 0; i < n; i++) {
                timeLookup[i] = routeTotalDistance > 0
                    ? (routeDistances[i] / routeTotalDistance) * normalizedDuration
                    : 0;
            }
            return timeLookup;
        };

        if (!steps || steps.length === 0 || normalizedDuration <= 0 || routeTotalDistance <= 0) {
            return uniformFallback();
        }

        const intervals = [];
        let stepDistanceTotal = 0;
        let stepDurationTotal = 0;
        for (const step of steps) {
            const stepCoords = step.geometry && Array.isArray(step.geometry.coordinates)
                ? step.geometry.coordinates
                : [];
            let stepDistance = Number(step.distance) || 0;
            if (stepDistance <= 0 && stepCoords.length > 1) {
                for (let i = 0; i < stepCoords.length - 1; i++) {
                    stepDistance += calculateDistanceMeters(
                        stepCoords[i][1], stepCoords[i][0],
                        stepCoords[i + 1][1], stepCoords[i + 1][0]
                    );
                }
            }
            const stepDuration = Math.max(0, Number(step.duration) || 0);
            if (stepDistance > 0 && stepDuration >= 0) {
                const waits=localizeWaits&&step.waits?.filter(w=>w.at>=0&&w.at<=stepDistance&&Number.isFinite(w.seconds)&&w.seconds>0)||[];
                const delay=waits.reduce((sum,w)=>sum+w.seconds,0);
                intervals.push({distance:stepDistance,duration:stepDuration,waits,delay:delay<=stepDuration?delay:0});
                stepDistanceTotal += stepDistance;
                stepDurationTotal += stepDuration;
            }
        }

        if (!intervals.length || stepDistanceTotal <= 0 || stepDurationTotal <= 0) {
            return uniformFallback();
        }

        // Scale the OSRM base step durations to the time-of-day-adjusted
        // route duration, then interpolate by cumulative physical distance.
        const durationScale = normalizedDuration / stepDurationTotal;
        const distanceScale = stepDistanceTotal / routeTotalDistance;
        let intervalStartDistance = 0;
        let intervalStartTime = 0;
        let stepIndex = 0;
        let intervalEndDistance = intervals[0].distance;
        for (let i = 0; i < n; i++) {
            const targetDistance = routeDistances[i] * distanceScale;
            while (targetDistance > intervalEndDistance && stepIndex + 1 < intervals.length) {
                intervalStartTime += intervals[stepIndex].duration * durationScale;
                intervalStartDistance = intervalEndDistance;
                intervalEndDistance += intervals[++stepIndex].distance;
            }
            const interval = intervals[stepIndex];
            const fraction = intervalEndDistance > intervalStartDistance
                ? (targetDistance - intervalStartDistance) / (intervalEndDistance - intervalStartDistance)
                : 0;
            // Keep intersection dwell at the crossing. Apply only the rolling
            // time to the stretch leading up to it, including on partial legs.
            const meters=targetDistance-intervalStartDistance;
            const stopped=interval.delay&&i>0?interval.waits.reduce((t,w)=>t+(w.at<=meters+.001?w.seconds:0),0):0;
            const elapsed=fraction*(interval.duration-interval.delay)+stopped;
            timeLookup[i] = Math.max(0, Math.min(normalizedDuration,
                intervalStartTime + elapsed * durationScale));
        }
        // Rounding and sparse step geometry must never leave the route ending
        // before the adjusted duration.
        timeLookup[n - 1] = normalizedDuration;
        return timeLookup;
    }

    function sceneAnalysisMode(scene) {
        // SceneShadow marks incomplete Overpass/DEM coverage explicitly. A
        // missing flag remains compatible with small hand-built test scenes,
        // but scene metadata alone must never claim precision when the
        // occlusion implementation is unavailable.
        if (!scene || scene.terrainOnly || !window.SceneShadow || typeof window.SceneShadow.getSegmentOcclusion !== 'function') return 'heuristic';
        if (scene.precisionReady !== false) return 'scene';
        const coverage = scene.coverage || {};
        return scene.partial === true && Number(coverage.coveredSegments || 0) > 0
            ? 'hybrid-scene' : 'heuristic';
    }

    function isPrecisionScene(scene) {
        return sceneAnalysisMode(scene) !== 'heuristic';
    }

    function segmentAtmosphereOptions(p1, p2, scene) {
        const options = { ...(scene && scene.atmosphere || {}) };
        if (!scene || !scene.origin || !window.SceneShadow ||
            typeof window.SceneShadow.projectPoint !== 'function' ||
            typeof window.SceneShadow.findNearestTerrainSample !== 'function') return options;
        const midpoint = window.SceneShadow.projectPoint(
            (Number(p1[0]) + Number(p2[0])) / 2,
            (Number(p1[1]) + Number(p2[1])) / 2,
            scene.origin
        );
        const nearest = window.SceneShadow.findNearestTerrainSample(
            midpoint, scene.terrainSamples, 500, scene.terrainGrid
        );
        const elevation = nearest && nearest.sample && Number(nearest.sample.elevation);
        if (Number.isFinite(elevation)) {
            options.elevationMeters = elevation;
            if (!options.source) options.source = 'bird-standard-atmosphere+scene-dem-elevation';
        }
        return options;
    }

    function forecastIrradianceAt(weatherProfile, p1, passTime, sunPosition, clearSkyIrradiance) {
        if (!weatherProfile || !window.WeatherRadiation ||
            typeof window.WeatherRadiation.interpolateAt !== 'function') return null;
        const weather = window.WeatherRadiation.interpolateAt(weatherProfile, p1[0], p1[1], passTime);
        if (!weather) return null;
        const altitudeRad = Math.max(0, Number(sunPosition && sunPosition.altitude) || 0) * Math.PI / 180;
        const dni = Math.max(0, Number(weather.dni) || 0);
        const directHorizontal = Number.isFinite(Number(weather.directRadiation))
            ? Math.max(0, Number(weather.directRadiation))
            : dni * Math.sin(altitudeRad);
        const dhi = Math.max(0, Number(weather.diffuseRadiation) || 0);
        const ghi = Number.isFinite(Number(weather.shortwaveRadiation))
            ? Math.max(0, Number(weather.shortwaveRadiation))
            : directHorizontal + dhi;
        return {
            dni,
            directHorizontal,
            dhi,
            ghi,
            model: 'OPEN_METEO_FORECAST',
            atmosphereSource: clearSkyIrradiance && clearSkyIrradiance.atmosphereSource || 'forecast-grid',
            weather
        };
    }

    function analyzeRouteSegments(coordinates, dateObj, durationSec = 0, steps = null, scene = null, weatherProfile = null, shift = 0) {
        if(scene&&window.SceneShadow?.withRouteTunnels)scene=window.SceneShadow.withRouteTunnels(scene,steps);
        const segments = [];
        let totalGlareWeighted = 0;
        let totalGlareWeight = 0;
        let totalShadeWeighted = 0;
        let totalSolarExposureWeighted = 0;
        let totalDirectSolarEnergyWhM2 = 0;
        let clearSkyDirectEnergyWhM2 = 0;
        let diffuseSkyEnergyWhM2 = 0;
        let totalTimeSeconds = 0;
        let sunlitTimeSeconds = 0;
        let sunlitDistanceMeters = 0;
        let confirmedShadeDistance = 0;
        let confirmedShadeTimeSeconds = 0;
        let confirmedSceneDistance = 0;
        let confirmedSceneTimeSeconds = 0;
        let uncertainSceneDistance = 0;
        let uncertainSceneTimeSeconds = 0;
        let estimatedShadeWeighted = 0;
        let estimatedDistance = 0;
        let totalPathMeters = 0;
        let forecastSegmentCount = 0;

        const segmentDistances = [];
        const analysisMode = sceneAnalysisMode(scene);
        const useScene = analysisMode !== 'heuristic';
        for (let i = 0; i < coordinates.length - 1; i++) {
            const d = calculateDistanceMeters(coordinates[i][1], coordinates[i][0], coordinates[i + 1][1], coordinates[i + 1][0]);
            segmentDistances.push(d);
            totalPathMeters += d;
        }

        // 4D time estimate: scale OSRM step durations to the OSRM route
        // duration. This is profile routing time, not live traffic telemetry.
        const timeLookup = scene?.lightLookup || buildStepTimeLookup(coordinates, steps, durationSec);
        // Keep aggregate glare weights in one unit. If OSRM provides any route
        // time, zero-duration geometry fragments contribute zero elapsed time;
        // mixing their metre length with seconds can push the mean outside the
        // physical 0..1 risk range. Distance is used only when the entire route
        // has no usable timing information.
        const hasRouteTiming = Number(timeLookup[timeLookup.length - 1]) > Number(timeLookup[0]);
        const startTimestamp = dateObj.getTime();

        for (let i = 0; i < coordinates.length - 1; i++) {
            const p1 = [coordinates[i][1], coordinates[i][0]];
            const p2 = [coordinates[i + 1][1], coordinates[i + 1][0]];
            const segDist = segmentDistances[i];

            // Skip zero-length degenerate segments
            if (segDist < 0.5) continue;

            // 4D Spatio-Temporal: Use midpoint time of this segment
            const segMidTimeSec = (timeLookup[i] + timeLookup[i + 1]) / 2;
            const elapsedSec = Math.min(segMidTimeSec, durationSec || 0);
            const segmentPassTime = new Date(startTimestamp + (elapsedSec + shift*Math.min(600,elapsedSec*.15)) * 1000);

            // Dynamic solar azimuth & altitude for this specific geographic point at that exact future arrival time
            const atmosphereOptions = segmentAtmosphereOptions(p1, p2, scene);
            const segSunPos = SunCalc.getPosition(segmentPassTime, p1[0], p1[1], atmosphereOptions);
            const clearSkyIrradiance = window.SolarPhysics && typeof window.SolarPhysics.birdClearSky === 'function'
                ? window.SolarPhysics.birdClearSky(segSunPos, segmentPassTime, atmosphereOptions)
                : { dni: 1000 * calculateSolarUvIntensity(segSunPos.altitude), dhi: 0, ghi: 1000 * calculateSolarUvIntensity(segSunPos.altitude), directHorizontal: 1000 * calculateSolarUvIntensity(segSunPos.altitude), model: 'GEOMETRIC_FALLBACK', atmosphereSource: 'none' };
            const forecastIrradiance = forecastIrradianceAt(
                weatherProfile, p1, segmentPassTime, segSunPos, clearSkyIrradiance
            );
            const irradiance = forecastIrradiance || clearSkyIrradiance;
            if (forecastIrradiance) forecastSegmentCount++;
            const sunIntensity = window.SolarPhysics && typeof window.SolarPhysics.normalizedDirectExposure === 'function'
                ? window.SolarPhysics.normalizedDirectExposure(irradiance, 0)
                : calculateSolarUvIntensity(segSunPos.altitude);

            const heading = calculateBearing(p1[0], p1[1], p2[0], p2[1]);
            const sceneResult = (useScene || (scene?.terrainOnly && scene.lightHits)) && window.SceneShadow
                ? scene?.lightHits?.[i] || window.SceneShadow.getSegmentOcclusion(p1, p2, segSunPos, scene, i)
                : null;
            const estimatedShadePotential = estimateSegmentShade(p1, p2, segSunPos);
            const shadeState = sceneResult && sceneResult.shadeState
                ? sceneResult.shadeState
                : (sunIntensity <= 0 ? 'night' : 'estimated-shade');
            const confirmedOcclusion = sceneResult && Number.isFinite(sceneResult.occlusionRatio)
                ? Math.max(0, Math.min(1, Number(sceneResult.occlusionRatio)))
                : null;
            const {glareRisk, peripheralGlare} = (sceneResult?.pitch && window.RoadLight?.glare(heading,segSunPos,irradiance,confirmedOcclusion,sceneResult.pitch,sceneResult.terrainTrial)) || window.SolarPhysics?.drivingGlare?.(heading, segSunPos, irradiance, confirmedOcclusion)
                || {glareRisk:calculateSegmentGlare(heading, segSunPos, irradiance, confirmedOcclusion)};
            // Solar exposure is independent of windshield glare. Confirmed
            // building/terrain/tunnel occlusion removes direct exposure;
            // uncovered/unknown segments conservatively remain exposed.
            const directSolarExposure = window.SolarPhysics && typeof window.SolarPhysics.normalizedDirectExposure === 'function'
                ? window.SolarPhysics.normalizedDirectExposure(irradiance, confirmedOcclusion)
                : calculateDirectSolarExposure(sunIntensity, confirmedOcclusion);
            // An uncertainty envelope that crosses the solar ray is not
            // evidence of shade. Keep direct exposure and the aggregate shade
            // score conservative; only genuinely uncovered hybrid segments
            // retain the heuristic estimate.
            const shadeScore = shadeState === 'uncertain'
                ? 0
                : (confirmedOcclusion === null ? estimatedShadePotential : confirmedOcclusion);
            const segmentDurationSec = Math.max(0, Number(timeLookup[i + 1]) - Number(timeLookup[i]));
            const directHorizontalWm2 = Math.max(0, Number(irradiance.directHorizontal) || 0);
            const directEnergyWhM2 = directHorizontalWm2 * (1 - (confirmedOcclusion === null ? 0 : confirmedOcclusion)) * segmentDurationSec / 3600;
            const clearDirectEnergyWhM2 = Math.max(0, Number(clearSkyIrradiance.directHorizontal) || 0) * segmentDurationSec / 3600;
            // Diffuse sky irradiance is retained separately. Without a sky-view
            // factor, building shade must not be claimed to remove it.
            const diffuseEnergyWhM2 = Math.max(0, Number(irradiance.dhi) || 0) * segmentDurationSec / 3600;

            segments.push({
                geometryIndex: i,
                p1: p1,
                p2: p2,
                heading: heading,
                passTime: segmentPassTime,
                glareRisk, peripheralGlare, sunAltitude:segSunPos.altitude, sunAzimuth:segSunPos.azimuth, lowSun:segSunPos.altitude>0 && segSunPos.altitude<=20,
                shadeScore: shadeScore,
                shadeState,
                confirmedShade: shadeState === 'confirmed-shade',
                estimatedShadePotential,
                occlusionRatio: confirmedOcclusion,
                sunIntensity,
                clearSkyIrradiance,
                irradiance,
                weather: forecastIrradiance && forecastIrradiance.weather || null,
                atmosphereOptions,
                directSolarExposure,
                directHorizontalIrradianceWm2: directHorizontalWm2,
                directSolarEnergyWhM2: directEnergyWhM2,
                clearSkyDirectEnergyWhM2: clearDirectEnergyWhM2,
                diffuseSkyEnergyWhM2: diffuseEnergyWhM2,
                segmentDurationSec,
                shadeSource: sceneResult && sceneResult.source ? sceneResult.source : 'heuristic',
                sceneOcclusion: sceneResult || null,
                solarExposureScore: directSolarExposure,
                uvScore: directSolarExposure
            });

            const glareWeight = hasRouteTiming ? segmentDurationSec : segDist;
            totalGlareWeighted += glareRisk * glareWeight;
            totalGlareWeight += glareWeight;
            totalShadeWeighted += shadeScore * segDist;
            totalSolarExposureWeighted += directSolarExposure * segDist;
            totalTimeSeconds += segmentDurationSec;
            totalDirectSolarEnergyWhM2 += directEnergyWhM2;
            clearSkyDirectEnergyWhM2 += clearDirectEnergyWhM2;
            diffuseSkyEnergyWhM2 += diffuseEnergyWhM2;
            const directSunThreshold = window.WeatherRadiation
                ? window.WeatherRadiation.DIRECT_SUN_DNI_THRESHOLD_WM2 : 120;
            if (segSunPos.altitude > 0 && Number(irradiance.dni) >= directSunThreshold && confirmedOcclusion !== 1) {
                sunlitTimeSeconds += segmentDurationSec;
                sunlitDistanceMeters += segDist;
            }
            if (shadeState === 'confirmed-shade' || shadeState === 'confirmed-clear') {
                confirmedSceneDistance += segDist;
                confirmedSceneTimeSeconds += segmentDurationSec;
                if (shadeState === 'confirmed-shade') {
                    confirmedShadeDistance += segDist;
                    confirmedShadeTimeSeconds += segmentDurationSec;
                }
            } else if (shadeState === 'uncertain') {
                uncertainSceneDistance += segDist;
                uncertainSceneTimeSeconds += segmentDurationSec;
            } else if (shadeState === 'estimated-shade') {
                estimatedDistance += segDist;
                estimatedShadeWeighted += estimatedShadePotential * segDist;
            }
        }

        // Never mix forecast and clear-sky segments in one route score. If a
        // forecast profile cannot cover the complete route, recompute the
        // route uniformly with the Bird clear-sky fallback.
        if (weatherProfile && segments.length && forecastSegmentCount !== segments.length) {
            return analyzeRouteSegments(coordinates, dateObj, durationSec, steps, scene, null);
        }

        const denom = totalPathMeters || 1;
        const avgGlare = totalGlareWeighted / (totalGlareWeight || denom);
        const avgShade = totalShadeWeighted / denom;
        const totalSolarExposure = totalTimeSeconds > 0
            ? Math.max(0, Math.min(1.5, (totalDirectSolarEnergyWhM2 * 3600 / totalTimeSeconds) / 1000))
            : totalSolarExposureWeighted / denom;
        const confirmedShadeRatio = confirmedSceneDistance > 0 ? confirmedShadeDistance / confirmedSceneDistance : 0;
        const confirmedShadeTimeRatio = totalTimeSeconds > 0 ? confirmedShadeTimeSeconds / totalTimeSeconds : 0;
        const confirmedShadeWithinSceneTimeRatio = confirmedSceneTimeSeconds > 0
            ? confirmedShadeTimeSeconds / confirmedSceneTimeSeconds : 0;
        const estimatedShadeRatio = estimatedDistance > 0 ? estimatedShadeWeighted / estimatedDistance : 0;
        return {
            startTimestamp,
            weatherProfile,
            segments: segments,
            avgGlareRisk: isFinite(avgGlare) ? avgGlare : 0,
            avgShadeCoverage: isFinite(avgShade) ? avgShade : 0.5,
            totalDirectSolarExposureUnits: isFinite(totalSolarExposure) ? totalSolarExposure : 0,
            directSolarEnergyWhM2: isFinite(totalDirectSolarEnergyWhM2) ? totalDirectSolarEnergyWhM2 : 0,
            clearSkyDirectEnergyWhM2: isFinite(clearSkyDirectEnergyWhM2) ? clearSkyDirectEnergyWhM2 : 0,
            diffuseSkyEnergyWhM2: isFinite(diffuseSkyEnergyWhM2) ? diffuseSkyEnergyWhM2 : 0,
            sunlitTimeSeconds: isFinite(sunlitTimeSeconds) ? sunlitTimeSeconds : 0,
            totalTimeSeconds: isFinite(totalTimeSeconds) ? totalTimeSeconds : 0,
            sunlitDistanceRatio: totalPathMeters > 0 ? sunlitDistanceMeters / totalPathMeters : 0,
            sunlitTimeRatio: totalTimeSeconds > 0 ? sunlitTimeSeconds / totalTimeSeconds : 0,
            // Deprecated compatibility alias. This value is not a measured UV dose.
            totalUvExposureUnits: isFinite(totalSolarExposure) ? totalSolarExposure : 0,
            confirmedShadeRatio: isFinite(confirmedShadeRatio) ? confirmedShadeRatio : 0,
            confirmedShadeTimeRatio: isFinite(confirmedShadeTimeRatio) ? confirmedShadeTimeRatio : 0,
            confirmedShadeWithinSceneTimeRatio: isFinite(confirmedShadeWithinSceneTimeRatio) ? confirmedShadeWithinSceneTimeRatio : 0,
            confirmedSceneTimeRatio: totalTimeSeconds > 0 ? confirmedSceneTimeSeconds / totalTimeSeconds : 0,
            uncertainOcclusionDistanceRatio: totalPathMeters > 0 ? uncertainSceneDistance / totalPathMeters : 0,
            uncertainOcclusionTimeRatio: totalTimeSeconds > 0 ? uncertainSceneTimeSeconds / totalTimeSeconds : 0,
            estimatedShadeRatio: isFinite(estimatedShadeRatio) ? estimatedShadeRatio : 0,
            confirmedSceneDistanceMeters: confirmedSceneDistance,
            coordinates: coordinates,
            sceneCoverage: scene && scene.coverage ? scene.coverage : { buildings: false, terrain: false, tunnels: false },
            segmentSceneCoverage: scene && Array.isArray(scene.segmentCoverage) ? scene.segmentCoverage : null,
            sceneSource: useScene && scene.source ? scene.source : 'heuristic fallback',
            analysisMode,
            analysisTier: weatherProfile
                ? (analysisMode === 'scene' ? 'weather-scene' :
                    (analysisMode === 'hybrid-scene' ? 'weather-hybrid-scene' : 'weather-heuristic'))
                : (analysisMode === 'scene' ? 'clear-sky-scene' :
                    (analysisMode === 'hybrid-scene' ? 'clear-sky-hybrid-scene' : 'clear-sky-heuristic')),
            weatherMode: weatherProfile ? 'forecast' : 'clear-sky-fallback',
            weatherCoverage: segments.length ? forecastSegmentCount / segments.length : 0,
            weatherRetrievedAt: weatherProfile && weatherProfile.weatherRetrievedAt || null,
            weatherResolutionMinutes: weatherProfile && weatherProfile.weatherResolutionMinutes || null,
            weatherSource: weatherProfile && weatherProfile.weatherSource || 'bird-clear-sky',
            solarModelVersion: window.SolarPhysics ? window.SolarPhysics.MODEL_VERSION : 'legacy-fallback',
            solarReferences: window.SolarPhysics ? window.SolarPhysics.REFERENCES : null,
            atmosphereSource: segments[0] && segments[0].clearSkyIrradiance ? segments[0].clearSkyIrradiance.atmosphereSource : 'none'
        };
    }

    const ROUTE_GEOMETRY_SAMPLE_COUNT = 24;
    const ROUTE_DUPLICATE_HAUSDORFF_METERS = 100;
    const ROUTE_DUPLICATE_OVERLAP_METERS = 80;

    function getRouteCoordinates(route) {
        const coordinates = route && route.geometry && Array.isArray(route.geometry.coordinates)
            ? route.geometry.coordinates : (Array.isArray(route) ? route : []);
        return coordinates.filter(point => Array.isArray(point) &&
            Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])));
    }

    function getRouteEndpoint(route) {
        const rawRoute = route && route.raw ? route.raw : route;
        const roadDestination = rawRoute && rawRoute.roadDestination;
        if (roadDestination && Number.isFinite(Number(roadDestination.lat)) && Number.isFinite(Number(roadDestination.lng))) {
            return { lat: Number(roadDestination.lat), lng: Number(roadDestination.lng) };
        }
        const coordinates = route && route.analyzed && Array.isArray(route.analyzed.coordinates)
            ? route.analyzed.coordinates
            : getRouteCoordinates(rawRoute);
        const last = coordinates && coordinates.length ? coordinates[coordinates.length - 1] : null;
        return Array.isArray(last) && Number.isFinite(Number(last[0])) && Number.isFinite(Number(last[1]))
            ? { lat: Number(last[1]), lng: Number(last[0]) } : null;
    }

    function routeStepEndpoint(step) {
        const coordinates = step && step.geometry && Array.isArray(step.geometry.coordinates)
            ? step.geometry.coordinates : [];
        const last = coordinates.length ? coordinates[coordinates.length - 1] : null;
        return Array.isArray(last) && Number.isFinite(Number(last[0])) && Number.isFinite(Number(last[1]))
            ? { lat: Number(last[1]), lng: Number(last[0]) } : null;
    }

    function trimRouteToRoadDestination(route, finalLeg, namedStepIndex, roadDestination) {
        if (!route || !finalLeg || namedStepIndex < 0 || !roadDestination) return;
        const steps = Array.isArray(finalLeg.steps) ? finalLeg.steps : [];
        const tailSteps = steps.slice(namedStepIndex + 1).filter(step =>
            step && step.maneuver && step.maneuver.type !== 'arrive');
        const removedDistance = tailSteps.reduce((sum, step) => sum + (Number(step.distance) || 0), 0);
        const removedDuration = tailSteps.reduce((sum, step) => sum + (Number(step.duration) || 0), 0);
        const arrivalStep = steps.find(step => step && step.maneuver && step.maneuver.type === 'arrive');
        const roadPoint = [roadDestination.lng, roadDestination.lat];
        finalLeg.steps = steps.slice(0, namedStepIndex + 1);
        if (arrivalStep) {
            finalLeg.steps.push({
                ...arrivalStep,
                distance: 0,
                duration: 0,
                geometry: { type: 'LineString', coordinates: [roadPoint] },
                maneuver: { ...arrivalStep.maneuver, location: roadPoint }
            });
        }
        if (Number.isFinite(Number(finalLeg.distance))) finalLeg.distance = Math.max(0, Number(finalLeg.distance) - removedDistance);
        if (Number.isFinite(Number(finalLeg.duration))) finalLeg.duration = Math.max(0, Number(finalLeg.duration) - removedDuration);
        if (Number.isFinite(Number(route.distance))) route.distance = Math.max(0, Number(route.distance) - removedDistance);
        if (Number.isFinite(Number(route.duration))) route.duration = Math.max(0, Number(route.duration) - removedDuration);

        const coordinates = getRouteCoordinates(route);
        if (coordinates.length) {
            let nearestIndex = 0;
            let nearestDistance = Infinity;
            // Search backwards so a loop that passed the destination road
            // earlier is not truncated at that earlier occurrence.
            for (let index = coordinates.length - 1; index >= 0; index--) {
                const point = coordinates[index];
                const distance = calculateDistanceMeters(roadDestination.lat, roadDestination.lng, point[1], point[0]);
                if (distance < nearestDistance) { nearestDistance = distance; nearestIndex = index; }
            }
            route.geometry.coordinates = coordinates.slice(0, nearestIndex + 1);
            const last = route.geometry.coordinates[route.geometry.coordinates.length - 1];
            if (!last || calculateDistanceMeters(roadDestination.lat, roadDestination.lng, last[1], last[0]) > 1) {
                route.geometry.coordinates.push(roadPoint);
            }
        }
    }

    function assignRoadDestination(route, waypoints, preservePin = false) {
        if (!route) return route;
        const waypoint = Array.isArray(waypoints) && waypoints.length
            ? waypoints[waypoints.length - 1] : null;
        const location = waypoint && Array.isArray(waypoint.location) ? waypoint.location : null;
        const snapped = location && Number.isFinite(Number(location[0])) && Number.isFinite(Number(location[1]))
            ? { lat: Number(location[1]), lng: Number(location[0]) } : null;
        const finalLeg = route.legs && route.legs.length ? route.legs[route.legs.length - 1] : null;
        const steps = finalLeg && Array.isArray(finalLeg.steps) ? finalLeg.steps : [];
        const drivingSteps = steps.filter(step => step && step.maneuver && step.maneuver.type !== 'arrive');
        let namedIndex = -1;
        for (let index = drivingSteps.length - 1; index >= 0; index--) {
            if (String(drivingSteps[index].name || '').trim() && routeStepEndpoint(drivingSteps[index])) {
                namedIndex = index;
                break;
            }
        }
        const namedEndpoint = namedIndex >= 0 ? routeStepEndpoint(drivingSteps[namedIndex]) : null;
        const hasTrailingUnnamedAccess = namedIndex >= 0 && drivingSteps.slice(namedIndex + 1).some(step =>
            !String(step && step.name || '').trim());
        const distanceToSnapped = namedEndpoint && snapped
            ? calculateDistanceMeters(namedEndpoint.lat, namedEndpoint.lng, snapped.lat, snapped.lng) : Infinity;

        // OSRM may route a POI centroid onto a short unnamed driveway or
        // campus service road. For car guidance, stop at the last named road
        // entrance when that access tail is short; otherwise retain OSRM's
        // own snapped waypoint rather than the original POI coordinate.
        const useRoadEntrance = !preservePin && !route.mappedVehicleEntry && hasTrailingUnnamedAccess && namedEndpoint && distanceToSnapped <= 300;
        route.roadDestination = useRoadEntrance ? namedEndpoint : (snapped || namedEndpoint || getRouteEndpoint(route));
        route.arrivalAccess = { kind: route.mappedVehicleEntry ? 'mapped-vehicle-entry' : useRoadEntrance ? 'inferred-road-access' : 'router-waypoint',
            accessTailMeters: useRoadEntrance ? Math.round(distanceToSnapped) : 0 };
        if (useRoadEntrance) {
            const namedStep = drivingSteps[namedIndex];
            trimRouteToRoadDestination(route, finalLeg, steps.indexOf(namedStep), namedEndpoint);
        }
        return route;
    }

    const PRECISION_SAMPLE_INTERVAL_METERS = 50;
    const PRECISION_DETAIL_INTERVAL_METERS = 25;
    const PRECISION_TURN_THRESHOLD_DEG = 18;
    const PRECISION_MAX_POINTS = 800;

    function angularDifferenceDegrees(a, b) {
        const delta = Math.abs((((Number(a) - Number(b)) % 360) + 540) % 360 - 180);
        return Number.isFinite(delta) ? delta : 0;
    }

    function interpolateRoutePointAtDistance(coordinates, cumulative, targetMeters) {
        if (!coordinates.length) return null;
        if (targetMeters <= 0) return [Number(coordinates[0][0]), Number(coordinates[0][1])];
        const total = cumulative[cumulative.length - 1] || 0;
        if (targetMeters >= total) {
            const last = coordinates[coordinates.length - 1];
            return [Number(last[0]), Number(last[1])];
        }
        let low = 1;
        let high = cumulative.length - 1;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (cumulative[mid] < targetMeters) low = mid + 1;
            else high = mid;
        }
        const endIndex = low;
        const startIndex = Math.max(0, endIndex - 1);
        const span = cumulative[endIndex] - cumulative[startIndex];
        const fraction = span > 0 ? (targetMeters - cumulative[startIndex]) / span : 0;
        return [
            Number(coordinates[startIndex][0]) + (Number(coordinates[endIndex][0]) - Number(coordinates[startIndex][0])) * fraction,
            Number(coordinates[startIndex][1]) + (Number(coordinates[endIndex][1]) - Number(coordinates[startIndex][1])) * fraction
        ];
    }

    function nearestRouteDistanceForPoint(point, coordinates, cumulative) {
        if (!Array.isArray(point) || point.length < 2) return null;
        const lng = Number(point[0]);
        const lat = Number(point[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
        let best = null;
        for (let i = 0; i < coordinates.length - 1; i++) {
            const projection = projectPointToSegment(lat, lng, coordinates[i], coordinates[i + 1]);
            if (!projection || projection === Infinity) continue;
            const distanceMeters = calculateDistanceMeters(lat, lng, projection.lat, projection.lng);
            if (!Number.isFinite(distanceMeters)) continue;
            const segmentMeters = cumulative[i + 1] - cumulative[i];
            const routeMeters = cumulative[i] + segmentMeters * projection.t;
            if (!best || distanceMeters < best.distanceMeters) {
                best = { distanceMeters, routeMeters };
            }
        }
        return best ? best.routeMeters : null;
    }

    function stepLooksLikeTunnel(step) {
        if (!step) return false;
        if (step.tunnel === true || String(step.tunnel || '').toLowerCase() === 'yes') return true;
        const classes = [];
        if (Array.isArray(step.classes)) classes.push(...step.classes);
        (step.intersections || []).forEach(intersection => {
            if (Array.isArray(intersection.classes)) classes.push(...intersection.classes);
        });
        return classes.some(value => String(value).toLowerCase().includes('tunnel'));
    }

    /**
     * Produce a bounded geometry for expensive building/terrain ray tests while
     * retaining the untouched OSRM geometry for map display and navigation.
     * Normal road spans use 50 m samples. Sharp turns, maneuver boundaries and
     * OSRM tunnel-labelled steps are retained/densified at 25 m.
     */
    function buildPrecisionAnalysisGeometry(rawRoute, options = {}) {
        const coordinates = getRouteCoordinates(rawRoute);
        if (coordinates.length < 2) {
            return { coordinates: coordinates.map(point => [Number(point[0]), Number(point[1])]), distances: [0], originalCoordinateCount: coordinates.length };
        }
        const normalInterval = Math.max(25, Number(options.intervalMeters) || PRECISION_SAMPLE_INTERVAL_METERS);
        const detailInterval = Math.min(normalInterval, Math.max(10, Number(options.detailIntervalMeters) || PRECISION_DETAIL_INTERVAL_METERS));
        const cumulative = [0];
        for (let i = 1; i < coordinates.length; i++) {
            cumulative.push(cumulative[i - 1] + calculateDistanceMeters(
                Number(coordinates[i - 1][1]), Number(coordinates[i - 1][0]),
                Number(coordinates[i][1]), Number(coordinates[i][0])
            ));
        }
        const total = cumulative[cumulative.length - 1];
        if (!Number.isFinite(total) || total <= 0) {
            return { coordinates: coordinates.map(point => [Number(point[0]), Number(point[1])]), distances: cumulative, originalCoordinateCount: coordinates.length };
        }

        const targetDistances = new Set([0, total]);
        const requiredDistances = new Set([0, total]);
        for (let distance = normalInterval; distance < total; distance += normalInterval) targetDistances.add(distance);

        // Preserve original vertices that materially change road direction and
        // add one detailed sample on each side of the turn.
        for (let i = 1; i < coordinates.length - 1; i++) {
            const before = calculateBearing(coordinates[i - 1][1], coordinates[i - 1][0], coordinates[i][1], coordinates[i][0]);
            const after = calculateBearing(coordinates[i][1], coordinates[i][0], coordinates[i + 1][1], coordinates[i + 1][0]);
            if (angularDifferenceDegrees(before, after) >= PRECISION_TURN_THRESHOLD_DEG) {
                targetDistances.add(cumulative[i]);
                targetDistances.add(Math.max(0, cumulative[i] - detailInterval));
                targetDistances.add(Math.min(total, cumulative[i] + detailInterval));
                requiredDistances.add(cumulative[i]);
            }
        }

        const routeSteps = Array.isArray(options.steps) ? options.steps : [];
        routeSteps.forEach(step => {
            const stepCoordinates = step && step.geometry && Array.isArray(step.geometry.coordinates)
                ? step.geometry.coordinates : [];
            const anchors = [];
            if (step.maneuver && Array.isArray(step.maneuver.location)) anchors.push(step.maneuver.location);
            if (stepCoordinates.length) anchors.push(stepCoordinates[0], stepCoordinates[stepCoordinates.length - 1]);
            const anchorDistances = anchors.map(point => nearestRouteDistanceForPoint(point, coordinates, cumulative))
                .filter(Number.isFinite);
            anchorDistances.forEach(distance => { targetDistances.add(distance); requiredDistances.add(distance); });
            if (stepLooksLikeTunnel(step) && anchorDistances.length >= 2) {
                const start = Math.min(...anchorDistances);
                const end = Math.max(...anchorDistances);
                for (let distance = start; distance <= end; distance += detailInterval) targetDistances.add(distance);
            }
        });

        let distances = Array.from(targetDistances).filter(Number.isFinite).sort((a, b) => a - b)
            .filter((distance, index, values) => index === 0 || distance - values[index - 1] >= 0.25);
        const maxPoints = Math.max(2, Math.min(
            coordinates.length,
            Math.max(2, Number(options.maxPoints) || PRECISION_MAX_POINTS)
        ));
        if (distances.length > maxPoints) {
            let required = [...requiredDistances].filter(Number.isFinite).sort((a, b) => a - b)
                .filter((distance, index, values) => index === 0 || distance - values[index - 1] >= 0.25);
            if (required.length > maxPoints) {
                required = Array.from({ length: maxPoints }, (_, index) =>
                    required[Math.round(index * (required.length - 1) / Math.max(1, maxPoints - 1))]);
            }
            const selected = new Set(required);
            const optional = distances.filter(distance => !selected.has(distance));
            const remaining = maxPoints - selected.size;
            for (let index = 0; index < remaining && optional.length; index++) {
                selected.add(optional[Math.round(index * (optional.length - 1) / Math.max(1, remaining - 1))]);
            }
            distances = [...selected].sort((a, b) => a - b);
        }
        const sampled = distances.map(distance => interpolateRoutePointAtDistance(coordinates, cumulative, distance));
        return {
            coordinates: sampled,
            distances,
            totalMeters: total,
            originalCoordinateCount: coordinates.length,
            analysisCoordinateCount: sampled.length,
            intervalMeters: normalInterval,
            detailIntervalMeters: detailInterval
        };
    }

    function mapPrecisionAnalysisToOriginalGeometry(refinedAnalyzed, heuristicAnalyzed, rawCoordinates, sampling) {
        if (!refinedAnalyzed || !heuristicAnalyzed || !Array.isArray(rawCoordinates)) return refinedAnalyzed;
        const precisionSegments = Array.isArray(refinedAnalyzed.segments) ? refinedAnalyzed.segments : [];
        const axis=refinedAnalyzed.lightAxis;
        const sampleDistances = axis?.distances || sampling?.distances || [];
        const originalSegments = Array.isArray(heuristicAnalyzed.segments) ? heuristicAnalyzed.segments : [];
        let precisionIndex = 0, left = 0;
        let originalDistance = 0;
        const mappedSegments = originalSegments.map(segment => {
            const segmentMeters = calculateDistanceMeters(segment.p1[0], segment.p1[1], segment.p2[0], segment.p2[1]);
            const midpoint = originalDistance + segmentMeters / 2;
            const lightSpan=axis&&window.RoadLight?.slices(sampleDistances,precisionSegments,originalDistance,originalDistance+segmentMeters);
            while (precisionIndex < precisionSegments.length - 1 && Number(sampleDistances[precisionIndex + 1]) < midpoint) precisionIndex++;
            originalDistance += segmentMeters;
            let precision = precisionSegments[precisionIndex];
            if (!precision) return Object.assign({}, segment);
            // A single midpoint used to certify shade for an entire OSRM
            // edge. Include neighbouring samples within 5 m of either end.
            const lower = originalDistance - segmentMeters - 5;
            while (left + 1 < precisionSegments.length && sampleDistances[left+1] <= lower) left++;
            let shadeBoundary = false;
            if (precision.occlusionRatio === 1 && precision.shadeSource !== 'tunnel') {
                for (let j=left; j<precisionSegments.length && sampleDistances[j]<originalDistance+5; j++) {
                    if (precisionSegments[j].occlusionRatio !== 1) {
                        shadeBoundary = true;
                        precision = {...precision, occlusionRatio:null, confirmedShade:false,
                            shadeScore:0, shadeState:'uncertain', shadeSource:'boundary', sceneOcclusion:null};
                        break;
                    }
                }
            }
            return Object.assign({}, segment, {
                // Recompute with the original road heading and the refined
                // irradiance/occlusion; retaining the heuristic glare here
                // used to leave shaded roads orange after precision finished.
                ...(axis?window.RoadLight.glare:window.SolarPhysics.drivingGlare)(segment.heading,
                    SunCalc.getPosition(new Date(segment.passTime), segment.p1[0], segment.p1[1], precision.atmosphereOptions || {}),
                    precision.irradiance, precision.occlusionRatio,precision.sceneOcclusion?.pitch,precision.sceneOcclusion?.terrainTrial),
                ...(lightSpan?{lightSpan,terrainTrial:precision.sceneOcclusion?.terrainTrial,roadPitch:precision.sceneOcclusion?.pitch||0}:{}),
                shadeScore: precision.shadeScore,
                shadeState: precision.shadeState,
                confirmedShade: precision.confirmedShade,
                estimatedShadePotential: precision.estimatedShadePotential,
                occlusionRatio: precision.occlusionRatio,
                shadeBoundary, lowSun:precision.lowSun ?? segment.lowSun, occlusionAt: precision.passTime,
                atmosphereOptions: precision.atmosphereOptions,
                sunIntensity: precision.sunIntensity,
                directSolarExposure: precision.directSolarExposure,
                irradiance: precision.irradiance,
                weather: precision.weather,
                directHorizontalIrradianceWm2: precision.directHorizontalIrradianceWm2,
                directSolarEnergyWhM2: precision.directSolarEnergyWhM2,
                diffuseSkyEnergyWhM2: precision.diffuseSkyEnergyWhM2,
                shadeSource: precision.shadeSource,
                shadeTrial: precision.shadeTrial,
                sceneOcclusion: precision.sceneOcclusion,
                solarExposureScore: precision.solarExposureScore,
                uvScore: precision.uvScore
            });
        });
        return Object.assign({}, refinedAnalyzed, {
            // Consumers use this geometry for snapping, rendering, rerouting
            // and turn guidance, so it must remain byte-for-byte OSRM-shaped.
            coordinates: rawCoordinates,
            segments: mappedSegments,
            ...(axis?{lightMetrics:glareMetrics({segments:precisionSegments,turnGeometry:mappedSegments})}:{}),
            avgGlareRisk: glareMetrics({ segments: axis?precisionSegments:mappedSegments }).average,
            precisionAnalysisCoordinates: axis?refinedAnalyzed.coordinates:sampling.coordinates,
            precisionSampling: {
                originalCoordinateCount: sampling.originalCoordinateCount,
                analysisCoordinateCount: axis?sampleDistances.length:sampling.analysisCoordinateCount,
                intervalMeters: sampling.intervalMeters,
                detailIntervalMeters: sampling.detailIntervalMeters
            }
        });
    }

    function sampleRouteGeometry(route, maxSamples = ROUTE_GEOMETRY_SAMPLE_COUNT) {
        const coordinates = getRouteCoordinates(route);
        if (!coordinates.length) return [];
        if (coordinates.length <= maxSamples) return coordinates.map(point => [Number(point[0]), Number(point[1])]);
        const cumulative = [0];
        for (let i = 1; i < coordinates.length; i++) {
            cumulative.push(cumulative[i - 1] + calculateDistanceMeters(
                Number(coordinates[i - 1][1]), Number(coordinates[i - 1][0]),
                Number(coordinates[i][1]), Number(coordinates[i][0])
            ));
        }
        const total = cumulative[cumulative.length - 1];
        if (!Number.isFinite(total) || total <= 0) {
            return Array.from({ length: maxSamples }, (_, index) => {
                const sourceIndex = Math.round(index * (coordinates.length - 1) / Math.max(1, maxSamples - 1));
                return [Number(coordinates[sourceIndex][0]), Number(coordinates[sourceIndex][1])];
            });
        }
        const sampled = [];
        let cursor = 1;
        for (let i = 0; i < maxSamples; i++) {
            const target = total * i / Math.max(1, maxSamples - 1);
            while (cursor < cumulative.length - 1 && cumulative[cursor] < target) cursor++;
            const startIndex = Math.max(0, cursor - 1);
            const endIndex = Math.min(coordinates.length - 1, cursor);
            const span = cumulative[endIndex] - cumulative[startIndex];
            const fraction = span > 0 ? (target - cumulative[startIndex]) / span : 0;
            sampled.push([
                Number(coordinates[startIndex][0]) + (Number(coordinates[endIndex][0]) - Number(coordinates[startIndex][0])) * fraction,
                Number(coordinates[startIndex][1]) + (Number(coordinates[endIndex][1]) - Number(coordinates[startIndex][1])) * fraction
            ]);
        }
        return sampled;
    }

    function geometryPointDistanceMeters(a, b) {
        if (!a || !b) return Infinity;
        return calculateDistanceMeters(Number(a[1]), Number(a[0]), Number(b[1]), Number(b[0]));
    }

    function directedGeometryHausdorffMeters(source, target) {
        if (!source.length || !target.length) return Infinity;
        return Math.max(...source.map(point => Math.min(...target.map(candidate =>
            geometryPointDistanceMeters(point, candidate)))));
    }

    function geometryHausdorffDistanceMeters(routeA, routeB) {
        const samplesA = sampleRouteGeometry(routeA);
        const samplesB = sampleRouteGeometry(routeB);
        if (!samplesA.length || !samplesB.length) return Infinity;
        return Math.max(
            directedGeometryHausdorffMeters(samplesA, samplesB),
            directedGeometryHausdorffMeters(samplesB, samplesA)
        );
    }

    function geometryOverlapRatio(routeA, routeB, thresholdMeters = ROUTE_DUPLICATE_OVERLAP_METERS) {
        const samplesA = sampleRouteGeometry(routeA);
        const samplesB = sampleRouteGeometry(routeB);
        if (!samplesA.length || !samplesB.length) return 0;
        const coveredA = samplesA.filter(point => Math.min(...samplesB.map(candidate =>
            geometryPointDistanceMeters(point, candidate))) <= thresholdMeters).length / samplesA.length;
        const coveredB = samplesB.filter(point => Math.min(...samplesA.map(candidate =>
            geometryPointDistanceMeters(point, candidate))) <= thresholdMeters).length / samplesB.length;
        return Math.min(coveredA, coveredB);
    }

    function areRoutesGeometricallySimilar(routeA, routeB) {
        // Distance and duration are a cheap first filter, never the complete
        // duplicate decision. Distinct corridors can have nearly identical
        // totals, so compare sampled geometry before suppressing a candidate.
        const distanceA = Number(routeA && routeA.distance);
        const distanceB = Number(routeB && routeB.distance);
        const durationA = Number(routeA && routeA.duration);
        const durationB = Number(routeB && routeB.duration);
        if ([distanceA, distanceB, durationA, durationB].every(Number.isFinite) &&
            (Math.abs(distanceA - distanceB) >= 80 || Math.abs(durationA - durationB) >= 15)) return false;
        const samplesA = sampleRouteGeometry(routeA);
        const samplesB = sampleRouteGeometry(routeB);
        if (!samplesA.length || !samplesB.length) return true;
        return geometryHausdorffDistanceMeters(routeA, routeB) <= ROUTE_DUPLICATE_HAUSDORFF_METERS &&
            geometryOverlapRatio(routeA, routeB) >= 0.8;
    }

    function routeGeometrySignature(rawRoute) {
        const samples = sampleRouteGeometry(rawRoute, 12);
        return samples.map(point => `${point[0].toFixed(4)},${point[1].toFixed(4)}`).join(';');
    }

    function createRouteIdentity(rawRoute, fallbackIndex = 0) {
        const coordinates = getRouteCoordinates(rawRoute);
        const first = coordinates[0] || [];
        const last = coordinates[coordinates.length - 1] || [];
        const values = [
            Number(rawRoute && rawRoute.distance || 0), Number(rawRoute && rawRoute.duration || 0),
            Number(first[0]), Number(first[1]), Number(last[0]), Number(last[1])
        ];
        return values.every(Number.isFinite)
            ? `route-${values.map(value => value.toFixed(5)).join('-')}-${routeGeometrySignature(rawRoute)}`
            : `route-index-${fallbackIndex}-${routeGeometrySignature(rawRoute)}`;
    }

    function stableSortRoutes(routes, compare) {
        return [...routes].sort((a, b) => compare(a, b) ||
            (a.candidateIndex || 0) - (b.candidateIndex || 0));
    }

    function routeDurationForSelection(route) {
        const eta = Number(route?.passage?.durationSec??route?.durationSec);
        if (Number.isFinite(eta) && eta > 0) return eta;
        const profile = Number(route?.baseDurationSec);
        return Number.isFinite(profile) && profile > 0 ? profile : Infinity;
    }

    function routeSolarExposure(analyzed) {
        // Route choice is based on time-integrated incident energy. A mean
        // irradiance score can make a longer detour look beneficial even when
        // the occupant receives more total direct solar energy over the trip.
        if (Number.isFinite(analyzed?.directSolarEnergyWhM2)) {
            return analyzed.directSolarEnergyWhM2;
        }
        if (Number.isFinite(analyzed?.totalDirectSolarExposureUnits)) {
            return analyzed.totalDirectSolarExposureUnits;
        }
        return Number(analyzed && analyzed.totalUvExposureUnits) || 0;
    }
    function directEvidence(a){
        return [a?.directSolarEnergyWhM2,a?.totalDirectSolarExposureUnits,a?.totalUvExposureUnits].some(v=>Number.isFinite(v)&&v>=0);
    }
    function sunlitEvidence(a){
        return Number.isFinite(a?.sunlitTimeSeconds)&&a.sunlitTimeSeconds>=0||
            Number.isFinite(a?.sunlitTimeRatio)&&a.sunlitTimeRatio>=0&&a.sunlitTimeRatio<=1||
            a?.sunlitTimeSeconds===undefined&&a?.sunlitTimeRatio===undefined&&directEvidence(a);
    }

    function routeSunlitTimeSeconds(route) {
        const analyzed = route && route.analyzed || {};
        const exactSeconds = analyzed.sunlitTimeSeconds;
        if (Number.isFinite(exactSeconds) && exactSeconds >= 0) return exactSeconds;
        const ratio = analyzed.sunlitTimeRatio;
        const analyzedDuration = Number(analyzed.totalTimeSeconds);
        if (Number.isFinite(ratio) && ratio >= 0) {
            const duration = Number.isFinite(analyzedDuration) && analyzedDuration >= 0
                ? analyzedDuration : routeDurationForSelection(route);
            if (Number.isFinite(duration)) return Math.max(0, ratio) * Math.max(0, duration);
        }
        // Older cached/test route objects may not carry the explicit metric.
        // Treat a daylight route as exposed for its full duration so missing
        // evidence can never fabricate shade; zero direct energy remains night.
        const duration = routeDurationForSelection(route);
        return Number.isFinite(duration) && routeSolarExposure(analyzed) > 0 ? Math.max(0, duration) : 0;
    }

    // Keep the fastest ETA and the detour cap literal. Only the ranking of
    // already qualifying solar alternatives includes a bounded ride penalty.
    const bumpBurden=route=>window.SpeedHumps?.burden(route)||0;
    function compareShadeRoutes(a, b) {
        const sunlitDifference = routeSunlitTimeSeconds(a) - routeSunlitTimeSeconds(b) + bumpBurden(a)-bumpBurden(b)
            +(a.tradeoff?.frictionSec||0)-(b.tradeoff?.frictionSec||0);
        if (Math.abs(sunlitDifference) > SUNLIT_TIME_TIE_TOLERANCE_SEC) return sunlitDifference;
        const energyDifference = routeSolarExposure(a.analyzed) - routeSolarExposure(b.analyzed);
        if (Math.abs(energyDifference) > 0.000001) return energyDifference;
        return routeDurationForSelection(a) - routeDurationForSelection(b)+bumpBurden(a)-bumpBurden(b);
    }

    function routeShadeMetric(analyzed) {
        const mode = analyzed && analyzed.analysisMode;
        if (['scene', 'hybrid-scene'].includes(mode) && Number.isFinite(Number(analyzed.confirmedShadeRatio))) {
            return Number(analyzed.confirmedShadeRatio);
        }
        return Number(analyzed && analyzed.avgShadeCoverage) || 0;
    }

    function normalizePreferredRouteRole(role) {
        if (role === 'shade') return 'shade';
        if (role === 'fastest') return 'fastest';
        return 'glareFree';
    }

    function selectPrecisionCandidates(routes, maxCandidates = 5, preferredRole = 'glareFree', maxExtraSeconds = Infinity) {
        if (!Array.isArray(routes) || routes.length === 0) {
            return { fastest: null, glareCandidates: [], shadeCandidates: [], precisionCandidates: [] };
        }
        const fastest = stableSortRoutes(routes, (a, b) => routeDurationForSelection(a) - routeDurationForSelection(b))[0];
        // Spend the bounded refinement slots on routes the driver can take.
        routes = routes.filter(route => routeDurationForSelection(route) <=
            routeDurationForSelection(fastest) + maxExtraSeconds + .001);
        const glareCandidates = stableSortRoutes(routes.filter(route => route.id === fastest.id ||
            isMeaningfulGlareAlternative(calculateRouteTradeoff(fastest, route))),
        compareGlareRoutes).slice(0, 2);
        const shadeCandidates = stableSortRoutes(routes.filter(route => route.id === fastest.id ||
            isPromisingShadePrecisionCandidate(calculateRouteTradeoff(fastest, route))), (a, b) => {
            const exposureDifference = routeSolarExposure(a.analyzed) - routeSolarExposure(b.analyzed);
            return Math.abs(exposureDifference) > 0.001
                ? exposureDifference
                : routeShadeMetric(b.analyzed) - routeShadeMetric(a.analyzed);
        }).slice(0, 2);
        // Keep the full proposal pool for the precision pass. The glare
        // sensitivity check is for recommendations, not candidate discovery.
        const heuristicRoles = selectRouteRoles(routes,Infinity,false);
        const role = normalizePreferredRouteRole(preferredRole);
        // A fourth device proposal must not evict all three existing options
        // before the scene pass resolves the unknown daylight on those roads.
        const shortLocalSet = routes.length > 3 && routes.length <= 5 && !constrained() &&
            routes.every(route => route.raw?.device && route.distanceMeters <= 16000 &&
                route.raw.geometry?.coordinates?.length <= 4000);
        const refineAllShortCandidates = (routes.length <= 3 || shortLocalSet) && routes.every(route => {
            const distance = Number(route && (route.distanceMeters ?? (route.raw && route.raw.distance)));
            return Number.isFinite(distance) && distance <= 30000;
        });
        // A conservative heuristic pass counts unknown daylight as exposed, so
        // its final shade role can legitimately remain the fastest route. Still
        // refine the best purpose-specific shade signal first; otherwise the
        // scene analysis needed to discover a shorter sunlit duration would be
        // delayed behind the baseline it is meant to challenge.
        const preferred = role === 'shade'
            ? (shadeCandidates.find(route => route.id !== fastest.id) || heuristicRoles.shade)
            : heuristicRoles[role];
        const otherPurpose = role === 'shade' ? heuristicRoles.glareFree : heuristicRoles.shade;
        const selected = [];
        const seen = new Set();
        // Expensive scenes are ordered for user value rather than OSRM array
        // order: the active purpose first, then its duration baseline, then
        // only alternatives that passed the detour/improvement noise guards.
        [preferred, fastest, otherPurpose, ...glareCandidates, ...shadeCandidates,
            ...(refineAllShortCandidates ? routes : [])].forEach(route => {
            if (route && !seen.has(route.id) && selected.length < maxCandidates) {
                seen.add(route.id);
                selected.push(route);
            }
        });
        return { fastest, glareCandidates, shadeCandidates, precisionCandidates: selected };
    }

    // A detour must provide a measurable purpose benefit before it can replace
    // the fastest route. These conservative thresholds are noise guards, not
    // medical protection claims: 30 seconds is a sampling/timing noise band,
    // 5 percentage points guards energy ties, and a 35% time increase is the
    // maximum acceptable detour.
    const MAX_ALTERNATIVE_DETOUR_RATIO = 1.35;
    const MIN_GLARE_IMPROVEMENT = 0.05;
    const MIN_SHADE_IMPROVEMENT = 0.05;
    const MIN_SOLAR_EXPOSURE_REDUCTION_PCT = 5;
    // Direct-sun duration is the primary user-facing shade objective. A
    // 30-second band prevents sampling/timing noise from selecting a detour;
    // within that band integrated direct energy is the tie-breaker.
    const SUNLIT_TIME_TIE_TOLERANCE_SEC = 30;
    const MIN_SUNLIT_TIME_REDUCTION_SEC = 30;

    const OSRM_ROUTE_CACHE_TTL_MS = 5 * 60 * 1000;
    const OSRM_ROUTE_CACHE_MAX = 12;
    const osrmRouteCache = new Map();

    function osrmRouteCacheKey(start, end, tollFree, heading) {
        return [Number(start.lat).toFixed(5), Number(start.lng).toFixed(5), Number(end.lat).toFixed(5), Number(end.lng).toFixed(5), end.source === 'user-pin' ? 'pin' : 'place', Number.isFinite(heading) && heading >= 0 ? Math.round(heading % 360) : 'none', tollFree ? 'toll-free' : 'standard'].join('|');
    }

    function routeDrivingQuality(route) {
        const steps = (route.legs || []).flatMap(leg => leg.steps || []);
        let uturns = 0, shortAccess = 0, complexTurns = 0, unnamedMeters = 0;
        steps.forEach((step, index) => {
            if (step.maneuver?.modifier === 'uturn') uturns++;
            if (/fork|merge|ramp|roundabout|rotary/.test(step.maneuver?.type || '') || /sharp/.test(step.maneuver?.modifier || '')) complexTurns++;
            if (index > 0 && index < steps.length - 1 && !String(step.name || '').trim()) unnamedMeters += Math.max(0, Number(step.distance) || 0);
            // Interior unnamed access segments are a complexity signal, not
            // proof of illegal/private access. Never remove the only route.
            if (index > 0 && index < steps.length - 2 && !String(step.name || '').trim() && step.distance > 0 && step.distance < 60) shortAccess++;
        });
        return { uturns, shortAccess, complexTurns, unnamedMeters };
    }

    function filterDrivingCandidates(routes, duration=route=>route.traffic?.duration||route.duration) {
        return routes.filter(candidate => {
            const quality = routeDrivingQuality(candidate);
            return !routes.some(other => {
                if (other === candidate || !Number.isFinite(duration(other)) || !Number.isFinite(other.distance)) return false;
                const better = routeDrivingQuality(other);
                // Remove a dominated, more awkward route only when another
                // returned route is both no longer and no slower. Necessary
                // U-turns and genuinely different time/distance tradeoffs stay.
                return duration(other) <= duration(candidate) && other.distance <= candidate.distance &&
                    better.uturns <= quality.uturns && better.shortAccess <= quality.shortAccess &&
                    (better.uturns < quality.uturns || better.shortAccess < quality.shortAccess);
            });
        });
    }

    // The driving filter has no sun information. Reserve one comparison for
    // a verified driving route rejected solely on unnamed links, within budget.
    function solarReserve(rawRoutes, retained, baseline, extraSeconds) {
        const duration = route => route.traffic?.duration || route.duration;
        const limit = Math.min(duration(baseline) + extraSeconds, duration(baseline) * MAX_ALTERNATIVE_DETOUR_RATIO);
        const accepted = new Set(retained);
        const options = rawRoutes.filter(route => !accepted.has(route) && !route.offline &&
            !route.traffic?.blocked && duration(route) <= limit && routeDrivingQuality(route).uturns === 0 &&
            !retained.some(other => areRoutesGeometricallySimilar(other, route)));
        options.sort((a, b) => duration(a) - duration(b) || a.distance - b.distance);
        return options[0];
    }

    function getCachedOsrmRoutes(key) {
        const entry = osrmRouteCache.get(key);
        if (!entry || entry.expiresAt <= Date.now()) { if (entry) osrmRouteCache.delete(key); return null; }
        osrmRouteCache.delete(key);
        osrmRouteCache.set(key, entry);
        return entry.routes.map(route => ({ ...route }));
    }

    function cacheOsrmRoutes(key, routes) {
        if (!key || !Array.isArray(routes) || !routes.length) return;
        osrmRouteCache.delete(key);
        osrmRouteCache.set(key, { routes: routes.map(route => ({ ...route })), expiresAt: Date.now() + OSRM_ROUTE_CACHE_TTL_MS });
        while (osrmRouteCache.size > OSRM_ROUTE_CACHE_MAX) osrmRouteCache.delete(osrmRouteCache.keys().next().value);
    }

    let shadeBatch=0;
    function constrained(){
        const styles=window.document?.body?.classList;
        return !!(styles?.contains('battery-saver-active')||styles?.contains('thermal-reduced'));
    }
    const testedLight=new WeakMap();
    function sensitivity(route){
        const a=route?.analyzed;
        if(!a||!window.SunPaths||!window.SolarPhysics?.birdClearSky)return null;
        if(testedLight.has(a))return testedLight.get(a);
        // Reproject the same seat at the shifted time. A longer journey alone
        // does not imply greater cabin exposure. Never age a tree into certainty.
        let vehicle=null;
        if(a.shadeEstimate?.seat)try{vehicle=JSON.parse(a.shadeEstimate.profile);}catch{}
        const check=window.SunPaths.sensitivity(a,(s,shift)=>{
            const date=new Date(+new Date(s.passTime)+1000*shift);
            const sun=SunCalc.getPosition(date,s.p1[0],s.p1[1],s.atmosphereOptions||{});
            const clear=window.SolarPhysics.birdClearSky(sun,date,s.atmosphereOptions||{});
            const forecast=forecastIrradianceAt(a.weatherProfile,s.p1,date,sun,clear);
            const light=forecast||(s.weather?s.irradiance:clear);
            if(sun.altitude<=0||light.dni<80)return {glare:0,direct:0};
            const shade=s.shadeSource==='tunnel'||Math.abs(shift)<=shadeLifetime(s)/1000?s.occlusionRatio:null;
            const glare=s.roadPitch&&window.RoadLight?.glare?
                window.RoadLight.glare(s.heading,sun,light,shade,s.roadPitch,s.terrainTrial).glareRisk:
                calculateSegmentGlare(s.heading,sun,light,shade);
            const cabin=window.ShadeExposure?.cabin(vehicle,s.heading,sun,s.roadPitch||0);
            return {glare,direct:(1-(shade||0))*Math.min(1,light.dni/600)*(1-(cabin?.blocked||0))};
        },route.passage,constrained()?null:window.SunPaths.signalShock?.(route));
        testedLight.set(a,check);
        return check;
    }

    function calculateRouteTradeoff(fastest, candidate) {
        const fastestDuration = routeDurationForSelection(fastest);
        const candidateDuration = routeDurationForSelection(candidate);
        const fastestAnalyzed = fastest && fastest.analyzed || {};
        const candidateAnalyzed = candidate && candidate.analyzed || {};
        const fastestGlare = glareMetrics(fastestAnalyzed);
        const candidateGlare = glareMetrics(candidateAnalyzed);
        const fastestExposure = routeSolarExposure(fastestAnalyzed);
        const candidateExposure = routeSolarExposure(candidateAnalyzed);
        const fastestSunlitTimeSec = routeSunlitTimeSeconds(fastest);
        const candidateSunlitTimeSec = routeSunlitTimeSeconds(candidate);
        const sunlitTimeReductionSec = fastestSunlitTimeSec - candidateSunlitTimeSec;
        const solarExposureReductionPct = fastestExposure > 0.00001 && directEvidence(candidateAnalyzed)
            ? ((fastestExposure - candidateExposure) / fastestExposure) * 100
            : 0;
        const tradeoff = {
            frictionSec:window.JourneyUpgrades?.friction?.(fastest,candidate)||0,
            detourRatio: fastestDuration > 0 && Number.isFinite(candidateDuration) ? candidateDuration / fastestDuration : Infinity,
            extraDurationSec: Number.isFinite(candidateDuration) && Number.isFinite(fastestDuration)
                ? Math.max(0, candidateDuration - fastestDuration) : Infinity,
            glareImprovement: (Number(fastestAnalyzed.avgGlareRisk) || 0) - (Number(candidateAnalyzed.avgGlareRisk) || 0),
            strongGlareSecondsSaved: fastestGlare.strongSeconds - candidateGlare.strongSeconds,
            continuousGlareSecondsSaved: fastestGlare.longestSeconds - candidateGlare.longestSeconds,
            glareBurdenSaved: fastestGlare.burden - candidateGlare.burden,
            // uvReductionPct is retained only for older UI/state consumers.
            // The value is broadband direct-solar energy reduction, not UV.
            uvReductionPct: Math.max(0, solarExposureReductionPct),
            solarExposureReductionPct: Math.max(0, solarExposureReductionPct),
            shadeImprovement: routeShadeMetric(candidateAnalyzed) - routeShadeMetric(fastestAnalyzed),
            fastestSunlitTimeSec,
            candidateSunlitTimeSec,
            sunlitTimeReductionSec,
            sunlitTimeReductionPct: fastestSunlitTimeSec > 0.5
                ? Math.max(0, (sunlitTimeReductionSec / fastestSunlitTimeSec) * 100) : 0
        };
        const a=sensitivity(fastest),b=sensitivity(candidate);
        if(a&&b){
            tradeoff.timingGlare=window.SunPaths.compare(a,b,'glareFree');
            tradeoff.timingShade=window.SunPaths.compare(a,b,'shade');
        }
        return tradeoff;
    }

    function isMeaningfulGlareAlternative(tradeoff) {
        if(tradeoff.frictionSec>0&&tradeoff.glareBurdenSaved+tradeoff.continuousGlareSecondsSaved<=tradeoff.frictionSec)return false;
        if(tradeoff.extraDurationSec>0&&tradeoff.timingGlare){
            const t=tradeoff.timingGlare;
            if(t.overcast||t.reversed||t.worstDelta < 0)return false;
        }
        return tradeoff.detourRatio <= MAX_ALTERNATIVE_DETOUR_RATIO &&
            // A small average gain must not buy a longer uninterrupted hazard.
            tradeoff.continuousGlareSecondsSaved >= -0.5 &&
            tradeoff.strongGlareSecondsSaved >= -0.5 &&
            tradeoff.glareBurdenSaved > 0 &&
            (tradeoff.glareImprovement >= MIN_GLARE_IMPROVEMENT ||
                (tradeoff.glareImprovement >= -0.02 && tradeoff.glareBurdenSaved > 0 &&
                    (tradeoff.strongGlareSecondsSaved >= 30 || tradeoff.continuousGlareSecondsSaved >= 30)));
    }

    // Experimental ranking cost, not a measured glare probability or ETA.
    // Penalize both total and uninterrupted strong-glare exposure so that a
    // short intense section is not hidden by a low whole-route mean.
    function glareMetrics(analyzed) {
        if(analyzed?.lightMetrics)return analyzed.lightMetrics;
        let total = 0, weighted = 0, strongSeconds = 0, longestSeconds = 0, run = 0;
        for (const segment of analyzed?.segments || []) {
            const seconds = Math.max(0, Number(segment.segmentDurationSec) || 0);
            if (!seconds) continue;
            const risk = Math.max(0, Math.min(1, Number(segment.glareRisk) || 0));
            total += seconds; weighted += risk * seconds;
            if (risk > .45) { strongSeconds += seconds; run += seconds; longestSeconds = Math.max(longestSeconds, run); }
            else run = 0;
        }
        const average = total > 0 ? weighted / total : Number(analyzed?.avgGlareRisk) || 0;
        const turns=window.GlareMotion?.turns(analyzed?.turnGeometry||analyzed?.segments||[])||{turnCount:0,turnCost:0};
        return { average, strongSeconds, longestSeconds, ...turns,
            burden: total > 0 ? weighted + strongSeconds + longestSeconds + turns.turnCost : average };
    }

    function compareGlareRoutes(a, b) {
        return glareMetrics(a.analyzed).burden - glareMetrics(b.analyzed).burden ||
            routeDurationForSelection(a) - routeDurationForSelection(b);
    }

    function glareAlternativeReason(routes, selected, budgetMinutes) {
        const fastest = routes?.fastest;
        if (!fastest || !selected || selected.id !== fastest.id) return 'alternative';
        const available = (routes.all || []).filter(r => r.id !== fastest.id && !r.traffic?.blocked);
        if (!available.length) return 'no-candidates';
        const cap = Math.max(0, Number(budgetMinutes) || 0) * 60;
        if (available.every(r => routeDurationForSelection(r) > routeDurationForSelection(fastest) * MAX_ALTERNATIVE_DETOUR_RATIO)) return 'ratio';
        const alternatives = available.filter(r => r.analysisMode === fastest.analysisMode && r.weatherMode === fastest.weatherMode);
        const inBudget=alternatives.filter(r=>routeDurationForSelection(r)<=routeDurationForSelection(fastest)+cap+.001);
        const held=inBudget.map(r=>r.tradeoff?.glareCheck?.status);
        if(held.includes('reversal'))return 'glare-reversal';
        if(held.includes('sensitive'))return 'glare-sensitive';
        if(held.includes('insufficient'))return 'glare-insufficient';
        const useful = alternatives.filter(r => isMeaningfulGlareAlternative(calculateRouteTradeoff(fastest, r)));
        if (useful.length && useful.every(r => routeDurationForSelection(r) > routeDurationForSelection(fastest) + cap)) return 'budget';
        if (available.every(r => routeDurationForSelection(r) > routeDurationForSelection(fastest) + cap + .001)) return 'over-limit';
        if (!alternatives.length) return 'incomparable';
        return 'no-improvement';
    }

    function shadeLifetime(segment) {
        // Low solar elevation makes shadow edges move quickly. Retain the
        // original ray timestamp. Do not age a tunnel like a moving shadow.
        return segment.occlusionRatio===1 && segment.shadeSource!=='tunnel'
            && segment.lowSun ? 30000 : 120000;
    }

    function canReuseGlareSnapshot(old, route, index, now, profile, fraction=0) {
        if (!old || old.analyzed !== route.analyzed || old.forecast !== route.remainingForecast || old.profile !== profile ||
            now < old.at || now-old.at >= 60000 || index < old.startIndex) return false;
        const forecast = old.segments[index], original = route.analyzed.segments[index];
        const source = original?.lightSpan ? window.RoadLight.current(original,fraction) : original;
        if(source?.lightSpan&&(index!==old.startIndex||source.lightKey!==forecast?.lightKey))return false;
        if (!forecast || !source || Math.abs(now-new Date(forecast.passTime).getTime()) >= 60000) return false;
        const shadeAt = new Date(source.occlusionAt || source.passTime).getTime();
        const shadeFresh = Number.isFinite(source.occlusionRatio) && Math.abs(now-shadeAt)<=shadeLifetime(source);
        return shadeFresh === Number.isFinite(forecast.occlusionRatio);
    }

    function refreshGlareSegments(segments, startIndex, fraction, at, weatherProfile, pace=1) {
        let elapsed = 0;
        return segments.map((segment, index) => {
            if (index < startIndex) return segment;
            if(index===startIndex&&segment.lightSpan)segment=window.RoadLight.current(segment,fraction);
            const seconds = Math.max(0, Number(segment.segmentDurationSec) || 0) * pace * (index === startIndex ? 1 - Math.max(0, Math.min(1, fraction || 0)) : 1);
            const passTime = new Date(at.getTime() + (elapsed + (index === startIndex ? 0 : seconds / 2)) * 1000);
            elapsed += seconds;
            const sun = SunCalc.getPosition(passTime, segment.p1[0], segment.p1[1], segment.atmosphereOptions || {});
            const clear = window.SolarPhysics.birdClearSky(sun, passTime, segment.atmosphereOptions || {});
            const forecast = forecastIrradianceAt(weatherProfile, segment.p1, passTime, sun, clear);
            // Do not extend the life of a shadow by repeatedly stamping it with
            // the refresh time. Its original ray time remains the reference.
            const shadeAt = new Date(segment.occlusionAt || segment.passTime).getTime();
            const shadeFresh = Number.isFinite(shadeAt) && Math.abs(passTime.getTime() - shadeAt) <= shadeLifetime(segment);
            const occlusion = shadeFresh && typeof segment.occlusionRatio === 'number' && Number.isFinite(segment.occlusionRatio) ? segment.occlusionRatio : null;
            const irradiance = forecast || clear;
            return { ...segment, shadeFresh, sunAltitude:sun.altitude, sunAzimuth:sun.azimuth, passTime, occlusionAt: shadeAt, irradiance, occlusionRatio: occlusion,
                confirmedShade: occlusion === 1, shadeState: occlusion === null ? 'uncertain' : segment.shadeState,
                ...(segment.lightSpan?window.RoadLight.glare:window.SolarPhysics.drivingGlare)(segment.heading, sun, irradiance, occlusion,segment.roadPitch,segment.terrainTrial) };
        });
    }

    function isMeaningfulShadeAlternative(tradeoff) {
        if(tradeoff.extraDurationSec>0&&(tradeoff.timingShade?.overcast||tradeoff.timingShade?.reversed||
            !tradeoff.timingShade?.recast&&tradeoff.timingShade?.worstDelta < -5))return false;
        if (tradeoff.detourRatio > MAX_ALTERNATIVE_DETOUR_RATIO) return false;
        if (tradeoff.sunlitTimeReductionSec >= MIN_SUNLIT_TIME_REDUCTION_SEC) return true;
        const sunlitTimeIsTied = Math.abs(tradeoff.sunlitTimeReductionSec) <= SUNLIT_TIME_TIE_TOLERANCE_SEC;
        return sunlitTimeIsTied && tradeoff.solarExposureReductionPct >= MIN_SOLAR_EXPOSURE_REDUCTION_PCT;
    }

    function isPromisingShadePrecisionCandidate(tradeoff) {
        return tradeoff.detourRatio <= MAX_ALTERNATIVE_DETOUR_RATIO &&
            (isMeaningfulShadeAlternative(tradeoff) ||
                tradeoff.solarExposureReductionPct >= MIN_SOLAR_EXPOSURE_REDUCTION_PCT ||
                tradeoff.shadeImprovement >= MIN_SHADE_IMPROVEMENT);
    }

    function nightOnly(routes){
        return routes.length>0&&routes.every(r=>r.analyzed?.segments?.length&&
            r.analyzed.segments.every(s=>Number.isFinite(s.sunAltitude)&&s.sunAltitude<=0));
    }
    function selectRouteRoles(routes, maxExtraSeconds = Infinity, recommend = true) {
        if (!Array.isArray(routes) || routes.length === 0) return { fastest: null, glareFree: null, shade: null };
        const dark=nightOnly(routes);
        const effort=r=>window.JourneyUpgrades?.complexity?.(r)?.score||0;
        const fastest = stableSortRoutes(routes, (a, b) => routeDurationForSelection(a) - routeDurationForSelection(b) ||
            (dark?(effort(a)-effort(b)||a.distanceMeters-b.distanceMeters):0))[0];
        const alternatives = routes.filter(route => route.id !== fastest.id);
        sensitivity(fastest);
        fastest.tradeoff = {
            detourRatio: 1,
            extraDurationSec: 0,
            glareImprovement: 0,
            uvReductionPct: 0,
            solarExposureReductionPct: 0,
            shadeImprovement: 0,
            fastestSunlitTimeSec: routeSunlitTimeSeconds(fastest),
            candidateSunlitTimeSec: routeSunlitTimeSeconds(fastest),
            sunlitTimeReductionSec: 0,
            sunlitTimeReductionPct: 0
        };
        const scored = alternatives.map(route => {
            const tradeoff=calculateRouteTradeoff(fastest,route);
            route.tradeoff=tradeoff;
            return {route,tradeoff};
        });
        if(dark)return {fastest,glareFree:fastest,shade:fastest,night:true,solarAlternatives:{glareFree:[],shade:[]}};
        const eligibleGlare = scored.filter(item => isMeaningfulGlareAlternative(item.tradeoff))
            .sort((a,b) => (b.tradeoff.glareBurdenSaved+b.tradeoff.continuousGlareSecondsSaved) -
                (a.tradeoff.glareBurdenSaved+a.tradeoff.continuousGlareSecondsSaved) + bumpBurden(a.route)-bumpBurden(b.route) ||
                a.tradeoff.extraDurationSec - b.tradeoff.extraDurationSec)
            .map(item => item.route);
        const ranked = window.GlareContext?.rank(fastest,eligibleGlare) ?? eligibleGlare;
        const glareFree = ranked.filter(route=>{
            if(!recommend||!window.RouteComparison?.glareCheck||!route.tradeoff.extraDurationSec)return true;
            const check=window.RouteComparison.glareCheck(fastest,route);
            route.tradeoff.glareCheck=check;
            return check.status==='stable';
        });
        const allowed = route => routeDurationForSelection(route) <= routeDurationForSelection(fastest) + maxExtraSeconds + .001;
        const shade = scored.filter(({route,tradeoff:t})=>{
            if(t.detourRatio>MAX_ALTERNATIVE_DETOUR_RATIO)return false;
            const check=window.ShadeExposure?.comparison?.(fastest,route);
            if(check)t.shadeCheck=check;
            // An unavailable direct-sun estimate must never look like zero
            // seconds of exposure. Keep the older energy-only cache format.
            if(!sunlitEvidence(fastest.analyzed)||!sunlitEvidence(route.analyzed))return false;
            const margin=check?.marginSec;
            if(t.extraDurationSec>0&&(t.timingShade?.cloudDelta < -5||t.timingShade?.queueDelta < -5))return false;
            const pair=check?.tier==='aerial'&&window.ShadeExposure?.paired?.(fastest,route);
            if(pair&&t.timingShade&&!t.timingShade.overcast){
                // Require a positive margin on both sides to overturn a veto.
                if(Math.min(...pair.savings)>=10&&margin>=MIN_SUNLIT_TIME_REDUCTION_SEC)
                    t.timingShade={...t.timingShade,...pair,recast:true};
                else if(Math.min(...pair.savings)<=0)return false;
            }
            const baseline=isMeaningfulShadeAlternative(t);
            // A cooler detour should not introduce a long new stretch of
            // strong forward glare. Keep it available for manual comparison.
            if(t.extraDurationSec>0&&(t.continuousGlareSecondsSaved< -15||t.strongGlareSecondsSaved< -30)){
                t.shadeGuard='strong-glare';
                return false;
            }
            if(t.extraDurationSec>0&&t.timingShade&&!t.timingShade.overcast&&
                t.timingShade.worstDelta<0&&t.sunlitTimeReductionSec>0){
                t.shadeGuard='timing';
                return false;
            }
            if(t.frictionSec>0&&t.extraDurationSec>0&&Math.max(t.sunlitTimeReductionSec,margin??0)<=t.frictionSec)return false;
            if(!Number.isFinite(margin))return baseline;
            if(t.extraDurationSec>0&&(t.timingShade?.overcast||t.timingShade?.reversed||
                !t.timingShade?.recast&&t.timingShade?.worstDelta < -5))return false;
            if(check.status==='stable')t.weightedSunSaved=check.savedSec;
            // Do not exchange a large rise in unshielded exposure for a tentative shadow.
            if(check.savedSec < -SUNLIT_TIME_TIE_TOLERANCE_SEC)return false;
            return baseline||(margin>=MIN_SUNLIT_TIME_REDUCTION_SEC&&t.sunlitTimeReductionSec>=0);
        }).map(item=>item.route);
        // The same ranked list serves later budget changes. Apply the cap
        // only at selection, never as a persistent tie-breaker.
        const common=shade[0]?.tradeoff.shadeCheck?.tier;
        const comparable=common&&shade.every(r=>r.tradeoff.shadeCheck?.tier===common);
        shade.sort((a,b)=>{
            if(comparable){
                const delta=b.tradeoff.shadeCheck.marginSec-a.tradeoff.shadeCheck.marginSec+
                    bumpBurden(a)-bumpBurden(b)+(a.tradeoff?.frictionSec||0)-(b.tradeoff?.frictionSec||0);
                if(Math.abs(delta)>SUNLIT_TIME_TIE_TOLERANCE_SEC)return delta;
            }
            return compareShadeRoutes(a,b);
        });
        return { fastest, glareFree: glareFree.find(allowed) || fastest, shade: shade.find(allowed) || fastest,
            solarAlternatives: { glareFree, shade } };
    }

    function applyExposureReductions(fastestRoute, glareFreeRoute, shadeRoute, dateObj, start, others = []) {
        if (!fastestRoute) return;
        const baseSolarExposure = routeSolarExposure(fastestRoute.analyzed);
        const sunPos = SunCalc.getPosition(dateObj, start.lat, start.lng);
        const hasDirectSolar = calculateSolarUvIntensity(sunPos.altitude) > 0 || baseSolarExposure > 0.0001;
        fastestRoute.uvReductionPct = 0;
        fastestRoute.solarExposureReductionPct = 0;
        fastestRoute.isNight = !hasDirectSolar;
        new Set([glareFreeRoute, shadeRoute, ...others]).forEach(route => {
            if (!route) return;
            if (!hasDirectSolar) {
                route.uvReductionPct = 0;
                route.solarExposureReductionPct = 0;
                route.isNight = true;
            } else if (route.id === fastestRoute.id) {
                route.uvReductionPct = 0;
                route.solarExposureReductionPct = 0;
                route.isNight = false;
            } else if (baseSolarExposure > 0.00001 && directEvidence(route.analyzed)) {
                const diffPct = ((baseSolarExposure - routeSolarExposure(route.analyzed)) / baseSolarExposure) * 100;
                route.uvReductionPct = diffPct >= 1 ? Math.min(99, Math.round(diffPct)) : 0;
                route.solarExposureReductionPct = route.uvReductionPct;
                route.isNight = false;
            } else {
                route.uvReductionPct = 0;
                route.solarExposureReductionPct = 0;
                route.isNight = false;
            }
        });
    }

    function sceneFallbackReason(error) {
        const explicitCode = String(error && error.code || '').trim();
        if (explicitCode) return explicitCode;
        const message = String(error && error.message || '').toLowerCase();
        if (message.includes('abort') || message.includes('cancel')) return 'SCENE_REQUEST_ABORTED';
        if (message.includes('timeout')) return message.includes('dem') ? 'DEM_FAILURE' : 'SCENE_PACK_DOWNLOAD_TIMEOUT';
        if (message.includes('range') || message.includes('bbox') || message.includes('250')) return 'ROUTE_TOO_LONG';
        if (message.includes('checksum')) return 'SCENE_PACK_CHECKSUM_FAILURE';
        if (message.includes('decompress') || message.includes('worker')) return 'SCENE_DECOMPRESS_FAILURE';
        return 'SCENE_DATA_UNAVAILABLE';
    }

    function createRoleRouteView(route, analyzed, mode, fallbackReason = null) {
        const analyzedCoverage = analyzed && analyzed.sceneCoverage;
        const retainedCoverage = route.sceneCoverage;
        const view = Object.assign({}, route, {
            analyzed,
            analysisMode: mode,
            analysisTier: analyzed && analyzed.analysisTier || mode,
            weatherMode: analyzed && analyzed.weatherMode || 'clear-sky-fallback',
            weatherCoverage: analyzed && Number(analyzed.weatherCoverage) || 0,
            weatherRetrievedAt: analyzed && analyzed.weatherRetrievedAt || null,
            weatherResolutionMinutes: analyzed && analyzed.weatherResolutionMinutes || null,
            weatherSource: analyzed && analyzed.weatherSource || 'bird-clear-sky',
            fallbackReason: mode === 'heuristic' ? (fallbackReason || route.fallbackReason || null) : null,
            // A heuristic comparison tier may still have useful partial-scene
            // diagnostics. Prefer that retained coverage instead of masking it
            // with the empty coverage attached to the initial heuristic pass.
            sceneCoverage: mode === 'heuristic'
                ? (retainedCoverage || analyzedCoverage)
                : (analyzedCoverage || retainedCoverage),
            sceneSource: analyzed && analyzed.sceneSource ? analyzed.sceneSource : route.sceneSource
        });
        if (route.sceneAnalysis) view.sceneAnalysis = route.sceneAnalysis;
        return view;
    }

    // Once the baseline is ready, score every route with matching evidence,
    // including candidates originally refined for a different preference.
    function comparisonViews(routes, fastest, processedResults) {
        const processed = new Map(processedResults.map(result => [result.route.id, result]));
        const baseline = processed.get(fastest.id);
        const refined = baseline?.ready && baseline.refinedAnalyzed;
        const fallback = processedResults.find(result => !result.ready)?.fallbackReason || 'SCENE_REFINEMENT_INCOMPLETE';
        const comparable = [];
        const all = routes.map(route => {
            const result = processed.get(route.id);
            const analysis = result?.ready && result.refinedAnalyzed;
            if (refined && (!analysis || analysis.analysisMode !== refined.analysisMode ||
                analysis.weatherMode !== refined.weatherMode)) return route;
            const view = createRoleRouteView(route, refined ? analysis : route.analyzed,
                refined ? refined.analysisMode : 'heuristic', refined ? result.fallbackReason : fallback);
            comparable.push(view);
            return view;
        });
        return { all, comparable, ready: !!refined, fallbackReason: refined ? null : fallback };
    }

    async function mapWithConcurrency(items, concurrency, worker, signal) {
        const values = Array.isArray(items) ? items : [];
        if (!values.length) return [];
        const limit = Math.max(1, Math.min(values.length, Number(concurrency) || 2));
        let cursor = 0;
        const results = new Array(values.length);
        async function consume() {
            while (true) {
                if (signal && signal.aborted) throw createAbortError();
                const index = cursor++;
                if (index >= values.length) return;
                results[index] = await worker(values[index], index);
            }
        }
        await Promise.all(Array.from({ length: limit }, consume));
        return results;
    }

    function allowStaticTiming(raw){
        // Fresh device edges have base travel + geometric turn penalties.
        // Saved itineraries can already contain priced waits; never reprice those.
        if(raw.timingApplied||(raw.offline&&!raw.device))return false;
        const t=raw.traffic;
        return !(t?.coverage>0)||!!(t.coverage<1&&t.observedRanges?.length&&t.steps?.length);
    }
    async function analyzeRawRoute(rawRoute, idx, dateObj, timeOfDayAdjustment, signal, initial, weatherProfile=null,precomputed=null,shadeContext=null,quote=null) {
        if (signal?.aborted) throw createAbortError();
        const baseDuration = Number(rawRoute.duration) || 0;
        let liveDuration = Math.round((rawRoute.traffic?.duration || baseDuration) * timeOfDayAdjustment);
        let routeSteps = null;
        const maneuvers = [];
        if (Array.isArray(rawRoute.legs) && rawRoute.legs.length > 0) {
            routeSteps = [];
            let cumulativeStepDist = 0;
            for (const [legIndex,leg] of rawRoute.legs.entries()) {
                let previousStep;
                for (const step of leg.steps || []) {
                    routeSteps.push(step);
                    const intermediateArrival = step.maneuver?.type === 'arrive' && legIndex < rawRoute.legs.length-1;
                    if (step.maneuver && step.maneuver.type !== 'depart' && !intermediateArrival) {
                        maneuvers.push({
                            type: step.maneuver.type, modifier: step.maneuver.modifier || '',
                            location: step.maneuver.location, bearingBefore: step.maneuver.bearing_before,
                            bearingAfter: step.maneuver.bearing_after, name: step.name || '', ref: step.ref || '',
                            exits: step.exits || null, destinations: step.destinations || null, exit: step.maneuver.exit || null,
                            ...(/roundabout|rotary/.test(step.maneuver.type) ? {
                                drivingSide: step.driving_side,
                                circleShape: step.geometry?.coordinates?.slice(0, 48)
                            } : {}),
                            distance: step.distance, duration: step.duration, cumulativeDistance: cumulativeStepDist,
                            junction: step.intersections?.[0]?.bearings ? step.intersections[0] : null,
                            approachJunction: previousStep?.intersections?.length>1 ? previousStep.intersections.at(-1) : null,
                            lanes: window.RouteState ? window.RouteState.maneuverLaneGuidance(step) : null
                        });
                    }
                    cumulativeStepDist += Number(step.distance) || 0;
                    previousStep=step;
                }
            }
        }
        if(window.MovingRecovery&&routeSteps&&!rawRoute.offline){
            const hints=window.MovingRecovery.forks({routeSteps,maneuvers});
            if(hints.length){maneuvers.push(...hints);maneuvers.sort((a,b)=>a.cumulativeDistance-b.cumulativeDistance);}
        }
        const allow=allowStaticTiming(rawRoute);
        const timing=precomputed||(window.RoadTiming||window.RoadControls)?.plan(rawRoute.geometry.coordinates,routeSteps,baseDuration,dateObj,allow,rawRoute.traffic);
        if (rawRoute.traffic?.coverage > 0 && rawRoute.traffic.steps?.length) routeSteps = rawRoute.traffic.steps;
        if(timing?.extra){
            routeSteps=timing.steps;
            liveDuration+=Math.round(timing.extra);
        }
        // The HUD applies its reserve once. All solar tiers share one
        // passage clock for traffic, signals and opted-in personal timing.
        const skeleton={raw:rawRoute,routeSteps,controls:timing?.controls||[],durationSec:liveDuration,
            distanceMeters:Number(rawRoute.distance)||0,traffic:rawRoute.traffic,offline:!!rawRoute.offline,
            staticTiming:allow,timeBreakdown:timing?.breakdown,controlSeconds:Math.round(timing?.breakdown?.controlSec??timing?.extra??0),
            analyzed:{coordinates:rawRoute.geometry.coordinates}};
        const passage=quote && window.EtaProgress?.passage?.(skeleton,quote(skeleton)) ||
            {durationSec:liveDuration,steps:routeSteps};
        // A second traffic evaluation can change per-step timing even when
        // total ETA stays equal. Only reuse the original, unchanged step list.
        const reuse = initial && (initial.analyzed?.weatherProfile||null)===weatherProfile && initial.durationSec === liveDuration && initial.passage?.durationSec===passage.durationSec &&
            (initial.passage.steps===passage.steps||passage.steps===routeSteps&&initial.passage.steps===initial.routeSteps) &&
            (initial.routeSteps === routeSteps || (routeSteps && routeSteps.length === initial.routeSteps?.length &&
                routeSteps.every((step, i) => step === initial.routeSteps[i])));
        const analyzed = reuse ? initial.analyzed :
            await analyzeRouteSegmentsAsync(rawRoute.geometry.coordinates, dateObj, passage.durationSec, passage.steps, null, signal, {weatherProfile,shadeContext});
        return {
            id: createRouteIdentity(rawRoute, idx), candidateIndex: idx, raw: rawRoute, passage,
            distanceMeters: Number(rawRoute.distance) || 0, durationSec: liveDuration,
            baseDurationSec: baseDuration, staticTiming:allow, controls:timing?.controls||[], timeBreakdown:timing?.breakdown, controlSeconds:Math.round(timing?.breakdown?.controlSec??timing?.extra??0), traffic: rawRoute.traffic || null, offline: !!rawRoute.offline, analyzed, maneuvers, routeSteps, arrivalAccess: rawRoute.arrivalAccess,
            analysisMode: 'heuristic', weatherMode: analyzed.weatherMode, sceneCoverage: analyzed.sceneCoverage, sceneSource: analyzed.sceneSource
        };
    }

    function buildHeuristicProgressResult(analyzedRoutes, timeOfDayAdjustment, dateObj, start, maxExtraSeconds = Infinity) {
        if (!analyzedRoutes.length) return null;
        // Apply the same detour/improvement gates to the immediate heuristic
        // result as the final result. Tiny floating-point differences must not
        // recommend a visibly slower route with no meaningful user benefit.
        const { fastest, glareFree, shade, solarAlternatives } = selectRouteRoles(analyzedRoutes, maxExtraSeconds);
        applyExposureReductions(fastest, glareFree, shade, dateObj, start, analyzedRoutes);
        return {
            solarAlternatives,
            timeOfDayAdjustment,
            analysisMode: 'heuristic',
            // The first result is intentionally lightweight and may be
            // rendered while scene/DEM enrichment continues in the
            // background.  Consumers can distinguish it from the final
            // callback without guessing from analysisMode alone.
            analysisPhase: 'heuristic-initial',
            enrichmentPending: true,
            routeCandidates: analyzedRoutes.map(route => route.raw),
            routes: { fastest, glareFree, shade, all: analyzedRoutes }
        };
    }

    // Integrate sustained forward glare over distance, independent of vertex density.
    // Reuse the direct preview so no new ephemeris or network work blocks first paint.
    function glareInterval(segments){
        let dist=0, best=null, run=null;
        for(const s of segments||[]){
            const meters=Number(s.distanceMeters??s.distance??(s.p1&&s.p2?calculateDistanceMeters(...s.p1,...s.p2):0));
            if(!Number.isFinite(meters)||meters<=0)continue;
            if(s.glareRisk>.45&&s.segmentDurationSec>0){
                run ||= {start:dist,seconds:0,weight:0};
                run.seconds+=s.segmentDurationSec;
                run.weight+=s.glareRisk*s.segmentDurationSec;
                if(run.seconds>=20&&(!best||run.weight>best.weight))best={...run,end:dist+meters};
            }else run=null;
            dist+=meters;
        }
        return best && dist > 0 ? {start:best.start/dist, end:best.end/dist} : null;
    }

    function glareCorridor(segments) {
        const interval = glareInterval(segments);
        return interval ? (interval.start + interval.end) / 2 : null;
    }

    function buildExplorationViaPoints(rawRoute, fraction = .5) {
        // Stay near the actual road corridor rather than the straight OD chord.
        const coordinates = rawRoute && rawRoute.geometry && rawRoute.geometry.coordinates;
        if (!Array.isArray(coordinates) || coordinates.length < 2) return [];
        const lengths = coordinates.slice(1).map((point, i) =>
            calculateDistanceMeters(coordinates[i][1], coordinates[i][0], point[1], point[0]));
        const total = lengths.reduce((a, b) => a + b, 0);
        if (!Number.isFinite(total) || total < 100) return [];
        let walked = 0;
        let i = 0;
        const target = total * Math.max(.2, Math.min(.8, fraction));
        while (i < lengths.length - 1 && walked + lengths[i] < target) walked += lengths[i++];
        const t = lengths[i] ? (target - walked) / lengths[i] : 0;
        const a = coordinates[i], b = coordinates[i + 1];
        const lat = a[1] + (b[1] - a[1]) * t;
        const lng = a[0] + (b[0] - a[0]) * t;
        const cosLat = Math.max(0.01, Math.cos(lat * Math.PI / 180));
        const dx = (b[0] - a[0]) * cosLat, dy = b[1] - a[1];
        const norm = Math.hypot(dx, dy);
        if (!norm) return [];
        const offset = Math.min(1200, Math.max(120, total * 0.12)) / 111320;
        return [-1, 1].map(sign => ({ lat: lat + sign * dx / norm * offset,
            lng: lng - sign * dy / norm * offset / cosLat })).filter(point =>
                Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180);
    }

    async function fetchAndAnalyzeRoutes(start, end, dateObj, isTollFreeOnly = false, options = {}) {
        // Let OSRM decide whether a long-distance route is connected. A
        // straight-line threshold incorrectly rejected valid continental
        // drives before the routing service was even asked.
        if (!areValidRouteCoordinates(start, end)) {
            throw createApiError('INVALID_COORDINATES', 'routeNetworkError', 'Start/end coordinates are invalid');
        }

        const timeOfDayAdjustment = getTimeOfDayAdjustment(dateObj);
        const allowance=routes=>{
            if(!options.detourLimit||!routes?.length)return Number.isFinite(options.maxExtraSeconds)?Math.max(0,options.maxExtraSeconds):Infinity;
            return Math.max(0,options.detourLimit(Math.min(...routes.map(routeDurationForSelection)))||0);
        };
        
        const routeCacheKey = osrmRouteCacheKey(start, end, isTollFreeOnly, options.startHeading);
        // Bounded, location-free diagnostics travel with each stage. Decisions
        // are persisted only by the user-enabled validation recorder.
        const startedAt=Date.now();
        const audit={source:'supplied',device:'not-requested',network:0,generated:0,
            probePool:0,probed:0,accepted:0,results:[]};
        const snapshot=()=>({...audit,results:audit.results.slice(),elapsedMs:Math.max(0,Date.now()-startedAt)});
        let progressEmitted = false;
        const initialByGeometry = new Map();
        const tollAllowed = route => !isTollFreeOnly || !routeContainsToll(route);
        function cachedWeather(routes){
            if(options.disableWeatherRefinement)return null;
            return window.WeatherRadiation?.cachedForRoutes?.(routes,dateObj)||null;
        }
        async function commonAnalysis(routes,profile,prior){
            const analyze=p=>Promise.all(routes.map((r,i)=>analyzeRawRoute(r,i,dateObj,timeOfDayAdjustment,
                options.signal,prior?.get(r.geometry.coordinates),p,costCache.get(r),null,options.passageQuote)));
            const batch=await analyze(profile);
            if(profile&&batch.some(r=>r.weatherMode!=='forecast'))return analyze(null);
            return batch;
        }
        const exclusions=(all,kept,filtered=kept,min=Infinity)=>all.filter(r=>!kept.includes(r)).map(raw=>({
            raw,reason:raw.traffic?.blocked?'closure':!tollAllowed(raw)?'toll':!filtered.includes(raw)?'dominated':
                projectedTime(raw)>min*1.6?'detour-limit':'similar-geometry'
        }));
        // Use the street and junction costs before pruning, not only after a
        // potentially better candidate has been discarded by raw profile time.
        const revision=()=>[window.RoadControls?.revision,window.TypicalTraffic?.revision].join('/');
        let costCache=new WeakMap(),costRevision=revision();
        const canWarmHistory=()=>window.TypicalTraffic&&options.viaRequestBudget!==0&&
            !Number.isFinite(options.startHeading)&&!options.comparisonRoute&&!options.signal?.aborted&&
            !constrained();
        const warmHistory=line=>canWarmHistory()
            ? Promise.resolve().then(()=>window.TypicalTraffic.warm(line,dateObj)).catch(()=>{}) : null;
        function projectedTime(raw){
            if(!allowStaticTiming(raw)||!window.RoadTiming||!raw.legs?.length)
                return raw.traffic?.duration||raw.duration;
            // A static cell can finish loading between preview and final scoring.
            if(costRevision!==revision()){
                costRevision=revision();
                costCache=new WeakMap();
            }
            if(!costCache.has(raw)){
                const steps=raw.legs.flatMap(l=>l.steps||[]);
                costCache.set(raw,window.RoadTiming.plan(raw.geometry.coordinates,steps,raw.duration,dateObj,true,raw.traffic));
            }
            return (raw.traffic?.duration||raw.duration)+Math.round(costCache.get(raw)?.extra||0);
        }
        const emitInitial = async candidates => {
            const eligible = filterDrivingCandidates(candidates.filter(route => !route.traffic?.blocked && tollAllowed(route)),projectedTime);
            if (!eligible.length) return;
            if (options.onRoadPreview && !options.signal?.aborted) {
                const fastest = eligible.reduce((a, b) => projectedTime(a) <= projectedTime(b) ? a : b);
                options.onRoadPreview(fastest.geometry.coordinates);
            }
            const analyzed = await commonAnalysis(eligible,cachedWeather(eligible));
            for (const route of analyzed) initialByGeometry.set(route.raw.geometry.coordinates, route);
            const progress = buildHeuristicProgressResult(analyzed, timeOfDayAdjustment, dateObj, start, allowance(analyzed));
            if (progress) { progress.search=snapshot();progress.exclusions=exclusions(candidates,eligible);await options.onProgress(progress); progressEmitted = true; }
        };
        async function checkTraffic(candidates){
            // Load static cells in parallel with traffic. Never delay an urgent reroute.
            const lines=candidates.map(r=>r.geometry.coordinates);
            const loading=window.RoadControls?.preload(lines,options.signal);
            const history=!candidates.some(r=>r.offline)&&canWarmHistory()?warmHistory(lines.flat()):null;
            const checked=await checkFeeds(candidates);
            // Share the existing preview budget. A timeout leaves the profile usable.
            if(!options.recovery&&(loading||history)&&!Number.isFinite(options.startHeading))
                await Promise.race([Promise.all([loading,history]),new Promise(r=>setTimeout(r,350))]);
            return checked;
        }
        const checkFeeds = async candidates => {
            if (!window.PublicTraffic) return candidates;
            const coordinates=candidates.flatMap(r=>r.geometry.coordinates);
            const offline=(typeof navigator!=='undefined'&&navigator.onLine===false)||candidates.some(r=>r.offline);
            if((options.recovery||offline)&&PublicTraffic.snapshot){
                const cached=PublicTraffic.snapshot(coordinates);
                if(!offline&&cached.refresh&&!audit.feedPending){
                    audit.feedPending=true;
                    PublicTraffic.load(coordinates).then(feeds=>{
                        if(!options.signal?.aborted)options.onTrafficRefresh?.(feeds);
                    }).catch(()=>{ /* a later regular refresh can retry */ }).finally(()=>{audit.feedPending=false;});
                }
                return candidates.map(raw=>{
                    const traffic=PublicTraffic.evaluate(raw,cached.feeds);
                    return {...raw,traffic:traffic.blocked||!offline?traffic:null};
                });
            }
            if(offline)return candidates.map(raw=>raw.traffic?({...raw,traffic:null}):raw);
            const feeds = await PublicTraffic.load(coordinates);
            if (options.signal?.aborted) throw createAbortError();
            return candidates.map(raw => ({ ...raw, traffic: PublicTraffic.evaluate(raw, feeds) }));
        };
        // Re-evaluate at receipt and once more after analysis. One optional
        // connected probe can replace an already missed first turn.
        async function movingCandidates(candidates){
            const ctx=options.moving;
            if(!ctx)return candidates;
            const permitted=r=>!r.traffic?.blocked&&tollAllowed(r);
            const grade=r=>ctx.check(r,Date.now());
            const base=candidates.filter(permitted);
            if(!base.length)return candidates;
            const safe=base.filter(r=>grade(r).allowed);
            const best=safe.slice().sort((a,b)=>projectedTime(a)-projectedTime(b))[0];
            const difficult=!best||grade(best).risk>=25||grade(best).repeat;
            let all=candidates.slice();
            if(!options.precisionRefresh&&difficult&&!base.some(r=>r.offline||r.device)&&!options.signal?.aborted&&
               (typeof navigator==='undefined'||navigator.onLine!==false)&&
               (!best||!constrained())){
                // Don't hold a verified route for a speculative request that
                // cannot leave the shared queue within its 700 ms deadline.
                const noSlot=best&&window.RouteDetours?.routingFetch?.nextSlotMs?.()>=700;
                if(noSlot)options.onMoving?.({phase:'probe-skipped',reason:'rate-limit'});
                const probe=!noSlot&&ctx.probe(best||base[0],Date.now());
                if(probe){
                    const coords=[probe.start,probe.hint,[end.lng,end.lat]].map(p=>p.map(n=>n.toFixed(6)).join(',')).join(';');
                    const url='https://router.project-osrm.org/route/v1/driving/'+coords+
                        '?overview=full&geometries=geojson&continue_straight=true&steps=true&bearings='+
                        Math.round(probe.heading)+',55;;'+(isTollFreeOnly?'&exclude=toll':'');
                    let added=0;
                    try{
                        audit.network++;
                        const res=await fetchJsonWithTimeout(url,{signal:options.signal,timeoutMs:best?700:2200,urgent:!best});
                        const wp=res?.waypoints;
                        if(wp?.length===3&&Number.isFinite(wp[1].distance)&&wp[1].distance<=18&&
                           wp[0]?.location&&window.MovingRecovery.dist(probe.start,wp[0].location)<=25){
                            const extra=(res.routes||[]).filter(r=>r.geometry?.coordinates?.length>1&&
                                r.legs?.length===2&&r.legs[0].distance<=probe.radius+165&&
                                r.distance<=Math.max(1.45*base[0].distance,base[0].distance+500));
                            for(const r of extra){assignRoadDestination(r,wp,end.source==='user-pin');r.recoveryProbe=probe.type;}
                            if(extra.length){all.push(...await checkTraffic(extra));added=extra.length;}
                        }
                    }catch(e){if(options.signal?.aborted)throw createAbortError();}
                    options.onMoving?.({phase:'probe',kindOfProbe:probe.type,radiusM:probe.radius,added});
                }
            }
            if(options.signal?.aborted)throw createAbortError();
            const kept=[],rejected=[];
            for(const r of all){
                if(!permitted(r)){kept.push(r);continue;}
                const score=grade(r);
                options.onMoving?.({phase:'response',...score,probe:r.recoveryProbe||null},r);
                if(score.allowed)kept.push(r);else rejected.push({raw:r,reason:score.reason});
            }
            if(rejected.length)options.onExcluded?.(rejected);
            if(!kept.some(permitted))throw Object.assign(new Error('Wait for a forward route'),{movingHold:true});
            return kept;
        }
        let searchTiles;
        let rawCandidates = Array.isArray(options.candidates) && options.candidates.length
            ? options.candidates.filter(route => route && route.geometry && Array.isArray(route.geometry.coordinates))
            : (options.reuseOsrmCache === true ? getCachedOsrmRoutes(routeCacheKey) : null);
        let checkedDevice=false;
        const deviceRoutes=plan=>plan.routes.filter(r=>r.device&&r.geometry?.coordinates?.length>1&&
            r.legs?.[0]?.steps?.length&&r.duration>0&&tollAllowed(r)).map(r=>{
                const copy={...r,offline:typeof navigator!=='undefined'&&navigator.onLine===false};
                assignRoadDestination(copy,plan.waypoints,end.source==='user-pin');
                return copy;
            });
        if(rawCandidates){
            audit.source=options.candidates?.length?'supplied':'cache';
            if(options.localWaypoints&&options.recovery&&options.candidates?.length){
                rawCandidates=deviceRoutes({routes:rawCandidates,waypoints:options.localWaypoints});
                audit.source='device';audit.device='rechecked';
            }
            audit.generated=rawCandidates.length;
        }else if(options.deviceFirst!==false&&window.RoadPack?.devicePlan){
            // A complete road graph can serve a route without an OSRM request.
            // Do not wait for a pack download or start one on an urgent diversion.
            const pack=window.RoadPack;
            const online=typeof navigator==='undefined'||navigator.onLine!==false;
            if(options.signal?.aborted)throw createAbortError();
            // Offline, preserve a matching prepared journey (including its
            // remaining turns) before proposing a fresh route through the area.
            const prepared=!online&&pack.savedRoute?.(start,end,{heading:options.startHeading,tollFree:isTollFreeOnly});
            if(prepared){
                assignRoadDestination(prepared,[{location:prepared.geometry.coordinates[0]},
                    {location:prepared.geometry.coordinates.at(-1)}],end.source==='user-pin');
                rawCandidates=[prepared];
                audit.device='prepared';audit.source='offline';audit.generated=1;
            }else if(online&&constrained()&&!(options.recovery&&pack.warmCoverage?.(start,end)))audit.device='resource-limit';
            else if(pack.canPlanDevice&&!pack.canPlanDevice(start,end)){
                audit.device='no-coverage';
                if(pack.deviceEligibility)audit.deviceEligibility=pack.deviceEligibility(start,end);
                audit.roadCache=pack.auto?.enabled?pack.auto.state||'idle':'disabled';
            }
            else{
                const before=Date.now();
                audit.device='no-valid-plan';
                // Only a confirmed, online search may start a regional feed.
                // Share the in-flight fetch with checkTraffic, including OSRM fallback.
                if(online&&!options.recovery&&!options.moving&&!options.comparisonRoute&&!constrained()&&
                    !window.navigator?.connection?.saveData&&!window.document?.hidden&&!options.signal?.aborted){
                    window.PublicTraffic?.warm?.([[start.lng,start.lat],[end.lng,end.lat]]);
                }
                try{
                    const plan=await pack.devicePlan(start,end,{
                        streetExpansion:!options.comparisonRoute&&!options.moving&&!options.recovery,
                        mode:options.preferredRouteRole,heading:Number.isFinite(options.startHeading)?options.startHeading:undefined,
                        tollFree:isTollFreeOnly,dateMs:+dateObj,weight:window.GlareContext?.weight,
                        detour:options.deviceDetour,maxExtraSec:options.maxExtraSeconds,signal:options.signal,
                        branchKey:options.branchKey,minLead:options.minLead,rejoinLine:options.rejoinLine,
                        recovery:options.recovery===true,track:options.track??options.moving?.track,disableWeatherRefinement:options.disableWeatherRefinement,
                        endpointAccess:true,endpointExact:end.source==='user-pin'||end.entranceConfirmed===true,
                        onDecision:(reason,trace)=>{
                            audit.deviceReason=reason;
                            if(trace)audit.deviceDecision={stage:trace.stage,detail:trace.detail,attempts:trace.attempts};
                            options.onLocalDecision?.(reason,trace,Date.now()-before);
                        },timeoutMs:options.moving||options.recovery?280:650
                    });
                    if(options.signal?.aborted)throw createAbortError();
                    if(plan?.routes?.length&&plan.waypoints?.length===2){
                        const routes=deviceRoutes(plan);
                        audit.deviceGenerated=plan.routes.length;
                        if(plan.solarSearch)audit.solarSearch=plan.solarSearch;
                        for(const r of routes)r.searchScene=plan.solarSearch?.early?'early':
                            plan.solarSearch?.prior==='overcast'?'cloudy':
                            ['shade','glareFree'].includes(options.preferredRouteRole)&&!options.recovery?'limited':null;
                        if (plan.corridorRetry) audit.corridorRetry = plan.corridorRetry;
                        const checked=routes.length?await checkTraffic(routes):[];
                        const usable=checked.filter(r=>!r.traffic?.blocked&&
                            (!options.moving||options.moving.check(r,Date.now()).allowed));
                        if(usable.length){
                            audit.source='device';audit.device='accepted';
                            audit.generated=checked.length;
                            rawCandidates=checked;checkedDevice=true;
                        }else audit.device=routes.length?'blocked-or-missed':'invalid';
                    }
                }catch(e){
                    if(options.signal?.aborted)throw createAbortError();
                    audit.device='unavailable';
                }
                audit.deviceMs=Math.max(0,Date.now()-before);
            }
        }
        if(!rawCandidates&&(options.recovery||options.moving)&&audit.deviceReason==='await-public-exit'){
            // A customers-only aisle is not evidence that the car is on the
            // adjacent public street. Resume on a fresh public-road fix.
            throw Object.assign(new Error('Awaiting public exit'),{movingHold:true,awaitExit:true});
        }
        if(!rawCandidates&&options.recovery&&options.moving&&audit.deviceReason==='await-road-course'){
            // Sending this same lateral jump to the remote router would
            // bypass the course check. A newer fix may retry immediately.
            throw Object.assign(new Error('Awaiting road course'),{movingHold:true});
        }
        if (!rawCandidates) {
            // Direct OSRM is intentionally awaited before exploratory
            // via-point requests. The caller can render a usable first route
            // while slower enrichment continues in this same request.
            let directUrl = `https://router.project-osrm.org/route/v1/driving/${start.lng},${start.lat};${end.lng},${end.lat}?overview=full&geometries=geojson&alternatives=3&steps=true`;
            // When rerouting during navigation, tell OSRM which direction
            // the vehicle is currently facing. This keeps a forward route as
            // the default and leaves a U-turn to OSRM only when no forward
            // connection exists.
            const startHeading = typeof options.startHeading === 'number' ? options.startHeading : NaN;
            if (Number.isFinite(startHeading) && startHeading >= 0) {
                const bearing = Math.round(((startHeading % 360) + 360) % 360);
                directUrl += `&bearings=${bearing},60;`;
            }
            if (isTollFreeOnly) directUrl += `&exclude=toll`;

            const directStartedAt = Date.now();
            // An explicit request for more alternatives already goes to OSRM.
            // In validation mode sample the same OD locally, without issuing
            // extra requests, delaying the preview or replacing its results.
            let serverSample,localSample;
            const compare=()=>{
                if(!serverSample||!localSample||options.signal?.aborted)return;
                audit.paired={...serverSample,...localSample};
                window.FieldJournal?.trace?.('add','route-comparison',audit.paired);
            };
            if(options.deviceFirst===false&&!options.moving&&options.allowCorridor&&
                window.FieldJournal?.status?.().enabled&&!constrained()&&
                window.RoadPack?.canPlanDevice?.(start,end)&&!options.signal?.aborted){
                let result='unavailable';
                Promise.resolve().then(()=>window.RoadPack.devicePlan(start,end,{
                    observation:true,mode:options.preferredRouteRole,heading:Number.isFinite(startHeading)?startHeading:undefined,
                    tollFree:isTollFreeOnly,dateMs:+dateObj,detour:options.deviceDetour,maxExtraSec:options.maxExtraSeconds,
                    weight:window.GlareContext?.weight,signal:options.signal,timeoutMs:650,onDecision:r=>{result=r;}
                })).then(plan=>{
                    const best=plan?.routes?.[0];
                    localSample={result,deviceMs:Date.now()-directStartedAt,deviceCount:plan?.routes?.length||0,
                        ...(best?{deviceMeters:Math.round(best.distance),deviceProfileSec:Math.round(best.duration),
                            deviceSteps:best.legs[0].steps.length}:{})};
                    compare();
                }).catch(()=>{});
            }
            if (window.DebugLogger) window.DebugLogger.log('osrm-direct-start', { tollFree: isTollFreeOnly });
            let directResponse;
            try {
                if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('OFFLINE');
                if (!options.signal?.aborted) window.PublicTraffic?.warm?.([[start.lng, start.lat], [end.lng, end.lat]]);
                warmHistory([[start.lng,start.lat],[end.lng,end.lat]]);
                audit.network++;
                const follow=options.follow;
                const racing=follow&&audit.deviceReason&&audit.device!=='accepted';
                const loser=racing&&typeof AbortController!=='undefined'?new AbortController():null;
                const cancelDirect=()=>loser?.abort();
                if(loser){
                    if(options.signal?.aborted)cancelDirect();
                    else options.signal?.addEventListener('abort',cancelDirect,{once:true});
                }
                const direct=fetchJsonWithTimeout(directUrl,{signal:loser?.signal||options.signal,
                    timeoutMs:options.directTimeoutMs||10000,urgent:options.recovery});
                if(!racing)directResponse=await direct;
                else{
                    // Start the ordinary request immediately. A subsequent GPS
                    // observation may supply a certified plan before it finishes.
                    follow.arm();
                    try{
                        const second=follow.result.then(async ({plan,motion})=>{
                            const routes=deviceRoutes(plan);
                            const checked=routes.length?await checkFeeds(routes):[];
                            const usable=checked.filter(r=>{
                                const v=motion.check(r,Date.now());
                                return !r.traffic?.blocked&&v.allowed&&!v.positionOnly;
                            });
                            return usable.length?{plan:{routes:usable,waypoints:plan.waypoints},motion}:null;
                        }).catch(()=>null);
                        const winner=await Promise.race([direct.then(response=>({response})),second]);
                        if(options.signal?.aborted)throw createAbortError();
                        if(winner?.plan){
                            options.moving=winner.motion;
                            options.adoptFix?.(winner.motion);
                            directResponse=winner.plan;
                            audit.device='rechecked';
                        }else directResponse=winner?winner.response:await direct;
                    }finally{
                        follow.stop();
                        options.signal?.removeEventListener('abort',cancelDirect);
                        cancelDirect();
                    }
                }
            } catch (error) {
                if (options.signal?.aborted || !window.RoadPack) throw error;
                const policy={ heading: Number.isFinite(startHeading) ? startHeading : undefined, tollFree: isTollFreeOnly };
                await RoadPack.init?.();
                if (options.signal?.aborted) throw createAbortError();
                const saved=RoadPack.savedRoute?.(start,end,policy);
                if(!saved&&!RoadPack.graph){
                    if(options.follow&&audit.deviceReason)throw Object.assign(new Error('Waiting for road fix'),{movingHold:true});
                    throw error;
                }
                const offline = saved||await RoadPack.route(start, end, policy);
                directResponse = { routes: [offline], waypoints: [{ location: offline.geometry.coordinates[0] }, { location: offline.geometry.coordinates.at(-1) }] };
            }
            rawCandidates = directResponse && Array.isArray(directResponse.routes) ? directResponse.routes.slice() : [];
            audit.source=rawCandidates[0]?.device?'device':rawCandidates[0]?.offline?'offline':'osrm';
            if(audit.source==='osrm'&&rawCandidates.length&&options.deviceFirst===false){
                const first=rawCandidates[0];
                serverSample={serverMs:Date.now()-directStartedAt,serverCount:rawCandidates.length,
                    serverMeters:Math.round(first.distance),serverProfileSec:Math.round(first.duration),
                    serverSteps:first.legs?.[0]?.steps?.length};
                compare();
            }
            audit.generated=rawCandidates.length;
            if(audit.device!=='rechecked')
                rawCandidates.forEach(route => assignRoadDestination(route, directResponse && directResponse.waypoints, end.source === 'user-pin'));
            if (window.DebugLogger && typeof window.DebugLogger.log === 'function') {
                window.DebugLogger.log('osrm-direct-success', { elapsedMs: Date.now() - directStartedAt, routeCount: rawCandidates.length, http: 'ok' });
            }
            if (rawCandidates.length && typeof options.onProgress === 'function') {
                rawCandidates = await movingCandidates(await checkTraffic(rawCandidates));
                await emitInitial(rawCandidates);
            }

            // Generate lateral via-points only after direct results are
            // available. These are optional enrichment, not a prerequisite
            // for displaying or starting the verified direct route.
            const fastestRaw = rawCandidates.filter(r=>!r.traffic?.blocked&&tollAllowed(r)).sort((a,b)=>projectedTime(a)-projectedTime(b))[0]||rawCandidates[0];
            let segments = initialByGeometry.get(fastestRaw?.geometry?.coordinates)?.analyzed?.segments;
            const solarProbe=!!(options.comparisonRoute&&options.solarProbe&&!options.queueProbe);
            const liveProbe=!!(options.comparisonRoute&&(solarProbe||options.queueProbe));
            const canExplore = fastestRaw && !fastestRaw.offline && (!options.comparisonRoute||liveProbe) &&
                options.viaRequestBudget !== 0 && !constrained();
            // Background refreshes have no preview callback. Reuse the analysis
            // in the ordinary candidate pass instead of sampling a second time.
            if (!segments && canExplore && (!liveProbe||solarProbe) && ['glareFree','shade'].includes(options.preferredRouteRole) && window.SolarExploration?.junctions) {
                const preview = await analyzeRawRoute(fastestRaw, 0, dateObj, timeOfDayAdjustment, options.signal,null,cachedWeather([fastestRaw]),null,null,options.passageQuote);
                initialByGeometry.set(fastestRaw.geometry.coordinates, preview);
                segments = preview.analyzed.segments;
            }
            const mode=options.preferredRouteRole;
            const solarMode=['shade','glareFree'].includes(mode);
            if(canExplore&&!liveProbe&&mode==='shade'&&segments?.some(s=>s.sunAltitude>0&&s.irradiance?.dni>=120)&&window.RoadPack){
                const streets=rawCandidates.filter(tollAllowed).slice(0,4).map(r=>r.geometry?.coordinates).filter(Boolean);
                if(streets.length)searchTiles=window.ShadeExposure?.preload?.(streets,options.sceneSignal||options.signal,[segments]);
            }
            const hotspots=canExplore&&solarMode&&(!liveProbe||solarProbe) ? window.SunPaths?.windows(segments,mode)||[] : [];
            const interval = hotspots[0] || (mode==='glareFree' ? glareInterval(segments) : null);
            const exploreJunctions = canExplore && interval;
            const junctions = exploreJunctions && (!liveProbe||solarProbe) ? (hotspots.length?hotspots:[interval]).flatMap(w=>
                (window.SolarExploration?.junctions?.(fastestRaw,w)||[]).slice(0,1)) : [];
            // Sorting a single candidate never calls its comparator. Price it
            // explicitly so high-delay approaches also get a bypass search.
            if(canExplore)projectedTime(fastestRaw);
            const focus=costCache.get(fastestRaw);
            const streets=canExplore?(window.SolarExploration?.urban?.(fastestRaw,
                focus?.controls||window.RoadControls?.match?.(fastestRaw.geometry.coordinates)||[],liveProbe,focus?.steps)||[]):[];
            if(canExplore&&!liveProbe&&window.SolarExploration?.shortcuts){
                const cuts=window.SolarExploration.shortcuts(fastestRaw);
                if(cuts.length){
                    audit.shortcuts=cuts.length;
                    streets.unshift(cuts[0]);
                    if(cuts[1]&&streets.length===1)streets.push(cuts[1]);
                }
            }
            const paths=[];
            if(canExplore&&!liveProbe&&window.SunPaths&&window.RoadPack&&(solarMode||options.allowCorridor)){
                const profile=cachedWeather([fastestRaw]),memo=new Map();
                const targets=hotspots.length?hotspots.slice(0,2):[interval];
                for(const [k,target] of targets.entries()){
                    const center=window.SunPaths.section(fastestRaw.geometry.coordinates,target)?.center;
                    const graph=await window.RoadPack.corridor?.(center,k===0&&options.allowCorridor,options.signal)||window.RoadPack.graph;
                    if(!graph?.snap||options.signal?.aborted)continue;
                    const shadow=window.SunPaths.obstacles(graph,dateObj);
                    const vehicle=mode==='shade'?window.DriverProfile?.get?.():null;
                    const canopy=window.ShadeExposure?.corridor?.(searchTiles,vehicle,dateObj);
                    const score=(e,t,p)=>{
                        const minute=Math.floor(t/60);
                        const key=[minute,Math.round(p[0]*100),Math.round(p[1]*100)].join();
                        if(!memo.has(key)){
                            const at=new Date(+dateObj+minute*60000+30000),sun=SunCalc.getPosition(at,p[1],p[0]);
                            const clear=window.SolarPhysics?.birdClearSky(sun,at,{})||{dni:1000};
                            const light=forecastIrradianceAt(profile,[p[1],p[0]],at,sun,clear)||clear;
                            memo.set(key,{sun,light});
                        }
                        const {sun,light}=memo.get(key);
                        if(sun.altitude<=0||light.dni<80)return {};
                        const shade=Math.max(shadow(p,sun),canopy?.(p,e.heading,sun)||0);
                        const cabin=vehicle?.on?window.ShadeExposure?.cabin(vehicle,e.heading,sun)?.blocked||0:0;
                        return {glare:calculateSegmentGlare(e.heading,sun,light,shade),direct:Math.min(1,light.dni/600)*(1-shade)*(1-cabin)};
                    };
                    const clock=initialByGeometry.get(fastestRaw.geometry.coordinates)?.passage;
                    const searchOptions={heading:startHeading,tollFree:isTollFreeOnly,robust:!constrained(),scoreBucketSec:60,
                        passageSec:clock?buildStepTimeLookup(fastestRaw.geometry.coordinates,clock.steps,clock.durationSec):null,
                        interval:target,mode,weight:window.GlareContext?.weight,extra:options.detourLimit?.(projectedTime(fastestRaw))};
                    const local=target?window.SunPaths.probes(graph,fastestRaw,score,{...searchOptions,compact:true}):[];
                    paths.push(...(local.length?local:window.SunPaths.probes(graph,fastestRaw,score,searchOptions)));
                }
            }
            const connected = !canExplore || liveProbe || !window.SolarExploration || !['shade','glareFree'].includes(options.preferredRouteRole) ? [] : window.SolarExploration.select(window.RoadPack?.graph,fastestRaw,(a,b,fraction)=>{
                const at=new Date(dateObj.getTime()+fraction*(fastestRaw.duration||0)*1000),sun=SunCalc.getPosition(at,a[1],a[0]);
                return options.preferredRouteRole==='shade'?calculateSolarUvIntensity(sun.altitude):calculateSegmentGlare(window.RoadGraph.bearing(a,b),sun,window.SolarPhysics?.birdClearSky(sun,at,{}),null);
            },{tollFree:isTollFreeOnly, interval:exploreJunctions ? interval : null});
            const hot = interval ? (interval.start + interval.end) / 2 : null;
            const focused = hot==null?[]:buildExplorationViaPoints(fastestRaw, hot);
            // Spend one of the existing requests on a permitted junction exit.
            // Keep an independent way to discover a different corridor.
            const solarProbes=[...paths.slice(0,1),...connected.slice(0,1),...junctions,...paths.slice(1)];
            // A second high-risk corridor should not lose its request slot to
            // another exit within a few metres of the first.
            if(hotspots.length>1&&junctions[1]&&!liveProbe)solarProbes.splice(1,0,junctions[1]);
            const offsets = fastestRaw?.offline ? [] : [...solarProbes.slice(0,hotspots.length>1?2:1),...streets.slice(0,1),
                ...solarProbes.slice(hotspots.length>1?2:1),...streets.slice(1,2),
                ...connected.slice(1),...focused,...buildExplorationViaPoints(fastestRaw),
                buildExplorationViaPoints(fastestRaw, .3)[0], buildExplorationViaPoints(fastestRaw, .7)[1]].filter(Boolean).filter((point,i,list)=>
                    !list.slice(0,i).some(p=>calculateDistanceMeters(point.lat,point.lng,p.lat,p.lng)<60));
            const directDistinct = rawCandidates.filter((route, index) => rawCandidates.slice(0, index).every(previous => !areRoutesGeometricallySimilar(previous, route))).length;
            const requestedBudget = options.viaRequestBudget === undefined ? 2 : Number(options.viaRequestBudget);
            const solarExploration = options.preferredRouteRole === 'shade' || options.preferredRouteRole === 'glareFree';
            const viaBudget = liveProbe ? Math.min(1,streets.length+junctions.length,requestedBudget) :
                directDistinct >= 3 && !solarExploration && !streets.length && requestedBudget <= 2 ? 0
                : (Number.isFinite(requestedBudget) ? Math.min(4, Math.max(0, Math.floor(requestedBudget))) : 0);
            // Keep the first local/nearby test. Use a spare slot to reach a
            // parallel road only when we can verify both junctions. No extra
            // requests, and no speculative leg during live rerouting.
            if(solarExploration&&!liveProbe&&viaBudget>=2&&hotspots.length===1&&
                offsets.length>=viaBudget&&directDistinct<3&&junctions[0]?.rejoin){
                const wide=window.SolarExploration?.wider?.(junctions[0],options.detourLimit?.(projectedTime(fastestRaw)));
                const last=offsets[viaBudget-1];
                if(wide&&!last?.sunPath&&!last?.shortcut&&offsets.slice(0,viaBudget-1)
                    .every(p=>calculateDistanceMeters(wide.lat,wide.lng,p.lat,p.lng)>200))offsets[viaBudget-1]=wide;
            }
            if (viaBudget === 0) {
                if (window.DebugLogger) window.DebugLogger.log('osrm-via-skipped', { reason: 'DIRECT_ALTERNATIVES_SUFFICIENT', directDistinct });
            }
            const tollQuery = isTollFreeOnly ? '&exclude=toll' : '';
            const viaBearing = Number.isFinite(startHeading) && startHeading >= 0
                ? `&bearings=${Math.round(((startHeading % 360) + 360) % 360)},60;;`
                : '';
            const urls = [
                directUrl,
                ...offsets.map(v => {
                    const returnPoint = v.rejoin?.point;
                    const extra = returnPoint ? ';' + returnPoint.map(n=>n.toFixed(6)).join(',') : '';
                    const bearings = returnPoint && viaBearing ? viaBearing + ';' : viaBearing;
                    return `https://router.project-osrm.org/route/v1/driving/${start.lng},${start.lat};${v.lng.toFixed(6)},${v.lat.toFixed(6)}${extra};${end.lng},${end.lat}?overview=full&geometries=geojson&continue_straight=true&steps=true${tollQuery}${bearings}`;
                })
            ];
            const viaUrls = urls.slice(1);
            audit.probePool=offsets.length;
            audit.probed=Math.min(viaBudget,viaUrls.length);
            audit.network+=audit.probed;
            const responses = await Promise.allSettled(viaUrls.slice(0, viaBudget).map(u => fetchJsonWithTimeout(u, {
                signal: options.signal,
                timeoutMs: options.viaTimeoutMs || 10000
            })));
            if (window.DebugLogger) window.DebugLogger.log('osrm-via-end', { requested: viaUrls.slice(0, viaBudget).length, fulfilled: responses.filter(result => result.status === 'fulfilled').length });
            responses.forEach((res,responseIndex) => {
                const hint=offsets[responseIndex];
                const entry={kind:hint?.wide?'wide':hint?.sunPath?'solar':hint?.shortcut?'shortcut':hint?.urban?'street':hint?.junction?'junction':'via',result:'unavailable'};
                audit.results.push(entry);
                if (res.status === 'fulfilled' && res.value && res.value.routes) {
                    audit.generated+=res.value.routes.length;
                    entry.result=res.value.routes.length?'snap-distance':'no-route';
                    const drop=(routes,reason)=>{
                        if(routes.length)options.onExcluded?.(routes.map(raw=>({raw,reason})));
                    };
                    if(offsets[responseIndex]?.connectedRoad&&(!Number.isFinite(res.value.waypoints?.[1]?.distance)||res.value.waypoints[1].distance>30)){
                        drop(res.value.routes,'snap-distance');return;
                    }
                    const probe = offsets[responseIndex];
                    const verified = probe?.sunPath ? res.value.routes.filter(route =>
                        window.SunPaths.verify(route,probe,res.value.waypoints)) : probe?.junction ? res.value.routes.filter(route =>
                        window.SolarExploration.followsJunction(route, probe, res.value.waypoints)) : res.value.routes;
                    drop(res.value.routes.filter(r=>!verified.includes(r)),'different-road');
                    verified.forEach(route => {
                        if(probe?.urban)route.urbanBypass=true;
                        if(probe?.shortcut)route.streetShortcut=true;
                        if(probe?.sunPath)route.solarCorridor=true;
                        assignRoadDestination(route, res.value.waypoints, end.source === 'user-pin');
                    });
                    entry.result=verified.length?'accepted':res.value.routes.length?'different-road':'no-route';
                    audit.accepted+=verified.length;
                    rawCandidates.push(...verified);
                }
            });
        }

        // Keep the remaining leg out of the OSRM cache and candidate rankings.
        // Both sides use the very same feed snapshot, departure time and sky model.
        let reference=null;
        if(options.comparisonRoute){
            if(rawCandidates.some(r=>r.offline)){options.onNoAlternative?.('offline-reference');return null;}
            const checked=await checkTraffic([options.comparisonRoute,...rawCandidates]);
            reference=checked.shift();
            if(reference.traffic?.blocked){options.onNoAlternative?.('reference-blocked');return null;}
            rawCandidates=checked;
        }else if(!checkedDevice)rawCandidates = await checkTraffic(rawCandidates);
        if (!progressEmitted && rawCandidates && rawCandidates.length && typeof options.onProgress === 'function') {
            rawCandidates = await movingCandidates(rawCandidates);
            await emitInitial(rawCandidates);
        }

        if (!options.moving && !rawCandidates.some(route => route.offline||route.device)) cacheOsrmRoutes(routeCacheKey, rawCandidates);
        const considered=rawCandidates.slice();
        const closedCount = rawCandidates.filter(r => r.traffic?.blocked).length;
        rawCandidates = rawCandidates.filter(r => !r.traffic?.blocked);
        if (closedCount && !rawCandidates.length) options.onExcluded?.(exclusions(considered,[]));
        if (closedCount && !rawCandidates.length) throw createApiError('CONFIRMED_CLOSURE', 'routeClosureError', 'All candidates cross verified full closures');
        const allowedCandidates = rawCandidates.filter(tollAllowed);
        const filteredCandidates = filterDrivingCandidates(allowedCandidates,projectedTime);

        if (filteredCandidates.length === 0) {
            options.onExcluded?.(exclusions(considered,[]));
            if (isTollFreeOnly && rawCandidates.length > 0) {
                throw createApiError('TOLL_FREE_UNAVAILABLE', 'routeNetworkError', 'All returned routes contain toll indicators');
            }
            throw createApiError('ROUTE_UNAVAILABLE', 'routeNetworkError', 'OSRM returned no usable routes');
        }

        // Deduplicate route candidates by distance/duration first, then by a
        // fixed-size sampled geometry comparison.  This preserves genuinely
        // different corridors that happen to have similar totals.
        const uniqueRoutes = [];
        const minDuration = Math.min(...filteredCandidates.map(projectedTime));

        for (const r of filteredCandidates) {
            if (projectedTime(r) > minDuration * 1.60) continue;
            const duplicate = uniqueRoutes.findIndex(u => areRoutesGeometricallySimilar(u, r));
            if (duplicate < 0) uniqueRoutes.push(r);
            else if (projectedTime(r) < projectedTime(uniqueRoutes[duplicate])) {
                uniqueRoutes[duplicate] = r;
            }
        }

        if (uniqueRoutes.length === 0) uniqueRoutes.push(filteredCandidates[0]);

        if(reference){
            // Global overlap can hide a useful local bypass on a long trip.
            // Use the same bounded spatial test as the actual offer, before deduplication.
            const distinct=window.RouteWatch?.branches
                ? window.RouteWatch.branches(reference,filteredCandidates.filter(r=>projectedTime(r)<=minDuration*1.60)
                    .sort((a,b)=>projectedTime(a)-projectedTime(b)),areRoutesGeometricallySimilar)
                : uniqueRoutes.filter(r=>!areRoutesGeometricallySimilar({geometry:reference.geometry},{geometry:r.geometry})).slice(0,3);
            if(!distinct.length){options.onNoAlternative?.('same-corridor');return null;}
            const raws=[reference,...distinct];
            let weather=cachedWeather(raws);
            try{
                const forecast=await window.WeatherRadiation?.fetchForecastForRoutes(
                    raws.map(raw=>({geometry:raw.geometry,durationSec:raw.traffic?.duration||raw.duration})),
                    dateObj,{signal:options.signal,timeoutMs:4000});
                if(forecast?.available&&forecast.coverage>=.999)weather=forecast;
            }catch(error){if(options.signal?.aborted)throw error;}
            // Freeze the same resident scene for the remaining route and all
            // offers. Let the solar worker do the ray casts, without new I/O.
            let liveContext=null;
            if(options.preferredRouteRole==='shade'&&!constrained()&&window.ShadeIndex&&window.ShadeExposure?.tileKeys&&
                window.GradeTiles?.cached&&raws.every(r=>r.geometry.coordinates.length<=1201)){
                const tiles={};
                for(const id of window.ShadeExposure.tileKeys(raws.map(r=>r.geometry.coordinates),window.ShadeIndex)){
                    const bytes=window.GradeTiles.cached(window.ShadeIndex,id);
                    if(bytes)tiles[id]=bytes;
                }
                if(Object.keys(tiles).length)liveContext={tiles,profile:window.DriverProfile?.get?.(),batch:++shadeBatch};
            }
            const analyze=profile=>Promise.all(raws.map((r,i)=>analyzeRawRoute(r,i-1,dateObj,timeOfDayAdjustment,
                options.signal,null,profile,null,liveContext,options.passageQuote)));
            let batch=await analyze(weather);
            if(weather&&batch.some(r=>r.weatherMode!==batch[0].weatherMode))batch=await analyze(null);
            const baseline=batch.shift();
            const data=buildHeuristicProgressResult(batch,timeOfDayAdjustment,dateObj,start,allowance(batch));
            return {baseline,data:{...data,search:snapshot(),exclusions:exclusions(considered,distinct,filteredCandidates,minDuration),enrichmentPending:false}};
        }

        // First analyse every candidate with the same lightweight model. Scene
        // data is selected only after these common scores are available.
        const analyzedRoutes = await commonAnalysis(uniqueRoutes,cachedWeather(uniqueRoutes),initialByGeometry);
        initialByGeometry.clear();

        const maxExtraSeconds=allowance(analyzedRoutes);
        const soft=options.recommendLimit?.(Math.min(...analyzedRoutes.map(routeDurationForSelection)))??maxExtraSeconds;
        const selection = selectPrecisionCandidates(analyzedRoutes, 5, options.preferredRouteRole, soft);
        if(options.reviewExtra&&soft<maxExtraSeconds&&selection.precisionCandidates.length<5){
            const wide=selectPrecisionCandidates(analyzedRoutes,5,options.preferredRouteRole,maxExtraSeconds);
            const spare=wide.precisionCandidates.find(r=>!selection.precisionCandidates.includes(r));
            if(spare)selection.precisionCandidates.push(spare);
        }
        // Evaluate at most one promising near miss after normal candidates.
        // It can never replace an in-budget role or consume its analysis slot.
        if (options.reviewExtra && soft===maxExtraSeconds && maxExtraSeconds>0 && maxExtraSeconds<600 &&
            selection.precisionCandidates.length<5 && options.preferredRouteRole==='glareFree'){
            const near=analyzedRoutes.map(route=>({route,t:calculateRouteTradeoff(selection.fastest,route)}))
                .filter(({t})=>t.extraDurationSec>maxExtraSeconds&&t.extraDurationSec<=Math.min(600,maxExtraSeconds+120)&&
                    t.detourRatio<=1.35&&t.strongGlareSecondsSaved>=30&&t.continuousGlareSecondsSaved>=0)
                .sort((a,b)=>b.t.strongGlareSecondsSaved-a.t.strongGlareSecondsSaved)[0];
            if(near&&!selection.precisionCandidates.includes(near.route))selection.precisionCandidates.push(near.route);
        }
        const adaptive=window.RoadLight && options.adaptiveLight!==false &&
            !constrained() &&
            selection.precisionCandidates.every(r=>r.distanceMeters<=16000&&r.raw.geometry.coordinates.length<=4000);
        const roadTiles={};
        const terrainLines=adaptive&&!options.precomputedManifestUrl
            ? selection.precisionCandidates.filter(r=>r.analyzed.segments.some(s=>s.sunAltitude>0&&s.sunAltitude<=35))
                .map(r=>r.raw.geometry.coordinates) : [];
        const terrainSignal=options.sceneSignal||options.signal;
        const shadeProfile=window.DriverProfile?.get?.();
        const needsShade=s=>s.sunAltitude>0&&(!Number.isFinite(s.irradiance?.dni)||s.irradiance.dni>=120);
        const shadeLines=constrained()?[]:
            selection.precisionCandidates.filter(r=>r.analyzed.segments.some(needsShade))
                .map(r=>r.raw.geometry.coordinates);
        const shadeTiles=shadeLines.length?(searchTiles||window.ShadeExposure?.preload(shadeLines,terrainSignal,
            selection.precisionCandidates.map(r=>r.analyzed.segments))):null;
        const review=new Map();
        let shadeContext;
        const terrainTrial=options.terrainTrial===true;
        const compareTerrain=terrainTrial||window.FieldJournal?.status?.().enabled===true;
        const localTerrain=terrainLines.length?window.GradeTiles?.preload(terrainLines,terrainSignal,compareTerrain?roadTiles:null):null;
        const extra=compareTerrain&&terrainLines.length?window.GradeTiles?.additional?.(terrainLines,terrainSignal):null;
        const regionalTiles=compareTerrain&&terrainLines.length?window.RegionalTerrain?.preload(terrainLines,terrainSignal):null;
        const worldTiles=compareTerrain&&terrainLines.length?window.WorldTerrain?.preload(terrainLines,terrainSignal):null;
        let weatherProfile = analyzedRoutes[0]?.analyzed?.weatherProfile||null;
        let weatherFallbackReason = null;
        if (window.WeatherRadiation && typeof window.WeatherRadiation.fetchForecastForRoutes === 'function' &&
            options.disableWeatherRefinement !== true) {
            const weatherStartedAt = Date.now();
            if (window.DebugLogger) window.DebugLogger.log('weather-refinement-start', {
                candidateCount: selection.precisionCandidates.length
            });
            try {
                const forecast = await window.WeatherRadiation.fetchForecastForRoutes(
                    selection.precisionCandidates, dateObj, {
                        signal: options.sceneSignal || options.signal,
                        timeoutMs: options.weatherTimeoutMs || 8000,
                        fetchImpl: options.weatherFetch
                    }
                );
                if (forecast && forecast.available && Number(forecast.coverage) >= 0.999) {
                    weatherProfile = forecast;
                } else {
                    weatherFallbackReason = forecast && forecast.fallbackReason || 'WEATHER_COVERAGE_INCOMPLETE';
                }
                if (window.DebugLogger) window.DebugLogger.log('weather-refinement-end', {
                    elapsedMs: Date.now() - weatherStartedAt,
                    mode: weatherProfile ? 'forecast' : 'clear-sky-fallback',
                    coverage: forecast && forecast.coverage,
                    reason: weatherFallbackReason
                });
            } catch (weatherError) {
                if ((options.sceneSignal && options.sceneSignal.aborted) || (options.signal && options.signal.aborted)) throw weatherError;
                weatherFallbackReason = weatherError && weatherError.name === 'AbortError'
                    ? 'WEATHER_REQUEST_ABORTED' : 'WEATHER_DATA_UNAVAILABLE';
                if (window.DebugLogger) window.DebugLogger.log('weather-refinement-failure', {
                    elapsedMs: Date.now() - weatherStartedAt,
                    reason: weatherFallbackReason,
                    message: String(weatherError && weatherError.message || weatherError)
                });
            }
        } else {
            weatherFallbackReason = 'WEATHER_REFINEMENT_DISABLED';
        }
        function routeIsEntirelyNight(route) {
            const segments = route && route.analyzed && route.analyzed.segments;
            return Array.isArray(segments) && segments.length > 0 && segments.every(segment =>
                segment && segment.passTime instanceof Date &&
                SunCalc.getPosition(segment.passTime, segment.p1[0], segment.p1[1]).altitude <= 0);
        }
        let sharedTerrain,sharedRoads,sharedWorld,maTiles,usTiles,usFineTiles,sharedRegional;
        const refineRoute = async route => {
            if (options.signal && options.signal.aborted) throw createAbortError();
            let scene = null;
            let refinedAnalyzed = null;
            let fallbackReason = null;
            const rawCoordinates = route.raw.geometry.coordinates;
            const precisionSampling = buildPrecisionAnalysisGeometry(route.raw, { steps: route.routeSteps });
            const precisionCoordinates = precisionSampling.coordinates;
            try {
                if (routeIsEntirelyNight(route)) {
                    fallbackReason = 'NIGHT_SCENE_NOT_NEEDED';
                    return { route, refinedAnalyzed: null, fallbackReason, ready: false };
                }
                const sceneSignal = options.sceneSignal || options.signal;
                const sceneOptions = {
                    reuseSceneCache: options.reuseSceneCache===true,
                    dateObj,
                    durationSec: route.passage.durationSec,
                    timeLookup: buildStepTimeLookup(precisionCoordinates, route.passage.steps, route.passage.durationSec),
                    signal: sceneSignal,
                    timeoutMs: 12000,
                    terrainTimeoutMs: 10000,
                    precomputedManifestTimeoutMs: options.precomputedManifestTimeoutMs || 10000,
                    precomputedPackTimeoutMs: options.precomputedPackTimeoutMs || 15000,
                    precomputedPackRetryCount: options.precomputedPackRetryCount ?? 1,
                    // CapacitorHttp bridges binary responses as base64. Keep
                    // Android ZIP transfers sequential to bound transient heap
                    // while desktop browsers may still fetch two packs.
                    scenePackConcurrency: options.scenePackConcurrency ||
                        (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' &&
                            window.Capacitor.isNativePlatform() ? 1 : 2),
                    precomputedManifestUrl: options.precomputedManifestUrl,
                    maxRouteMeters: 250000
                };
                // Prefer immutable, precomputed regional scene tiles.  Only
                // when a tile is missing or the manifest is unavailable do we
                // fall back to the live Overpass/DEM scene request.
                let precomputedError = null;
                if (!scene && window.SceneShadow && typeof window.SceneShadow.fetchPrecomputedSceneForRoute === 'function') {
                    try {
                        scene = await window.SceneShadow.fetchPrecomputedSceneForRoute(precisionCoordinates, sceneOptions);
                    } catch (error) {
                        if (sceneSignal && sceneSignal.aborted) throw error;
                        precomputedError = error;
                        if (window.DebugLogger) window.DebugLogger.log('precomputed-scene-failure', {
                            reason: sceneFallbackReason(error), message: String(error && error.message || error)
                        });
                    }
                }
                if (!scene && options.disableLiveSceneFallback !== true && window.SceneShadow && typeof window.SceneShadow.fetchSceneForRoute === 'function') {
                    try {
                        scene = await window.SceneShadow.fetchSceneForRoute(precisionCoordinates, sceneOptions);
                    } catch (liveError) {
                        if (sceneSignal && sceneSignal.aborted) throw liveError;
                        // The immutable regional archive is the primary source.
                        // Preserve its concrete failure code when live public
                        // APIs also fail instead of reducing both to a generic
                        // SCENE_DATA_UNAVAILABLE label.
                        fallbackReason=sceneFallbackReason(precomputedError||liveError);
                    }
                }
                // Freeze one snapshot for all candidates, without waiting on extra tiles.
                if(shadeContext===undefined){
                    const tiles=shadeTiles&&Object.keys(shadeTiles).length?{...shadeTiles}:null;
                    shadeContext=tiles||shadeProfile?.on?{tiles,batch:++shadeBatch,profile:shadeProfile,
                        cityTrees:tiles?shadeTiles.city?.snapshot():undefined}:null;
                }
                if(adaptive&&sharedTerrain===undefined){
                    const snapshot=tiles=>tiles&&Object.keys(tiles).length?{...tiles}:null;
                    sharedTerrain=snapshot(localTerrain);
                    sharedRoads=snapshot({...extra?.maRoads,...roadTiles});
                    usFineTiles=snapshot(extra?.usFine);
                    sharedWorld=snapshot(worldTiles);
                    maTiles=snapshot(extra?.ma);
                    usTiles=snapshot(extra?.us);
                    sharedRegional=snapshot(regionalTiles);
                }
                if(compareTerrain&&!isPrecisionScene(scene)&&(sharedTerrain||sharedRoads||sharedWorld||maTiles||usTiles||usFineTiles||sharedRegional)){
                    fallbackReason??=precomputedError?sceneFallbackReason(precomputedError):'SCENE_DATA_UNAVAILABLE';
                    scene={terrainOnly:true,source:'terrain-only',origin:{lat:rawCoordinates[0][1],lng:rawCoordinates[0][0]},
                        coverage:{buildings:false,terrain:false,tunnels:false,buildingGround:false}};
                }
                if (isPrecisionScene(scene)||scene?.terrainOnly) {
                    let lightInput=null;
                    if(adaptive){
                        const axis=[0];
                        for(let j=1;j<rawCoordinates.length;j++)axis.push(axis[j-1]+geometryPointDistanceMeters(rawCoordinates[j-1],rawCoordinates[j]));
                        const excluded=[];
                        for(const step of route.routeSteps||[]){
                            const flags=[...(step.classes||[]),...(step.intersections||[]).flatMap(i=>i.classes||[])];
                            const kind=stepLooksLikeTunnel(step)?'tunnel':step.mode==='ferry'||flags.some(c=>/elevated|ferry/i.test(c))?'elevated':
                                step.bridge||flags.some(c=>/bridge/i.test(c))?'bridge':null;
                            const elevated=!!kind;
                            const points=step.geometry?.coordinates;
                            if(elevated&&points?.length){
                                const distances=[points[0],points.at(-1)].map(p=>nearestRouteDistanceForPoint(p,rawCoordinates,axis));
                                excluded.push([Math.min(...distances)-25,Math.max(...distances)+25,kind]);
                            }else if(elevated)excluded.push([0,axis.at(-1)]);
                        }
                        lightInput={raw:rawCoordinates,axis,anchors:precisionSampling.distances,excluded,shadowOnly:!terrainTrial,compareTerrain,
                            maTiles,usTiles,usFineTiles,maLayout:extra?.maLayout,regionalTiles:sharedRegional,
                            elevationTiles:sharedTerrain,roadTiles:sharedRoads,worldTiles:sharedWorld,
                            times:Array.from(buildStepTimeLookup(rawCoordinates,route.passage.steps,route.passage.durationSec)),
                            localGrid:rawCoordinates.some(([x,y])=>x>=-71.154&&x<=-71.118&&y>=42.332&&y<=42.346)};
                    }
                    const sampledAnalysis = await analyzeRouteSegmentsAsync(
                        precisionCoordinates, dateObj, route.passage.durationSec, route.passage.steps,
                        scene, sceneSignal, { weatherProfile, lightInput, shadeContext }
                    );
                    // Retain inputs only for a short, well-covered, user-requested comparison.
                    // Repricing reuses the frozen scene and does not refetch any data.
                    if(!constrained()&&options.preferredRouteRole==='shade'&&!options.comparisonRoute&&sampledAnalysis.shadeEstimate?.coverage>=.70&&
                        precisionCoordinates.length<=2200&&route.distanceMeters<=16000&&review.size<5){
                        const snapshot=scene;
                        review.set(route,shift=>analyzeRouteSegmentsAsync(precisionCoordinates,dateObj,route.passage.durationSec,
                            route.passage.steps,snapshot,sceneSignal,{weatherProfile,lightInput,shadeContext,shift}));
                    }
                    refinedAnalyzed = mapPrecisionAnalysisToOriginalGeometry(
                        sampledAnalysis, route.analyzed, rawCoordinates, precisionSampling
                    );
                } else {
                    fallbackReason ??= precomputedError ? sceneFallbackReason(precomputedError) : 'SCENE_DATA_UNAVAILABLE';
                }
            } catch (sceneError) {
                if ((options.sceneSignal && options.sceneSignal.aborted) || (options.signal && options.signal.aborted)) throw sceneError;
                console.warn('Scene data unavailable; retaining common heuristic comparison.', sceneError);
                fallbackReason = sceneFallbackReason(sceneError);
            }
            // Forecast irradiance is still useful when a scene tile is
            // unavailable. Re-analyse without scene occlusion so every segment
            // remains conservatively exposed; this cannot fabricate shade.
            const observations=scene?.terrainOnly&&!terrainTrial?refinedAnalyzed?.segments:null;
            if(observations)refinedAnalyzed=null;
            if (!refinedAnalyzed && weatherProfile) {
                const weatherOnly = await analyzeRouteSegmentsAsync(
                    precisionCoordinates, dateObj, route.passage.durationSec, route.passage.steps,
                    null, options.sceneSignal || options.signal, { weatherProfile, shadeContext }
                );
                refinedAnalyzed = mapPrecisionAnalysisToOriginalGeometry(
                    weatherOnly, route.analyzed, rawCoordinates, precisionSampling
                );
            }
            // If the whole scene is unavailable, only attach observations.
            // Keep the original weather-only / heuristic analysis and ranking.
            if(observations){
                for(const target of [route.analyzed,refinedAnalyzed]){
                    target?.segments?.forEach((s,i)=>{
                        const src=observations[i];
                        if(src?.geometryIndex===s.geometryIndex&&src?.lightSpan)s.terrainObservations=src.lightSpan;
                    });
                }
            }
            const result = {
                route, refinedAnalyzed, fallbackReason,
                ready: !!refinedAnalyzed && (
                    ['scene', 'hybrid-scene'].includes(refinedAnalyzed.analysisMode) ||
                    refinedAnalyzed.weatherMode === 'forecast' || !!(scene?.terrainOnly&&refinedAnalyzed.lightAxis)
                )
            };
            if (refinedAnalyzed) route.sceneAnalysis = refinedAnalyzed;
            if (scene?.departureTiles?.length) route.departureTiles = scene.departureTiles;
            route.sceneCoverage = scene && scene.coverage ? { ...scene.coverage } : route.analyzed.sceneCoverage;
            route.sceneSource = scene && scene.source ? scene.source : route.analyzed.sceneSource;
            route.fallbackReason = fallbackReason || null;
            scene = null;
            return result;
        };

        function buildTieredProgress(processedResults, phase, enrichmentPending) {
            const tier = comparisonViews(analyzedRoutes, selection.fastest, processedResults);
            // Offline or missing scene coverage can still use the opt-in cabin
            // model. Avoid mixing partial airborne data with this common fallback.
            if(!tier.ready&&shadeProfile?.on&&shadeProfile.seat!=='unknown'&&window.ShadeExposure){
                for(const r of tier.comparable)if(!r.analyzed.shadeEstimate){
                    r.analyzed.shadeEstimate=window.ShadeExposure.summarize(r.analyzed.segments,{profile:shadeProfile});
                }
            }
            const { fastest, glareFree, shade, solarAlternatives } = selectRouteRoles(tier.comparable, allowance(tier.comparable));
            applyExposureReductions(fastest, glareFree, shade, dateObj, start, tier.comparable);
            const roleMeta = route => ({
                analysisMode: route.analysisMode,
                analysisTier: route.analysisTier,
                weatherMode: route.weatherMode,
                refinementReady: tier.ready,
                sceneReady: tier.ready && ['scene', 'hybrid-scene'].includes(route.analysisMode),
                weatherReady: tier.ready && route.weatherMode === 'forecast',
                fallbackReason: tier.fallbackReason
            });
            return {
                timeOfDayAdjustment,
                solarAlternatives,
                analysisMode: fastest.analysisMode,
                analysisPhase: phase,
                enrichmentPending,
                backgroundRefinementComplete: !enrichmentPending,
                refinedAt: Date.now(),
                weatherMode: weatherProfile ? 'forecast' : 'clear-sky-fallback',
                weatherCoverage: weatherProfile ? Number(weatherProfile.coverage) || 0 : 0,
                weatherRetrievedAt: weatherProfile && weatherProfile.weatherRetrievedAt || null,
                weatherResolutionMinutes: weatherProfile && weatherProfile.weatherResolutionMinutes || null,
                weatherSource: weatherProfile && weatherProfile.weatherSource || 'bird-clear-sky',
                weatherFallbackReason,
                precisionCandidateIds: selection.precisionCandidates.map(route => route.id),
                refinedCandidateIds: processedResults.map(result => result.route.id),
                routeCandidates: analyzedRoutes.map(route => route.raw),
                roleAnalysis: {
                    fastest: roleMeta(fastest),
                    glareFree: roleMeta(glareFree),
                    shade: roleMeta(shade)
                },
                search:snapshot(),
                exclusions:exclusions(considered,analyzedRoutes.map(r=>r.raw),filteredCandidates,minDuration),
                comparisonIds:tier.comparable.map(r=>r.id),
                routes: { fastest, glareFree, shade, all: tier.all }
            };
        }

        // Fetch the active purpose first, then its fastest-route baseline.
        // Remaining competitive alternatives may use a tiny bounded pool, but
        // the default stays sequential to avoid mobile download/heap spikes.
        const refinedResults = [];
        const firstCandidate = selection.precisionCandidates[0] || null;
        const priorityCount = Math.min(selection.precisionCandidates.length,
            firstCandidate && selection.fastest && firstCandidate.id !== selection.fastest.id ? 2 : 1);
        for (let index = 0; index < priorityCount; index++) {
            refinedResults.push(await refineRoute(selection.precisionCandidates[index]));
        }
        if (refinedResults.length && typeof options.onProgress === 'function' &&
            selection.precisionCandidates.length > refinedResults.length) {
            if (options.signal && options.signal.aborted) throw createAbortError();
            await options.onProgress(buildTieredProgress(refinedResults, 'precision-partial', true));
        }
        const remainingCandidates = selection.precisionCandidates.slice(priorityCount);
        if (remainingCandidates.length) {
            const remaining = await mapWithConcurrency(
                remainingCandidates,
                Math.min(2, Math.max(1, Number(options.sceneConcurrency) || 1)),
                refineRoute,
                options.signal
            );
            refinedResults.push(...remaining);
        }

        // A final ranking must use one common data tier. If any precision
        // candidate lacks the same scene tier, preserve successful scene data
        // for diagnostics but recompute every comparison route uniformly with
        // forecast irradiance (or uniformly with the initial clear-sky model).
        const sceneModes = new Set(refinedResults.filter(result => result.ready && result.refinedAnalyzed)
            .map(result => result.refinedAnalyzed.analysisMode));
        const weatherModes = new Set(refinedResults.filter(result => result.ready && result.refinedAnalyzed)
            .map(result => result.refinedAnalyzed.weatherMode || 'clear-sky-fallback'));
        const uniformSceneTier = refinedResults.length === selection.precisionCandidates.length &&
            refinedResults.every(result => result.ready && result.refinedAnalyzed &&
                ['scene', 'hybrid-scene'].includes(result.refinedAnalyzed.analysisMode)) &&
            sceneModes.size === 1 && weatherModes.size === 1 &&
            (!weatherProfile || weatherModes.has('forecast'));
        let comparisonResults = refinedResults;
        if (!uniformSceneTier && weatherProfile) {
            const weatherComparisonResults = await mapWithConcurrency(
                selection.precisionCandidates,
                Math.min(2, Math.max(1, Number(options.sceneConcurrency) || 1)),
                async route => {
                    const sampling = buildPrecisionAnalysisGeometry(route.raw, { steps: route.routeSteps });
                    const weatherOnly = await analyzeRouteSegmentsAsync(
                        sampling.coordinates, dateObj, route.passage.durationSec, route.passage.steps,
                        null, options.sceneSignal || options.signal, { weatherProfile, shadeContext }
                    );
                    const mapped = mapPrecisionAnalysisToOriginalGeometry(
                        weatherOnly, route.analyzed, route.raw.geometry.coordinates, sampling
                    );
                    route.weatherAnalysis = mapped;
                    return {
                        route,
                        refinedAnalyzed: mapped,
                        ready: true,
                        fallbackReason: 'COMMON_SCENE_TIER_INCOMPLETE'
                    };
                },
                options.signal
            );
            if (weatherComparisonResults.every(result => result.refinedAnalyzed &&
                result.refinedAnalyzed.weatherMode === 'forecast')) {
                comparisonResults = weatherComparisonResults;
            } else {
                weatherProfile = null;
                weatherFallbackReason = 'WEATHER_SEGMENT_COVERAGE_INCOMPLETE';
                comparisonResults = selection.precisionCandidates.map(route => ({
                    route, refinedAnalyzed: null, ready: false,
                    fallbackReason: 'COMMON_SCENE_TIER_INCOMPLETE'
                }));
            }
        } else if (!uniformSceneTier) {
            comparisonResults = selection.precisionCandidates.map(route => {
                const original = refinedResults.find(result => result.route.id === route.id);
                return {
                    route,
                    refinedAnalyzed: null,
                    ready: false,
                    fallbackReason: original && original.fallbackReason || 'COMMON_SCENE_TIER_INCOMPLETE'
                };
            });
        }

        // Preserve successful scene diagnostics even after a common-tier fallback.
        refinedResults.forEach(({ route, refinedAnalyzed, fallbackReason }) => {
            if (refinedAnalyzed) route.sceneAnalysis = refinedAnalyzed;
            route.sceneCoverage = refinedAnalyzed && refinedAnalyzed.sceneCoverage
                ? refinedAnalyzed.sceneCoverage : route.sceneCoverage;
            route.sceneSource = refinedAnalyzed && refinedAnalyzed.sceneSource
                ? refinedAnalyzed.sceneSource : route.sceneSource;
            route.fallbackReason = fallbackReason || null;
        });

        // Keep the first route and the regular candidates' weather/scene tier
        // independent of the optional comparison. A missing tile only drops it.
        const baselineResult = comparisonResults.find(result => result.route === selection.fastest);
        const solarMode = ['glareFree', 'shade'].includes(options.preferredRouteRole);
        const baselineAnalysis = baselineResult?.refinedAnalyzed;
        const daylightExposure = options.preferredRouteRole === 'shade' ? baselineAnalysis?.sunlitTimeSeconds :
            (baselineAnalysis && glareMetrics(baselineAnalysis).strongSeconds);
        if (solarMode && selection.precisionCandidates.length < 5 && baselineResult?.ready &&
            ['scene', 'hybrid-scene'].includes(baselineAnalysis.analysisMode) && daylightExposure >= 30 &&
            !constrained()) {
            const raw = solarReserve(allowedCandidates, filteredCandidates, selection.fastest.raw, maxExtraSeconds);
            if (raw) {
                try {
                    const candidate = await analyzeRawRoute(raw, analyzedRoutes.length, dateObj, timeOfDayAdjustment, options.signal,null,null,null,null,options.passageQuote);
                    const result = await refineRoute(candidate);
                    if (result.ready && result.refinedAnalyzed.analysisMode === baselineAnalysis.analysisMode &&
                        result.refinedAnalyzed.weatherMode === baselineAnalysis.weatherMode) {
                        comparisonResults = [...comparisonResults, result];
                        selection.precisionCandidates.push(candidate);
                        analyzedRoutes.push(candidate);
                    }
                } catch (error) {
                    if (options.signal?.aborted || options.sceneSignal?.aborted) throw error;
                    window.DebugLogger?.log?.('solar-reserve-unavailable', {reason:error?.name});
                }
            }
        }
        // A cheap timing check can discard a tree, but cannot establish that a
        // detour actually loses its benefit. Recast only promising matched pairs.
        if(review.has(selection.fastest)&&review.size>=2&&window.ShadeExposure?.paired){
            const eligible=comparisonResults.filter(x=>x.ready&&x.refinedAnalyzed?.weatherMode===baselineAnalysis?.weatherMode&&
                x.refinedAnalyzed.analysisMode===baselineAnalysis?.analysisMode&&review.has(x.route));
            const base=eligible.find(x=>x.route===selection.fastest);
            const score=x=>x.refinedAnalyzed.shadeEstimate?.weighted;
            const contenders=!base?[]:eligible.filter(x=>x!==base&&score(base)-score(x)>=MIN_SUNLIT_TIME_REDUCTION_SEC&&
                x.refinedAnalyzed.sunlitTimeSeconds<=base.refinedAnalyzed.sunlitTimeSeconds&&
                routeDurationForSelection(x.route)<=routeDurationForSelection(base.route)+maxExtraSeconds+.001)
                .sort((a,b)=>score(a)-score(b)).slice(0,2);
            if(contenders.length)for(const item of [base,...contenders]){
                const shifts=[];
                for(const sign of [-1,1]){
                    if(options.signal?.aborted||options.sceneSignal?.aborted)throw createAbortError();
                    if(constrained())break;
                    try{
                        const check=await review.get(item.route)(sign);
                        if(check.weatherMode!==item.refinedAnalyzed.weatherMode||!check.shadeEstimate)break;
                        const {weighted,coverage}=check.shadeEstimate;
                        shifts.push({weighted,coverage});
                    }catch(err){
                        if(options.signal?.aborted||options.sceneSignal?.aborted)throw err;
                        break;
                    }
                }
                if(shifts.length===2)item.refinedAnalyzed.shadeEstimate.shifts=shifts;
            }
        }
        review.clear();
        const finalResult = buildTieredProgress(comparisonResults, 'precision-final', false);

        // OSRM/heuristic progress is emitted before the optional scene
        // requests.  Emit the refined roles as a second progress event so a
        // caller can update its UI (and, when safe, the active guidance route)
        // without waiting for another route request.  This callback is
        // guarded by the caller's AbortSignal/generation in app.js, just like
        // the initial event.
        if (options.signal && options.signal.aborted) throw createAbortError();
        if (typeof options.onProgress === 'function') {
            await options.onProgress(finalResult);
        }
        return finalResult;
    }

    /* Web Worker for background solar analysis (UI thread offloading) */
    let solarWorker = null;
    let workerCallId = 0;
    const workerCallbacks = new Map();
    let workerUnavailable = false;
    let workerGeneration = 0;
    let workerRestartCount = 0;
    const MAX_WORKER_RESTARTS = 1;
    const DEFAULT_WORKER_TIMEOUT_MS = 8000;
    const MAX_WORKER_TIMEOUT_MS = 30000;

    function calculateWorkerTimeoutMs(coordinates, scene, overrideMs = null) {
        if (Number.isFinite(Number(overrideMs)) && Number(overrideMs) > 0) return Number(overrideMs);
        const coordinateCount = Array.isArray(coordinates) ? coordinates.length : 0;
        const terrainCount = scene && Array.isArray(scene.terrainSamples) ? scene.terrainSamples.length : 0;
        const buildingCount = scene && Array.isArray(scene.buildings) ? scene.buildings.length : 0;
        // Structured cloning and ray tests grow with both route samples and
        // scene size. Short routes retain the old 8 s watchdog, while a
        // legitimate 100+ km mobile analysis gets enough time without allowing
        // a permanently silent Worker to stall indefinitely.
        const workloadAllowance = Math.min(22000,
            coordinateCount * 8 + terrainCount * 0.05 + buildingCount * 1.5);
        return Math.min(MAX_WORKER_TIMEOUT_MS, Math.max(DEFAULT_WORKER_TIMEOUT_MS,
            Math.ceil(DEFAULT_WORKER_TIMEOUT_MS + workloadAllowance)));
    }

    function createAbortError() {
        const error = new Error('Solar analysis request was aborted');
        error.name = 'AbortError';
        return error;
    }

    function settleWorkerCallback(id, outcome, value) {
        const callback = workerCallbacks.get(id);
        if (!callback) return;
        workerCallbacks.delete(id);
        if (callback.timeoutId) clearTimeout(callback.timeoutId);
        if (callback.abortHandler && callback.signal) {
            callback.signal.removeEventListener('abort', callback.abortHandler);
        }
        try {
            if (outcome === 'reject') callback.reject(value);
            else callback.resolve(value);
        } catch (error) {
            // A consumer callback must never break cleanup for other requests.
            console.warn('Solar Worker callback handling warning:', error);
        }
    }

    function fallbackPendingWorkerCalls(generation = null) {
        const pending = Array.from(workerCallbacks.entries());
        pending.forEach(([id, callback]) => {
            if (generation !== null && callback.generation !== generation) return;
            try {
                if (callback.signal && callback.signal.aborted) {
                    settleWorkerCallback(id, 'reject', createAbortError());
                } else {
                    settleWorkerCallback(id, 'resolve', callback.fallback());
                }
            } catch (error) {
                settleWorkerCallback(id, 'reject', error);
            }
        });
    }

    function markWorkerUnavailable(error, generation = null, allowRestart = true) {
        if (error) console.warn('Solar Worker unavailable; using synchronous analysis:', error);
        if (generation !== null && generation !== workerGeneration) return;
        const failedWorker = solarWorker;
        solarWorker = null;
        workerGeneration++;
        if (failedWorker && typeof failedWorker.terminate === 'function') {
            try { failedWorker.terminate(); } catch (terminateError) { /* best effort */ }
        }
        // Resolve all in-flight analyses immediately.  They must not remain
        // pending until the 8-second hung-worker safety timeout.
        fallbackPendingWorkerCalls(generation);
        if (allowRestart && workerRestartCount < MAX_WORKER_RESTARTS) {
            workerRestartCount++;
            workerUnavailable = false;
        } else {
            workerUnavailable = true;
        }
    }

    function initSolarWorker() {
        if (workerUnavailable) return false;
        if (solarWorker) return true;
        try {
            const worker = new Worker('js/solar-worker.js');
            const generation = ++workerGeneration;
            solarWorker = worker;
            worker.onmessage = function (e) {
                if (solarWorker !== worker || workerGeneration !== generation) return;
                const { id, result } = e.data;
                if (workerCallbacks.has(id)) settleWorkerCallback(id, 'resolve', result);
            };
            worker.onerror = error => markWorkerUnavailable(error, generation, true);
            worker.onmessageerror = error => markWorkerUnavailable(error, generation, true);
            return true;
        } catch (e) {
            workerUnavailable = true;
            fallbackPendingWorkerCalls();
            return false;
        }
    }

    /**
     * Async version of analyzeRouteSegments that runs in a Web Worker.
     * Falls back to synchronous main-thread computation if Worker is unavailable.
     */
    function analyzeRouteSegmentsAsync(coordinates, dateObj, durationSec, steps, scene = null, signal = null, workerOptions = {}) {
        const weatherProfile = workerOptions && workerOptions.weatherProfile || null;
        if(scene&&window.SceneShadow?.withRouteTunnels)scene=window.SceneShadow.withRouteTunnels(scene,steps);
        // Set before structured clone so worker and fallback use the same eye height.
        const shadeContext=workerOptions.shadeContext?.tiles?{...workerOptions.shadeContext,
            approaches:window.ShadeExposure?.approaches?.(steps)}:workerOptions.shadeContext;
        const driver=shadeContext?.profile||window.DriverProfile?.get?.();
        if(scene&&driver)scene={...scene,driverEye:driver.on?driver.eye:null};

        const lightInput=workerOptions?.lightInput;
        const shift=workerOptions.shift||0;
        const fallback = (profile=weatherProfile) => {
            if (signal && signal.aborted) throw createAbortError();
            const light=lightInput&&window.RoadLight?.prepare(lightInput,scene,dateObj.getTime(),
                (ms,lat,lng)=>SunCalc.getPosition(new Date(ms+shift*Math.min(600000,(ms-dateObj.getTime())*.15)),lat,lng));
            const geometry=light?.coordinates||coordinates;
            const result = analyzeRouteSegments(geometry, dateObj, durationSec, steps,
                light?{...scene,lightLookup:light.lookup,lightHits:light.hits}:scene, profile,shift);
            if(light)result.lightAxis=light.meta;
            if(shadeContext)result.shadeEstimate=window.ShadeExposure?.summarize(result.segments,shadeContext);
            result.coordinates = geometry;
            return result;
        };

        if (signal && signal.aborted) return Promise.reject(createAbortError());

        if (initSolarWorker() && solarWorker) {
            const timeLookup = buildStepTimeLookup(coordinates, steps, durationSec);
            const generation = workerGeneration;
            const timeoutMs = calculateWorkerTimeoutMs(coordinates, scene, workerOptions.timeoutMs);
            return new Promise((resolve, reject) => {
                const id = ++workerCallId;
                const callback = {
                    resolve,
                    reject,
                    fallback,
                    signal,
                    generation,
                    timeoutId: null,
                    abortHandler: null
                };
                workerCallbacks.set(id, callback);
                if (signal) {
                    callback.abortHandler = () => settleWorkerCallback(id, 'reject', createAbortError());
                    signal.addEventListener('abort', callback.abortHandler, { once: true });
                }
                callback.timeoutId = setTimeout(() => {
                    if (workerCallbacks.has(id)) {
                        try {
                            // A silent worker is unhealthy too. Terminate the
                            // generation and settle every pending callback;
                            // the bounded restart budget prevents repeated
                            // multi-second stalls during one app session.
                            markWorkerUnavailable(new Error('Solar Worker response timeout'), generation, true);
                        } catch (error) {
                            settleWorkerCallback(id, 'reject', error);
                        }
                    }
                }, timeoutMs);

                try {
                    solarWorker.postMessage({
                        id,
                        coordinates,
                        startTimestamp: dateObj.getTime(),
                        durationSec,
                        timeLookup: Array.from(timeLookup),shift,
                        lightInput,
                        shadeContext,
                        scene,
                        weatherProfile
                    });
                } catch (error) {
                    markWorkerUnavailable(error, generation, true);
                }
            }).then(result => {
                if (signal && signal.aborted) throw createAbortError();
                if (result && result.weatherFallbackRequired) {
                    // The worker detected incomplete forecast coverage. Re-run
                    // uniformly with Bird values; never mix tiers by segment.
                    return fallback(null);
                }
                // Worker returns segments without coordinates; add them back.
                if (result && !result.coordinates) result.coordinates = coordinates;
                return result;
            });
        }

        // Sync fallback
        return Promise.resolve().then(fallback);
    }

    return {
        glareCorridor, buildExplorationViaPoints,
        calculateBearing: calculateBearing,
        calculateDistanceMeters: calculateDistanceMeters,
        distanceToRoute: distanceToRoute,
        pointToSegmentDistanceMeters: pointToSegmentDistanceMeters,
        snapHeadingToRoad: snapHeadingToRoad,
        snapPositionAndHeadingToRoad: snapPositionAndHeadingToRoad,
        calculateRemainingRouteDistance: calculateRemainingRouteDistance,
        buildRemainingDistanceLookup: buildRemainingDistanceLookup,
        calculateRemainingRouteDuration: calculateRemainingRouteDuration,
        calculateSegmentGlare: calculateSegmentGlare,
        calculateDirectSolarExposure: calculateDirectSolarExposure,
        estimateSegmentShade: estimateSegmentShade,
        segmentAtmosphereOptions: segmentAtmosphereOptions,
        calculateSolarUvIntensity: calculateSolarUvIntensity,
        buildStepTimeLookup: buildStepTimeLookup,
        createRouteIdentity: createRouteIdentity,
        sampleRouteGeometry: sampleRouteGeometry,
        buildPrecisionAnalysisGeometry: buildPrecisionAnalysisGeometry,
        mapPrecisionAnalysisToOriginalGeometry: mapPrecisionAnalysisToOriginalGeometry,
        geometryHausdorffDistanceMeters: geometryHausdorffDistanceMeters,
        geometryOverlapRatio: geometryOverlapRatio,
        areRoutesGeometricallySimilar: areRoutesGeometricallySimilar,
        selectPrecisionCandidates: selectPrecisionCandidates,
        selectRouteRoles: selectRouteRoles,
        buildHeuristicProgressResult: buildHeuristicProgressResult,
        sensitivity,calculateRouteTradeoff: calculateRouteTradeoff,
        glareMetrics, compareGlareRoutes, glareAlternativeReason, canReuseGlareSnapshot, refreshGlareSegments,
        routeSolarExposure: routeSolarExposure,
        routeSunlitTimeSeconds: routeSunlitTimeSeconds,
        compareShadeRoutes: compareShadeRoutes,
        routeShadeMetric: routeShadeMetric,
        applyExposureReductions: applyExposureReductions,
        routeContainsToll: routeContainsToll, routeDrivingQuality, filterDrivingCandidates, solarReserve,
        getRouteEndpoint: getRouteEndpoint,
        assignRoadDestination: assignRoadDestination,
        areValidRouteCoordinates: areValidRouteCoordinates,
        analyzeRouteSegments: analyzeRouteSegments,
        analyzeRouteSegmentsAsync: analyzeRouteSegmentsAsync,
        calculateWorkerTimeoutMs: calculateWorkerTimeoutMs,
        fetchAndAnalyzeRoutes: fetchAndAnalyzeRoutes
    };
})();
