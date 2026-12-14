// Invoked by check-road-light.cjs with the same pinned scene packs as the light audit.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const baseline = require('../docs/data/light-routes-1.3.54.json');
const us = require('../docs/data/us-route-candidates.json').routes;
const kr = Object.values(require('../docs/data/kr-scene-comparison-2026-10-27.json').candidateArchive);
const point = ([lng,lat]) => ({lng,lat});
const round = n => Math.round(n * 1000) / 1000;

function metrics(route, timing=false) {
    const glare = ShadowRouter.glareMetrics(route.analyzed);
    const id = crypto.createHash('sha256').update(JSON.stringify(route.analyzed.coordinates)).digest('hex').slice(0,16);
    return {id,seconds:route.durationSec,...(timing?{base:route.baseDurationSec,extra:route.controlSeconds,controls:route.controls.map(h=>h.kind)}:{}),strong:round(glare.strongSeconds),longest:round(glare.longestSeconds),
        mode:route.analyzed.analysisMode,turns:glare.turnCount||0,turnCost:round(glare.turnCost||0)};
}
module.exports = async function compareDetours(region,manifestUrl,timing=false) {
    const rows = [];
    for (const row of baseline.rows.filter(r=>r.id.startsWith(region+'-'))) {
        const candidates = region==='KR' ? kr[Number(row.id.slice(3))-1] : us[row.id];
        const line = candidates[0].geometry.coordinates;
        // Match a phone in the replay region. The UTC solar timestamp remains unchanged.
        if(timing)process.env.TZ=({NE:'America/New_York',MW:'America/Chicago',KR:'Asia/Seoul',
            WE:'America/Los_Angeles',SO:row.id==='SO-M'?'America/Chicago':'America/New_York'})[region];
        const result = await ShadowRouter.fetchAndAnalyzeRoutes(point(line[0]),point(line.at(-1)),new Date(row.when),false,{
            preferredRouteRole:'glareFree', candidates:structuredClone(candidates), adaptiveLight:true,
            reviewExtra:true, maxExtraSeconds:300, precomputedManifestUrl:manifestUrl,
            disableLiveSceneFallback:true, disableWeatherRefinement:true, sceneConcurrency:1, scenePackConcurrency:2,
            precomputedPackTimeoutMs:60000, precomputedPackRetryCount:0, onProgress:()=>{}
        });
        const current = JourneyUpgrades.apply(result,5).routes;
        const all = current.all.map(route=>metrics(route,timing));
        if(!timing)assert.equal(metrics(current.fastest).id,row.after.fast);
        else for(const r of all){
            assert.ok(r.seconds>=Math.round(r.base)&&r.seconds<=Math.ceil(r.base*1.12));
            assert.equal(r.seconds,Math.round(r.base)+r.extra);
        }
        for (const old of row.after.roads) {
            assert.ok(all.some(r=>r.id===old.id && r.seconds-(r.extra||0)===old.duration),row.id+' '+row.when+' lost '+old.id);
        }
        rows.push({id:row.id,when:row.when,oldCount:row.after.roads.length,newCount:all.length,fast:metrics(current.fastest).id===row.after.fast,
            before:row.after.roads.find(r=>r.id===row.after.chosen),after:metrics(current.glareFree,timing),all});
    }
    assert.equal(rows.length,18);
    return rows;
};
