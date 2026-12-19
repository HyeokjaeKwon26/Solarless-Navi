'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const G=require('../js/road-network'),D=require('../js/device-routing');
const way=(id,nodes,tags={})=>({type:'way',id,nodes,tags:{name:'Road '+id,highway:'residential',...tags}});
const pts=points=>points.map(([lon,lat],i)=>({type:'node',id:i+1,lon:lon*.001,lat:lat*.001}));
const line=pts([[0,0],[1,0],[2,0],[3,0],[4,0],[5,0]]);
const graph=elements=>G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.01,.01],elements},Date.now(),{device:true});
const route=(g,x=.2,y=2.8,opt={})=>D.plan(g,[x*.001,0],[y*.001,0],opt)?.routes[0];
test('the same multi-edge median permits a legal turn, but never the prohibited U-turn or a missing-via pair',()=>{
    const e=[...pts([[0,0],[1,0],[1,.3],[1,.5],[1,1],[0,.5],[2,.5]]),
        way(10,[1,2]),way(20,[2,3,4]),way(30,[4,5]),way(40,[4,6]),way(50,[4,7])];
    const ban={type:'relation',tags:{type:'restriction',restriction:'no_u_turn'},
        members:[{type:'way',role:'from',ref:10},{type:'way',role:'via',ref:20},{type:'way',role:'to',ref:40}]};
    const g=graph([...e,ban]);
    assert.ok(D.plan(g,[.0007,0],[.001,.0009]));
    assert.ok(D.plan(graph(e),[.0007,0],[.0003,.0005]));
    assert.equal(D.plan(g,[.0007,0],[.0003,.0005]),null);
    assert.ok(D.plan(g,[.001,.0002],[.0003,.0005]));
    assert.ok(D.plan(g,[.0007,0],[.0017,.0005]));
});
test('a partial side-turn restriction permits a named straight continuation only',()=>{
    const elements=[...pts([[0,0],[1,0],[2,0],[1,.8]]),way(10,[1,2],{name:'Main'}),
        way(20,[2,3],{name:'Main'}),way(30,[2,4]),
        {type:'relation',tags:{type:'restriction','restriction:conditional':'no_left_turn @ (Mo 09:00-12:00)'},
            members:[{type:'way',role:'from',ref:10}]}];
    assert.ok(route(graph(elements),.2,1.8));
    assert.equal(D.plan(graph(elements),[.0002,0],[.001,.0007]),null);
});
test('a detached via cannot authorize a forbidden pair or suppress unrelated through travel',()=>{
    const ban={type:'relation',tags:{type:'restriction',restriction:'no_left_turn'},
        members:[{type:'way',role:'from',ref:10},{type:'node',role:'via',ref:6},{type:'way',role:'to',ref:20}]};
    const g=graph([...line,way(10,[1,2,3]),way(20,[3,4]),ban]);
    assert.ok(route(g,.2,1.8));
    assert.ok(!route(g));
});
test('motorcar profile distinguishes HGV-only and default-height tags from general restrictions',()=>{
    const road=tags=>graph([...line,way(10,[1,2,3,4],tags)]);
    assert.ok(route(road({maxheight:'default','maxweight:hgv':'2.5 st'})));
    for(const tags of [{maxweight:'2.5 st'},{maxheight:'below_default'},{maxheight:'no_indications'},{'maxweight:motorcar':'1.5'}])
        assert.ok(!route(road(tags)));
    const rule={type:'relation',members:[{type:'way',role:'from',ref:10}],
        tags:{type:'restriction','restriction:hgv:conditional':'no_left_turn @ (weight>2.5)'}};
    assert.ok(route(graph([...line,way(10,[1,2,3,4]),rule])));
    rule.tags.restriction='only_left_turn';
    assert.throws(()=>graph([...line,way(10,[1,2,3,4]),rule]),/ROAD_PACK_EMPTY/);
});
test('missing via preserves independent trips but forbids the complete pair even via an intermediate connector',()=>{
    const ban={type:'relation',tags:{type:'restriction',restriction:'no_u_turn'},
        members:[{type:'way',role:'from',ref:10},{type:'way',role:'to',ref:30}]};
    const elements=[...line,way(10,[1,2]),way(20,[2,3]),way(30,[3,4])];
    const g=graph([...elements,ban]);
    assert.ok(route(g,.2,1.7));
    assert.ok(route(g,1.2,2.8));
    assert.ok(!route(g));
    assert.ok(!route(graph([...elements,{...ban,tags:{type:'restriction',restriction:'only_straight_on'}}]),.2,1.7));
    assert.ok(!route(graph([...elements,{...ban,members:[ban.members[0],{...ban.members[1],ref:500}]}]),.2,1.7));
});
test('driveways can connect one end but cannot cross between through streets or bypass access',()=>{
    const build=tags=>graph([...line,way(10,[1,2]),way(20,[2,3],{highway:'service',service:'driveway',...tags}),way(30,[3,4])]);
    assert.ok(route(build(),1.1,2.8));
    assert.ok(route(build(),.2,1.9));
    assert.ok(!route(build()));
    for(const tags of [{access:'private'},{service:'emergency_access'},{motor_vehicle:'no'},{'access:conditional':'yes @ (Mo)'}])
        assert.ok(!route(build(tags),.2,1.9));
    assert.ok(!route(graph([...line,way(10,[1,2,3,4],{highway:'service'}),way(20,[4,5])]),.2,3.9));
});
test('roundabout counts legal exits, preserves geometry and changes winding with the directed ring',()=>{
    const build=rev=>graph([...pts([[0,0],[1,0],[1.5,-.5],[2,0],[1.5,.5],[3,0],[1.5,-1]]),
        way(10,[1,2]),way(20,[2,3,4],{junction:'roundabout',oneway:rev?'-1':'yes'}),
        way(30,[4,5,2],{junction:'roundabout',oneway:rev?'-1':'yes'}),
        way(40,[4,6]),way(50,[3,7])]);
    for(const rev of [false,true]){
        const g=build(rev),r=route(g),s=r.legs[0].steps;
        assert.deepEqual(s.map(x=>x.maneuver.type),['depart','roundabout','exit roundabout','arrive']);
        assert.equal(s[1].maneuver.exit,rev?1:2);
        assert.equal(s[1].name,'Road 40');
        assert.equal(s[1].driving_side,rev?'left':'right');
        assert.deepEqual(s.flatMap(x=>x.geometry.coordinates.slice(0,-1)),r.geometry.coordinates);
        assert.equal(D.plan(g,[.00125,-.00025],[.0028,0]),null);
        if(!rev){
            const r=D.plan(g,[.00125,-.00025],[.0028,0],{heading:135});
            assert.deepEqual(r.routes[0].legs[0].steps.map(s=>s.maneuver.type),['depart','exit roundabout','arrive']);
        }
    }
});
test('directed, signed ramps expose their destination and preserve all intermediate chain goals',()=>{
    const g=graph([...pts([[0,0],[1,0],[2,0],[3,0],[1.4,.3],[1.7,.2]]),
        way(10,[1,2],{highway:'motorway',oneway:'yes',ref:'A'}),
        way(20,[2,5,6,3],{highway:'motorway_link',oneway:'yes',destination:'Central','junction:ref':'6'}),
        way(30,[3,4])]);
    const r=route(g),step=r.legs[0].steps[1];
    assert.equal(step.maneuver.type,'off ramp');
    assert.equal(step.maneuver.modifier,'slight left');
    assert.equal(step.exits,'6');assert.equal(step.destinations,'Central');
    const p=D.plan(g,[.0003,0],[.00155,.00025]);
    assert.ok(p.search.chainHops>=2);
    assert.ok(G.distance(p.routes[0].geometry.coordinates.at(-1),[.00155,.00025])<.001);
});
test('projection at a shared split respects heading and never joins an unconnected crossing',()=>{
    const g=graph([...line,way(10,[1,2]),way(20,[2,3,4])]);
    assert.ok(route(g,1,2.8,{heading:90}));
    assert.ok(!route(g,1,2.8,{heading:270}));
    const bridge=graph([...pts([[0,0],[1,0],[2,0],[1,-1],[1,1]]),way(10,[1,2,3]),way(20,[4,5],{bridge:'yes'})]);
    assert.ok(!route(bridge,1,1.8,{heading:90}));
});
test('road store round trips plain and compressed records, rejects altered length, identity or expansion over limit',async()=>{
    const p={version:1,savedAt:Date.now(),sha256:'hash',elements:line,extra:'길'.repeat(18000)};
    const stored=await G.encodePack(p,new TextEncoder().encode(JSON.stringify(p)));
    assert.equal(stored.codec,'osm-gzip-1');
    assert.deepEqual(await G.decodePack(stored),p);
    assert.equal(await G.decodePack(p),p);
    for(const change of [{size:400},{size:stored.size+1},{size:13000000},{savedAt:1},{sha256:'wrong'}])
        await assert.rejects(G.decodePack({...stored,...change}),/CORRUPT_PACK/);
});
