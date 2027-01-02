'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const E=require('../js/solar-exploration'),P=require('../js/route-presentation');
const G=require('../js/road-network'),D=require('../js/device-routing'),S=require('../js/sun-paths');
const fixture=require('../tools/device-conditions.cjs');
test('a broad probe needs a paired departure, return and slack; it cannot certify itself',()=>{
    const arm={junction:[-77,39],direction:90,rejoin:{junction:[-77,39.006]}};
    const wide=E.wider(arm,120);
    assert.ok(wide.wide&&wide.urban&&wide.joinJunction===arm.rejoin.junction);
    assert(G.distance([wide.lng,wide.lat],[-77,39.003])>400);
    assert.equal(E.followsJunction({legs:[]},wide,[]),false);
    assert.equal(E.wider(arm,20),null);
    assert.equal(E.wider({...arm,rejoin:null},180),null);
    assert.equal(E.wider({...arm,direction:NaN},180),null);
});
test('extra coverage hints stay on budgeted, unblocked daylight alternatives',()=>{
    const base={id:1,durationSec:300,analyzed:{segments:[{sunAltitude:24,glareRisk:.8,irradiance:{dni:600}}]}};
    const alt={id:2,durationSec:320,analyzed:{coordinates:[[-77,39],[-77,39.002],[-77,39.008]]}};
    const hints=(patch={},limit=40)=>E.frontier(base,[base,{...alt,...patch}],'glareFree',limit);
    assert.equal(hints().length,15);
    assert(hints().every(([x,y])=>x===-77&&y>39&&y<39.008));
    assert.deepEqual(hints({traffic:{blocked:true}}),[]);
    assert.deepEqual(hints({},10),[]);
    assert.deepEqual(E.frontier(base,[alt],'fastest',60),[]);
    base.isNight=true;assert.deepEqual(hints(),[]);
});
test('a shade-only advantage cannot introduce a long new burst of strong glare',()=>{
    const world={};world.window=world;
    vm.runInNewContext(fs.readFileSync('js/shadow-router.js','utf8'),world);
    const route=(id,seconds,light,glare)=>({id,durationSec:seconds,distanceMeters:2000,
        analyzed:{sunlitTimeSeconds:light,avgGlareRisk:glare,segments:[
            {sunAltitude:20,glareRisk:glare,segmentDurationSec:seconds}],totalUvExposureUnits:light}});
    const fast=route('f',300,200,.05),bad=route('b',345,70,.8),good=route('g',350,80,.02);
    const chosen=world.ShadowRouter.selectRouteRoles([fast,bad,good],100);
    assert.equal(chosen.shade.id,'g');
    assert.equal(bad.tradeoff.shadeGuard,'strong-glare');
    const data={routes:{fastest:fast,all:[fast,bad]}};
    assert.match(P.shadeFallbackText(data,'en'),/strong glare/);
    bad.tradeoff.shadeGuard='timing';assert.match(P.shadeFallbackText(data,'ko'),/통과 시각/);
});
test('resident scene is searched first only in the foreground and is never required for recovery',()=>{
    fixture.initSpa();
    const pack=S.createAtlas();
    for(const roof of fixture.sites())pack.building(roof);
    const g=G.build({version:1,bounds:[38.89,-77.0516,38.9057,-77.0123],savedAt:Date.now(),
        elements:fixture.roadElements()},Date.now(),{device:true});
    const run=options=>D.plan(g,[-77.04088675,38.8922064],[-77.033574,38.9002509],
        {dateMs:Date.UTC(2026,1,16,13,30),heading:304.87779428027915,mode:'shade',solarScene:pack.finish(),
            streetSearch:true,solarDeadline:Date.now()+1500,...options});
    const daytime=run({}),plain=run({solarScene:null}),recovery=run({recovery:true,solarScene:null});
    assert.equal(daytime.solarSearch.early,true);
    assert(daytime.solarSearch.extraRays<=192);
    assert(daytime.routes.length<=5);
    assert.deepEqual(daytime.routes[0],plain.routes[0]);
    assert(!recovery.solarSearch?.early);
    assert.equal(run({maxExtraSec:0}).routes.length,1);
});
