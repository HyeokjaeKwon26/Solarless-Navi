const test = require('node:test');
const assert = require('node:assert/strict');
const Preference = require('../js/recovery-preference');
const Prep = require('../js/journey-preparation');
const Roads = require('../js/road-network');
const wire = require('./fixtures/boston-recovery-wire.json');
function segment(lat,risk,shade) {
    return {p1:[lat,-71.12],p2:[lat,-71.119],glareRisk:risk,occlusionRatio:shade,passTime:105000,irradiance:{model:'OPEN_METEO_FORECAST'}};
}
const route = segments => ({analyzed:{segments}});
test('Boston foreground segments produce the exact native recovery fixture',()=>{
    const routes=[segment(42.34,.4,.2),segment(42.341,.3,.3),segment(42.342,.25,.4)].map(s=>route([s]));
    assert.deepEqual(Preference.snapshot(routes,'glareFree',5,101000,100000),wire);
});
test('unique evidence for later candidates survives capacity pressure, duplicates share a slot',()=>{
    const long=Array.from({length:600},(_,i)=>segment(40+i*.001,.4,.2));
    const unique=segment(42.34,.2,.8);
    const {segments}=Preference.snapshot([route(long),route([long[0],unique])],'shade',5,100000);
    assert.equal(segments.length,512);
    assert.equal(segments.filter(row=>row[1]===42.34).length,1);
    assert.equal(segments.filter(row=>row[1]===40).length,1);
    assert.equal(Preference.snapshot([route(long)],'fastest',5,100000).segments.length,0);
});
const path=[[-71.13,42.34],[-71.12,42.34],[-71.11,42.34],[-71.11,42.35]];
const origin={lat:42.34,lng:-71.115}, end={lat:42.35,lng:-71.11};
const start={...origin,courseFix:{...origin,at:100000,accuracy:4,speed:7,heading:90}};
function trip(coords=path) {
    const steps=coords.map((p,i)=>({name:'road '+i,duration:i===coords.length-1?0:60,distance:i===coords.length-1?0:800,
        maneuver:{type:i===0?'depart':i===coords.length-1?'arrive':'turn',location:p},
        geometry:{coordinates:i===coords.length-1?[p,p]:[p,coords[i+1]]}}));
    return {destination:coords.at(-1),at:90000,raw:{distance:2400,duration:180,geometry:{coordinates:coords},legs:[{steps}]}};
}
function graph(parallel=false) {
    const elements=path.map(([lon,lat],i)=>({type:'node',id:i+1,lon,lat}));
    elements.push({type:'way',id:1,nodes:[1,2,3,4],tags:{highway:'residential'}});
    if(parallel)elements.push({type:'node',id:5,lat:42.34004,lon:-71.12},{type:'node',id:6,lat:42.34004,lon:-71.11},{type:'way',id:2,nodes:[5,6],tags:{highway:'residential'}});
    if (parallel === 'same-way') {
        elements.pop();
        elements.find(item=>item.type==='way').nodes.push(5,6);
    }
    return Roads.build({version:1,savedAt:Date.now(),elements});
}
test('offline resume trims the passed turn, clips the active step and keeps the upcoming turn and arrival',()=>{
    const saved=trip(),route=Prep.savedRoute(saved,start,end,{graph:graph()},100000);
    assert.equal(route.resumedJourney,true);
    assert.deepEqual(route.legs[0].steps.map(s=>s.maneuver.type),['depart','turn','arrive']);
    assert.deepEqual(route.geometry.coordinates,[[start.lng,start.lat],...path.slice(2)]);
    assert.ok(Math.abs(route.duration-90)<.001);assert.ok(Math.abs(route.distance-1200)<.01);
    assert.equal(saved.raw.legs[0].steps.length,4);
});
test('straight routing via points preserve the remaining turns and only one arrival',()=>{
    const saved=trip(), [first,second,turn,arrive]=saved.raw.legs[0].steps;
    const via={...arrive,name:second.name,geometry:{coordinates:[path[1],path[1]]},
        maneuver:{type:'arrive',location:path[1],bearing_before:90}};
    const onward={...second,maneuver:{type:'depart',location:path[1],bearing_after:90}};
    saved.raw.legs=[{steps:[first,via]},{steps:[onward,turn,arrive]}];
    for (const lng of [-71.125,-71.115]) {
        const origin={...start,lng,courseFix:{...start.courseFix,lng}};
        const resumed=Prep.savedRoute(saved,origin,end,{graph:graph()},100000);
        assert.ok(resumed.resumedJourney);
        assert.deepEqual(resumed.legs[0].steps.filter(s=>s.maneuver.type!=='depart').map(s=>s.maneuver.type),['turn','arrive']);
    }
    onward.maneuver.bearing_after=270;
    assert.equal(Prep.savedRoute(saved,start,end,{graph:graph()},100000),null);
});
test('parallel roads, repeated passes, missed GPS, wrong direction and inconsistent geometry cannot resume saved turns',()=>{
    for(const delta of [{heading:270},{at:89000},{speed:0},{accuracy:18},{lat:43}])
        assert.equal(Prep.savedRoute(trip(),{...start,courseFix:{...start.courseFix,...delta}},end,{graph:graph()},100000),null);
    assert.equal(Prep.savedRoute(trip(),start,end,{graph:graph(true)},100000),null);
    assert.equal(Prep.savedRoute(trip(),start,end,{graph:graph('same-way')},100000),null);
    assert.equal(Prep.savedRoute(trip(),start,end,{},100000),null);
    const loop=trip([...path.slice(0,3),path[1],...path.slice(2)]);
    assert.equal(Prep.savedRoute(loop,start,end,{graph:graph()},100000),null);
    const bad=trip(); bad.raw.geometry.coordinates=[path[0],...path.slice(2)];
    assert.equal(Prep.savedRoute(bad,start,end,{graph:graph()},100000),null);
});
