// Usage from project root: node tools/replay-refresh-123.cjs SOURCE.pbf PRIVATE_ZIP_FOLDER
// A private JSON produced by region() may replace SOURCE.pbf for repeated runs.
'use strict';
const {compare,region}=require('./replay-refresh-122.cjs'),{load}=require('./compare-recovery-122.cjs');
(async()=>{
 const [src,...folders]=process.argv.slice(2),trips=load(folders);
 const data=src.endsWith('.json')?JSON.parse(require('fs').readFileSync(src)):region(src,trips);
 const report=await compare(trips,data,undefined,'app-v1.3.122');
 console.log(JSON.stringify(report,null,2));
 if(report.results.some(r=>r.lost))process.exitCode=2;
})().catch(e=>{console.error(e.stack);process.exitCode=1});
