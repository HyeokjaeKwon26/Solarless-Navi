/* One selected itinerary, fixed traffic timing. No network queries or retained
 * scene tiles. The same file runs as a short-lived worker and as a test module. */
(function(root) {
    'use strict';
    const worker = typeof importScripts === 'function';
    if (worker) importScripts('nrel-spa.js','solar-physics.js','weather-radiation.js');

    function prepare(analysis, departureTiles) {
        const {segments, startTimestamp, weatherProfile} = analysis;
        if (!Number.isFinite(startTimestamp) || !segments?.length) return null;
        // Keep maneuver geometry, scene objects and the user's destination
        // out of the structured clone. Only tunnel shielding is time-invariant.
        const samples = segments.map(s => ({
            at: new Date(s.passTime).getTime(), seconds:s.segmentDurationSec,
            lat:s.p1[0], lng:s.p1[1], heading:s.heading, air:s.atmosphereOptions,
            tunnel:s.shadeSource === 'tunnel' || s.sceneOcclusion?.tunnel === true
        }));
        if (samples.some(s => ![s.at,s.seconds,s.lat,s.lng,s.heading].every(Number.isFinite) ||
            s.seconds < 0 || s.at < startTimestamp || Math.abs(s.lat)>90 || Math.abs(s.lng)>180) ||
            !samples.some(s=>s.seconds>0)) return null;
        return {startTimestamp, samples, weatherProfile, departureTiles};
    }

    function recommend(rows, limit=60) {
        const base = rows[0];
        // A short-lived dip at a single threshold is too weak to justify
        // waiting. Do not trade for a worse uninterrupted stretch or burden.
        const useful = rows.slice(1).filter((row,i) => {
            const neighbor = rows[i+2] || rows[i];
            return row.minutes<=limit && base.strong - row.strong >= 30 && row.longest <= base.longest &&
                row.burden < base.burden && neighbor.strong < base.strong && neighbor.burden < base.burden;
        });
        if (!useful.length) return 0;
        const minimum = Math.min(...useful.map(row=>row.strong));
        // Prefer the earliest departure within 15 seconds of the best result.
        return rows.indexOf(useful.find(row=>row.strong <= minimum+15));
    }

    function compare({samples, weatherProfile, startTimestamp}, progress, trace=false) {
        const physics = root.SolarPhysics;
        const rows = [];
        // Keep every bend, even on a long trip. Reduce the number of departure
        // times for very detailed routes rather than skipping short glare runs.
        const step = samples.length > 8000 ? 15 : samples.length > 3500 ? 10 : 5;
        let forecast = !!weatherProfile;
        function evaluate(minutes) {
            const high = new Uint8Array(samples.length);
            const rays = trace ? new Map() : null;
            let strong = 0, longest = 0, run = 0, weighted = 0;
            for (let i=0; i<samples.length; i++) {
                const s = samples[i];
                if (s.seconds===0) continue;
                if (s.tunnel) { run=0; continue; }
                const time = new Date(s.at+minutes*60000);
                const sun = physics.spaPosition(time,s.lat,s.lng,s.air);
                if (sun.model !== physics.REFERENCES.solarPosition) throw Error('SUN_POSITION_UNAVAILABLE');
                if (sun.altitude<=0) { run=0; continue; }
                const light = forecast ? root.WeatherRadiation.interpolateAt(weatherProfile,s.lat,s.lng,time)
                    : physics.birdClearSky(sun,time,s.air);
                if (!light || !Number.isFinite(light.dni)) return null;
                const risk = physics.disabilityGlare(s.heading,sun,light,0).normalizedPotential;
                weighted += risk*s.seconds;
                if (risk>.45) {
                    high[i]=1;
                    if (rays) rays.set(i,{azimuth:sun.azimuth,altitude:sun.altitude,risk});
                    strong+=s.seconds;
                    run+=s.seconds;
                    longest=Math.max(longest,run);
                } else run=0;
            }
            const row={minutes, strong, longest, burden:weighted+strong+longest, high};
            if (trace) Object.assign(row,{weighted,rays,checked:0,shield:new Uint8Array(samples.length)});
            return row;
        }
        for (let minute=0; minute<=60; minute+=step) {
            const row=evaluate(minute);
            if (!row) {
                if (!forecast) throw Error('IRRADIANCE_UNAVAILABLE');
                // If ANY daylight sample is missing, restart uniformly so the
                // end of a forecast cannot look like a favorable departure.
                forecast=false;
                rows.length=0;
                minute=-step;
                continue;
            }
            rows.push(row);
            progress?.(rows.length,1+60/step);
        }
        return {startTimestamp, rows, forecast};
    }

    if (worker) {
        root.onmessage = async ({data}) => {
            try {
                const trace=!!data.departureTiles?.length;
                const result=compare(data,(done,total)=>root.postMessage({done,total}),trace);
                const send=out=>root.postMessage({result:out},out.rows.flatMap(row=>
                    row.shield?[row.high.buffer,row.shield.buffer]:[row.high.buffer]));
                if (!trace || !result.rows.some(row=>row.strong)) {
                    for (const row of result.rows) { delete row.rays; delete row.weighted; }
                    send(result);
                    return;
                }
                // The first pass remains usable even if cache access stalls.
                const preview={...result,rows:result.rows.map(({minutes,strong,longest,burden,high})=>
                    ({minutes,strong,longest,burden,high}))};
                root.postMessage({preview});
                try {
                    importScripts('scene-shadow.js','departure-shadows.js');
                    await root.DepartureShadows.refine(data,result);
                    send(result);
                } catch { send(compare(data)); }
            } catch { root.postMessage({failed:true}); }
        };
    } else {
        root.DepartureWindow = {prepare,compare,recommend};
    }
})(typeof self!=='undefined' ? self : globalThis);
