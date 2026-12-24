'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const G=require('../js/road-network'),D=require('../js/device-routing');

const pos=(x,y=0)=>[x/111195,y/111195];
const node=(id,x,y=0,tags)=>({type:'node',id,lon:x/111195,lat:y/111195,tags});
const way=(id,nodes,tags={})=>({type:'way',id,nodes,tags:{highway:'residential',name:'Elm Street',...tags}});
const graph=(elements,pack={})=>G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.01,.01],elements,...pack},
    Date.now(),{device:true});
const forbidden=(from,via,to)=>({type:'relation',id:88,tags:{type:'restriction',restriction:'no_straight_on'},
    members:[{type:'way',role:'from',ref:from},{type:'node',role:'via',ref:via},{type:'way',role:'to',ref:to}]});

// The final sample is 4 m past a side road. It is 1 m off the centerline.
// Two consecutive short segments precede it, between the previous GPS fixes.
function approach({middle={},side={},more=[],pack={},edit=t=>t,opts={}}={}) {
    const g=graph([node(1,-70),node(2,-8),node(3,-3),node(4,0),node(5,190),node(6,0,90),
        way(10,[1,2]),way(11,[2,3],middle),way(12,[3,4]),way(13,[4,5]),way(14,[4,6],{name:'Oak',...side}),
        ...more],pack);
    const now=Date.now();
    const track=edit([-31,-21,-11,-1,4].map(x=>({lng:x/111195,lat:1/111195,speed:36,heading:90,
        accuracy:3,at:now+x*100-400})));
    return D.plan(g,pos(4,1),pos(165),{track,heading:90,expandedSearch:true,...opts});
}

test('direct approach resolves short, shared-node links without moving the origin past any geometry',()=>{
    assert.equal(approach({opts:{expandedSearch:false}}),null);
    const out=approach();
    assert.ok(out);
    assert.ok(G.distance(out.waypoints[0].location,pos(4))<.001);
    assert.ok(Math.abs(out.waypoints[0].distance-1)<.001);
    assert.ok(Math.abs(out.routes[0].distance-161)<.001);
    assert.equal(out.routes[0].mappedVehicleEntry,undefined);
});

test('a track cannot bridge disconnected crossings, a fork, a grade change or a prohibited step',()=>{
    for(const middle of [{bridge:'yes'},{layer:'1'},{tunnel:'yes'},{oneway:'-1'},{maxheight:'2.1'},
        {highway:'service'},{name:'Different'},{access:'private',motor_vehicle:'yes'},{toll:'yes'}])
        assert.equal(approach({middle}),null,JSON.stringify(middle));
    for(const side of [{bridge:'yes'},{layer:'-1'},{tunnel:'yes'},{junction:'roundabout'}])
        assert.equal(approach({side}),null,JSON.stringify(side));
    for(const more of [
        [forbidden(11,3,12)],
        [node(7,-60,2),node(8,130,2),way(22,[7,8])],
        [node(7,2,-60),node(8,2,70),way(22,[7,8])],
        [node(7,200,25),way(22,[3,7])],
        [node(7,200,5),way(22,[4,7])]
    ])assert.equal(approach({more}),null,JSON.stringify(more));
    assert.equal(approach({pack:{bounds:[-.01,-.0007,.01,.01]}}),null);
});

test('GPS evidence requires fresh, consistent and sufficiently accurate fixes',()=>{
    for(const edit of [
        t=>t.slice(-3),t=>t.slice(0,-1),t=>[t[0],t[0],...t.slice(2)],t=>t.map(x=>({...x,at:x.at-6000})),
        t=>t.map(x=>({...x,at:x.at+1700})),t=>t.map(x=>({...x,speed:20})),t=>t.map(x=>({...x,accuracy:8})),
        t=>t.map(x=>({...x,heading:60})),t=>t.map((x,i)=>i===1?{...x,lat:10/111195}:x),
        t=>t.map((x,i)=>i===4?{...x,accuracy:5}:x),t=>t.map((x,i)=>i===3?{...x,speed:0}:x)
    ])assert.equal(approach({edit}),null,edit.toString());
});

const gate={amenity:'parking_entrance'};
function route({entry=gate,road={},tags={amenity:'parking'},area=[5,4,6,7,8,5],extra=[],pin=pos(0,65),
        entry2,approach=2,opts={},pack={}}={}) {
    const elements=[node(1,-150),node(2,0),node(3,190),node(4,0,35,entry),node(5,-40,35),
        node(6,40,35,entry2),node(7,40,108),node(8,-40,108),way(10,[1,2,3]),
        way(11,[approach,4],{highway:'service',service:'driveway',access:'yes',name:'',...road}),...extra];
    if(area)elements.push({type:'way',id:12,nodes:area,tags});
    return D.plan(graph(elements,pack),pos(-80),pin,{expandedSearch:true,endpointAccess:true,...opts});
}

test('vehicle access ends at a unique public gate on the containing site, leaving the original gap intact',()=>{
    assert.equal(route({opts:{endpointAccess:false}}),null);
    for(const example of [{},{tags:{amenity:'fuel'},entry:{motor_vehicle:'yes',barrier:'entrance'}},
        {tags:{building:'retail'},entry:{entrance:'garage',motorcar:'yes'}}]) {
        const out=route(example);
        assert.ok(out,JSON.stringify(example));
        const r=out.routes[0];
        assert.equal(r.mappedVehicleEntry,true);
        assert.equal(r.entranceConfirmed,undefined);
        assert.deepEqual(r.geometry.coordinates.at(-1),pos(0,35));
        assert.deepEqual(r.legs[0].steps.at(-1).maneuver.location,pos(0,35));
        assert.ok(Math.abs(r.distance-115)<.001);
        assert.ok(Math.abs(out.waypoints[1].distance-30)<.001);
    }
});

test('road-only packs accept an explicitly selected entrance, never a nearby POI or arbitrary reviewed pin',()=>{
    const opts={endpointExact:true};
    assert.ok(route({area:null,opts,pin:pos(.5,35)})?.routes[0].mappedVehicleEntry);
    assert.equal(route({area:null,opts,pin:pos(2,35)})?.routes[0].mappedVehicleEntry,undefined);
    assert.equal(route({area:null}),null);
    assert.equal(route({opts}),null);
    assert.equal(route({pin:pos(44,70)}),null);
    assert.equal(route({entry2:gate}),null);
    assert.equal(route({area:[5,6,7,8,5]}),null);
    assert.equal(route({area:[5,4,6,7,8]}),null);
    assert.equal(route({area:[5,4,6,7,99,8,5]}),null);
    assert.equal(route({extra:[{type:'way',id:32,nodes:[5,6,7,8,5],tags:{building:'yes'}}]}),null);
    assert.equal(route({extra:[{type:'relation',id:31,tags:{type:'multipolygon'},
        members:[{type:'way',role:'outer',ref:12}]}]}),null);
    assert.equal(route({pin:pos(0,135),area:[5,4,6,21,22,5],extra:[node(21,40,180),node(22,-40,180)]}),null);
});

test('private, pedestrian, exit-only, restricted, unreachable and incomplete approaches are never promoted',()=>{
    for(const entry of [{entrance:'main'},{barrier:'entrance'},{...gate,barrier:'gate'},{...gate,access:'customers'},
        {...gate,access:'private',motor_vehicle:'yes'},{...gate,'vehicle:conditional':'yes @ (Sa)'},
        {...gate,entrance:'exit'},{...gate,parking_entrance:'exit'},{...gate,opening_hours:'Mo-Fr 08:00-16:00'}])
        assert.equal(route({entry}),null,JSON.stringify(entry));
    for(const road of [{access:'private',motor_vehicle:'yes'},{access:undefined},{maxheight:'1.9'},
        {bridge:'yes'},{layer:'-1'},{oneway:'-1'},{toll:'yes'}])
        assert.equal(route({road,opts:{tollFree:true}}),null,JSON.stringify(road));
    for(const opts of [{tags:{amenity:'parking',access:'private'}},{tags:{amenity:'restaurant'}},
        {approach:9,extra:[node(9,0,0)]},{extra:[forbidden(10,2,11)]},
        {pack:{bounds:[-.01,-.01,.0013,.01]}}])assert.equal(route(opts),null,JSON.stringify(opts));
});

test('a blocked mapped gate does not snap across to a public road, unrelated pedestrian POIs keep ordinary snapping',()=>{
    const pin=pos(0,35);
    // The public segment is only 8 m from the pin; a blocked driveway is absent from the graph.
    const extra=[node(20,0,27),way(21,[2,20])];
    const example={area:null,pin,extra,road:{access:'private'}};
    assert.ok(route({...example,opts:{endpointAccess:false}}));
    for(const entry of [{...gate,access:'customers'},{...gate,access:'private',motor_vehicle:'yes'},
        {...gate,barrier:'gate'},{...gate,parking_entrance:'exit'},gate]) {
        let detail;
        assert.equal(route({...example,entry,opts:{onDecision:(_,d)=>{detail=d;}}}),null);
        assert.equal(detail.detail,'blocked-vehicle-entry');
    }
    const out=route({...example,entry:{entrance:'main',amenity:'restaurant'}});
    assert.ok(out);
    assert.equal(out.routes[0].mappedVehicleEntry,undefined);
    assert.ok(Math.abs(out.waypoints.at(-1).distance-8)<.001);
});

test('an incoming edge from inside a parking area does not become the entrance from outside',()=>{
    const pin=pos(0,35);
    const extra=[node(9,0,75),way(32,[2,9])];
    let detail;
    const out=route({pin,extra,approach:9,opts:{onDecision:(_,d)=>{detail=d;}}});
    assert.equal(out,null);
    assert.equal(detail.detail,'blocked-vehicle-entry');
});

test('device endpoint module loads independently in a worker and matches the bundled copy',()=>{
    const source=readFileSync('js/device-endpoints.js','utf8');
    assert.equal(readFileSync('www/js/device-endpoints.js','utf8'),source);
    const self={RoadGraph:G};
    vm.runInNewContext(source,{self});
    assert.equal(typeof self.DeviceEndpoints.origin,'function');
    assert.equal(typeof self.DeviceEndpoints.arrival,'function');
});
