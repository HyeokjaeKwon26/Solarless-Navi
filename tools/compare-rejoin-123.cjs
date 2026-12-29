// Paired speculative branch check only. Freeze the first automatic 1.3.122
// window for each drive. No refresh, active line rejoin or extra data here.
// node tools/compare-rejoin-123.cjs REGION.osm.pbf LOCAL_ZIP_FOLDER
'use strict';
const assert=require('node:assert/strict');
const prior=require('./replay-branches-117.cjs');
const {replay}=require('./replay-branches-118.cjs');
const {load}=require('./compare-recovery-122.cjs');
const tag='app-v1.3.122';
function compare(trips,records,old){
    assert.equal(records.length,trips.length);
    assert.equal(new Set(records.map(row=>row.asOf)).size,1);
    for(let i=0;i<trips.length;i++){
        const window=old('auto-roads').windowAt(trips[i].routes[0].coordinates);
        assert.deepEqual(records[i].pack.boxes,window.boxes);
    }
    const report=replay(trips,records,old);
    assert.equal(report.reducedActualAttempts,0);
    assert.equal(Object.keys(report.corruptions.hits).length,0);
    const summary=(arm,prep,cache)=>{
        assert(prep.maxRollingCalls<=4&&prep.attempts<=2*prep.calls);
        return {accepted:arm.accepted,offered:cache.offered,hits:cache.hits,acceptedHits:cache.accepted,
            calls:prep.calls,attempts:prep.attempts,candidates:prep.candidates,maxRollingCalls:prep.maxRollingCalls,
            threadCpuMs:prep.threadCpuMs,wallMsPerMinute:prep.wallMsPerMinute,foregroundMs:arm.ms};
    };
    return {baseline:tag,coverage:'fixed-initial-window-1.3.122',asOf:report.asOf,trips:trips.length,
        events:report.events,paired:report.paired,unpaired:report.unpaired,fixes:report.fixes,
        before:summary(report.before,report.beforePreparation,report.beforeCache),
        after:summary(report.after,report.preparation,report.cache),
        sameDurationAsFresh:report.cache.sameDuration,expandedFreshOnHits:report.cache.coldExpanded,
        expandedWarmOnHits:report.cache.afterExpanded,
        invalidReuseTests:report.corruptions,delta:report.totalEffect};
}
module.exports={compare};
if(require.main===module){
    try{
        const [source,...inputs]=process.argv.slice(2);
        const old=prior.baseline(tag,['branch-preparation','branch-schedule']),trips=load(inputs);
        const records=prior.roadPacks(trips,[],source,false,old('auto-roads'));
        const result=compare(trips,records,old);
        console.log(JSON.stringify(result,null,2));
        if(result.delta.acceptedLost)process.exitCode=2;
    }catch{
        console.error('Check the 1.3.122 tag, matching local PBF, Python osmium, complete validation ZIPs and replay checks.');
        process.exitCode=1;
    }
}
