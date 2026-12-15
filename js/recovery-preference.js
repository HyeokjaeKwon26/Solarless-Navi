/* Foreground solar analysis uses lat/lon. The native wire format is GeoJSON lon/lat. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.RecoveryPreference=factory();})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    function point(p) {
        return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
            && Math.abs(p[0]) <= 85 && Math.abs(p[1]) <= 180;
    }
    function* evidence(route, now) {
        for (const segment of route?.analyzed?.segments || []) {
            const {p1,p2,glareRisk,occlusionRatio,passTime,irradiance} = segment;
            const at = new Date(passTime).getTime();
            if (!point(p1) || !point(p2) || !Number.isFinite(at) || Math.abs(at-now)>1800000
                || !Number.isFinite(glareRisk) || !Number.isFinite(occlusionRatio)
                || glareRisk<0 || glareRisk>1 || occlusionRatio<0 || occlusionRatio>1
                || irradiance?.model !== 'OPEN_METEO_FORECAST') continue;
            yield [p1[1],p1[0],p2[1],p2[0],glareRisk,occlusionRatio,at];
        }
    }
    function snapshot(routes,mode,budget,now=Date.now(),analysisAt=now){
        const segments = [];
        if (mode === 'glareFree' || mode === 'shade') {
            const cursors = [...new Set(routes || [])].map(route => evidence(route,now));
            const seen = new Set();
            // Alternate candidates so a long first route cannot consume the entire budget.
            while (cursors.length && segments.length < 512) {
                for (let i=0; i<cursors.length && segments.length<512;) {
                    const next = cursors[i].next();
                    if (next.done) { cursors.splice(i,1); continue; }
                    i++;
                    const key = next.value.join(',');
                    if (seen.has(key)) continue;
                    seen.add(key);
                    segments.push(next.value);
                }
            }
        }
        return {schema:2,mode:['fastest','simple','glareFree','shade'].includes(mode)?mode:'fastest',
            budgetSeconds:Math.max(0,Math.min(1500,Number(budget)*60||0)),createdAt:analysisAt,segments};
    }
    return {snapshot};
});
