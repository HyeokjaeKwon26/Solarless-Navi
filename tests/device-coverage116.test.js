'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const G=require('../js/road-network');
const D=require('../js/device-routing');
const p=(x,y=0)=>[x/111195,y/111195];
const n=(id,x,y=0,tags)=>({type:'node',id,lon:p(x)[0],lat:p(x,y)[1],tags});
const w=(id,nodes,tags)=>({type:'way',id,nodes,tags:{highway:'residential',name:'Station',...tags}});
function run(elements,a,b,options={}){
    const g=G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.01,.01],elements},Date.now(),{device:true});
    const log=[];
    const plan=D.plan(g,a,b,{mode:'fastest',expandedSearch:true,...options,onDecision:(reason,d)=>log.push({reason,...d})});
    assert.equal(log.length,1);
    assert(log[0].attempts<=3);
    assert.equal(log[0].reason==='ready',!!plan);
    return {plan,decision:log[0]};
}
const through=(tags,extra=[])=>[n(1,0),n(2,100),n(3,200),n(4,300),
    w(10,[1,2]),w(20,[2,3],tags),w(30,[3,4]),...extra];

test('only a complete paired lane count certifies an ordinary two-way trunk in both directions',()=>{
    const t={highway:'trunk',lanes:'4','lanes:forward':'2','lanes:backward':'2'};
    const check=(more,opts={},extra=[])=>run(through({...t,...more},extra),p(30),p(280),opts);
    assert.equal(check({},{expandedSearch:false}).plan,null);
    assert.equal(check({}).decision.stage,'evidence');
    assert(run(through(t),p(280),p(30)).plan);
    for(const tags of [{lanes:'3'},{'lanes:backward':undefined},{toll:'yes'},{'lanes:both_ways':'1'},
        {median:'yes'},{motorroad:'yes'},{'bus:lanes':'yes|no'},{'oneway:motor_vehicle':'no',oneway:'yes'},
        {maxheight:'3.5'},{access:'no',motor_vehicle:'designated'},{access:'private',motorcar:'yes'}])
        assert.equal(check(tags).plan,null,JSON.stringify(tags));
    const restriction={id:77,type:'relation',tags:{type:'restriction',restriction:'no_straight_on'},
        members:[{role:'from',ref:20,type:'way'},{role:'via',ref:3,type:'node'},{role:'to',ref:30,type:'way'}]};
    assert.equal(check({}, {}, [restriction]).plan,null);
});
test('explicit two-way direction needs an ordinary urban through road and must not generate lane instructions',()=>{
    const urban={highway:'trunk',lanes:'4',oneway:'no',name:'River',ref:'Test 4',maxspeed:'35 mph'};
    const go=(tags={},extra=[])=>run(through({...urban,...tags},extra),p(30),p(280));
    const route=go().plan.routes[0];
    assert(!route.legs[0].steps.some(s=>s.lanes||s.intersections?.some(i=>i.lanes)));
    for(const tags of [{oneway:undefined},{maxspeed:'40 mph'},{name:''},{ref:''},{placement:'middle_of:1'},
        {'lanes:forward':'2'},{'lanes:both_ways':'1'},{'turn:lanes':'left|through'},{dual_carriageway:'yes'},
        {separation:'kerb'},{'psv:lanes':'yes|no'},{'oneway:motorcar':'yes'},{surface:'gravel'}])
        assert(!go(tags).plan,JSON.stringify(tags));
    assert(go({},[n(5,206),n(6,250),w(50,[5,6],urban)]).plan);
    assert(!go({},[n(5,100,12),n(6,200,12),w(50,[5,6],{...urban,oneway:'yes'})]).plan);
});
test('a local link without sign text needs one named, aligned, same-level exit and a single directed lane',()=>{
    const t={highway:'tertiary_link',oneway:'yes',lanes:'1'};
    const go=(tags={},extra=[])=>run(through({...t,...tags},extra),p(30),p(280)).plan;
    assert(go());
    for(const tags of [{name:'Different'},{name:''},{oneway:'no'},{oneway:'-1'},{lanes:'2'},
        {bridge:'yes'},{highway:'motorway_link'},{highway:'trunk_link'},{layer:'1'}])
        assert.equal(go(tags),null,JSON.stringify(tags));
    assert.equal(go({},[n(5,200,100),w(50,[3,5])]),null);
});
test('an unnamed short link must be traversed completely, between the same street and no competing branch',()=>{
    const elements=[n(1,0),n(2,100),n(3,150),n(4,250),w(10,[1,2]),
        w(20,[2,3],{name:undefined,highway:'secondary_link',oneway:'yes',lanes:'1'}),w(30,[3,4])];
    const go=(a=30,b=230,extra=[])=>run([...elements,...extra],p(a),p(b)).plan;
    assert.deepEqual(go().routes[0].legs[0].steps.map(s=>s.maneuver.type),['depart','arrive']);
    assert(!go(122));
    assert(!go(30,122));
    assert(!go(30,230,[n(5,100,80),w(40,[2,5])]));
    elements[4].tags.name='Different';
    assert(!go());
});
test('a surveyed absence of a sign never overrides a separate clearance, weight, access or conditional restriction',()=>{
    const survey={'maxweight:signed':'no'};
    const go=extra=>run(through({...survey,...extra}),p(20),p(280));
    assert(go({}).plan);
    for(const t of [{maxweight:'1.5'},{maxheight:'2.0'},{'maxweight:signed':'unknown'},{'maxweight:signed':'yes'},
        {maxweight:'none'},{'maxweight:conditional':'1 @ (snow)'},{access:'private',motor_vehicle:'yes'}])
        assert(!go(t).plan,JSON.stringify(t));
});
test('a corridor retry keeps original time, user budget and coverage checks even when the quick way is a driveway',()=>{
    const el=[n(1,0),n(2,50),n(3,350),n(4,400),n(5,200,80),w(10,[1,2]),w(20,[2,3],{highway:'service'}),
        w(30,[2,5,3]),w(40,[3,4])];
    const go=opts=>run(el,p(10),p(390),opts);
    assert(!go({expandedSearch:false}).plan);
    const {plan,decision}=go(),r=plan.corridorRetry;
    assert.equal(decision.attempts,2);
    assert(r.extraSec>r.referenceSec*.1&&r.extraSec<=r.referenceSec*.25);
    assert.equal(go({maxExtraSec:r.extraSec-1}).plan,null);
    assert.equal(go({detour:'0'}).plan,null);
    assert.equal(go({solarDeadline:Date.now()-1}).decision.reason,'time-limit');
    assert(run(through({}),p(20),p(280),{solarDeadline:1}).plan);
});
test('the optimistic directed-distance proof rejects avoidable detours and cannot extend the time budget',()=>{
    const t={oneway:'yes'};
    const go=(h=180,shortcut=null,opts={})=>run([n(1,0),n(2,0,h),n(3,200,h),n(4,200),n(5,0,40),n(6,200,40),
        w(10,[1,5,2,3,6,4],t),...(shortcut?[w(20,[5,6],{...t,maxspeed:shortcut})]:[])],p(0,10),p(200,10),opts);
    assert(!go(180,null,{expandedSearch:false}).plan);
    assert.equal(go().plan.routes[0].directedDetour,true);
    assert.equal(go(220).plan,null);
    assert.equal(go(180,'5').plan,null);
    const {plan,decision}=go(180,'9');
    assert.equal(decision.stage,'distance-retry');
    assert.equal(plan.corridorRetry.short,true);
    assert(Math.abs(plan.routes[0].distance-260)<.1);
    assert(!go(180,'9',{maxExtraSec:1}).plan);
    assert(!go(180,null,{solarDeadline:1}).plan);
});
test('an unclear circle gets a separately certified bounded bypass without fabricating an exit number',()=>{
    const t={oneway:'yes'};
    const el=[n(1,0),n(2,100),n(3,200),n(4,225,-25),n(5,250),n(6,225,25),n(7,350),n(8,450),
        n(9,225,-90),n(11,250,-90),n(12,225,133),w(10,[1,2,3],t),w(20,[3,4,5,6,3],{...t,junction:'roundabout'}),
        w(30,[5,7,8],t),w(40,[4,9],t),w(50,[4,11],t),w(60,[2,12,7],t)];
    const go=opts=>run(el,p(20),p(430),opts);
    const {plan,decision}=go();
    assert.equal(decision.attempts,3);
    assert(plan.corridorRetry.avoidCircle);
    assert(plan.corridorRetry.extraSec<=60);
    assert(!plan.routes[0].legs[0].steps.some(s=>s.maneuver.exit));
    assert(!go({maxExtraSec:1}).plan);
});
