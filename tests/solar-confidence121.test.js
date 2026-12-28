'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx=vm.createContext({console});
ctx.window=ctx.self=ctx;
for(const name of ['nrel-spa','solar-physics','route-comparison','shade-exposure','shadow-router','journey-upgrades','route-presentation']){
    const file='js/'+name+'.js';
    vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
}
const {RouteComparison:C,ShadeExposure:S,ShadowRouter:R,JourneyUpgrades:J,RoutePresentation:P}=ctx;
function road(id,durationSec,heading,dni=260){
    const sun={azimuth:90,altitude:12},irradiance={dni};
    const {glareRisk}=ctx.SolarPhysics.drivingGlare(heading,sun,irradiance,0);
    const segment={segmentDurationSec:durationSec,heading,sunAzimuth:90,sunAltitude:12,irradiance,
        occlusionRatio:0,glareRisk,p1:[42.3,-71.1]};
    return {id,durationSec,analyzed:{startTimestamp:Date.parse('2026-06-21T11:00:00Z'),avgGlareRisk:glareRisk,segments:[segment]}};
}
test('a changed heading can reverse the nominal winner, while dim sun alone need not veto a detour',()=>{
    const base=road('base',200,90),flip=road('flip',220,120),safe=road('safe',230,270);
    const check=C.glareCheck(base,flip);
    assert.equal(check.status,'reversal');
    assert.equal(check.worstSec,-20);
    assert.match(P.glareCheckText(check,'ko'),/참고용.*20초/);
    const result=R.selectRouteRoles([base,flip,safe],30);
    assert.equal(result.glareFree,safe);
    assert.equal(safe.tradeoff.glareCheck.status,'stable');
    assert.equal(safe.tradeoff.glareCheck.weakSun,true);
    assert.equal(safe.tradeoff.glareCheck.scenarios,9);
    assert.match(P.glareCheckText(safe.tradeoff.glareCheck,'en',true),/weak sunlight.*of 9/);
    const routes={...result,all:[base,flip,safe]};
    const data={routes,solarAlternatives:result.solarAlternatives};
    assert.equal(J.apply(data,25/60).routes.glareFree,base);
    assert.equal(R.glareAlternativeReason(routes,base,25/60),'glare-reversal');
    assert.equal(J.apply(data,1).routes.glareFree,safe);
    assert.equal(flip.durationSec,220);
    assert.equal(flip.tradeoff.glareCheck.status,'reversal');
});
test('sparse support and missing model inputs do not buy extra time',()=>{
    const base=road('base',200,90,150),alt=road('away',210,270,150);
    assert.equal(C.glareCheck(base,alt).status,'sensitive');
    assert.equal(R.selectRouteRoles([base,alt]).glareFree,base);
    const missing=road('missing',210,270);
    missing.analyzed.segments[0].irradiance.dni=null;
    assert.equal(R.selectRouteRoles([base,missing]).glareFree,base);
    assert.equal(missing.tradeoff.glareCheck.status,'insufficient');
    const dark=road('night',200,90);
    dark.analyzed.segments[0].sunAltitude=-1;
    assert.equal(R.selectRouteRoles([dark]).night,true);
});
function shade(id,durationSec,weighted,patch={}){
    const shadeEstimate=weighted===undefined?undefined:{profile:'',outdoor:300,coverage:.90,weighted,...patch};
    return {id,durationSec,analyzed:{sunlitTimeSeconds:300,directSolarEnergyWhM2:40,shadeEstimate}};
}
test('missing tiles on one route do not invalidate an independent pair, and no unknown value becomes zero',()=>{
    const base=shade('base',400,250),partial=shade('partial',410,80,{coverage:.60});
    const good=shade('good',420,190),missing=shade('missing',405);
    const roles=R.selectRouteRoles([base,partial,missing,good],30);
    assert.equal(roles.shade,good);
    assert.equal(good.tradeoff.weightedSunSaved,60);
    assert.equal(partial.tradeoff.shadeCheck.status,'limited');
    assert.equal(missing.tradeoff.shadeCheck.status,'missing');
    assert.equal(missing.tradeoff.shadeCheck.savedSec,undefined);
    assert.equal(R.selectRouteRoles([base,partial,missing,good],15).shade,base);
    assert.equal(S.comparison(base,shade('bad',405,null)).status,'missing');
    assert.equal(S.comparison(base,shade('bad',405,190,{unknownSec:NaN})).status,'limited');
    missing.analyzed.sunlitTimeSeconds=null;
    missing.analyzed.directSolarEnergyWhM2=null;
    assert.equal(R.selectRouteRoles([base,missing]).shade,base);
    missing.analyzed.sunlitTimeSeconds=300;
    assert.equal(R.selectRouteRoles([base,missing]).shade,base);
    assert.equal(missing.tradeoff.solarExposureReductionPct,0);
    missing.analyzed.sunlitTimeSeconds=225;
    missing.analyzed.directSolarEnergyWhM2=33;
    assert.equal(R.selectRouteRoles([base,missing]).shade,missing);
    assert.equal(missing.tradeoff.weightedSunSaved,undefined);
});
test('a budget change can expose a higher-ranked shade option without reusing the original cap',()=>{
    const base=shade('base',400,250),near=shade('near',420,200),far=shade('far',460,130);
    const roles=R.selectRouteRoles([base,near,far],25);
    assert.equal(roles.shade,near);
    const data={routes:{...roles,all:[base,near,far]},solarAlternatives:roles.solarAlternatives};
    assert.equal(J.apply(data,1).routes.shade,far);
    assert.equal(J.apply(data,.5).routes.shade,near);
    assert.equal(J.apply(data,0).routes.shade,base);
});
test('both lanes and unclassified seconds count against the 30 second margin, including on a re-read',()=>{
    const base=shade('base',400,250,{spread:5,unknownSec:6}),alt=shade('other',425,200,{spread:5,unknownSec:5});
    assert.equal(R.selectRouteRoles([base,alt]).shade,base);
    const data={routes:{fastest:base,all:[base,alt]}};
    const check=alt.tradeoff.shadeCheck;
    assert.equal(check.marginSec,29);
    assert.equal(check.status,'uncertain');
    assert.match(P.shadeFallbackText(data,'ko'),/차로.*미확인/);
    R.calculateRouteTradeoff(base,alt);
    assert.equal(alt.tradeoff.shadeCheck,check);
    alt.analyzed.shadeEstimate.unknownSec=4;
    assert.equal(R.selectRouteRoles([base,alt]).shade,alt);
    assert.equal(alt.tradeoff.shadeCheck.marginSec,30);
    assert.equal(alt.tradeoff.weightedSunSaved,50);
    assert.equal(S.comparison(base,shade('other',425,50,{profile:'different'})).status,'missing');
});
