'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const prior=require('./replay-branches-117.cjs'),replay=require('./replay-branches-118.cjs');
const {decode}=require('./analyze-validation.cjs');
try {
 const baseline=prior.baseline('app-v1.3.120',['branch-preparation','branch-schedule']);
 const src=process.argv[2]||'dist-release/qa117/roads-private.json';
 const zips=fs.globSync('**/SolarLess-Validation-*.zip',{cwd:process.argv[3]||'.codex-attachments'}).map(f=>path.join(process.argv[3]||'.codex-attachments',f));
 const inputs=JSON.parse(fs.readFileSync(src,'utf8'));
 const files=inputs.map(r=>zips.find(f=>path.basename(f)===r.file));
 const trips=files.map(f=>decode(fs.readFileSync(f)));
 const roads=replay.roadPacks(trips,files,src,true,baseline('auto-roads'));
 const results=[];
 const iterations=process.argv.includes('--extended')?3:1;
 for(let i=0;i<iterations;i++){
 let durationMismatch=0;
 const x=replay.replay(trips,roads,baseline,r=>{
   if(r.base.accepted&&r.hot.accepted&&Math.abs(r.base.seconds-r.hot.seconds)>.001)durationMismatch++;
 },iterations>1&&i===0);
 assert.equal(x.events,18);assert.equal(x.paired,18);
 const summary={drives:trips.length,fixes:x.fixes,events:x.events,paired:x.paired,oldAccepted:x.before.accepted,newAccepted:x.after.accepted,
  acceptedLost:x.totalEffect.acceptedLost,acceptedGained:x.totalEffect.acceptedGained,oldTimeMs:x.before.ms,newTimeMs:x.after.ms,
  oldHits:x.beforeCache.hits,newHits:x.cache.hits,oldAttempts:x.beforePreparation.attempts,newAttempts:x.preparation.attempts,oldOffers:x.beforeCache.offered,newOffers:x.cache.offered,
  oldWallMsPerMinute:x.beforePreparation.wallMsPerMinute,newWallMsPerMinute:x.preparation.wallMsPerMinute,reducedActualAttempts:x.reducedActualAttempts,
  guardCases:Object.values(x.corruptions.probes).reduce((a,b)=>a+b,0),guardMisuse:Object.values(x.corruptions.hits).reduce((a,b)=>a+b,0)};
 summary.durationMismatch=durationMismatch;
 if(x.moving){
  const m=x.moving;
  summary.control={samples:m.samples,oldAccepted:m.before.accepted,newAccepted:m.after.accepted,
   losses:m.totalEffect.acceptedLost,gains:m.totalEffect.acceptedGained,durationMismatch:m.durationMismatch,
   oldTimeouts:m.before.timeouts,newTimeouts:m.after.timeouts};
 }
 results.push(summary);
 assert.equal(summary.guardMisuse,0);
 }
 console.log(JSON.stringify(results,null,2));
}catch(e){
 console.error('Private A/B replay failed',e.name,e.code, e.stack.split('\n').filter(v=>/at [^ ]+ \(/.test(v)).slice(0,3).map(v=>v.split(' (')[0]));
 process.exitCode=1;
}
