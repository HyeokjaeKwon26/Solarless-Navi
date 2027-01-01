/**
 * Geocoder - Smart Location-Aware Fuzzy & Proximity Place Search Engine
 * Country-Specific Road Sign System (US MUTCD Signs, KR Red Circles, US STOP Signs)
 */

window.Geocoder = (function () {

    const API_TIMEOUT_MS = 7000;
    const SEARCH_CACHE_MAX = 24;
    const searchCache = new Map();
    let instantCache=null;
    const COUNTRY_CACHE_TTL_MS = 15 * 60 * 1000;
    const COUNTRY_NEGATIVE_CACHE_TTL_MS = 30 * 1000;
    const COUNTRY_CACHE_MAX = 64;
    const REVERSE_CACHE_TTL_MS = 15 * 60 * 1000;
    const REVERSE_NEGATIVE_CACHE_TTL_MS = 30 * 1000;
    const countryCache = new Map();
    const reverseCache = new Map();
    const reverseInFlight = new Map();

    function createApiError(code, messageKey, details, cause) {
        const error = new Error(code);
        error.code = code;
        error.messageKey = messageKey;
        error.details = details || '';
        if (cause) error.cause = cause;
        return error;
    }

    async function fetchJsonWithTimeout(url, options = {}) {
        const timeoutMs = options.timeoutMs || API_TIMEOUT_MS;
        const externalSignal = options.signal || null;
        const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        let timeoutId = null;
        let timedOut = false;
        let abortHandler = null;

        if (controller) {
            timeoutId = setTimeout(() => {
                timedOut = true;
                controller.abort();
            }, timeoutMs);
            if (externalSignal) {
                abortHandler = () => controller.abort();
                if (externalSignal.aborted) controller.abort();
                else externalSignal.addEventListener('abort', abortHandler, { once: true });
            }
        }

        try {
            const fetchOptions = {};
            if (controller) fetchOptions.signal = controller.signal;
            if (options.headers) fetchOptions.headers = options.headers;
            const key=window.ServiceHealth?'geocode:'+new URL(url).hostname:'';
            const transfer=async()=>{
                const response=await fetch(url,fetchOptions);
                if(!response.ok){
                    const error=createApiError('HTTP_ERROR',options.messageKey,String(response.status));
                    error.status=response.status;error.retryAfter=response.headers?.get?.('retry-after');throw error;
                }
                try{return {ok:true,data:await response.json()};}
                catch(error){if(error.name==='AbortError')throw error;throw createApiError('INVALID_JSON',options.messageKey,'invalid response',error);}
            };
            return (await (window.ServiceHealth?window.ServiceHealth.shared.run(key,transfer,{timedOut:()=>timedOut}):transfer())).data;
        } catch (e) {
            if (externalSignal && externalSignal.aborted) throw e;
            if (timedOut || (e && e.name === 'AbortError')) {
                throw createApiError('TIMEOUT', options.messageKey, 'geocode', e);
            }
            if (e && e.code) throw e;
            throw createApiError('NETWORK_ERROR', options.messageKey, 'geocode', e);
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
            if (externalSignal && abortHandler) externalSignal.removeEventListener('abort', abortHandler);
        }
    }

    function cacheSearchResults(key, results) {
        searchCache.delete(key);
        searchCache.set(key, { results, expiresAt: Date.now() + 5 * 60 * 1000 });
        instantCache=null;
        while (searchCache.size > SEARCH_CACHE_MAX) {
            searchCache.delete(searchCache.keys().next().value);
        }
    }

    function getDistanceKm(lat1, lon1, lat2, lon2) {
        const R = 6371; // Radius of the Earth in km
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                  Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                  Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    }

    function pointInPolygon(lat, lng, polygon) {
        let inside = false;
        for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
            const a = polygon[i];
            const b = polygon[j];
            const intersects = ((a[1] > lat) !== (b[1] > lat)) &&
                (lng < (b[0] - a[0]) * (lat - a[1]) / ((b[1] - a[1]) || Number.EPSILON) + a[0]);
            if (intersects) inside = !inside;
        }
        return inside;
    }

    // Conservative Great Britain outline. A broad UK bbox includes Ireland,
    // France, Belgium and the Netherlands, which can silently select mph.
    // Ambiguous points intentionally fall back to the international km/h mode.
    const GREAT_BRITAIN_POLYGON = [
        [-5.8, 50.0], [-4.0, 50.0], [-2.0, 50.5], [0.2, 50.7], [1.8, 51.0],
        [1.7, 52.1], [1.3, 52.7], [1.7, 53.4], [0.5, 54.0], [-0.2, 54.5],
        [-1.4, 55.0], [-2.0, 55.6], [-3.0, 58.7], [-5.0, 58.7], [-6.0, 57.5],
        [-5.5, 56.0], [-4.7, 55.3], [-4.8, 54.5], [-3.5, 53.5], [-4.5, 52.8],
        [-5.3, 52.2], [-4.0, 51.5], [-5.2, 50.8]
    ];

    // A conservative outline for the contiguous United States.  It is only
    // a local fallback when reverse geocoding has no ISO code; it intentionally
    // excludes Toronto, Tijuana and the broad Canadian/Mexican areas covered
    // by the old rectangular bbox.  Explicit OSM/reverse-geocoder country
    // codes always take precedence over this approximation.
    const CONTIGUOUS_US_POLYGON = [
        [-124.8, 48.9], [-123.2, 46.0], [-124.2, 42.0], [-120.0, 39.0],
        [-117.1, 32.8], [-114.7, 32.7], [-111.0, 31.3], [-108.2, 31.3],
        [-106.5, 31.8], [-104.0, 29.8], [-97.2, 25.8], [-90.1, 28.5],
        [-88.0, 30.2], [-85.0, 29.5], [-82.5, 27.0], [-80.0, 25.0],
        [-80.0, 31.0], [-75.0, 35.0], [-71.0, 41.0], [-67.0, 44.8],
        [-74.5, 45.0], [-79.0, 44.5], [-84.8, 46.0], [-89.5, 48.0],
        [-95.1, 49.0], [-104.0, 49.0], [-111.0, 49.0], [-120.0, 49.0],
        [-124.8, 48.9]
    ];

    // Alaska is split into a conservative mainland and panhandle outline so
    // Yukon/Whitehorse is not silently treated as US mph territory.
    const ALASKA_MAINLAND_POLYGON = [
        [-168.0, 54.5], [-160.0, 54.5], [-151.0, 57.0], [-145.0, 59.0],
        [-141.0, 60.5], [-141.0, 72.0], [-170.0, 72.0], [-173.0, 65.0],
        [-170.0, 60.0]
    ];
    const ALASKA_PANHANDLE_POLYGON = [
        [-135.5, 57.5], [-133.0, 57.5], [-133.0, 59.0], [-135.5, 59.0]
    ];

    function normalizeCountryCode(countryCode) {
        const value = String(countryCode || '').trim().toUpperCase();
        if (!value) return '';
        if (value === 'USA' || value === 'US') return 'US';
        if (value === 'GBR' || value === 'GB' || value === 'UK') return 'GB';
        if (value === 'KOR' || value === 'KR') return 'KR';
        return /^[A-Z]{2}$/.test(value) ? value : '';
    }

    function countryCacheKey(lat, lng) {
        // ~110m cells reduce the chance that one cache entry straddles a
        // national border while still suppressing repeated GPS lookups.
        return `${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}`;
    }

    function getCachedCountryCode(lat, lng) {
        const key = countryCacheKey(lat, lng);
        const entry = countryCache.get(key);
        if (!entry) return null;
        if (entry.expiresAt <= Date.now()) {
            countryCache.delete(key);
            return null;
        }
        countryCache.delete(key);
        countryCache.set(key, entry);
        // Empty string is a cached "unknown" result; null means no cache
        // entry.  Keeping that distinction prevents repeated reverse lookups
        // while a GPS position remains in the same cell.
        return entry.code;
    }

    function setCachedCountryCode(lat, lng, code, ttlMs = null) {
        const key = countryCacheKey(lat, lng);
        countryCache.delete(key);
        const normalized = normalizeCountryCode(code);
        const ttl = ttlMs || (normalized ? COUNTRY_CACHE_TTL_MS : COUNTRY_NEGATIVE_CACHE_TTL_MS);
        countryCache.set(key, { code: normalized, expiresAt: Date.now() + ttl });
        while (countryCache.size > COUNTRY_CACHE_MAX) countryCache.delete(countryCache.keys().next().value);
    }

    function getReverseCache(key) {
        const entry = reverseCache.get(key);
        if (!entry) return null;
        if (entry.expiresAt <= Date.now()) {
            reverseCache.delete(key);
            return null;
        }
        reverseCache.delete(key);
        reverseCache.set(key, entry);
        return entry.value;
    }

    function setReverseCache(key, value, ttlMs) {
        reverseCache.delete(key);
        reverseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
        while (reverseCache.size > COUNTRY_CACHE_MAX) reverseCache.delete(reverseCache.keys().next().value);
    }

    function abortablePromise(promise, signal) {
        if (!signal) return promise;
        if (signal.aborted) return Promise.reject(createApiError('ABORTED', 'searchNetworkError', 'reverse geocode aborted'));
        return new Promise((resolve, reject) => {
            const onAbort = () => {
                signal.removeEventListener('abort', onAbort);
                reject(createApiError('ABORTED', 'searchNetworkError', 'reverse geocode aborted'));
            };
            signal.addEventListener('abort', onAbort, { once: true });
            promise.then(value => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            }, error => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            });
        });
    }

    /* Country detection uses explicit ISO data when available, then a
     * conservative local boundary. It never treats a broad European bbox as
     * proof of UK units. */
    function detectCountry(lat, lng, countryCode = '') {
        const explicit = String(countryCode || '').trim().toUpperCase();
        if (explicit === 'US' || explicit === 'USA') return 'US';
        if (explicit === 'GB' || explicit === 'UK' || explicit === 'GBR') return 'GB';
        if (explicit === 'KR' || explicit === 'KOR') return 'KR';
        if (explicit) return 'INT';

        // USA Mainland, Alaska, Hawaii.  The contiguous outline is kept
        // deliberately conservative; unknown points use international km/h.
        const inGreatLakesCanadaBand = Number(lat) > 43.2 && Number(lat) < 46.0 &&
            Number(lng) > -83.5 && Number(lng) < -77.0;
        const inAlaska = pointInPolygon(Number(lat), Number(lng), ALASKA_MAINLAND_POLYGON) ||
            pointInPolygon(Number(lat), Number(lng), ALASKA_PANHANDLE_POLYGON);
        if (!inGreatLakesCanadaBand && (pointInPolygon(Number(lat), Number(lng), CONTIGUOUS_US_POLYGON) ||
            inAlaska ||
            (lat >= 18 && lat <= 23 && lng >= -161 && lng <= -154))) {
            return 'US';
        }

        // Republic of Korea
        if (lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132) {
            return 'KR';
        }

        // UK roads commonly use mph even when the OSM value has no suffix.
        if (pointInPolygon(Number(lat), Number(lng), GREAT_BRITAIN_POLYGON)) {
            return 'GB';
        }

        return 'INT'; // International / European Default
    }

    // Forward submissions and reverse lookups share the public endpoint budget.
    let nextNominatimAt=0;
    async function nominatimJson(url,options) {
        while (nextNominatimAt>Date.now()) {
            if (options.signal?.aborted) throw createApiError('ABORTED','searchNetworkError','cancelled');
            await new Promise(resolve=>setTimeout(resolve,Math.min(1000,nextNominatimAt-Date.now())));
        }
        if (options.signal?.aborted) throw createApiError('ABORTED','searchNetworkError','cancelled');
        nextNominatimAt=Date.now()+1000;
        return fetchJsonWithTimeout(url,options);
    }

    async function fetchReverseGeocodeData(lat, lng, options = {}) {
        const key = countryCacheKey(lat, lng);
        const cached = getReverseCache(key);
        if (cached) return abortablePromise(Promise.resolve(cached), options.signal);
        let request = reverseInFlight.get(key);
        if (!request) {
            const url = `https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`;
            // The shared request owns its controller; an individual caller's
            // AbortSignal only detaches that caller and cannot cancel a
            // request another caller is already waiting for.
            const requestController = typeof AbortController !== 'undefined' ? new AbortController() : null;
            request = nominatimJson(url, {
                signal: requestController ? requestController.signal : null,
                timeoutMs: options.timeoutMs || API_TIMEOUT_MS,
                headers: { 'User-Agent': 'SolarisNav-MobileApp/1.0' },
                messageKey: 'searchNetworkError'
            }).then(data => {
                const value = {
                    displayName: data && data.display_name ? String(data.display_name) : '',
                    countryCode: normalizeCountryCode(data && data.address && data.address.country_code),
                    data: data || null
                };
                setReverseCache(key, value, value.displayName ? REVERSE_CACHE_TTL_MS : REVERSE_NEGATIVE_CACHE_TTL_MS);
                setCachedCountryCode(lat, lng, value.countryCode);
                return value;
            }).catch(error => {
                setReverseCache(key, { displayName: '', countryCode: '', data: null }, REVERSE_NEGATIVE_CACHE_TTL_MS);
                setCachedCountryCode(lat, lng, '', COUNTRY_NEGATIVE_CACHE_TTL_MS);
                throw error;
            }).finally(() => {
                if (reverseInFlight.get(key) === request) reverseInFlight.delete(key);
            });
            reverseInFlight.set(key, request);
        }
        return abortablePromise(request, options.signal);
    }

    async function resolveCountryCode(lat, lng, options = {}) {
        const explicit = normalizeCountryCode(options.countryCode);
        if (explicit) return explicit;
        const cached = getCachedCountryCode(lat, lng);
        if (cached !== null) return cached;
        try {
            const reverse = await fetchReverseGeocodeData(lat, lng, options);
            return reverse.countryCode || null;
        } catch (error) {
            if (options.signal && options.signal.aborted) throw error;
            console.warn('Country lookup warning:', error);
            return null;
        }
    }

    function pointToSegmentDistanceMeters(lat, lng, a, b) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return Infinity;
        const latScale = 111320;
        const lngScale = latScale * Math.max(0.01, Math.cos(Number(lat) * Math.PI / 180));
        const ax = (Number(a[1]) - Number(lng)) * lngScale;
        const ay = (Number(a[0]) - Number(lat)) * latScale;
        const bx = (Number(b[1]) - Number(lng)) * lngScale;
        const by = (Number(b[0]) - Number(lat)) * latScale;
        const dx = bx - ax;
        const dy = by - ay;
        const lengthSq = dx * dx + dy * dy;
        const t = lengthSq > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSq)) : 0;
        const projectedLat = Number(a[0]) + (Number(b[0]) - Number(a[0])) * t;
        const projectedLng = Number(a[1]) + (Number(b[1]) - Number(a[1])) * t;
        return getDistanceKm(lat, lng, projectedLat, projectedLng) * 1000;
    }

    function localWaySegment(lat, lng, element) {
        const geometry = Array.isArray(element?.geometry) ? element.geometry : [];
        let best = {distance:Infinity,bearing:null};
        for (let i = 0; i < geometry.length - 1; i++) {
            const a = [Number(geometry[i].lat), Number(geometry[i].lon)];
            const b = [Number(geometry[i + 1].lat), Number(geometry[i + 1].lon)];
            if (!a.every(Number.isFinite) || !b.every(Number.isFinite) || a[0]===b[0] && a[1]===b[1]) continue;
            const distance = pointToSegmentDistanceMeters(lat,lng,a,b);
            if (distance < best.distance) best = {distance,bearing:wayBearing(geometry[i],geometry[i+1])};
        }
        return best;
    }

    function bearingDifference(a, b) {
        return Math.abs(((Number(a) - Number(b) + 540) % 360) - 180);
    }

    function wayBearing(first,last) {
        const lat1 = Number(first.lat) * Math.PI / 180;
        const lat2 = Number(last.lat) * Math.PI / 180;
        const dLng = (Number(last.lon) - Number(first.lon)) * Math.PI / 180;
        const y = Math.sin(dLng) * Math.cos(lat2);
        const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
        return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    }

    function parseMaxspeed(rawValue, country) {
        const raw = String(rawValue || '').trim().toLowerCase();
        if (!raw || /^(signals|none|variable|national|walk|living_street)$/.test(raw)) return null;
        const match = raw.match(/^(\d+(?:[.,]\d+)?)\s*(mph|km\/h|kmh|kph)?$/);
        if (!match) return null;
        const numeric = Number(match[1].replace(',', '.'));
        if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 300) return null;

        const sourceUnit = match[2] === 'mph' ? 'mph' : 'km/h';
        const speedLimitKmh = sourceUnit === 'mph' ? numeric * 1.609344 : numeric;
        return {
            value: numeric,
            sourceUnit,
            speedLimitKmh,
            displayUnit: (country === 'US' || country === 'GB') ? 'mph' : 'km/h'
        };
    }

    /* OSM Overpass lookup for nearby speed-limit, tunnel, highway, toll and sign tags */
    let recentWays=null;
    function rankWays(lat,lng,wayCandidates,roadContext){
        const targetBearing = roadContext.heading !== null && roadContext.heading !== undefined &&
            Number.isFinite(Number(roadContext.heading)) ? Number(roadContext.heading) : null;
        const normalize = value => String(value || '').trim().toLowerCase();
        const names = [roadContext.name,roadContext.ref].map(normalize).filter(Boolean);
        const ranked = wayCandidates
            .map(elem => {
                const tags = elem.tags;
                const access = tags.motorcar || tags.motor_vehicle || tags.vehicle || tags.access;
                if (['no','private'].includes(access) ||
                    (!['yes','permissive','designated'].includes(access) &&
                    ['footway','cycleway','path','steps','pedestrian','bridleway','construction','proposed','platform'].includes(tags.highway))) return null;
                const local = localWaySegment(lat,lng,elem);
                if (local.distance > 25) return null;
                const difference = targetBearing === null ? null : bearingDifference(local.bearing,targetBearing);
                const directionError = difference === null ? 0 : ['yes','1','true'].includes(tags.oneway) ? difference :
                    tags.oneway === '-1' ? 180-difference : Math.min(difference,180-difference);
                if (directionError>65) return null;
                const sameName = [tags.name,tags.ref].some(value=>names.includes(normalize(value)));
                return {elem,difference,distance:local.distance,score:local.distance + directionError*.3 - (sameName?6:0)};
            }).filter(Boolean).sort((a,b)=>a.score-b.score);
        return {targetBearing,ranked};
    }
    function explicitLimit(tags,direction,country){
        if(!tags||tags['maxspeed:conditional']||tags['maxspeed:variable']&&tags['maxspeed:variable']!=='no'||
            tags['maxspeed:lanes']||tags['maxspeed:lanes:'+direction]||tags['maxspeed:'+direction+':lanes']||
            (direction?tags['maxspeed:'+direction+':conditional']:tags['maxspeed:forward:conditional']||tags['maxspeed:backward:conditional'])||
            (!direction&&(tags['maxspeed:forward']||tags['maxspeed:backward'])))return null;
        return parseMaxspeed(tags['maxspeed:'+direction]??tags.maxspeed,country);
    }
    // An ambiguous junction can have an unambiguous speed. Never choose a
    // road's other attributes by a speed tie, or transfer across parallel ways.
    function sharedLimit(ranked,country){
        const first=ranked[0];
        if(!first||first.distance>12)return null;
        const near=ranked.filter(c=>c.score-first.score<4);
        if(near.length<2)return null;
        const tags=first.elem.tags;
        if(!tags.name||!first.elem.nodes?.length)return null;
        let agreed=null;
        for(const c of near){
            if(c.elem.tags.name!==tags.name||c.elem.tags.layer!==tags.layer||c.distance>12||
                c.elem.tags.bridge!==tags.bridge||c.elem.tags.tunnel!==tags.tunnel||
                ![c.elem.nodes?.[0],c.elem.nodes?.at(-1)].some(n=>n!=null&&(first.elem.nodes[0]===n||first.elem.nodes.at(-1)===n)))return null;
            const parsed=explicitLimit(c.elem.tags,c.difference===null?null:c.difference<90?'forward':'backward',country);
            if(!parsed||(agreed&&agreed.speedLimitKmh!==parsed.speedLimitKmh))return null;
            agreed=parsed;
        }
        return agreed;
    }
    function localRoadLimit(lat,lng,context,graphs,country){
        if(!Number.isFinite(context?.heading)||!Number.isFinite(context.accuracy)||context.accuracy<=0||
           context.accuracy>20||!Array.isArray(graphs))return null;
        // The last 45 m response is safe to re-match inside its inner 20 m.
        // Re-evaluate the actual way and direction, never just carry a number.
        if(recentWays&&Date.now()>=recentWays.at&&Date.now()-recentWays.at<90000&&
            111320*Math.hypot(lat-recentWays.lat,(lng-recentWays.lng)*Math.cos(lat*Math.PI/180))<=19){
            const {ranked}=rankWays(lat,lng,recentWays.ways,context);
            const c=ranked[0];
            if(!c||c.distance>12)return null;
            if(ranked[1]&&ranked[1].score-c.score<4)return sharedLimit(ranked,country)?.speedLimitKmh??null;
            return explicitLimit(c.elem.tags,c.difference<90?'forward':'backward',country)?.speedLimitKmh??null;
        }
        const names=[context.name,context.ref].filter(Boolean).map(n=>n.trim().toLowerCase());
        let agreed=null;
        for(const g of graphs){
            const roads=g.nearbyRules?.(lng,lat,context.heading);
            if(!roads?.length)continue;
            const first=roads[0];
            if(first.distance>10)continue;
            if(roads.length>1&&roads[1].distance-first.distance<5)return null;
            const {tags,sign,heading}=first;
            if(!sign||bearingDifference(heading,context.heading)>32||(!names.length&&first.distance>6)||
                names.length&&![tags.name,tags.ref].some(v=>v&&names.includes(v.trim().toLowerCase())))return null;
            const limit=explicitLimit(tags,sign,country);
            if(!limit||agreed&&agreed.speedLimitKmh!==limit.speedLimitKmh)return null;
            agreed=limit;
        }
        return agreed?.speedLimitKmh??null;
    }
    async function fetchCurrentRoadSpeedLimitAndRules(lat, lng, options = {}) {
        // Overlap the two independent requests. Preserve the resolved ISO
        // country before choosing sign style and units near borders.
        const pendingCountry=resolveCountryCode(lat,lng,options).catch(()=>null);
        let resolvedCountryCode=getCachedCountryCode(lat,lng)||options.countryCode;
        let country = detectCountry(lat, lng, resolvedCountryCode || options.countryCode);
        let speedLimit = null;
        let isStopSignAhead = false;
        const controls=[];
        let isTunnel = false;
        let isMotorway = false;
        let isToll = false;
        let isTollBoothAhead = false;
        let roadName = "";
        let rawUnit = (country === 'US' || country === 'GB') ? 'mph' : 'km/h';
        let speedLimitKmh = null;
        let rawSpeedLimit = null;
        let rawSpeedLimitUnit = null;
        let errorCode = null;

        try {
            const query = `[out:json][timeout:5];
            (
              way(around:45,${lat},${lng})["maxspeed"];
              way(around:45,${lat},${lng})["tunnel"];
              way(around:45,${lat},${lng})["covered"];
              way(around:45,${lat},${lng})["highway"];
              way(around:45,${lat},${lng})["toll"];
              node(around:100,${lat},${lng})["highway"~"^(stop|give_way|traffic_signals|mini_roundabout)$"];
              node(around:100,${lat},${lng})["railway"="level_crossing"];
              node(around:100,${lat},${lng})["traffic_calming"];
              node(around:100,${lat},${lng})[~"^traffic_sign(:(forward|backward))?$"~"."];
              node(around:90,${lat},${lng})["barrier"="toll_booth"];
              node(around:90,${lat},${lng})["highway"="toll_booth"];
              way(around:90,${lat},${lng})["barrier"="toll_booth"];
            );
             out body geom;`;

            const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`;

            const data = await fetchJsonWithTimeout(url, {
                signal: options.signal,
                timeoutMs: 5000,
                messageKey: 'routeNetworkError'
            });
            resolvedCountryCode=await pendingCountry||resolvedCountryCode;
            country=detectCountry(lat,lng,resolvedCountryCode);
            rawUnit=(country==='US'||country==='GB')?'mph':'km/h';
            if(options.rememberRules&&!options.signal?.aborted)recentWays=null;
            if (data && Array.isArray(data.elements) && data.elements.length > 0) {
                const wayCandidates = data.elements.filter(elem => elem.type === 'way' && elem.tags &&
                    (elem.tags.highway || elem.tags.maxspeed) && Array.isArray(elem.geometry) && elem.geometry.length >= 2);
                const roadContext = options.roadContext || {};
                if(!options.signal?.aborted&&options.rememberRules){
                    recentWays=wayCandidates.length<=60&&wayCandidates.reduce((n,w)=>n+w.geometry.length,0)<=2400
                        ?{lat,lng,at:Date.now(),ways:wayCandidates}:null;
                }
                const {targetBearing,ranked}=rankWays(lat,lng,wayCandidates,roadContext);
                const match = ranked[0] && (!ranked[1] || ranked[1].score-ranked[0].score>=4) ? ranked[0] : null;
                const matchedWay = match?.elem;
                if(!matchedWay){
                    const shared=sharedLimit(ranked,country);
                    if(shared){
                        speedLimit=speedLimitKmh=shared.speedLimitKmh;
                        rawSpeedLimit=shared.value;rawSpeedLimitUnit=shared.sourceUnit;
                    }
                }

                // Suppress nearby side-road/behind signs. Missing way membership
                // is unknown, not evidence that the sign applies to this car.
                for (const elem of data.elements) {
                    const tags = elem.tags || {};
                    if (!matchedWay || !Array.isArray(matchedWay.nodes) || !matchedWay.nodes.includes(elem.id) ||
                        !Number.isFinite(elem.lat) || !Number.isFinite(elem.lon) || targetBearing === null) continue;
                    const signBearing = wayBearing({lat,lon:lng},elem);
                    if (bearingDifference(signBearing, targetBearing) > 60) continue;
                    const direction=match.difference<90?'forward':'backward';
                    const explicit=tags[tags.highway+':direction']||tags.direction;
                    if(explicit&&explicit!=='both'&&explicit!==direction)continue;
                    const way=matchedWay.tags;
                    const oneWay=['yes','1','true','-1'].includes(way.oneway);
                    const directed=explicit===direction||oneWay;
                    if(tags.stop==='minor'||(['stop','give_way'].includes(tags.highway)&&!directed&&tags.stop!=='all'))continue;
                    let kind=({stop:tags.stop==='all'?'all':'stop',give_way:'yield',traffic_signals:'signal',mini_roundabout:'round'})[tags.highway];
                    if(tags.railway==='level_crossing')kind='rail';
                    const type=globalThis.SpeedHumps?.fromTags(tags);
                    if(type||['bump','hump','table','cushion'].includes(tags.traffic_calming))kind='bump';
                    const sign=tags['traffic_sign:'+direction]||(directed?tags.traffic_sign:null);
                    if(sign)kind=({'US:R10-11':'noRed','US:S1-1':'school','KR:330':'bus','GB:602':'yield','JP:330':'stop','JP:303':'noEntry',
                        'JP:326':'oneWay','DE:306':'priority','DE:307':'priorityEnd','DE:270.1':'emissions','DE:205':'yield'})[sign]||kind;
                    if(kind){
                        controls.push({kind,...(kind==='bump'?{type}:{}),lat:elem.lat,lon:elem.lon,heading:targetBearing});
                        if(kind==='stop'||kind==='all')isStopSignAhead=true;
                    }
                    if (tags.barrier === 'toll_booth' || tags.highway === 'toll_booth') isTollBoothAhead = true;
                }

                if (matchedWay && matchedWay.tags) {
                    const tags = matchedWay.tags;
                    isMotorway = tags.highway === 'motorway' || tags.highway === 'motorway_link';
                    isToll = tags.toll === 'yes';
                    isTunnel = tags.tunnel === 'yes' || tags.tunnel === 'building_passage' || tags.covered === 'yes' || (tags.layer && parseInt(tags.layer, 10) < 0);
                    roadName = tags.name || tags.ref || '';
                    const direction = match.difference === null ? null : match.difference < 90 ? 'forward' : 'backward';
                    // Only an explicit zone or lane tag on the matched way can supply this context.
                    // Free driving has no itinerary. Require an unambiguous matching
                    // street and forward geometry before using city points on it.
                    if(globalThis.SpeedHumps?.cityCount&&globalThis.RoadControls?.match&&
                        direction&&roadName&&!isMotorway&&!isTunnel&&targetBearing!==null&&
                        matchedWay.geometry.every(p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon))){
                        const line=matchedWay.geometry.map(p=>[p.lon,p.lat]);
                        if(direction==='backward')line.reverse();
                        for(const h of globalThis.RoadControls.match(line,[{name:roadName,distance:Infinity}])){
                            if(!h.source||h.kind!=='bump'||bearingDifference(h.bearing,targetBearing)>32||
                                bearingDifference(wayBearing({lat,lon:lng},h),targetBearing)>32)continue;
                            const meters=p=>111195*Math.hypot((h.lon-p.lon)*Math.cos(lat*Math.PI/180),h.lat-p.lat);
                            if(meters({lat,lon:lng})>105||controls.some(p=>p.kind==='bump'&&meters(p)<20))continue;
                            controls.push({kind:'bump',type:h.type,lat:h.lat,lon:h.lon,heading:targetBearing});
                        }
                    }
                    const forwardNodes=matchedWay.geometry.filter(p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&
                        targetBearing!==null&&bearingDifference(wayBearing({lat,lon:lng},p),targetBearing)<30);
                    const contextTag=tags['traffic_sign:'+direction]||'';
                    const kind=tags['zone:school']==='yes'||tags['school_zone']==='yes'||contextTag==='US:S1-1'?'school':
                        (tags['bus:lanes:'+direction]||'').split('|').includes('designated')||contextTag==='KR:330'?'bus':
                        tags['zone:low_emission']==='yes'||contextTag==='DE:270.1'?'emissions':null;
                    if(kind&&forwardNodes.length&&direction){
                        const pt=direction==='forward'?forwardNodes[0]:forwardNodes.at(-1);
                        controls.push({kind,lat:pt.lat,lon:pt.lon,heading:targetBearing});
                    }
                    const parsed=explicitLimit(tags,direction,country);
                    if(parsed){
                        speedLimit=speedLimitKmh=parsed.speedLimitKmh;
                        rawSpeedLimit=parsed.value;
                        rawSpeedLimitUnit=parsed.sourceUnit;
                        rawUnit=parsed.displayUnit;
                    }
                }
            }
        } catch (e) {
            errorCode = e && e.code ? e.code : 'NETWORK_ERROR';
            console.warn("OSM road rules lookup warning:", e);
        }

        return {
            country: country,
            countryCode: resolvedCountryCode || normalizeCountryCode(options.countryCode) || null,
            speedLimit: speedLimit,
            speedLimitKmh: speedLimitKmh,
            rawSpeedLimit: rawSpeedLimit,
            rawSpeedLimitUnit: rawSpeedLimitUnit,
            isStopSignAhead: isStopSignAhead, controls,
            isTunnel: isTunnel,
            isMotorway: isMotorway,
            isToll: isToll,
            isTollBoothAhead: isTollBoothAhead,
            roadName: roadName,
            unit: rawUnit,
            errorCode: errorCode
        };
    }

    // Provider-independent ranking. Keep numbers exact, including ZIP codes.
    const suffixes = new Map(Object.entries({rd:'road',st:'street',ave:'avenue',av:'avenue',blvd:'boulevard',dr:'drive',
        ln:'lane',ct:'court',pkwy:'parkway',hwy:'highway',pl:'place',ter:'terrace',cir:'circle'}));
    const normalize = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu,'').normalize('NFC')
        .toLowerCase().replace(/['’]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
    const tokens = value => normalize(value).split(' ').filter(Boolean);
    const streetWords = value => tokens(value).map(w=>suffixes.get(w)||w);
    const hasOrigin = p => Number.isFinite(p?.lat) && Number.isFinite(p?.lng);
    const validPoint = p => hasOrigin(p) && Math.abs(p.lat)<=90 && Math.abs(p.lng)<=180;
    function oneEdit(a,b) {
        if (Math.min(a.length,b.length)<4 || Math.abs(a.length-b.length)>1 ||
            !/^\p{L}+$/u.test(a) || !/^\p{L}+$/u.test(b) || a===b) return false;
        if (a.length>b.length) [a,b]=[b,a];
        let i=0;
        while (i<a.length && a[i]===b[i]) i++;
        if (a.length!==b.length) return a.slice(i)===b.slice(i+1);
        return a.slice(i+1)===b.slice(i+1) ||
            (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2));
    }
    function queryInfo(value) {
        const raw = String(value||'').normalize('NFKC').trim().replace(/\s+/g,' ')
            .replace(/\s*[,，]+\s*/g,', ').replace(/(?:,\s*)+$/,'');
        const words=tokens(raw);
        // "02145 Somerville" is a postal query, but "12345 Main St" is a house.
        const postal=/^\d{5}$/.test(words[0]) && !words.slice(2).some(w=>suffixes.has(w)||[...suffixes.values()].includes(w));
        const numbered=!postal && /^\d+[a-z]?$/i.test(words[0]||'') && words.length>1;
        const clean = numbered ? raw.replace(/^(\d+[a-z]?),\s*/i,'$1 ').replace(/^(\d+[a-z]?\s+\S+(?:\s+\S+)*?)\s+(rd|st|ave|av|blvd|dr|ln|ct|pkwy|hwy|pl|ter|cir)\b\.?/i,
            (_,street,suffix)=>street+' '+suffixes.get(suffix.toLowerCase())) : raw;
        return {words,numbered,clean,street:streetWords(clean).slice(1),postal};
    }
    function rescueQuery(info) {
        const {words,clean,numbered}=info;
        if (numbered || words.length<3 || words.some(w=>/\d/.test(w)) ||
            words.some(w=>suffixes.has(w)||[...suffixes.values()].includes(w))) return '';
        const parts=clean.split(',').map(tokens).filter(p=>p.length);
        // Keep explicit city/state boundaries, including multi-word cities.
        let split=parts.length>1 ? parts[0].length : words.length-1;
        if(parts.length===1 && /^[a-z]{2}$/.test(words.at(-1))) split--;
        if(parts.length===1 && split>2 && /^(new|north|south|east|west|san|santa|los|fort|mount|saint)$/.test(words[split-1])) split--;
        if(split<2 || split>=words.length) return '';
        return words.slice(0,split-1).join(' ')+', '+words.slice(split).join(' ');
    }
    function match(info, item, partial, strict) {
        const {words,numbered,street}=info;
        const name = normalize(item.shortTitle), title = tokens(name);
        const full = tokens([item.displayName,item.regionCode,item.alias].filter(Boolean).join(' '));
        const road = streetWords(item.road);
        let score=0, correction='';
        if (!words.length) return {score};
        if (numbered) {
            if (normalize(item.houseNumber)!==words[0] || !road.length) return null;
            // Never correct a number, reorder street words, or borrow the
            // missing part of a street from the city or a business name.
            for (let i=0;i<street.length;i++) {
                const word=i<road.length?street[i]:words[i+1];
                const possible=i<road.length ? [road[i]] : full;
                if (possible.includes(word)) { score+=15; continue; }
                if (partial && i===street.length-1 && !/\d/.test(word) && possible.some(t=>t.startsWith(word))) continue;
                if (correction || i>=road.length || !oneEdit(word,road[i]) || suffixes.has(words[i+1]) ||
                    [...suffixes.values()].includes(word)) return null;
                correction=road[i];
            }
            return {score:score+(correction?-100:0),correction};
        }
        const initials=title.map(w=>w[0]).join('');
        const fields=[...new Set([...title,...full,...road])];
        let missed=0;
        for (const [i,word] of words.entries()) {
            if (title.includes(word)) score+=32;
            else if (full.includes(word) || road.includes(suffixes.get(word)||word)) score+=24;
            else if (word.length>=3 && initials===word) score+=26;
            else if (i===words.length-1 && !/\d/.test(word) && fields.some(t=>t.startsWith(word))) score+=16;
            else if (/\d/.test(word)) return null;
            else {
                const near=!correction && fields.find(t=>oneEdit(word,t));
                if (near) { correction=near; score+=8; }
                else missed++;
            }
        }
        if (missed && strict) {
            // A vector label with no city can only be a provisional match.
            // Require the full multi-word name in order, with at most one typo.
            if(item.source!=='map-place'||title.length<2||words.length<=title.length||
                title.some((w,i)=>words[i]!==w && !oneEdit(words[i],w)))return null;
        }
        if (missed && words.length>=3 && missed===words.length) return null;
        if (name===words.join(' ')) score+=50;
        if (name && words.join(' ').startsWith(name+' ')) score+=22;
        return {score:score-90*missed-(correction?42:0),correction,unconfirmed:missed>0};
    }

    function rankPlaces(query, origin, items, {partial=false, strict=false}={}) {
        const info=queryInfo(query), ranked=[];
        for (const raw of items) {
            if (!validPoint(raw) || !raw.displayName) continue;
            const item={...raw};
            if (info.numbered && (!item.houseNumber || !item.road)) {
                const parsed=String(item.displayName).match(/(?:^|,\s*)(\d+[a-z]?)\s*,?\s+([^,]+)/i);
                if (parsed) { item.houseNumber ||= parsed[1]; item.road ||= parsed[2]; }
            }
            const m=match(info,item,partial,strict || !!item.saved);
            if (!m) continue;
            item.correction=m.correction || '';
            item.unconfirmed=!!m.unconfirmed;
            item.distKm=hasOrigin(origin)?getDistanceKm(origin.lat,origin.lng,item.lat,item.lng):null;
            const score=m.score+(item.saved?3:0)-(item.source==='map-place'?12:0);
            ranked.push({item,score});
        }
        if (info.words.length) ranked.sort((a,b)=>b.score-a.score || (a.item.distKm??0)-(b.item.distKm??0));
        const results=[];
        for (const {item} of ranked) {
            if (results.some(r=>(r.placeId && r.placeId===item.placeId) ||
                (Math.abs(r.lat-item.lat)<0.0005 && Math.abs(r.lng-item.lng)<0.0005 &&
                (info.numbered || normalize(r.shortTitle)===normalize(item.shortTitle)) &&
                (!r.houseNumber || !item.houseNumber || normalize(r.houseNumber)===normalize(item.houseNumber)) &&
                (!r.road || !item.road || streetWords(r.road).join(' ')===streetWords(item.road).join(' '))))) continue;
            results.push(item);
            if (results.length===7) break;
        }
        return results;
    }

    // Successive prefixes frequently return the same records. Build a shared
    // pool once per cache mutation, preserving distinct branches and addresses.
    function instantProviderRows() {
        const now=Date.now();
        if (instantCache && instantCache.expiresAt>now) return instantCache.rows;
        const rows=[], seen=new Set();
        let expiresAt=Infinity;
        for (const [key,entry] of searchCache) {
            if (entry.expiresAt<=now) { searchCache.delete(key); continue; }
            expiresAt=Math.min(expiresAt,entry.expiresAt);
            for (const item of entry.results) {
                const signature=JSON.stringify(item);
                if (seen.has(signature)) continue;
                seen.add(signature);
                rows.push(item);
            }
        }
        instantCache={rows,expiresAt};
        return rows;
    }

    function instantPlaces(query,origin,saved=[]) {
        const items=saved.slice();
        if (query.trim().length>=2) {
            const info=queryInfo(query);
            if (window.PlaceLibrary) items.push(...PlaceLibrary.candidates(info));
            items.push(...instantProviderRows());
        }
        return rankPlaces(query,origin,items,{partial:true,strict:true});
    }
    function parseProvider(data,service,numbered) {
        const photon=service==='photon', rows=photon?data?.features:data;
        if (!Array.isArray(rows)) throw createApiError('INVALID_RESPONSE','searchNetworkError',service);
        const results=[];
        for (const row of rows) {
            if (!row) continue;
            const p=photon?row.properties:row.address||{};
            const point=photon?row.geometry?.coordinates:[row.lon,row.lat];
            if (!p || !Array.isArray(point) || point.length<2 ||
                !point.slice(0,2).every(v=>(typeof v==='number'||typeof v==='string') && String(v).trim() && Number.isFinite(Number(v)))) continue;
            const houseNumber=String(p.housenumber||p.house_number||''),road=String(p.street||p.road||'');
            const address=[houseNumber,road].filter(Boolean).join(' ');
            const name=photon?p.name:row.name;
            const displayName=String(photon?[name,address,p.city||p.town||p.district||p.locality,p.state,p.postcode,p.country]
                .filter(Boolean).join(', '):row.display_name||'').trim();
            if (!displayName) continue;
            const osmType=String((photon?p:row).osm_type||'').toLowerCase()[0], osmId=(photon?p:row).osm_id;
            const item={lat:Number(point[1]),lng:Number(point[0]),displayName,houseNumber,road,
                shortTitle:String((numbered && address)||name||address||displayName.split(',')[0]),
                source:service, regionCode:p['ISO3166-2-lvl4']||p.statecode||'',
                alias:[p.district,p.locality,p.suburb,p.town,p.postcode].filter(Boolean).join(' '),
                placeId:osmType&&osmId?osmType+'/'+osmId:null};
            if (validPoint(item)) results.push(item);
        }
        return results;
    }

    // Coalesce the same Photon query when Enter follows a typing request.
    // Cancel the underlying transfer when the final subscriber leaves.
    const pendingSearch = new Map();
    let memoryEpoch=0;
    function provider(service,info,origin,options) {
        const photon=service==='photon', hasCoords=hasOrigin(origin);
        const key=[service,info.clean.toLowerCase(),hasCoords?origin.lat.toFixed(3)+','+origin.lng.toFixed(3):'-'].join('|');
        const cached=searchCache.get(key);
        if (cached && cached.expiresAt>Date.now()) return Promise.resolve(cached.results);
        let task=pendingSearch.get(key);
        if (!task || task.controller.signal.aborted) {
            const q=encodeURIComponent(info.clean);
            let url=photon?'https://photon.komoot.io/api/?q='+q+'&limit=10':
                'https://nominatim.openstreetmap.org/search?format=json&q='+q+'&limit=10&addressdetails=1';
            if (hasCoords) url+=photon?'&lat='+origin.lat+'&lon='+origin.lng:
                '&viewbox='+[origin.lng-1.5,origin.lat+1.5,origin.lng+1.5,origin.lat-1.5].join(',')+'&bounded=0';
            const controller=new AbortController();
            task={controller,users:0,epoch:memoryEpoch};
            const request={signal:controller.signal,timeoutMs:options.timeoutMs||(photon?10500:API_TIMEOUT_MS),messageKey:'searchNetworkError'};
            task.promise=(photon?fetchJsonWithTimeout(url,request):nominatimJson(url,request)).then(data=>{
                const results=parseProvider(data,service,info.numbered);
                if (task.epoch===memoryEpoch && results.length && task.users && !controller.signal.aborted) cacheSearchResults(key,results);
                return results;
            }).finally(()=>{if(pendingSearch.get(key)===task)pendingSearch.delete(key);});
            pendingSearch.set(key,task);
        }
        task.users++;
        const release=()=>{
            if (--task.users===0) Promise.resolve().then(()=>{if(!task.users)task.controller.abort();});
        };
        return abortablePromise(task.promise,options.signal).finally(release);
    }

    async function searchPlaces(query,origin=null,options={}) {
        const info=queryInfo(query), startedAt=Date.now();
        if (!info.clean) return [];
        const submitted=options.includeNominatim!==false;
        const offline=typeof navigator!=='undefined' && navigator.onLine===false;
        const collected=[];
        let failed=0;
        const degraded=new Set();
        // This request only appends candidates. Reuse scoring between partial
        // publication, rescue checks and completion, never across queries.
        let scored=-1, matches;
        const ranked=()=>{
            if (scored!==collected.length) {
                matches=rankPlaces(query,origin,collected,{partial:!submitted});
                scored=collected.length;
            }
            return matches;
        };
        const check=()=>{if(options.signal?.aborted)throw createApiError('ABORTED','searchNetworkError','cancelled');};
        check();
        if (window.RoadPack?.graph) collected.push(...window.RoadPack.search(query,origin));
        if (offline) {
            collected.push(...instantPlaces(query,origin));
            if (!window.RoadPack?.graph && !collected.length && !window.PlaceLibrary?.stats().count) throw createApiError('NO_OFFLINE_ROAD_PACK','offlineSearchUnavailable','offline');
            return ranked();
        }
        const cacheEpoch=window.PlaceLibrary?.epoch();
        const publish=()=>{
            const list=ranked();
            if(list.length) {
                options.onResults?.(list);
                if(submitted && !options.signal?.aborted) window.PlaceLibrary?.remember(list,cacheEpoch);
            }
        };
        if (collected.length) publish();
        const load=async(service,requestInfo=info,recoveryBudget=0)=>{
            let items;
            const limits=recoveryBudget ? {...options,timeoutMs:Math.min(options.timeoutMs || 2500,recoveryBudget)} : options;
            try { items=await provider(service,requestInfo,origin,limits); }
            catch (error) { check();failed++;degraded.add(service);return; }
            check();
            if (recoveryBudget) items=rankPlaces(query,origin,items,{strict:true});
            collected.push(...items);
            if (items.length) publish();
        };
        let rescued=false;
        if (submitted) {
            const reduced=rescueQuery(info);
            let photonDone=false;
            const direct=load('nominatim');
            const photon=load('photon').finally(()=>{photonDone=true;});
            const backup=direct.then(async()=>{
                check();
                const needsHelp=()=>!degraded.has('nominatim') && (!photonDone||degraded.has('photon')) && !ranked().some(r=>!r.unconfirmed);
                if(reduced && needsHelp() && Date.now()-startedAt<3000) {
                    // Wait for the shared reverse/forward slot. A fast Photon hit,
                    // edited query or selection cancels the extra lookup.
                    let timer;
                    try {
                        await Promise.race([photon.then(()=>degraded.has('photon')?new Promise(()=>{}):undefined),new Promise(resolve=>{
                            timer=setTimeout(resolve,Math.max(0,nextNominatimAt-Date.now()+10));
                        })]);
                    } finally { clearTimeout(timer); }
                    check();
                    if(needsHelp() && Date.now()>=nextNominatimAt){
                        rescued=true;
                        await load('nominatim',queryInfo(reduced),2300);
                    }
                }
            });
            await Promise.all([photon,backup]);
        }
        else {
            await load('photon');
            if (options.fallbackNominatim && (!ranked().length || info.numbered)) await load('nominatim');
        }
        check();
        // On explicit searches only, try the name alone, then omit the
        // last name token but keep the city. Verify against the full query.
        if (submitted && !rescued && rescueQuery(info)) {
            const deadline=Math.min(startedAt+5000,Date.now()+2500);
            for (const skip of [info.words.length-1,info.words.length-2]) {
                check();
                const remaining=deadline-Date.now();
                if (remaining<300 || degraded.has('photon') || ranked().some(r=>!r.unconfirmed)) break;
                const reduced=info.words.filter((_,i)=>i!==skip).join(' ');
                await load('photon',queryInfo(reduced),remaining);
            }
        }
        if(failed)collected.push(...instantPlaces(query,origin));
        const results=ranked();
        if (failed && !results.length) throw createApiError('SEARCH_UNAVAILABLE','searchNetworkError','providers unavailable');
        return results;
    }

    async function reverseGeocode(lat, lng, options = {}) {
        try {
            const reverse = await fetchReverseGeocodeData(lat, lng, options);
            if (reverse.displayName) {
                const parts = reverse.displayName.split(',').map(part => part.trim());
                return parts.slice(0, 3).join(', ').trim();
            }
        } catch (e) {
            console.warn("Reverse geocode warning:", e);
        }
        return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    }

    return {
        searchPlaces, rankPlaces, instantPlaces, queryInfo, rescueQuery, tokens,
        clearSearchCache(){recentWays=null;memoryEpoch++;searchCache.clear();instantCache=null;},
        reverseGeocode: reverseGeocode,
        detectCountry: detectCountry,
        getCachedCountryCode: getCachedCountryCode,
        resolveCountryCode: resolveCountryCode,
        parseMaxspeed: parseMaxspeed,
        pointToSegmentDistanceMeters: pointToSegmentDistanceMeters,
        distanceToWayMeters: (lat,lng,element) => localWaySegment(lat,lng,element).distance,
        localRoadLimit,clearNearbyRules:()=>{recentWays=null;},
        fetchCurrentRoadSpeedLimitAndRules: fetchCurrentRoadSpeedLimitAndRules
    };
})();
