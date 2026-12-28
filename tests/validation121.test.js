'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),E=require('../js/field-evidence');
function row(seq,at,patch={}){
    return {seq,at,route:1,valid:true,accuracy:6,live:{evidence:true},glare:true,warningRisk:0,...patch};
}
test('tap onset is causal and one to one. Screen rendering has an independent clock',()=>{
    const rows=[0,1,2,3,4,5].map(i=>row(i,i*1000,{warningRisk:.7,display:{at:1000*i+200,kind:'warning'}}));
    const result=E.markTiming(rows,[{seq:4,at:4120},{seq:5,at:5600}]);
    assert.equal(result.matched[0].predicted.leadMs,4120);
    assert.equal(result.matched[0].rendered.leadMs,3920);
    assert.deepEqual(result.windows.map(x=>[x.strong,x.shown]),[[0,0],[0,1],[1,1]]);
    assert.equal(result.matched[1].predicted,null);
    const later=E.markTiming(rows,[{seq:0,at:50}]);
    assert.equal(later.matched[0].rendered,null);
});
test('ignore revised labels, uncertain locations, later events and stale or cross-route onsets',()=>{
    const cue={motion:{cue:'side'}};
    const rows=[row(0,0,cue),row(1,1000,{route:2}),row(2,2000,cue),row(3,5000),
        row(4,6000,{glare:false}),row(5,7000,{live:{evidence:false}})];
    const r=E.markTiming(rows,[{seq:null,at:0},...rows.map(x=>({at:x.at+100,seq:x.seq}))]);
    assert.equal(r.eligible,4);
    assert.deepEqual(r.windows[0],{ms:2000,signals:2,strong:0,shown:0});
    assert.equal(r.matched[2].predicted,null);assert.equal(r.matched[4].predicted,null);
    assert.equal(r.matched[1].screenRecorded,false);
});
test('battery trend requires continuous, confirmed unplugged spans and never leaks coordinates',()=>{
    const p=(m,percent,plugged=false)=>({kind:'power',at:m*60000,charging:false,plugged,percent,temperatureC:34,thermal:2,lat:77});
    const data=[p(0,80),p(1,79,true),p(2,79),p(3,79),p(4,78),p(5,78),p(6,77),p(7,77),p(12,71)];
    const out=E.deviceSummary([row(0,80),row(1,1080,{display:{at:1200}})],data);
    assert.equal(out.batteryDropPoints,2);assert.equal(out.unpluggedSec,300);
    assert.equal(out.displayP95Ms,120);assert.equal(out.intervalP95Ms,1000);
    assert.equal(E.deviceSummary([],data.slice(0,6)).batteryDropPoints,null);
    assert.equal(E.deviceSummary([],data.map(e=>({...e,plugged:null}))).batteryDropPoints,null);
    assert(!JSON.stringify(out).includes('lat'));
});

test('moving, intersection, non-road stop and missing times are exclusive',()=>{
    const rows=[row(0,0,{progress:0,speed:30}),row(1,1000,{progress:10,speed:0}),
        row(2,2000,{progress:10,speed:0}),row(3,3000,{progress:10,speed:0,paused:true}),
        row(4,4000,{progress:10,speed:0}),row(5,9500,{progress:10,speed:0}),
        row(6,10500,{progress:10,speed:0,eta:{inputs:{nearControl:false}}})];
    assert.deepEqual(E.elapsedParts(rows,[{}, {controls:[{at:25,kind:'signal'}]}]),
        {movingSec:1,junctionSec:1,stoppedSec:1,pauseSec:2,gapSec:5.5});
});
test('explicit interruptions, GPS gaps, bad locations and route changes are never moving time',()=>{
    const {interval}=require('../js/eta-progress');
    const a=row(0,0,{speed:15,progress:20}),b=row(1,1000,{speed:15,progress:25});
    assert.equal(interval(a,b),'moving');
    for(const x of [{route:4},{at:5000},{progress:220},{valid:false}])assert.equal(interval(a,{...b,...x}),'gap');
    assert.equal(interval(a,{...b,interrupted:true}),'pause');
});
