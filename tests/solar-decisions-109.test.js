const test=require('node:test'),assert=require('node:assert/strict');
const review=require('../js/field-review');
const seat=require('../js/driver-profile'),S=require('../js/shade-exposure'),P=require('../js/sun-paths');
const R=require('../js/route-watch'),U=require('../js/journey-upgrades'),E=require('../js/field-evidence');

test('measured eye correction moves the observer and cabin roof together without changing a measured header',()=>{
    const fix=eyeOffset=>seat.normalize({on:true,vehicle:'suv',seat:'left',eyeOffset});
    const sun={azimuth:90,altitude:23};
    const view=p=>S.cabin(p,90,sun);
    assert.equal(fix(-20).eye,1.35);assert.equal(fix(20).eye,1.75);
    assert.equal(fix(21).eye,1.55);
    assert.equal(seat.normalize({eyeOffset:20}).eye,1.5);
    assert.ok(view(fix(20)).blocked>view(fix(-20)).blocked);
    assert.equal(view({...fix(20),header:30}).blocked,view({...fix(-20),header:30}).blocked);
    assert.ok(S.cabin(fix(10),90,sun,12).blocked<view(fix(10)).blocked);
});

test('spatial support is withheld for poor fixes and mixed classifications never become confirmed shade',()=>{
    const idx={regions:[{west:-72,south:42,w:512,h:512}],side:512,step:6,dx:13700,dy:18532};
    const sample=(accuracy,read)=>S.probe(read,idx,-72+80.5/13700,42+80.5/18532,90,
        {altitude:5,azimuth:90},1.5,null,1,0,null,{accuracy});
    const roof=(id,x)=>({measured:true,z:0,roof:x>=96&&x<102?24:0});
    assert.ok(sample(3,roof).shadeSupport>.99);
    for(const accuracy of [15,NaN,0]){
        const bad=sample(accuracy,roof);
        assert.equal(bad.blocked,0);assert.equal(bad.shadeSupport,null);
    }
    const open=sample(5,()=>({measured:true,z:0}));
    assert.equal(open.shadeSupport,0);assert.equal(open.blocked,0);
    assert.equal(sample(6,(id,x,y)=>y>80.6?null:roof(id,x)).shadeSupport,null);
});

test('missed red affects downstream passage, volatile cloud and signal scenarios can reverse a sunny win',()=>{
    const route={controls:[{at:50,kind:'signal',seconds:18}],passage:{steps:[
        {duration:100,distance:100,waits:[{at:50,seconds:20}]}]}};
    const shock=P.signalShock(route);
    assert.deepEqual(shock,{at:60,delay:36});
    assert.equal(P.signalShock({...route,traffic:{coverage:.9}}),null);
    const seg={p1:[42,-71],passTime:new Date(),heading:30,segmentDurationSec:50,
        sunAltitude:10,glareRisk:.3,occlusionRatio:0,weather:true,irradiance:{dni:600}};
    const seen=[];
    const now=P.sensitivity({segments:[seg,seg]},(_,t)=>{seen.push(t);return {glare:t===36?1:.1,direct:.1};},null,shock);
    const alt={...seg,irradiance:{dni:600,weather:{volatile:true,instant:600,meanDni:30}}};
    const fast=P.sensitivity({segments:[alt,alt]},()=>({glare:.6,direct:.8}));
    assert.equal(seen.filter(s=>s===36).length,1);
    const check=P.compare(fast,now,'glareFree');
    assert.ok(check.queueDelta<0&&check.cloudDelta<0&&check.worstDelta<0);
    assert.equal(check.stable,false);
    assert.equal(route.passage.steps[0].duration,100);
});

test('driving preference uses explicit narrow streets, branches and quick turns without changing ETA',()=>{
    const step=(type,width)=>({distance:70,maneuver:{type},tags:{width}});
    const base={durationSec:300,routeSteps:[step('depart',6),step('continue',6)]};
    const route={durationSec:300,routeSteps:[step('fork',3),step('turn',3)]};
    assert.ok(U.friction(base,route)>10);assert.equal(U.friction(route,base),0);
    assert.equal(U.friction(base,{routeSteps:[]}),0);
    assert.equal(U.friction(base,{routeSteps:[step('depart'),step('continue')]}),0);
    assert.equal(base.durationSec,route.durationSec);
});

test('an isolated fix cannot report clearing and a new route never inherits the old queue',()=>{
    const watch=R.monitor(),route={};
    const fix=(n,patch={})=>watch.observe({route,progress:n*9,speed:32,fixAt:n*1000,
        snapped:true,accuracy:4,remainingSec:500-n,delay:6,...patch},n*1000);
    fix(0,{delay:80,congested:true});
    for(let n=1;n<20;n++)assert.equal(fix(n).clearing,false);
    assert.equal(fix(20).clearing,true);
    assert.equal(fix(21,{route:{}}).clearing,false);
});

test('missing ratings, sensor readings, revised grades and negative controls stay distinct',()=>{
    const row={valid:true,live:{risk:.9,evidence:true},sensor:{lightFresh:true,light:{lux:30000}}};
    assert.deepEqual(review.disagreements([{...row,glare:false}, {...row,glare:true,sunLabel:'sun'},
        {...row,glare:false,sunLabel:'unknown'}, {...row,glare:null,sunLabel:'shadow'}]),[2]);
    const result=E.reviewErrors([row,{...row,glare:null},{...row,glare:false},
        {...row,glare:true,glareStrength:'mild'},
        {...row,glare:true,glareStrength:'strong',accuracy:11,live:{risk:.1,evidence:true,obstacle:{edge:true}}},
        {...row,glare:true,live:null}]);
    assert.deepEqual(result,{strong:1,mild:1,unknown:1,missed:1,excess:1,edges:1,weather:0,gps:1});
});
