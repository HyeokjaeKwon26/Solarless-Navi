'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const G=require('../js/road-network'),D=require('../js/device-routing');
const pt=(x,y=0)=>[x/111195,y/111195];
const node=(id,x,y=0,tags)=>({type:'node',id,lon:pt(x)[0],lat:pt(x,y)[1],tags});
const way=(id,nodes,tags={})=>({type:'way',id,nodes,tags:{highway:'tertiary',oneway:'yes',...tags}});
const rule=(from,via,to,restriction='no_left_turn',type='node')=>({
    type:'relation',id:1000,tags:{type:'restriction',restriction},members:[
        {role:'from',type:'way',ref:from},{role:'via',type,ref:via},{role:'to',type:'way',ref:to}]
});
const build=elements=>G.build({version:1,bounds:[-.01,-.01,.01,.01],savedAt:Date.now(),elements},Date.now(),{device:true});
function run(elements,start,end,opts={}){
    const g=Array.isArray(elements)?build(elements):elements;
    let decision;
    const plan=D.plan(g,start,end,{expandedSearch:true,...opts,onDecision:(reason,d)=>{decision={reason,...d};}});
    assert.equal(!!plan,decision.reason==='ready');
    return {plan,decision,route:plan?.routes[0],steps:plan?.routes[0].legs[0].steps};
}

// The middle of a divided crossing offers a turn back to the opposite
// carriageway and a straight connection to the uniquely named street.
function crossing({entry,first,second,exit,opposite,extra=[],at}={}){
    const road={highway:'trunk',name:'North Road',ref:'A 9',maxspeed:'35 mph'};
    const link={highway:'trunk_link',maxspeed:'20 mph'};
    return [node(1,-160),node(2,0),node(3,0,16,at),node(4,0,32),node(5,0,200),
        node(6,-180,16),node(7,120),node(8,0,8),node(9,0,24),
        way(10,[1,2],{...road,lanes:'2','turn:lanes':'left|through',...entry}),
        way(20,[2,8,3],{...link,...first}),way(21,[3,9,4],{...link,...second}),
        way(30,[4,5],{name:'Pine Street',...exit}),way(40,[3,6],{...road,...opposite}),
        way(50,[2,7],road),...extra];
}
const across=(config,opts)=>run(crossing(config),pt(-100),pt(0,160),opts);
test('a complete short connector uses the unique downstream street without sign text or an exit number',()=>{
    const {route,steps}=across();
    assert.deepEqual(steps.map(s=>s.maneuver.type),['depart','turn','arrive']);
    assert.equal(steps[1].maneuver.modifier,'left');
    assert.equal(steps[1].name,'Pine Street');
    assert.equal(steps[1].exits,undefined);
    assert.equal(steps[1].destinations,undefined);
    assert.equal(steps[1].lanes,undefined);
    assert.deepEqual(steps[1].maneuver.location,pt(0));
    assert.deepEqual(steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)),route.geometry.coordinates);
    assert.deepEqual(route.geometry.coordinates.slice(1,-1),[0,8,16,24,32].map(y=>pt(0,y)));
    for(const key of ['duration','distance'])assert(Math.abs(steps.reduce((a,s)=>a+s[key],0)-route[key])<.001);
    assert.equal(across({},{expandedSearch:false}).plan,null);
});
test('an unsigned connector cannot end early, change roads mid-link, or authorize a reversal',()=>{
    const g=build(crossing());
    const wrong=run(g,pt(-20),pt(-155,16));
    assert.equal(wrong.plan,null);
    assert.equal(wrong.decision.detail,'unsigned-exit');
    assert.equal(run(g,pt(0,8),pt(0,160)).plan,null);
    assert.equal(run(g,pt(-100),pt(0,24)).plan,null);
    assert.ok(run(g,pt(-100),pt(0,160)).plan);
    for(const config of [
        {first:{highway:'motorway_link'}},{first:{oneway:'no'}},{first:{maxspeed:undefined}},
        {second:{maxspeed:'50 mph'}},{second:{lanes:'2'}},{second:{bridge:'yes'}},
        {second:{layer:'1'}},{second:{access:'customers'}},{second:{motor_vehicle:'no'}},
        {second:{'motor_vehicle:conditional':'no @ (Mo)'}},{at:{barrier:'gate'}},{at:{maxwidth:'1.5'}},
        {entry:{'turn:lanes':'through|right'}},{opposite:{ref:'B 1'}},{exit:{name:undefined}},
        {exit:{name:'North Road'}},{exit:{ref:'A 9;B 1'}},{exit:{highway:'service'}},
        {extra:[rule(10,2,20)]},{extra:[rule(20,3,21,'no_straight_on')]},
        {extra:[rule(10,20,21,'no_u_turn','way')]},{extra:[rule(21,4,30,'no_straight_on')]},
        {extra:[node(11,-50,80),way(60,[2,11],{name:'Second left'})]},
        {extra:[node(11,2,120),way(60,[3,11],{name:'Fork'})]},
        {extra:[node(11,100,32),way(60,[4,11],{name:'Branch'})]},
        {extra:[node(11,80,8),way(60,[8,11],{name:'Midpoint'})]}
    ])assert.equal(across(config).plan,null,JSON.stringify(config));
});
test('a local one-lane turn can also take its name from the actual downstream street',()=>{
    const el=[node(1,-100),node(2,0),node(3,0,-24),node(4,0,-140),
        way(10,[1,2],{name:'West'}),way(20,[2,3],{highway:'secondary_link',lanes:'1'}),
        way(30,[3,4],{name:'South'})];
    const {steps}=run(el,pt(-80),pt(0,-110));
    assert.equal(steps[1].name,'South');
    assert.equal(steps[1].maneuver.modifier,'right');
    el[2]=node(3,0,-80);
    assert.equal(run(el,pt(-80),pt(0,-110)).plan,null);
});

function parking(tags={}){
    return [node(1,-130),node(2,0),node(3,200),node(4,0,50),node(5,200,50),
        way(10,[1,2,3],{name:'South Street'}),way(20,[2,4],{highway:'service',service:'driveway',access:'customers',...tags}),
        way(30,[4,5],{name:'North Street'})];
}
test('a restricted driveway or parking aisle is negative origin evidence even inside the public snap radius',()=>{
    for(const tags of [{},{service:'parking_aisle'},{access:'private'},{access:undefined,motor_vehicle:'customers'},
        {access:'customers',motorcar:'yes'}]){
        const g=build(parking(tags));
        for(const y of [7,16]){
            const {plan,decision}=run(g,pt(0,y),pt(160),{heading:90,recovery:true,endpointAccess:true});
            assert.equal(plan,null);
            assert.equal(decision.reason,'await-public-exit');
            assert.equal(decision.detail,'await-public-exit');
            assert.equal(decision.stage,'origin');
            assert.equal(decision.attempts,0);
        }
        // A new measured public-road fix is attached at its own projection.
        const out=run(g,pt(16),pt(160),{heading:90});
        assert(G.distance(out.route.geometry.coordinates[0],pt(16))<.001);
        assert.equal(run(g,pt(-100),pt(140,50)).plan,null);
        assert.notEqual(run(g,pt(-100),pt(0,22)).decision.detail,'await-public-exit');
    }
});
test('recognized parking never moves the start to a guessed exit or widens the 12 m limit',()=>{
    const g=build(parking());
    assert.equal(run(g,pt(80,12.1),pt(160)).decision.reason,'distant-road');
    assert.ok(run(g,pt(80,11.9),pt(160)).plan);
    assert.equal(run(g,pt(0,8),pt(160)).plan,null);
    assert.ok(run(parking({access:'yes'}),pt(0,20),pt(160,50)).plan);
    assert.equal(run(parking({access:'yes'}),pt(-100),pt(160,50)).plan,null);
});

function movingFrom(from,to,age=1000){
    const at=Date.now();
    const sample=(point,time)=>({at:time,lng:point[0],lat:point[1],speed:22,accuracy:3,heading:90});
    return {heading:90,recovery:true,minLead:sample(to,at),
        track:[sample(from,at-age),sample(to,at)]};
}
test('an exit needs a fresh public course after a restricted fix and never uses a private connector',()=>{
    for(const service of ['driveway','parking_aisle',undefined]){
        const g=build(parking({service,access:'private'}));
        const enter=pt(0,7),gate=pt(4),road=pt(10);
        const near=run(g,enter,pt(160),{heading:90,recovery:true});
        assert.equal(near.decision.reason,'await-public-exit');
        const wait=run(g,gate,pt(160),movingFrom(enter,gate));
        assert.equal(wait.decision.reason,'await-public-exit');
        assert.equal(wait.decision.attempts,0);
        const again=run(g,road,pt(160),movingFrom(gate,road));
        assert(G.distance(again.route.geometry.coordinates[0],road)<.001);
        assert.equal(run(g,gate,pt(160),movingFrom(enter,gate,3000)).decision.reason,'ready');
        assert.equal(run(g,road,pt(180,50),movingFrom(gate,road)).plan,null);
    }
});
test('one lateral GPS jump cannot switch to an overlapping parallel street, even with the same name',()=>{
    const g=build([node(1,-130),node(2,200),node(3,-130,8),node(4,200,8),
        way(10,[1,2],{name:'River'}),way(11,[3,4],{name:'River'})]);
    const from=pt(-8,8),jump=pt(0),point=pt(7);
    const wait=run(g,jump,pt(160),movingFrom(from,jump));
    assert.equal(wait.decision.reason,'await-road-course');
    assert.equal(wait.decision.attempts,0);
    assert.ok(run(g,point,pt(160),movingFrom(jump,point)).route);
    const two=movingFrom(from,jump);
    two.minLead.previous=two.track[0];
    delete two.track;
    assert.equal(run(g,jump,pt(160),two).decision.reason,'await-road-course');
});

function acute({side=1,approach,exit,extra=[],width=10,height=5}={}){
    const arm=side===1?'left':'right';
    return [node(1,-320),node(2,-6),node(3,0),node(4,-width,side*height),
        node(5,-120,side*60),node(6,120),
        way(10,[1,2,3],{name:'First',lanes:'2','turn:lanes':arm+'|through',...approach}),
        way(20,[3,4,5],{name:'Second',...exit}),way(30,[3,6],{name:'Ahead'}),...extra];
}
const bend=c=>run(acute(c),pt(-240),pt(-60,30*(c?.side||1)));
test('a marked turn onto a distinct diverging one-way street is a sharp turn, never a U-turn',()=>{
    for(const side of [-1,1]){
        const {steps}=bend({side});
        assert.equal(steps[1].maneuver.type,'turn');
        assert.equal(steps[1].maneuver.modifier,side===1?'sharp left':'sharp right');
        assert.equal(steps[1].name,'Second');
        assert.equal(steps[1].lanes,undefined);
    }
});
test('two-way, same-road, parallel, unsigned, restricted and competing exits do not prove an acute turn',()=>{
    for(const change of [
        {approach:{'turn:lanes':undefined}},{approach:{'turn:lanes':'right|through'}},
        {approach:{oneway:'no'}},{exit:{oneway:'no'}},{exit:{name:' FIRST '}},{exit:{bridge:'yes'}},
        {approach:{ref:'A 1;A 2'},exit:{ref:'A 2'}},{exit:{motor_vehicle:'no'}},
        {width:20,height:2},{extra:[node(7,20,55),way(40,[3,7],{name:'Other left'})]},
        {extra:[rule(10,3,20)]},{extra:[rule(10,3,20,'no_u_turn')]}
    ])assert.equal(bend(change).plan,null,JSON.stringify(change));
});
test('marked acute turns can prove separation across a mapping seam, never a fork or restriction',()=>{
    const split=(a={},b={},extras=[])=>[
        ...acute().filter(x=>![10,20].includes(x.id)),
        way(10,[2,3],{name:'First',lanes:'2','turn:lanes':'left|through'}),
        way(11,[1,2],{name:'First',...a}),
        way(20,[3,4],{name:'Second'}),way(21,[4,5],{name:'Second',...b}),...extras];
    const go=el=>run(el,pt(-240),pt(-60,30));
    const pass=go(split());
    assert.equal(pass.steps[1].maneuver.modifier,'sharp left');
    assert.equal(pass.steps[1].name,'Second');
    assert.deepEqual(pass.route.geometry.coordinates.slice(1,-1),[pt(-6),pt(0),pt(-10,5)]);
    for(const elements of [split({name:'Different'}),split({},{oneway:'no'}),split({},{layer:'1'}),
        split({},{motor_vehicle:'private'}),split({},{},[rule(20,4,21,'no_straight_on')]),
        split({},{},[node(8,0,90),way(31,[4,8],{name:'Rival'})])])assert.equal(go(elements).plan,null);
});
test('an unmarked island cannot justify a sharp reversal onto the paired one-way arm even below 145°',()=>{
    const el=[node(1,-320),node(2,-20),node(3,0),node(4,-10,8),node(5,-100,80),
        way(10,[1,2],{name:'Approach'}),way(20,[2,3],{name:'First'}),
        way(21,[3,4,2],{name:'First'}),way(30,[4,5],{name:'Exit'})];
    const out=run(el,pt(-240),pt(-60,48));
    assert.equal(out.plan,null);
    assert.equal(out.decision.detail,'sharp-reversal');
});
test('only an intact directed circle gets an exit number at an acute junction',()=>{
    const make=junction=>[node(1,-300),node(2,0),node(3,-20,10),node(4,0,40),node(5,-140,70),
        way(10,[1,2],{name:'In'}),way(20,[2,3,4,2],{junction}),way(30,[3,5],{name:'Out'})];
    const go=el=>run(el,pt(-240),pt(-60,30));
    const {steps}=go(make('circular'));
    assert.equal(steps[1].maneuver.type,'roundabout');
    assert.equal(steps[1].maneuver.exit,1);
    assert.equal(go(make()).plan,null);
    const open=make('circular');
    open[6].nodes.pop();
    assert.equal(go(open).plan,null);
});
