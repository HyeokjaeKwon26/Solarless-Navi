// Offline only. Node 24: node tools/compare-gps-121.cjs ZIP_FOLDER [LOCAL_ROAD_CACHE]
// Validation archives omit true road IDs, per-fix turn ground truth and the
// exact installed road pack. Use identical simulated first windows if supplied.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {decode}=require('./analyze-validation.cjs');
const {baseline,roadPacks}=require('./replay-branches-117.cjs');
const G=require('../js/road-network');
const tag=process.argv.includes('--against121')?'app-v1.3.121':'app-v1.3.120';

function compare(trips,records,reference){
    const before={guidance:reference('navigation-guidance'),nearby:reference('nearby-roads'),rules:reference('route-state')};
    const after={guidance:require('../js/navigation-guidance'),nearby:require('../js/nearby-roads'),rules:require('../js/route-state')};
    const result={trips:trips.length,fixes:0,skipped:0,thresholds:0,thresholdChanges:0,offRouteEvents:0,
        withCandidates:0,temporalDisagreements:0,resolved:0,noisy:0,markerShifts:0,maxShiftM:0,
        before:{snapped:0,holds:0,rerouteSignals:0},after:{snapped:0,holds:0,rerouteSignals:0},
        newSignals:0,lostSignals:0,lostSnaps:0,gainedSnaps:0,progressChanges:0};
    for(const [i,{session,rows,routes}] of trips.entries()){
        const graph=records&&G.build({...records[i].pack,savedAt:session.started},session.started,{device:true});
        let index,route,a,b;
        for(const p of rows){
            const r=routes[p.route];
            if(!r?.coordinates?.length||r.truncated||![p.lat,p.lng,p.at].every(Number.isFinite)){
                result.skipped++;index=undefined;continue;
            }
            if(index!==p.route){
                index=p.route;route={analyzed:{coordinates:r.coordinates}};a={};b={};
            }
            const fix={lat:p.lat,lng:p.lng,timestamp:p.at,speedKmh:p.speed,heading:p.heading,accuracy:p.accuracy};
            function step({guidance,nearby,rules},state,counts){
                const c=guidance.match(route,fix,state.snap);
                const n=state.nearby=nearby.assess(graph,fix,c,state.nearby);
                if(c.isSnapped&&n.hold)Object.assign(c,{isSnapped:false,lat:p.lat,lng:p.lng,reason:'nearby-road-conflict'});
                Object.assign(state,guidance.confirmMatch(c,fix,state));
                const snap=state.result;
                if(snap.isSnapped){state.snap=snap;counts.snapped++;}
                const uncertain=['ambiguous','nearby-road-conflict','reacquiring','motion-conflict','inaccurate'].includes(snap.reason);
                if(uncertain)counts.holds++;
                let distance=snap.distMeters;
                if(!snap.isSnapped){
                    distance=Infinity;
                    for(let j=1;j<r.coordinates.length;j++)
                        distance=Math.min(distance,G.projection([p.lng,p.lat],r.coordinates[j-1],r.coordinates[j]).distance);
                }
                // Replay only the available distance, bearing and side-track predicates.
                // No inference of online availability, pending requests or fork events.
                state.off=rules.evaluateOffRoute(state.off,{...fix,fixAt:p.at,uncertain,distanceMeters:distance,
                    matchReason:snap.reason,oppositeDirection:snap.reason==='opposite-direction'});
                if(state.off.shouldReroute)counts.rerouteSignals++;
            }
            step(before,a,result.before);step(after,b,result.after);
            result.fixes++;
            if(b.nearby.paths?.length)result.withCandidates++;
            if(b.nearby.way!==b.nearby.preferred)result.temporalDisagreements++;
            if(b.nearby.resolved)result.resolved++;
            if(b.nearby.motion?.active)result.noisy++;
            const marker=after.nearby.marker(route,b.result,b.nearby,after.guidance.next);
            if(marker){result.markerShifts++;result.maxShiftM=Math.max(result.maxShiftM,marker.offset);}
            if(a.off.shouldReroute!==b.off.shouldReroute)result[b.off.shouldReroute?'newSignals':'lostSignals']++;
            if(a.result.isSnapped!==b.result.isSnapped)result[b.result.isSnapped?'gainedSnaps':'lostSnaps']++;
            else if(a.result.isSnapped&&a.result.progressMeters!==b.result.progressMeters)result.progressChanges++;
        }
        for(const e of session.guidance?.events||[]){
            if(e.kind==='reroute-start'&&e.reason==='off-route')result.offRouteEvents++;
            if(e.kind!=='turn-lead'||!Number.isFinite(e.speedKmh))continue;
            result.thresholds++;
            const turn={type:e.action,modifier:e.direction,verifiedBranch:e.verifiedBranch};
            const limits=api=>api.guidance.thresholds(e.speedKmh,turn);
            if(JSON.stringify(limits(before))!==JSON.stringify(limits(after)))result.thresholdChanges++;
        }
    }
    result.maxShiftM=+result.maxShiftM.toFixed(2);
    return result;
}

// Known-truth straight line. Noise is longitudinal only. Do not combine
// these distances with archived trips, which lack per-fix reference truth.
function markerStress(ref){
    const before=ref('navigation-guidance'),after=require('../js/navigation-guidance');
    const nearby=require('../js/nearby-roads'),route={analyzed:{coordinates:[[0,0],[.08,0]]}};
    return [1000,250].flatMap(intervalMs=>['clean','alternating6m','persistent25m'].map(kind=>{
        let baseline,candidate,n,shifts=0,old=0,current=0;
        const samples=100;
        for(let i=0;i<samples;i++){
            const x=100+15*i*intervalMs/1000;
            const error=kind==='clean'?0:kind==='alternating6m'?(i%2?-6:6):i>=15?25:0;
            const f={lat:0,lng:(x+error)/111195,accuracy:10,heading:90,speedKmh:54,timestamp:100000+i*intervalMs};
            baseline=before.match(route,f,baseline);
            candidate=after.match(route,f,candidate);
            n=nearby.assess(null,f,candidate,n);
            assert(candidate.isSnapped&&baseline.isSnapped&&candidate.timestamp===f.timestamp);
            assert.equal(candidate.progressMeters,baseline.progressMeters);
            const marker=nearby.marker(route,candidate,n,after.next);
            if(marker)shifts++;
            old+=Math.abs(baseline.lng*111195-x);
            current+=Math.abs((marker??candidate).lng*111195-x);
        }
        return {kind,intervalMs,samples,shifts,beforeMAEM:+(old/samples).toFixed(2),afterMAEM:+(current/samples).toFixed(2)};
    }));
}

function main(folder,cache){
    const ref=baseline(tag,['navigation-guidance','nearby-roads','route-state']);
    const files=fs.globSync('**/SolarLess-Validation-*.zip',{cwd:folder}).map(f=>path.join(folder,f)).filter(f=>fs.statSync(f).size);
    const trips=files.map(f=>decode(fs.readFileSync(f)));
    assert(trips.length&&new Set(trips.map(t=>t.session.started)).size===trips.length);
    const report={baseline:tag,routeOnly:compare(trips,null,ref),syntheticMarker:markerStress(ref)};
    if(cache){
        const selected=JSON.parse(fs.readFileSync(cache)).map(e=>files.find(f=>path.basename(f)===e.file));
        assert(selected.length&&selected.every(Boolean));
        const paired=selected.map(f=>trips[files.indexOf(f)]);
        report.simulatedRoadWindows=compare(paired,roadPacks(paired,selected,cache,true,ref('auto-roads')),ref);
    }
    console.log(JSON.stringify(report,null,2));
}
if(require.main===module)main(...process.argv.slice(2).filter(s=>s!=='--against121'));
