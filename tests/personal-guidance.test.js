const test = require('node:test');
const assert = require('node:assert/strict');
const Eta = require('../js/eta-learning');
const Segment = require('../js/segment-eta');
const Live = require('../js/live-alternatives');
const at = day => new Date(2026,6,day,8).getTime();
const r = {durationSec:600,analyzed:{coordinates:[[0,0],[.003,0]]},
    raw:{legs:[{steps:[{name:'Main',geometry:{coordinates:[[0,0],[.003,0]]},duration:600}]}]}};
const key=Eta.routeKey(r), dates=[1,2,3,6,7,8,9,10];
const row=(day,factor=1.2)=>({key,slot:Eta.slot(at(day)),at:at(day),trip:at(day),base:600,actual:600*factor});
test('weekday ETA pools distinct dates, shares only matching directed sections and keeps exact-day evidence',()=>{
    const rows=dates.map(d=>row(d)), asOf=at(13);
    assert.equal(Eta.estimate(rows,key,asOf,600).factor,1.2);
    assert.equal(Eta.estimate(rows,key,asOf,600).basis,'weekdays');
    const section=Segment.segments(r)[0], shared=Segment.profile(rows.map(v=>({...v,key:section.key})),r,asOf);
    assert.equal(shared.remainingFactor(0,600),1.2);
    assert.equal(shared.remainingFactor(1000,40),1);
    assert.equal(shared.basis,'weekdays');
    assert.equal(Eta.estimate(rows,key,at(11),600).applied,false);
    assert.equal(Eta.estimate(rows,key,asOf+2*3600000,600).applied,false);
    assert.equal(Eta.estimate(rows.map(v=>({...v,slot:v.slot+'0'})),key,asOf,600).applied,false);
    assert.equal(Eta.estimate(rows.map(v=>({...v,at:at(10)})),key,asOf,600).applied,false);
    assert.equal(Eta.estimate(rows.slice(0,5),key,asOf,600).applied,false);
    assert.equal(Eta.estimate(rows,'reverse',asOf,600).applied,false);
    const conflict=dates.map(d=>row(d,d===6?1:1.2));
    assert.equal(Eta.estimate(conflict,key,asOf,600).applied,false);
    assert.equal(Eta.estimate(dates.map(d=>row(d,d===10?.85:1.2)),key,asOf,600).applied,false);
    const exact=Array.from({length:5},(_,i)=>({...row(6,.9),at:at(6)-(i+1)*604800000}));
    assert.equal(Eta.estimate([...rows.filter(v=>v.at!==at(6)),...exact],key,asOf,600).factor,.9);
});
const analysis={startTimestamp:at(13),segments:[
    {p1:[0,0],p2:[0,.008],segmentDurationSec:120,glareRisk:0},
    {p1:[0,.008],p2:[0,.010],segmentDurationSec:25,glareRisk:.7},
    {p1:[0,.010],p2:[0,.012],segmentDurationSec:25,glareRisk:.8}]};
test('look ahead for sustained glare, skip stale, passed, short and shaded spells',()=>{
    const route={analyzed:analysis};
    assert.ok(Live.glareAhead(route,120,at(13)+30000));
    assert.equal(Live.glareAhead(route,800,at(13)+30000),false);
    assert.equal(Live.glareAhead(route,120,at(13)+150000),false);
    assert.equal(Live.glareAhead({analyzed:{...analysis,segments:analysis.segments.slice(0,2)}},120,at(13)+30000),false);
    const shaded={...analysis,segments:analysis.segments.map(s=>({...s,confirmedShade:true}))};
    assert.equal(Live.glareAhead({analyzed:shaded},120,at(13)+30000),false);
    assert.ok(Live.glareAhead({analyzed:shaded,remainingForecast:{at:at(13),progressMeters:1000,analyzed:analysis}},1120,at(13)+30000));
});
test('longest-glare and personal ETA offers respect total risk, user budget and observed uncertainty',()=>{
    const route=(time,strong,longest,burden)=>({durationSec:time,analysisMode:'scene',weatherMode:'forecast',
        analyzed:{strongSeconds:strong,longestSeconds:longest,burden}});
    const base=route(900,200,180,500),alt=route(930,205,100,440);
    const compare=(r,mode='glareFree',budget=2,times)=>Live.rank(base,r,base,{mode,budget},s=>s,times);
    assert.equal(compare(alt).reason,'continuous');
    assert.equal(compare(alt).continuous,80);
    assert.equal(compare(alt,'glareFree',0),null);
    assert.equal(compare(route(930,218,90,420)),null);
    assert.equal(compare({...alt,analysisMode:'heuristic'}),null);
    const fast=route(850,200,180,500);
    const times={current:1080,alternative:850,fastest:850,lowCurrent:1020,highAlternative:875,personal:true};
    assert.equal(compare(fast,'fastest',2,times).saved,230);
    assert.equal(compare(fast,'fastest',2,{...times,lowCurrent:905}),null);
    assert.equal(compare(fast,'fastest',2,{...times,alternative:1230}),null);
});
