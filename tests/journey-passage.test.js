'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Journey=require('../js/journey-upgrades'),Recovery=require('../js/recovery-policy');
const Comparison=require('../js/route-comparison'),Weather=require('../js/weather-radiation');
const Live=require('../js/live-alternatives'),Glare=require('../js/glare-context');
require('../js/departure-window');

function route(id,durationSec,clock,modifier) {
    const coordinates=[[-71,42],[-71.01,42]];
    const steps=[{maneuver:modifier?{type:'turn',modifier}:{type:'depart'},distance:800}];
    return {id,durationSec,passage:{durationSec:clock},analysisMode:'scene',weatherMode:'forecast',
        raw:{legs:[{steps}],geometry:{coordinates}},
        analyzed:{segments:[{}],coordinates,startTimestamp:0,sunlitTimeSeconds:100,
            longestSeconds:0,burden:200,strongSeconds:100}};
}
function scenario(){
    // The queue reverses the raw order of the two alternatives.
    const a=route(1,500,590,'uturn'),b=route(2,545,680),c=route(3,565,630);
    const data={routes:{fastest:a,glareFree:c,shade:c,all:[a,b,c]},solarAlternatives:{glareFree:[b,c],shade:[b,c]}};
    return {a,b,c,data};
}
test('re-ranking after a preference change cannot undo a solar detour gate',()=>{
    const {a,b,c,data}=scenario();
    const rank=minutes=>{
        Journey.apply(data,minutes);
        return [data.routes.glareFree,data.routes.shade,data.routes.simple];
    };
    assert.deepEqual(rank(1),[c,c,c]);
    assert.deepEqual(rank(2),[b,b,c]);
    assert.deepEqual(rank(0),[a,a,a]);
    assert.deepEqual(rank(1),[c,c,c]);
    assert.equal(Journey.comfort(a,b,1).eligible,false);
    assert.equal(Journey.comfort(a,c,1).extraSeconds,40);
    assert.equal(b.durationSec,545);
    assert.equal(Journey.seconds({durationSec:40}),40);
});
test('manual near miss is permitted once within 35%, never admitted by default',()=>{
    const {a,b,data}=scenario();
    assert.ok(Journey.canChoose(a,b,1));
    assert.equal(Journey.canChoose(a,b,0),false);
    assert.notEqual(Journey.apply(data,1).routes.shade,b);
    assert.equal(Journey.canChoose(a,route(4,530,771),1),false);
    assert.equal(Journey.canChoose(a,route(5,530,797),10),false);
    assert.equal(Journey.canChoose(a,route(6,530,NaN),10),false);
    assert.ok(Journey.canChoose(a,route(7,485,620),1));
});
test('recovery picks an allowed forward alternative by corrected time',()=>{
    const {a,c,data}=scenario();
    const choice=Recovery.choose(data,'fastest',1);
    assert.equal(choice.route,c);
    assert.equal(choice.extraSeconds,40);
    assert.equal(Recovery.choose(data,'fastest',0).route,a);
});
test('manual comparison, preferred departure and forecast horizon use passage ETA',()=>{
    const {a,b,c}=scenario();
    const groups=[a,b,c].map(route=>({route,members:[route]}));
    const plans=DepartureWindow.candidates(groups,a,1);
    assert.deepEqual(plans.map(p=>[p.route.id,p.extra]),[[1,0],[3,40]]);
    const rows=Comparison.rows([b,c],a,()=>({}));
    assert.deepEqual(rows.map(r=>[r.durationSec,r.solar.extraSeconds]),[[680,90],[630,40]]);
    assert.equal(Weather.sampleRoute(c,new Date(0)).at(-1).passTimeMs,630000);
});
test('context weighting prices additional signal waits against exposure benefit',t=>{
    const {a,b,c}=scenario();
    const prior=globalThis.ShadowRouter;
    t.after(()=>{if(prior)globalThis.ShadowRouter=prior;else delete globalThis.ShadowRouter;});
    globalThis.ShadowRouter={glareMetrics:x=>x};
    b.analyzed.burden=c.analyzed.burden=120;
    assert.deepEqual(Glare.rank(a,[b,c],50),[c]);
});
test('live proposals retain independent quote and raw profile checks',()=>{
    const {a,b,c}=scenario();
    const check=r=>Live.rank(a,r,a,{mode:'glareFree',budget:1},x=>x);
    b.analyzed.strongSeconds=c.analyzed.strongSeconds=0;
    b.analyzed.burden=c.analyzed.burden=0;
    assert.equal(check(b),null); // Passage +90s.
    assert.equal(check(c),null); // Raw +65s.
    assert.equal(check({...c,durationSec:560}).reason,'glare');
});
