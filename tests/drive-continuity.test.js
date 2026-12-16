'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const D=require('../js/drive-continuity'),G=require('../js/navigation-guidance');
const R=require('../js/route-state'),E=require('../js/eta-progress'),N=require('../js/nearby-roads');
const point=(x,y=0)=>({lng:x/111195,lat:y/111195});
const at=(s,x,y=0,speedKmh=0)=>({...point(x,y),timestamp:s*1000,accuracy:4,speedKmh,heading:90});
const path={analyzed:{coordinates:[[0,0],[.01,0]]}};
const sample=(d,fix,env)=>d.observe(fix,G.match(path,fix),env);
test('local fuel and parking evidence is distance limited and throttled',()=>{
    for(const kind of ['fuel','parking']){
        const d=D.create(),features=[{properties:{class:kind},geometry:{type:'Point',coordinates:[0,0]}}];
        assert.equal(D.place(features,at(0,100)),null);
        assert.equal(D.place([{...point(0),amenity:kind}],at(0,5)),kind);
        let calls=0,enters=0;
        for(let i=0;i<90;i++){
            const h=sample(d,at(i,15,14),{lookup:f=>{calls++;return D.place(features,f);}});
            if(h.enter)enters++;
            if(i>=6)assert.equal(h.reason,kind);
        }
        assert.equal(calls,1);assert.equal(enters,1);
        assert.equal(sample(d,at(91,19,13,12)).held,true);
        assert.equal(sample(d,at(92,19,13,0)).held,true);
        assert.equal(sample(d,at(93,24,10,15)).held,true);
        assert.equal(sample(d,at(94,30,6,18)).exit,true);
        assert.equal(sample(d,at(94,30,6,18)).exit,false);
    }
});
test('GPS separation without POIs needs a real approach and continuous dwell',()=>{
    const d=D.create();
    for(let t=0;t<18;t++)assert.equal(sample(d,at(t,15,14)).held,false);
    sample(d,at(20,20,0,12));
    for(let t=21;t<=31;t++)assert.equal(sample(d,at(t,26,14)).held,t===31);
    assert.equal(d.status().reason,'off-road-dwell');
    d.reset();sample(d,at(40,20,0,12));sample(d,at(41,25,14));
    assert.equal(sample(d,at(54,25,14)).held,false);
});
test('fuel beside a traffic light, queue, destination or bad fix does not pause guidance',()=>{
    for(const env of [{queue:true},{controls:[{kind:'signal',at:50}]},{controls:[{kind:'all',at:40}]},
        {nearEnd:true},{accuracy:18},{road:true}]){
        const d=D.create();sample(d,at(1,10,0,15));
        for(let i=2;i<130;i++){
            const now={...at(i,25,env.road?1:15),accuracy:env.accuracy||4};
            assert.equal(sample(d,now,{...env,lookup:()=>'fuel'}).held,false);
        }
    }
});
test('stationary GPS jitter cannot rewind the arrow or hide opposite movement',()=>{
    const first=G.match(path,at(0,100));
    const second=G.match(path,at(1,95),first);
    assert.equal(second.progressMeters,first.progressMeters);
    assert.ok(second.stationary);
    assert.equal(G.match(path,{...at(2,90,0,30),heading:270},second).reason,'opposite-direction');
});
test('minor stationary jitter at the 18 m cutoff does not create a loss or a drifting anchor',()=>{
    const start=G.match(path,at(0,100,17));
    const wobble=G.match(path,at(1,100,19),start);
    assert.ok(wobble.stationary);
    assert.equal(G.match(path,at(2,100,21),wobble).isSnapped,false);
    assert.equal(G.match(path,at(2,100,19,25),wobble).isSnapped,false);
});
test('a parallel service road explains a held snap, and the trace contains no coordinates',()=>{
    const fix=at(1,100,14),snap=G.match(path,{...fix,diagnostics:true});
    const graph={pack:{savedAt:0},nearby:()=>[0,1].map(i=>({point:[fix.lng,i?0:fix.lat],distance:i?14:0,
        edge:{id:i,way:i,to:i+1,heading:90,service:i===0,highway:i?'primary':'service'}}))};
    const n=N.assess(graph,fix,snap);
    assert.equal(n.status,'access');assert.ok(n.hold);
    const ctx=D.context(snap,n,{held:true,reason:'access'});
    assert.equal(ctx.roads[0].kind,'service');assert.equal(ctx.candidates.length,1);
    assert.doesNotMatch(JSON.stringify(ctx),/lat|lng|coordinates/);
});
test('two rejoin fixes retire a missed turn even inside the ordinary eight metre tolerance',()=>{
    const route={...path,maneuvers:[{type:'turn',location:[199/111195,0]},{type:'turn',location:[300/111195,0]}]};
    const snap=G.match(path,at(1,60));
    const fix=at(40,191,0,36),again=at(41,201,0,36);
    const pending=G.confirmMatch(G.match(path,fix,snap),fix,{snap});
    assert.equal(pending.result.isSnapped,false);
    const next=G.confirmMatch(G.match(path,again,snap),again,{...pending,snap}).result;
    assert.equal(G.next(route,next).sequence,1);
    assert.equal(G.next(route,G.match(path,at(42,204,0,12),next)).sequence,1);
});
test('stationary heading never overrides actual travel or a remote origin',()=>{
    const coords=path.analyzed.coordinates;
    assert.equal(D.departure(coords,{...at(0,3),heading:270}),90);
    assert.equal(D.departure(coords,{...at(0,3,0,15),heading:270}),270);
    assert.equal(D.departure(coords,at(0,80)),null);
});
test('execution for a fast chain is brief, with sign names preserved on approach',()=>{
    const cue=(type,modifier,lang)=>G.voiceCue({type,modifier,name:'Oak Street'},lang,()=>'');
    const message=(k,phase)=>G.voiceMessage(cue('fork','slight right',k?'ko':'en'),
        {...cue('turn','left',k?'ko':'en'),distanceAfter:55},phase,25,45,k,()=> '180 feet');
    assert.equal(message(false,3),'Keep right, then turn left.');
    assert.equal(message(true,3),'오른쪽 길로 가세요. 이어서 좌회전하세요.');
    assert.match(message(false,2),/Oak Street/);
});
test('fast stretches cannot erase urban waits or reduce a personal ETA twice',()=>{
    const p={eligible:true,progress:0,delay:-70,base:600,controls:[1,2,3].map(at=>({at,kind:'signal'}))};
    assert.equal(E.paceAdjustment(p),-10);
    assert.equal(E.paceAdjustment({...p,delay:21}),21);
    assert.equal(E.paceAdjustment({...p,eligible:false}),-70);
});
test('two mapped queues can add time without prior waits, and clear with sustained movement',()=>{
    const a=E.signalPressure(),controls=[100,400,900,1200].map(at=>({at,kind:'signal',seconds:9}));
    const f=(t,progress,speed,delay=0)=>a.observe({route:'r',at:t*1000,progress,speed,accuracy:5,
        eligible:true,delay,base:650-t,controls});
    for(let t=0;t<=20;t++)assert.equal(f(t,90,0),0);
    for(let t=21;t<=50;t++)f(t,90+(t-20)*10,36);
    for(let t=51;t<=70;t++)f(t,390,0);
    assert.ok(f(71,390,0)>0);
    assert.equal(f(72,390,0,80),0);
    for(let t=73;t<=120;t++)f(t,390+(t-72)*10,36);
    assert.equal(f(121,880,36),0);
});
test('a moving vehicle 24 to 35 m away cannot finish a trip early',()=>{
    for(const x of [24,31.5,35])assert.equal(R.canConfirmArrival(x,x,5,19),false);
    assert.equal(R.canConfirmArrival(8,9,5,17),true);
    assert.equal(R.canConfirmArrival(15,16,5,2),true);
});
