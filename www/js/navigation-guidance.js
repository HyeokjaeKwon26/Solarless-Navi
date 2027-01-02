/* Route-relative guidance. Coordinates describe the selected route, not nearby roads. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NavigationGuidance = factory();
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';
    const rad = Math.PI / 180;
    const cache = new WeakMap();
    const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
    function distance(a, b) {
        const x = (b[0] - a[0]) * rad * Math.cos((a[1] + b[1]) * rad / 2);
        const y = (b[1] - a[1]) * rad;
        return Math.hypot(x, y) * 6371000;
    }
    function project(point, a, b) {
        const cos = Math.cos(point[1] * rad);
        const x = (b[0] - a[0]) * cos, y = b[1] - a[1];
        const t = clamp(((point[0] - a[0]) * cos * x + (point[1] - a[1]) * y) / (x * x + y * y || 1), 0, 1);
        const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        return { t, point: p, distance: distance(point, p) };
    }
    function model(route) {
        const cached = cache.get(route);
        if (cached && cached.coordinates === route.analyzed.coordinates && cached.sourceManeuvers === route.maneuvers &&
            cached.sourceLegs === route.raw?.legs && cached.sourceDistance === route.distanceMeters) return cached;
        const coordinates = route.analyzed.coordinates;
        const cumulative = [0], headings = [];
        for (let i = 0; i < coordinates.length - 1; i++) {
            const a = coordinates[i], b = coordinates[i + 1];
            cumulative.push(cumulative[i] + distance(a, b));
            headings.push((Math.atan2((b[0] - a[0]) * Math.cos((a[1] + b[1]) * rad / 2), b[1] - a[1]) / rad + 360) % 360);
        }
        const total = cumulative[cumulative.length - 1];
        let previous = 0;
        const source = (route.maneuvers || []).filter(m => Array.isArray(m.location));
        const turns = source.length ? stepGeometry(route)?.turns : null;
        // In-step fork hints have no provider step of their own. Keep the
        // exact step index for all other turns, including repeated crossings.
        const provider = source.filter(m => !m.verifiedBranch);
        const exactSteps = turns?.length === provider.length && provider.every((m, i) =>
            m.type === turns[i].type && samePoint(m.location, coordinates[turns[i].start]));
        let stepIndex = 0;
        const maneuvers = source.map((m, sequence) => {
            if (exactSteps && !m.verifiedBranch) {
                previous = cumulative[turns[stepIndex++].start];
                return { ...m, sequence, progressMeters: previous };
            }
            // Cumulative provider distance disambiguates repeat visits to the same
            // junction; geometry determines the actual distance used for guidance.
            const expected = route.distanceMeters > 0 && Number.isFinite(m.cumulativeDistance)
                ? total * m.cumulativeDistance / route.distanceMeters : previous;
            let best = null;
            const stop = exactSteps && turns[stepIndex] ? turns[stepIndex].start : coordinates.length - 1;
            for (let i = firstSegment(cumulative, previous - 1); i < stop; i++) {
                const p = project(m.location, coordinates[i], coordinates[i + 1]);
                const progress = cumulative[i] + p.t * (cumulative[i + 1] - cumulative[i]);
                if (progress + 1 < previous) continue;
                const offset = Math.abs(progress - expected);
                if (!best || p.distance < best.distance - 0.5 ||
                    (Math.abs(p.distance - best.distance) <= 0.5 && offset < best.offset)) {
                    best = { distance: p.distance, offset, progress };
                }
            }
            previous = best ? best.progress : previous;
            return { ...m, sequence, progressMeters: previous };
        });
        // A projected turn may regress by up to one metre. Prefix maxima
        // let a lower-bound search retain the original first eligible turn.
        let furthest = -Infinity;
        const turnThresholds = maneuvers.map(m => {
            if (m.type !== 'depart') furthest = Math.max(furthest, m.progressMeters);
            return furthest;
        });
        const result = { coordinates, cumulative, headings, total, maneuvers, turnThresholds,
            sourceManeuvers: route.maneuvers, sourceLegs: route.raw?.legs, sourceDistance: route.distanceMeters };
        cache.set(route, result);
        return result;
    }
    // First segment whose end reaches the lower edge of the progress window.
    // Equality matters at junctions and for duplicate vertices.
    function firstSegment(cumulative, minimum) {
        let low = 0, high = cumulative.length - 1;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (cumulative[mid + 1] < minimum) low = mid + 1;
            else high = mid;
        }
        return low;
    }

    const geometryCache = new WeakMap();
    const samePoint = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];
    function indexStepGeometry(coords, legs) {
        const spans = [], turns = [];
        let index = 0;
        for (const [legIndex, leg] of legs.entries()) for (const step of leg.steps || []) {
            const points = step.geometry?.coordinates;
            if (!points?.length || !samePoint(coords[index], points[0])) return null;
            const start = index;
            for (const p of points) {
                if (samePoint(coords[index], p)) continue;
                while (samePoint(coords[index], coords[index + 1])) index++;
                if (!samePoint(coords[index + 1], p)) return null;
                index++;
            }
            const turn = step.maneuver;
            if (turn && turn.type !== 'depart' && !(turn.type === 'arrive' && legIndex < legs.length - 1))
                turns.push({type: turn.type, start: samePoint(turn.location, coords[start]) ? start : -1});
            if (index > start) spans.push({start,end:index,name:step.name || '',ref:step.ref || ''});
        }
        while (samePoint(coords[index], coords[index + 1])) index++;
        return index === coords.length - 1 ? { spans, turns } : null;
    }
    function stepGeometry(route) {
        const coords = route.analyzed.coordinates, legs = route.raw?.legs;
        if (!Array.isArray(legs)) return null;
        let cached = geometryCache.get(route);
        if (!cached || cached.coords !== coords || cached.legs !== legs) {
            cached = { coords, legs, index: indexStepGeometry(coords, legs) };
            geometryCache.set(route, cached);
        }
        return cached.index;
    }
    function roadAt(route, snap) {
        if (!snap?.isSnapped || !Number.isInteger(snap.segmentIndex) || snap.segmentIndex<0) return null;
        const spans = stepGeometry(route)?.spans;
        if (!spans) return null;
        let low = 0, high = spans.length;
        while (low < high) {
            const mid = Math.floor((low+high)/2);
            if (spans[mid].end <= snap.segmentIndex) low=mid+1;
            else high=mid;
        }
        return spans[low] || null;
    }
    function match(route, fix, previous = null) {
        if (![fix.lng, fix.lat, fix.timestamp].every(Number.isFinite) || Math.abs(fix.lng) > 180 || Math.abs(fix.lat) > 90 ||
            (fix.accuracy !== undefined && (!Number.isFinite(fix.accuracy) || fix.accuracy <= 0 || fix.accuracy > 35))) {
            return { lat: fix.lat, lng: fix.lng, timestamp: fix.timestamp, isSnapped: false, reason: 'inaccurate', remainingMeters: Infinity };
        }
        const data = model(route), point = [fix.lng, fix.lat];
        const speed = Math.max(0, Number(fix.speedKmh) || 0) / 3.6;
        const accuracy = clamp(Number(fix.accuracy) || 10, 3, 35);
        const elapsed = previous ? (fix.timestamp - previous.timestamp) / 1000 : 0;
        if (previous && elapsed <= 0) return { isSnapped: false, reason: 'stale', timestamp: fix.timestamp, remainingMeters: Infinity };
        const continuous = previous && elapsed >= 0 && elapsed <= 15;
        const history = continuous ? (previous.history || []).filter(p => fix.timestamp - p.timestamp <= 8000) : [];
        const travelled = history.length ? history[history.length - 1].travelled + distance(point, history[history.length - 1].point) : 0;
        const allowance = Math.max(45, speed * Math.max(0, elapsed) * 1.8 + accuracy * 2);
        const candidates = [];
        let nearest = Infinity,roadHeading=null;
        let oppositeDistance = Infinity, forwardDistance = Infinity;
        let followsRouteCourse = false;
        const courseRadius = Math.min(30, accuracy*2 + 3);
        let motionConflict = false;
        const start = continuous ? firstSegment(data.cumulative,previous.progressMeters-120) : 0;
        const endMeters = continuous ? previous.progressMeters+allowance : Infinity;
        for (let i = start; i < data.coordinates.length-1 && data.cumulative[i]<=endMeters; i++) {
            const p = project(point, data.coordinates[i], data.coordinates[i + 1]);
            if (p.distance < nearest) {nearest=p.distance;roadHeading=data.headings[i];}
            if (p.distance > 40) continue;
            const progress = data.cumulative[i] + p.t * (data.cumulative[i + 1] - data.cumulative[i]);
            const headingKnown = fix.heading !== null && fix.heading !== undefined && Number.isFinite(fix.heading) && speed >= 2.2;
            const difference = headingKnown ? Math.abs((fix.heading - data.headings[i] + 540) % 360 - 180) : 0;
            if (difference > 110) {
                if (p.distance <= 20 && accuracy <= 20 && speed >= 2.8) oppositeDistance=Math.min(oppositeDistance,p.distance);
                continue;
            }
            if (difference<=35) forwardDistance=Math.min(forwardDistance,p.distance);
            // The selected road itself may bend after the junction. Test the
            // local tangent as well as the initial bearing of the fork.
            if (headingKnown && difference<6 && p.distance<=courseRadius && p.t<1) followsRouteCourse=true;
            if (continuous && (progress < previous.progressMeters - 20 || progress > previous.progressMeters + allowance)) continue;
            // A string of individually plausible snaps must not creep onto a
            // later parallel/loop segment while the raw fixes barely move.
            const anchor = history.find(h => fix.timestamp - h.timestamp >= 2000);
            const moved = anchor ? travelled - anchor.travelled : 0;
            if (anchor && Math.abs(progress - anchor.progressMeters) > moved * 1.5 + accuracy + anchor.accuracy + 15) {
                motionConflict = true; continue;
            }
            const residual = anchor ? Math.abs(Math.max(0, progress - anchor.progressMeters) - moved) : 0;
            const score = p.distance + difference * 0.15 + (continuous ? Math.max(0, previous.progressMeters - progress) * 0.5 : 0) + Math.min(12, residual * 0.2);
            candidates.push({ ...p, score, progressMeters: progress, segmentIndex: i, difference:headingKnown?difference:null });
        }
        candidates.sort((a, b) => a.score - b.score);
        let best = candidates[0];
        // A one-second shortcut across a hairpin can fit inside the normal
        // 45 m search radius. Prefer a comparable point on the incoming
        // road only when actual motion AND the measured heading support it.
        const last=history.at(-1);
        const step=last?distance(point,last.point):0;
        const projected=speed*elapsed;
        const budget=Math.max(step,projected)+Math.max(6,accuracy*1.5);
        const tracked=last && elapsed>0 && elapsed<=2.5 && accuracy<=12 && last.accuracy<=12;
        let jump=null;
        if(tracked && best && best.progressMeters-previous.progressMeters>budget){
            const advance=best.progressMeters-previous.progressMeters;
            const consistent=candidates.find(c=>c.progressMeters>=previous.progressMeters-3 &&
                c.progressMeters-previous.progressMeters<=budget && c.distance<=accuracy+5 &&
                c.score<=best.score+8 && (speed<1.25 || (c.difference!==null && c.difference<=25 &&
                best.difference>=c.difference+25)));
            jump={advance,step,projected,adjusted:!!consistent};
            if(consistent)best=consistent;
        }
        const margin = Math.max(8, accuracy * 0.6);
        const ambiguous = best && candidates.some(c => Math.abs(c.progressMeters - best.progressMeters) > 60 && c.score - best.score < margin);
        const accepted = best && best.distance <= Math.min(40, Math.max(18, accuracy * 1.5)) && !ambiguous;
        // Near a hairpin, a return segment can pass within GPS error of the
        // forward leg. Neither proves reverse travel if both are plausible.
        const oppositeNearby=Number.isFinite(oppositeDistance) &&
            forwardDistance>Math.max(oppositeDistance+accuracy,courseRadius);
        const raw = { lat: fix.lat, lng: fix.lng, heading: fix.heading || 0, isSnapped: false,
            distMeters: nearest, roadHeading, segmentIndex: -1, t: 0, remainingMeters: Infinity, followsRouteCourse,
            reason: ambiguous ? 'ambiguous' : motionConflict ? 'motion-conflict' : oppositeNearby ? 'opposite-direction' : 'unmatched', timestamp: fix.timestamp };
        const evidence=fix.diagnostics?{reason:accepted?'matched':raw.reason,
            candidates:candidates.slice(0,3).map(c=>({index:c.segmentIndex,offsetM:Math.round(c.distance),
                score:Math.round(c.score),angle:c.difference===null?null:Math.round(c.difference),progressM:Math.round(c.progressMeters)}))}:undefined;
        // Crossing the distance cutoff by a couple of metres is not proof
        // of a road change while stationary. Bound this to the original fix,
        // not the last jitter sample, so a slow drift cannot drag the anchor.
        const stoppedAt=previous?.history?.at(-1)?.point;
        if(!accepted&&continuous&&speed<1.25&&previous.isSnapped&&stoppedAt&&accuracy<=10&&
            best&&best.distance<=21&&raw.reason==='unmatched'&&distance(point,stoppedAt)<=3&&
            Math.abs(previous.progressMeters-best.progressMeters)<=6){
            return {...previous,timestamp:fix.timestamp,distMeters:best.distance,stationary:true,evidence};
        }
        if (!accepted) return evidence?{...raw,evidence}:raw;
        // A GPS wobble at a red light should not rewind a maneuver or pick
        // the other side of a loop. Do not relax the distance or ambiguity gate.
        if(continuous&&speed<1.25&&previous.isSnapped&&previous.progressMeters>best.progressMeters&&
            previous.progressMeters-best.progressMeters<=Math.max(8,accuracy)&&
            distance(point,[previous.lng,previous.lat])<=Math.max(8,accuracy)){
            return {...previous,timestamp:fix.timestamp,distMeters:best.distance,history,stationary:true,evidence};
        }
        const result={ lat: best.point[1], lng: best.point[0], heading: data.headings[best.segmentIndex],
            isSnapped: true, roadHeading, distMeters: best.distance, segmentIndex: best.segmentIndex, t: best.t, followsRouteCourse,
            progressMeters: best.progressMeters, remainingMeters: data.total - best.progressMeters, speedKmh:speed*3.6, jump,
            timestamp: fix.timestamp, reason: 'matched', evidence, skipTo:previous?.skipTo,
            history: [...history, {point, timestamp: fix.timestamp, progressMeters: best.progressMeters, accuracy, travelled}].slice(-32) };
        // Retire only a passed turn. Never advance the GPS position or select
        // the second road on a prediction. Latch the handover against jitter.
        if(tracked && !jump && speed>=2.2 && step>=2 && best.difference!==null && best.difference<=35 &&
            best.distance<=Math.max(5,accuracy) && result.progressMeters>previous.progressMeters){
            const first=next(route,result),gap=first?.following?.distanceAfter;
            const past=result.progressMeters-first?.progressMeters;
            const circle=first && ['rotary','roundabout'].includes(first.type) &&
                first.following?.type==='exit '+first.type && best.difference<=20;
            if(gap>=8 && gap<=180 && past>0 && past<=8 && (circle || !/rotary|roundabout/.test(first.type))){
                const travel=clamp(Math.min(gap*.24,8-speed*.6),2,8);
                if(past>=Math.max(travel,accuracy*.5) && step<=projected+accuracy+4){
                    result.skipTo=first.progressMeters+.01;
                    result.handover=true;
                }
            }
        }
        return result;
    }
    // A delayed WebView copy is not independent evidence. A stationary, newer
    // GPS measurement is useful during recovery even if its coordinates repeat.
    const SIGNAL_GAP_MS=4000, EXPIRED_FIX_MS=10000, CONFIRM_MS=250;
    function needsConfirmation(previous, candidate, timestamp) {
        const last=previous.snap;
        if(previous.recovering || ['ambiguous','nearby-road-conflict','reacquiring','motion-conflict','inaccurate'].includes(previous.result?.reason))return true;
        if(!last) return false;
        const gap=timestamp-last.timestamp;
        return gap>=EXPIRED_FIX_MS || (gap>SIGNAL_GAP_MS &&
            (candidate.remainingMeters<=65 || candidate.progressMeters-last.progressMeters>20));
    }
    function throughRejoin(route,candidate,fix,previous){
        const last=previous.snap;
        if(!route||!last||previous.result?.reason!=='unmatched'||candidate.jump||
           !(fix.accuracy>0&&fix.accuracy<=10&&fix.speedKmh>=20&&candidate.distMeters<=9)||
           !Number.isFinite(fix.heading)||!Number.isFinite(candidate.heading))return false;
        const dt=(fix.timestamp-last.timestamp)/1000,delta=candidate.progressMeters-last.progressMeters;
        if(!(dt>=2&&dt<=4&&delta>=25&&delta<=Math.min(175,fix.speedKmh/3.6*dt*1.8+15))||
            Math.abs((fix.heading-candidate.heading+540)%360-180)>15)return false;
        const passed=next(route,candidate);
        if(!passed||!['continue','merge','fork'].includes(passed.type)||
            !(candidate.progressMeters>=passed.progressMeters&&passed.progressMeters>last.progressMeters))return false;
        const turns=model(route).maneuvers;
        for(let i=passed.sequence-1;i>=0&&turns[i].progressMeters>=last.progressMeters-40;i--){
            if(turns[i].type==='off ramp')return true;
        }
        return false;
    }
    function confirmMatch(candidate, fix, previous = {},route=null) {
        const recovering = needsConfirmation(previous,candidate,fix.timestamp);
        if (!candidate.isSnapped) return { result: candidate, pending: null,
            recovering: !!recovering || ['ambiguous','nearby-road-conflict','motion-conflict','inaccurate'].includes(candidate.reason) };
        if (!recovering) {
            // Suppress an already passed connector instruction, never force a snap.
            if(throughRejoin(route,candidate,fix,previous)){
                candidate.skipTo=candidate.progressMeters+.01;
                candidate.throughRejoin=true;
            }
            return { result: candidate, pending: null, recovering: false };
        }
        const pending = previous.pending;
        const elapsed = pending ? fix.timestamp - pending.timestamp : 0;
        const allowance = Math.max(45, Math.max(0, fix.speedKmh || 0) / 3.6 * elapsed / 1000 * 1.8 + Math.max(3, fix.accuracy || 10) * 2);
        if (pending && elapsed >= CONFIRM_MS && elapsed <= 5000 && candidate.progressMeters >= pending.progressMeters - 20 && candidate.progressMeters <= pending.progressMeters + allowance) {
            if(fix.speedKmh>=8 && previous.snap && candidate.progressMeters>previous.snap.progressMeters+12){
                // The normal -8 m tolerance must not replay a missed instruction
                // when a moving vehicle has just been confirmed on a later leg.
                candidate.skipTo=candidate.progressMeters+0.1;
            }
            return { result: candidate, pending: null, recovering: false };
        }
        return { recovering: true, pending: pending && elapsed < CONFIRM_MS ? pending : candidate,
            result: { ...candidate, lat: fix.lat, lng: fix.lng, isSnapped: false, reason: 'reacquiring', remainingMeters: Infinity } };
    }
    function paired(turn,following,gap,speedKmh){
        const action=t=>t&&['off ramp','turn','fork','end of road'].includes(t.type)&&
            /^(slight |sharp )?(left|right)$/.test(t.modifier);
        return gap>=8 && gap<=clamp(speedKmh/3.6*3,25,55) && action(turn) && action(following);
    }
    function next(route, snap) {
        if (!snap?.isSnapped || !Number.isFinite(snap.progressMeters)) return null;
        const { maneuvers, turnThresholds } = model(route);
        let index = 0, high = maneuvers.length;
        while (index < high) {
            const mid = Math.floor((index + high) / 2);
            if (turnThresholds[mid] < Math.max(snap.progressMeters - 8,snap.skipTo??-Infinity)) index = mid + 1;
            else high = mid;
        }
        if (index === maneuvers.length) return null;
        const m = maneuvers[index], following = maneuvers[index + 1];
        const distanceFromCar = Math.max(0, m.progressMeters - snap.progressMeters);
        if (distanceFromCar > 2500) return null;
        const speed=snap.speedKmh||0, gap=following?.progressMeters-m.progressMeters;
        const lookahead=clamp(speed/3.6*7,45,150);
        return { ...m, distanceFromCar,
            paired:distanceFromCar<=lookahead && paired(m,following,gap,speed),
            priorGap:index>0&&maneuvers[index-1].type!=='depart'?m.progressMeters-maneuvers[index-1].progressMeters:null,
            following: following && following.type !== 'arrive'
            ? { ...following, distanceAfter: Math.max(0, following.progressMeters - m.progressMeters) } : null };
    }
    // If a newly exposed turn is already within three seconds, use
    // one short instruction instead of immediately interrupting a prepare cue.
    function closeCue(distance,speedKmh,newRoute=false){
        // Keep the first street name after a reroute. A resumed route has
        // no previous prepare cue that the driver can rely on.
        return !newRoute&&speedKmh>=25&&distance<=Math.min(60,speedKmh/3.6*3);
    }
    function thresholds(speedKmh, maneuver = {}) {
        const speed = clamp(Number(speedKmh) || 0, 0, 180) / 3.6;
        const complex = complexTurn(maneuver);
        return { preview: clamp(speed * (complex ? 30 : 25), 250, complex ? 1200 : 1000), prepare: clamp(speed * (complex ? 14 : 10), 90, complex ? 450 : 400), execute: clamp(speed * 2, 20, 60) };
    }
    // The modifier describes the exit relative to the approach, not circulation.
    function clockwise(turn, country) {
        if (turn?.drivingSide === 'left' || turn?.drivingSide === 'right') return turn.drivingSide === 'left';
        const path = turn?.circleShape || [];
        let bend = 0, last;
        for (let i = 1; i < path.length; i++) {
            const [x,y] = path[i-1], [u,v] = path[i];
            if (distance(path[i-1], path[i]) < 1) continue;
            const bearing = Math.atan2((u-x)*Math.cos(y*rad), v-y)/rad;
            if (last !== undefined) {
                const delta = (bearing-last+540)%360-180;
                if (Math.abs(delta) < 105) bend += delta;
            }
            last = bearing;
        }
        if (Math.abs(bend) >= 35) return bend > 0;
        return /^(GB|UK|IE|JP|AU|NZ|ZA|IN|SG|MY|TH|ID|HK|MO|CY|MT|PK|BD|LK|KE|TZ|UG|ZM|ZW|BW|NA|MU|JM|TT|NP|BT|BN|FJ)$/i.test(country || '');
    }
    function complexTurn(m) { return !!(m.lanes || /ramp|fork|roundabout|rotary/.test(m.type || '') || m.following?.distanceAfter <= 180); }
    function laneArrows(indications) {
        const arrows = {straight:'↑','slight left':'↖',left:'←','sharp left':'↙','slight right':'↗',right:'→','sharp right':'↘',uturn:'↶'};
        return [...new Set((indications || []).map(v => arrows[v]).filter(Boolean))].join('');
    }
    function shortRoad(m, ko) {
        return [m.exits ? (ko ? `${m.exits}번 출구` : `Exit ${m.exits}`) : '', m.ref || m.name || ''].filter(Boolean).join(' · ');
    }
    function roadLabel(m, ko) {
        const parts = [m.name, m.ref].filter(Boolean);
        if (m.exits) parts.push(ko ? `${m.exits}번 출구` : `Exit ${m.exits}`);
        if (m.destinations) parts.push(m.destinations);
        return [...new Set(parts)].join(' · ');
    }
    function validSession(saved, now, ttl) {
        return !!(saved && saved.end && typeof saved.end.lat === 'number' && typeof saved.end.lng === 'number' &&
            Number.isFinite(saved.end.lat) && Number.isFinite(saved.end.lng) && Math.abs(saved.end.lat) <= 90 && Math.abs(saved.end.lng) <= 180 &&
            Number.isFinite(saved.savedAt) && now >= saved.savedAt && now - saved.savedAt <= ttl);
    }
    // Keep the battery hysteresis separate from thermal and OS power changes.
    function powerProfile(health, previousLow=false, manual=false, suppressed=false) {
        const h=health||{}, thermal=Number(h.thermalStatus)||0;
        const low=Number.isFinite(h.batteryPercent)&&h.batteryPercent>=0&&!h.charging&&
            !h.externalPowerConnected&&h.batteryPercent<=(previousLow?20:15);
        const critical=thermal>=3;
        const trigger=critical?'thermal-high':h.powerSaveMode?'system':low?'battery':thermal>=2?'thermal':'normal';
        const full=critical||manual||(!suppressed&&(low||h.powerSaveMode===true));
        const mode=full?'saver':thermal>=2?'reduced':'normal';
        return {mode,low,critical,trigger,reason:critical?trigger:manual?'manual':
            mode==='reduced'?'thermal':full?trigger:suppressed?'override':'normal'};
    }
    function shouldConserve(health,previous=false){return powerProfile(health,previous).mode==='saver';}
    // Only road-name fields are expanded: St. Louis and Dr. King must remain names.
    function spokenRoad(value) {
        const suffixes = { st:'Street', rd:'Road', av:'Avenue', ave:'Avenue', blvd:'Boulevard',
            dr:'Drive', ln:'Lane', ct:'Court', pkwy:'Parkway', hwy:'Highway', pl:'Place', sq:'Square',
            ter:'Terrace', cir:'Circle', tpke:'Turnpike', expy:'Expressway', fwy:'Freeway', ctr:'Center' };
        const compass={N:'North',S:'South',E:'East',W:'West',NE:'Northeast',NW:'Northwest',SE:'Southeast',SW:'Southwest'};
        return String(value || '')
            .replace(/\b(st|rd|ave|av|blvd|dr|ln|ct|pkwy|hwy|pl|sq|ter|cir|tpke|expy|fwy|ctr)\b\.?(?=\s*(?:(?:NE|NW|SE|SW|N|S|E|W)\.?)?\s*(?:$|[,;·]))/gi,
                (_, suffix) => suffixes[suffix.toLowerCase()])
            .replace(/\bI[- ](\d+)\b/g, 'Interstate $1').replace(/\bUS[- ](\d+)\b/g, 'U S Route $1')
            .replace(/\bMA[- ](\d+)\b/g,'Massachusetts Route $1')
            .replace(/(^|\s)(NE|NW|SE|SW|N|S|E|W)\.?(?=$|[,;·])/g,(_,space,dir)=>space+compass[dir]);
    }
    function speechSegments(text, language, names = []) {
        const segments = [];
        const roads = [...new Set(names.filter(name => typeof name === 'string' && /[A-Za-z]/.test(name)))].sort((a, b) => b.length - a.length);
        let rest = String(text || '');
        while (rest) {
            let found = null;
            for (const name of roads) {
                const at = rest.indexOf(name);
                if (at >= 0 && (!found || at < found.at)) found = { name, at };
            }
            if (!found) { segments.push({ text: rest, lang: language }); break; }
            if (found.at) segments.push({ text: rest.slice(0, found.at), lang: language });
            segments.push({ text: spokenRoad(found.name), lang: 'en-US' });
            rest = rest.slice(found.at + found.name.length);
        }
        return segments.filter(part => part.text.trim()).reduce((out, part) => {
            if (out.length && out[out.length - 1].lang === part.lang) out[out.length - 1].text += part.text;
            else out.push({ ...part });
            return out;
        }, []);
    }
    function voicePlan(segments, language) {
        return !segments.length ? segments : [{text:segments.map(part=>part.text).join(''),lang:language}];
    }
    function voiceCue(m, language, fallback, evidence={}) {
        const ko=language.startsWith('ko'), pick=(k,e)=>ko?k:e;
        const right=/right/.test(m.modifier), left=/left/.test(m.modifier);
        const side=right?pick('오른쪽','right'):left?pick('왼쪽','left'):'';
        const road=String(m.name||m.ref||'').split(';')[0].trim(), sign=String(m.destinations||'').split(';')[0].trim();
        const verb=right?'우회전': '좌회전';
        let basic,prepare,pass,lane;
        if(/^exit (roundabout|rotary)$/.test(m.type)){
            basic=pick('회전교차로에서 나가세요.','Exit the roundabout.');
        }else if(/roundabout|rotary/.test(m.type)){
            basic=m.exit?pick(`회전교차로에서 ${m.exit}번째 출구로 나가세요.`,`At the roundabout, take exit ${m.exit}.`):pick('회전교차로로 진입하세요.','Enter the roundabout.');
        }else if(m.modifier==='uturn'){
            basic=pick('유턴하세요.','Make a U-turn.');
        }else if(m.exits){
            const target=sign||road;
            basic=pick(`${m.exits}번 출구${target?', '+target+' 방면으로':'로'} 나가세요.`,`Take Exit ${m.exits}${target?' toward '+target:''}.`);
        }else if(m.type==='fork'&&evidence.rampSide){
            const k=evidence.rampSide>0?'오른쪽':'왼쪽',e=evidence.rampSide>0?'right':'left';
            basic=pick('큰길로 계속 직진하세요.','Stay on the main road.');
            prepare=pick(`${k} 진출로를 지나 큰길로 계속 가세요.`,`Stay on the main road past the ${e} ramp.`);
        }else if((m.type==='fork'||m.type==='off ramp')&&side){
            basic=pick(`갈림길에서 ${side} 길로 가세요.`,`At the fork, keep ${side}.`);
            if(sign)prepare=pick(`앞 갈림길에서 ${sign} 표지판을 따라 ${side} 길로 가세요.`,`At the fork, keep ${side} toward ${sign}.`);
        }else if(m.type==='on ramp'||m.type==='merge'){
            basic=pick(`${road?road+' 방면으로 ':''}합류하세요.`,`Merge${side?' '+side:''}${road?' onto '+road:''}.`);
        }else if(side){
            basic=pick(`${road?road+' 방면으로 ':''}${verb}하세요.`,`Turn ${side}${road?' onto '+road:''}.`);
            if(/slight|sharp/.test(m.modifier)){
                const gentle=m.modifier.startsWith('slight');
                basic=pick(`${road?road+' 방면으로 ':''}${side}으로 ${gentle?'완만하게':'크게'} 도세요.`,`Make a ${gentle?'slight':'sharp'} ${side}${road?' onto '+road:''}.`);
            }
            if(evidence.passGap)pass=pick(`첫 번째 ${side} 길은 지나고, 다음 ${road} 방면으로 ${verb}하세요.`,`Pass the first ${side}, then turn ${side} onto ${road}.`);
        }else if(m.modifier==='straight'||m.type==='continue'||m.type==='new name'){
            basic=pick(`${road?road+' 방면으로 ':''}계속 직진하세요.`,`Continue straight${road?' on '+road:''}.`);
        }else{
            const action=fallback(m.type,m.modifier);
            basic=road?pick(`${road} 방면 ${action}입니다.`,`${action} toward ${road}.`):action;
        }
        const valid=m.lanes?.valid,total=m.lanes?.total;
        if(Number.isInteger(total)&&total<=6&&valid?.length&&valid.length<total&&valid.every((n,i)=>n>=1&&n<=total&&(!i||n===valid[i-1]+1))){
            const count=valid.length, edge=valid[0]===1?'left':valid.at(-1)===total?'right':'';
            if(edge && count<=2){
                const k=edge==='right'?'오른쪽':'왼쪽';
                lane=pick(`${k} ${count===2?'두 개 ':''}차로를 이용하세요.`,count===2?`Use the ${edge} two lanes.`:`Use the ${edge} lane.`);
            }else if(count===1)lane=pick(`왼쪽에서 ${valid[0]}번째 차로를 이용하세요.`,`Use lane ${valid[0]} from the left.`);
        }
        let short;
        if(side&&!m.exits&&!evidence.rampSide){
            if(m.type==='fork'||m.type==='off ramp')short=pick(side+' 길로 가세요', 'Keep '+side);
            else if(['turn','end of road'].includes(m.type)&&['right','left'].includes(m.modifier))
                short=pick(verb+'하세요','Turn '+side);
        }
        return {basic,prepare:prepare||basic,pass,passGap:evidence.passGap,lane,short,priorGap:m.priorGap};
    }
    // Budget the current action before a second instruction can interrupt it.
    // Rate is supplied only for live speech, never change the written transcript.
    function speechSeconds(text,rate=1){
        const syllables=(text.match(/[가-힣]/g)||[]).length;
        const words=(text.match(/[a-z]+|\d+/gi)||[]).length;
        return .35+(syllables/4.6+words/2.55+(syllables&&words ? .25 : 0))/clamp(rate||1,.5,1.5);
    }
    function voiceMessage(plan,following,phase,meters,speed,ko,distanceText,ordinal=false,rate){
        const sentence=phase===3?plan.basic:plan.prepare;
        const lower=s=>s[0].toLowerCase()+s.slice(1);
        if(phase<3&&ordinal&&plan.pass&&meters>plan.passGap+6&&meters<plan.passGap+45)return plan.pass;
        if(phase===1){
            const preview=ko?`${distanceText(meters)} 앞에서 ${sentence}`:`In ${distanceText(meters)}, ${lower(sentence)}`;
            return plan.short&&following?.short&&following.distanceAfter>=8&&following.distanceAfter<=25 ?
                preview+(ko?' 이어서 바로 '+following.short+'.':' Then immediately '+lower(following.short)+'.'):preview;
        }
        // Only shorten execution for a tight chain. Preserve exit numbers,
        // special instructions, lane details and full street names in advance.
        const tight=d=>d>0&&d<=Math.min(90,speed/3.6*5);
        if(phase===3&&plan.short){
            if(following?.short&&tight(following.distanceAfter)&&!Number.isFinite(rate))
                return ko?plan.short+'. 이어서 '+following.short+'.':plan.short+', then '+lower(following.short)+'.';
            if((!following||following.distanceAfter>180)&&tight(plan.priorGap))return plan.short+'.';
        }
        let text=sentence;
        if(phase===2 && meters>70 && plan.lane)text+=' '+plan.lane;
        else if(following && following.distanceAfter<=180 && following.distanceAfter>0){
            const soon=following.distanceAfter<=Math.max(16,Math.min(55,speed/3.6*3));
            text+=ko?' 이어서 '+(soon?'바로 ':distanceText(following.distanceAfter)+' 더 가서 ')+following.basic:
                ' Then '+(soon?'immediately ':'in '+distanceText(following.distanceAfter)+', ')+lower(following.basic);
        }
        if(plan.short&&Number.isFinite(rate)&&phase>=2&&!(phase===2&&meters>70&&plan.lane)&&speed>=8&&following?.distanceAfter>0&&following.distanceAfter<=180){
            const window=Math.max(2,meters*3.6/speed-.45);
            if(speechSeconds(text,rate)>window){
                if(plan.short&&following.short&&following.distanceAfter<=speed/3.6*8){
                    const pair=ko?plan.short+'. 이어서 '+following.short+'.':plan.short+', then '+lower(following.short)+'.';
                    if(speechSeconds(pair,rate)<=window+following.distanceAfter*1.8/speed)return pair;
                }
                // Specialized exits and ordinal cues deliberately have no short form.
                if(phase===3&&plan.short&&speechSeconds(sentence,rate)>window)return plan.short+'.';
                return sentence;
            }
        }
        return text;
    }
    return { speechSeconds, SIGNAL_GAP_MS, EXPIRED_FIX_MS, CONFIRM_MS, model, clockwise, firstSegment, roadAt, match, confirmMatch, next, thresholds, closeCue, complexTurn, laneArrows, shortRoad, roadLabel, validSession, powerProfile, shouldConserve, spokenRoad, speechSegments, voicePlan, voiceCue, voiceMessage };
});
