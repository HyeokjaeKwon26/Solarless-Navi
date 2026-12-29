// From checkout root: node tools/replay-refresh-124.cjs SOURCE.pbf PRIVATE_ZIP_FOLDER
// Use the same private region JSON instead of a PBF for repeated measurements.
'use strict';
const {compare,region}=require('./replay-refresh-122.cjs'),{load}=require('./compare-recovery-122.cjs');
const assert=require('node:assert/strict');
const median=a=>{const s=a.slice().sort((x,y)=>x-y);return Math.round((s[s.length/2-1]+s[s.length/2])*50)/100;};
async function main(){
    const [src,...folders]=process.argv.slice(2),trips=load(folders);
    const data=src.endsWith('.json')?JSON.parse(require('node:fs').readFileSync(src)):region(src,trips);
    const runs=[];
    for(let i=0;i<6;i++){
        const next=await compare(trips,data,undefined,'app-v1.3.123',i%2===1,'app-v1.3.124');
        for(const result of next.results){
            assert.equal(result.lost,0,'local recovery regression');
            for(const arm of ['before','after'])assert(Number.isFinite(result[arm].p95ms));
        }
        runs.push(next);
        console.error('Paired round '+(i+1)+' of 6 complete');
    }
    const report=runs[0];
    report.method='Both release tags loaded via the same VM. Alternating order across six paired rounds. p95ms is the median of round p95s. Same drives reused.';
    for(const [i,r] of report.results.entries()){
        for(const arm of ['before','after']){
            const times=runs.map(run=>run.results[i][arm].p95ms);
            for(const run of runs)assert.deepEqual({...run.results[i][arm],p95ms:0},{...r[arm],p95ms:0});
            r[arm].roundP95ms=times;
            r[arm].p95ms=median(times);
        }
    }
    console.log(JSON.stringify(report,null,2));
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
