const {test}=require('node:test');
const assert=require('node:assert/strict');
const E=require('../js/field-evidence');
const R=require('../js/route-state');
const {corridor}=require('../js/eta-progress');
const {decode}=require('../tools/analyze-validation.cjs');
const {powerProfile}=require('../js/navigation-guidance');

test('thermal load is independent of charging, manual override and battery hysteresis',()=>{
    const h={externalPowerConnected:true,batteryPercent:10,charging:false};
    assert.equal(powerProfile(h,true).mode,'normal');
    assert.equal(powerProfile({...h,thermalStatus:2}).mode,'reduced');
    assert.equal(powerProfile({...h,thermalStatus:2,powerSaveMode:true}).reason,'system');
    assert.equal(powerProfile({...h,thermalStatus:3},false,false,true).mode,'saver');
    assert.equal(powerProfile({batteryPercent:18},false).mode,'normal');
    assert.equal(powerProfile({batteryPercent:18},true).mode,'saver');
    assert.equal(powerProfile({batteryPercent:18},true,false,true).mode,'normal');
});
test('missing road grade and numeric road grade both reach the fallback glare API correctly',()=>{
    const live={sunAltitude:7,sunAzimuth:90,dni:550};
    const cell={p1:[42,-71],heading:90,dni:550,passAt:1e12,weather:'OPEN_METEO_FORECAST',occlusionRatio:0};
    const api={SunCalc:{getPosition:()=>({altitude:7,azimuth:90})},SolarPhysics:require('../js/solar-physics')};
    const flat=E.matchPoint({...cell,roadPitch:null},.5,live,api);
    const hill=E.matchPoint({...cell,roadPitch:-16},.5,live,api);
    const liveRisk=pitch=>api.SolarPhysics.drivingGlare(90,api.SunCalc.getPosition(),{dni:550},0,pitch);
    assert.deepEqual(liveRisk(null),liveRisk({pitchDeg:0}));
    assert.deepEqual(liveRisk(-5),liveRisk({pitchDeg:-5}));
    assert.equal(flat.pitch,null);
    assert.ok(Number.isFinite(flat.risk)&&flat.risk===hill.flatRisk&&flat.risk>hill.risk);
    assert.equal(hill.risk,api.SolarPhysics.drivingGlare(90,api.SunCalc.getPosition(),{dni:550},0,{pitchDeg:-16}).glareRisk.toFixed(4)*1);
});
test('geometry references preserve per-revision forecasts and redaction under budget pressure',()=>{
    const plans=[],base={coordinates:[[0,0],[1,1],[2,2]],segments:[{risk:0},{risk:0}],initialSec:20};
    assert.equal(E.storePlan(plans,base,2).cost,2);
    assert.equal(E.storePlan(plans,{...base,initialSec:24},0).cost,0);
    assert.equal(plans[1].geometryFrom,0);
    assert.equal(E.storePlan(plans,{...base,coordinates:[[1,0],[1,1],[2,2]]},0).partial,true);
    const rows=[{valid:true,route:1,seq:0,sensor:{},at:1e12,planned:{risk:.7}}];
    for(const precise of [true,false]){
        const trip=decode(E.archive({started:1e12,routes:plans},rows,precise));
        assert.deepEqual(trip.routes[1].coordinates,precise?base.coordinates:undefined);
        assert.equal(trip.routes[1].initialSec,24);
        assert.equal(trip.rows[0].planned.risk,.7);
    }
    assert.equal(E.storePlan(Array(64),base,20).index,-1);
    assert.throws(()=>decode(E.archive({started:1e12,routes:[base,{geometryFrom:1}]},rows,true)),/reference/);
});
test('queue residual needs repeated evidence in two windows, resets with leg, never stacks with traffic',()=>{
    const c=corridor();
    let result=0;
    const steps=[{meters:5000,group:'arterial'}];
    const controls=Array.from({length:30},(_,i)=>({at:100*i+50,kind:'signal'}));
    const input={route:'a',accuracy:5,eligible:true,pace:0,steps,controls};
    for(let i=0;i<250;i++){
        const move=Math.floor(i/60)*100+Math.min(i%60,20)*5;
        result=c.observe({...input,at:1000*i,speed:i%60<20?18:0,progress:move,base:1000-move/6,meters:5000-move});
        if(i<170)assert.equal(result,0);
    }
    assert.ok(result>10&&result<=210);
    assert.equal(c.observe({...input,at:250000,route:'b',speed:15,progress:0,base:800,meters:4400,eligible:false}),0);
    c.reset();
    assert.equal(c.observe({...input,at:251000,speed:15,progress:5,base:800,meters:4400}),0);
});
test('a fast endpoint pass does not end the trip or delay the first reliable deviation',()=>{
    const a=R.arrivalZone();
    assert.equal(R.canConfirmArrival(1,2,4,35),false);
    assert.equal(a.observe(100,1,2,4,35,true),false);
    assert.ok(a.near(5000));
    assert.equal(a.observe(5000,60,0,18,20,false),false);
    a.ready(6000);
    assert.equal(a.observe(9000,130,100,20,8,false),true);
    assert.equal(a.holding(21000),false);
    assert.equal(a.observe(21001,140,120,20,8,false),false);
    a.ready(25000);
    assert.equal(a.observe(26000,140,120,20,8,false),true);
    assert.equal(a.observe(27000,150,120,5,20,false),false);
    a.observe(28000,300,120,20,8,false);
    assert.equal(a.near(28500),false);
    assert.equal(R.canConfirmArrival(10,5,5,5),true);
});
test('rerouting speech is cancellable on commit, cancellation and replacement',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    let calls=0;
    const first=new AbortController(),second=new AbortController(),third=new AbortController();
    const cancel=R.deferRerouteVoice(first.signal,()=>calls++);
    R.deferRerouteVoice(second.signal,()=>calls++);
    R.deferRerouteVoice(third.signal,()=>calls++);
    t.mock.timers.tick(999);assert.equal(calls,0);
    cancel();second.abort();
    t.mock.timers.tick(1);assert.equal(calls,1);
    third.abort();t.mock.timers.tick(10000);assert.equal(calls,1);
});
test('short vertical bursts keep original peaks and separate the next crossing',()=>{
    const sample=(at,progress,heading=0)=>({at,speed:24,progress,heading,route:1,impulseCandidate:{at,peakMS2:2,mappedWithin20m:true}});
    const rows=[sample(1,2),sample(1550,14),sample(2430,21),sample(2500,22,180)];
    assert.deepEqual(E.impulsePassages(rows).map(g=>g.indices),[[0,1],[2],[3]]);
});
test('night highlights stay in validation without becoming sun observations or driver labels',()=>{
    const row={valid:true,live:{sunAltitude:-4},sensor:{imageFresh:true,image:{at:1,centerBright:.5,brightFraction:.5}}};
    row.signal=E.classify(row);
    const report=E.summary([row]);
    assert.equal(report.nightBrightCenter,1);assert.equal(report.brightCenter,0);assert.equal(report.labels,0);
    assert.equal(E.classify({...row,live:{sunAltitude:4}}),'bright-center');
});
