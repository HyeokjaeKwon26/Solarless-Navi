const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const env={};env.window=env;env.self=env;
for(const name of ['shadow-router','departure-window'])vm.runInNewContext(fs.readFileSync('js/'+name+'.js','utf8'),env);
const R=env.ShadowRouter,J=require('../js/journey-upgrades'),Evidence=require('../js/journey-evidence');
const route=(id,seconds,values)=>({id,durationSec:seconds,analyzed:{coordinates:[[0,0],[1,0]],avgGlareRisk:id==='a'?.9:.5,
    segments:values.map(([s,g])=>({segmentDurationSec:s,glareRisk:g}))}});
test('comparison allows an explicit small overrun but never changes the saved budget or bypasses closures',()=>{
    const a=route('a',1200,[]),b=route('b',1556,[]);
    assert.equal(J.canChoose(a,b,5),true);
    const result=J.apply({routes:{fastest:a,all:[a,b],glareFree:b,shade:a}},5);
    assert.equal(result.routes.glareFree,a);assert.equal(result.preferenceBudgetMinutes,5);
    assert.equal(J.canChoose(a,{...b,traffic:{blocked:true}},5),false);
    assert.equal(J.canChoose(a,{...b,durationSec:1621},5),false);
    assert.equal(J.canChoose(a,{...b,durationSec:1201},0),false);
    assert.equal(J.canChoose({...a,durationSec:1100},b,5),false);
});
test('sustained sun locates the detour even when vertex density is uneven',()=>{
    const seg=(distanceMeters,glareRisk,segmentDurationSec)=>({distanceMeters,glareRisk,segmentDurationSec});
    assert.equal(R.glareCorridor([seg(600,0,80),seg(200,.9,30),seg(200,0,30)]),.7);
    assert.equal(R.glareCorridor([seg(600,0,80),seg(100,.9,15),seg(100,.9,15),seg(200,0,30)]),.7);
    assert.equal(R.glareCorridor([seg(20,.9,10),seg(10,.1,1),seg(20,.9,10)]),null);
});
test('a longer continuous glare stretch cannot win by averaging',()=>{
    const a=route('a',100,[[35,1],[30,0],[35,1]]);
    const b=route('b',101,[[41,.5],[60,0]]);
    assert.equal(R.selectRouteRoles([a,b]).glareFree.id,'a');
    assert.equal(R.selectRouteRoles([a,b,route('c',105,[[20,.5],[85,0]])]).glareFree.id,'c');
});
test('planner offers an earlier stable alternative and rejects adjacent long peaks',()=>{
    const entry=(base,values)=>({base,extra:0,result:{startTimestamp:1,forecast:false,
        rows:values.map((s,i)=>({minutes:i*5,strong:s,longest:s/2,burden:s*2}))}});
    const a=entry(true,[200,200,200,200]), b=entry(false,[160,100,35,40]);
    const p=env.DepartureWindow.choices([a,b],15);
    assert.equal(p.earlier.delay,300);assert.equal(p.pick.delay,600);
    b.result.rows[3].longest=110;
    assert.equal(env.DepartureWindow.choices([a,b],15).pick.delay,300);
});
test('journal separates foreground and background engine callbacks and ignores invalid timings',()=>{
    const turn=(source,event,startDelayMs)=>({type:'turn-playback',data:{source,event,startDelayMs}});
    const r=Evidence.performanceReport({events:[turn('foreground','requested'),turn('foreground','started',30),
        turn('foreground','started',-1),turn('background','started',1200),turn('background','start-timeout'),
        {type:'match',recordedAt:1050,data:{timestamp:1000,snapped:true}}]});
    assert.equal(r.guidance.foreground.p90StartMs,30);assert.equal(r.guidance.background.overOneSecond,1);
    assert.equal(r.guidance.background.failures,1);assert.equal(r.guidance.p90FixToMatchMs,50);
    assert.equal(Evidence.performanceReport({events:[]}).guidance.background.p90StartMs,null);
});
