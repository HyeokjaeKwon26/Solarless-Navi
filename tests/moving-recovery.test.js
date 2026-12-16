'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../js/moving-recovery');
const R=require('../js/recovery-policy');
const trace=require('../js/guidance-trace');
const pt=(n,e=0)=>[-71+e/(111195*Math.cos(42*Math.PI/180)),42+n/111195];
const fix=(n,t=0,extras={})=>({lat:pt(n)[1],lng:-71,heading:0,at:1000+t,speed:36,accuracy:4,...extras});
function road(n,modifier='right'){
    const coordinates=[pt(0),pt(n),pt(n,200)];
    const routeSteps=[{distance:n,maneuver:{type:'depart'}},{distance:200,maneuver:{type:'turn',modifier}}];
    return {durationSec:300,analyzed:{coordinates},routeSteps};
}

test('late first turn is evaluated again at commit using only the measured fix',()=>{
    const state=M.create();state.observe(fix(0));const q=state.request(1100);
    assert.equal(q.check(road(75),1200).allowed,true);
    state.observe(fix(40,4000));
    assert.equal(q.check(road(75),5100).reason,'short-lead');
    assert.equal(q.check(road(110),5100).allowed,true);
    assert.equal(M.assess(road(110),q.origin,fix(40,4000),9050).reason,'await-fix');
    assert.equal(q.check(road(110),9050).positionOnly,true);
    assert.equal(q.probe(road(110),9050),null);
    state.observe(fix(20,1000));assert.equal(q.check(road(75),9050).allowed,false);
    state.observe(fix(50,8500,{accuracy:55}));assert.equal(q.check(road(100),9600).reason,'await-fix');
});
test('corner projection distinguishes a stop before a turn from passing it',()=>{
    const check=n=>M.assess(road(30),fix(0),fix(n,5000,{speed:0}),6100);
    assert.equal(check(25).allowed,true);
    assert.equal(check(44).reason,'passed-turn');
    assert.equal(M.assess(road(35),fix(0),fix(20,2000),3050).reason,'short-lead');
    assert.equal(M.assess(road(70),fix(0),fix(3,300),1310).allowed,true);
    assert.equal(M.assess(road(70),fix(0,0,{heading:180}),fix(0),1000).reason,'backwards');
});
test('probe is rate limited and anchored at the latest reliable actual origin',()=>{
    const state=M.create();state.observe(fix(0));const q=state.request(1000);
    q.ready(3000);state.observe(fix(21,2100));
    const p=q.probe(road(18),3100);
    assert.deepEqual(p.start,pt(21));assert.ok(p.radius>60&&p.radius<=125);
    assert.equal(p.type,'forward');assert.equal(q.probe(road(18),3200),null);
    state.observe(fix(151,15100));const second=state.request(16100);
    const r=road(200),j={location:pt(245),bearings:[0,80,180],entry:[true,true,false],in:2,out:0};
    r.routeSteps[0].intersections=[j];
    assert.equal(second.probe(r,16100).type,'junction');
    state.reset();assert.equal(state.request(16100),null);
    state.observe(fix(0));j.entry[1]=false;
    assert.equal(state.request(1000).probe(r,1000).type,'forward');
    state.observe(fix(10,1000,{speed:4}));assert.equal(state.request(2000),null);
    state.observe(fix(10,2000,{heading:null}));assert.equal(state.request(3000),null);
});
test('recent same turn is suppressed without blocking a different turn or later trip',()=>{
    const s=M.create();s.observe(fix(0));s.missed(road(80),71,1000);
    const q=s.request(1000);assert.equal(q.check(road(80),1000).reason,'repeat-turn');
    assert.equal(q.check(road(140),1000).allowed,true);
    s.observe(fix(0,95000));assert.equal(s.request(96000).check(road(80),96000).allowed,true);
});
test('opposite departure requires consistent movement and only triggers once',()=>{
    const s=M.create(),line=road(110).analyzed.coordinates;
    const sample=(i,h=180,accuracy=4)=>{
        const p=fix(-12*i,1000*i,{heading:h,accuracy});
        s.observe(p);return s.departureConflict(line,p.at);
    };
    assert.deepEqual([0,1,2,3].map(n=>sample(n)),[false,false,true,false]);
    s.reset();assert.deepEqual([sample(0),sample(1,0),sample(2),sample(3,180,22)],[false,false,false,false]);
});
test('same-name branch needs legal, spatial and directional evidence',()=>{
    const j={location:pt(100),bearings:[30,180,330],in:1,out:0,entry:[true,false,true]};
    const step={distance:220,name:'A',geometry:{coordinates:[pt(0),pt(100),pt(204,60)]},intersections:[{},j]};
    const route={routeSteps:[step]};
    const hints=M.forks(route);
    assert.equal(hints[0].modifier,'slight right');
    const end=step.geometry.coordinates.at(-1),arrive={type:'arrive',location:end,cumulativeDistance:220};
    const source={...route,raw:{legs:[{steps:[step,{geometry:{coordinates:[end]},maneuver:arrive}]}]},
        maneuvers:[...hints,arrive],distanceMeters:220,analyzed:step.geometry};
    const model=require('../js/navigation-guidance').model(source);
    assert.equal(Math.round(model.maneuvers[0].progressMeters),100);
    assert.equal(model.maneuvers[1].progressMeters,model.total);
    assert.equal(M.assess(source,fix(0),fix(75,7000),8050).reason,'short-lead');
    route.maneuvers=[{cumulativeDistance:143}];assert.equal(M.forks(route).length,0);
    route.maneuvers=[];j.out=2;assert.equal(M.forks(route).length,0);
    j.out=0;j.entry[2]=false;assert.equal(M.forks(route).length,0);
    delete j.entry;assert.equal(M.forks(route).length,0);
});
test('complexity cannot override a time limit or closure',()=>{
    const one=road(100,'sharp right'),two=road(180);two.durationSec=305;
    const choose=budget=>R.choose({routes:{fastest:one,all:[one,two]}},'fastest',budget,null,undefined,
        r=>M.assess(r,fix(0),fix(0),1000)).route;
    assert.equal(choose(1),two);assert.equal(choose(0),one);
    two.traffic={blocked:true};assert.equal(choose(1),one);
});
test('validation records stage crossings once, without location or street name in lead events',()=>{
    const t=trace.create();t.select(road(160),'fastest',0);
    const m={type:'turn',modifier:'right',name:'Secret',location:pt(150),cumulativeDistance:150};
    for(const n of [150,110,70,65,0])t.lead({...m,distanceFromCar:n},36,2000-n);
    const e=t.flush().filter(v=>v.kind==='turn-lead');
    assert.deepEqual(e.map(v=>v.seconds),[15,7,0]);assert.ok(!JSON.stringify(e).includes('Secret'));
    assert.equal(e[0].location,undefined);
});
