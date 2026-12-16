'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const demand=require('../js/road-demand');
const {build,speed}=require('../tools/build-road-demand.cjs');
const pack=require('../js/road-demand-data');
const pt=(x,y)=>[-71.2+x/82200,42.25+y/111195];
const line=[pt(520,400),pt(820,400)];
const street=(properties={},coordinates=line)=>({
    geometry:{type:'LineString',coordinates},
    properties:{St_Name:'EXAMPLE ROAD',route_id:'EX 5',from_measure:0,to_measure:1,F_F_Class:4,
        Num_Lanes:2,Opp_Lanes:0,Oneway:null,Speed_Lim:30,Op_Dir_SL:25,...properties}
});
const volume=(properties={})=>street({AADT_Year:2023,AADT_Deriv:1,K_Factor:9,AADT:8400,...properties});
const step=[{name:'Example Rd.',distance:300}];
const calc=(road={},vol={},ll=line)=>demand.create(build([street(road)],[volume(vol)])).describe(ll,step)[0];
test('road-demand delivers aggregate lane load, direction-specific limits and design-hour fraction',()=>{
    const a=calc();
    assert.equal(a.roadClass,4);assert.equal(a.lanes,2);assert.equal(a.aadt,8400);
    assert.ok(Math.abs(a.kFactor-.09)<.00001);
    assert.ok(Math.abs(a.limitKmh-48.28)<.01);
    assert.ok(Math.abs(a.distance-300)<.001);assert.ok(a.coverage>.999);
    assert.ok(Math.abs(calc({}, {},line.slice().reverse()).limitKmh-40.23)<.01);
    assert.equal(calc({Opp_Lanes:2},{Opp_Lanes:2}).lanes,4);
    assert.equal(calc({Opp_Lanes:2}).aadt,null);
    assert.equal(calc({Speed_Lim:999}).limitKmh,null);
    for(const x of [999,0,-1,null,NaN,100])assert.equal(speed(x),0);
});
test('route identifiers, overlap, source vintage and conflicting values gate traffic transfer',()=>{
    for(const v of [{AADT_Deriv:25},{AADT_Deriv:5},{AADT_Year:null},{AADT_Year:2012},
        {route_id:'EX 6'},{St_Name:'OTHER ROAD'},{to_measure:.2},{AADT:999999},{AADT:0}]){
        assert.equal(calc({},v).aadt,null);
    }
    assert.equal(calc({},{K_Factor:999}).kFactor,null);
    const collision=demand.create(build([street()],[volume(),volume({AADT:7700})]));
    assert.equal(collision.describe(line,step)[0].aadt,null);
});
test('road-demand rejects wrong-way, parallel, cross street and ambiguous matches',()=>{
    assert.equal(calc({Oneway:'FT'},{},line.slice().reverse()),null);
    assert.equal(calc({Oneway:'TF'}),null);
    assert.ok(calc({Oneway:'TF'},{},line.slice().reverse()));
    const api=demand.create(build([street()],[]));
    assert.deepEqual(api.describe(line,[{name:'Other Road',distance:300}]),[null]);
    assert.deepEqual(api.describe([pt(520,416),pt(820,416)],step),[null]);
    assert.deepEqual(api.describe([pt(660,250),pt(660,550)],step),[null]);
    const other=street({St_Name:'EXAMPLE AVENUE'},[pt(520,404),pt(820,404)]);
    const both=demand.create(build([street(),other],[]));
    assert.deepEqual(both.describe([pt(520,402),pt(820,402)],[{distance:300}]),[null]);
});
test('step partition works with a sparse route and stops at missing, short and inconsistent data',()=>{
    const api=demand.create(build([street()],[volume()]));
    const [a,b,c,d]=api.describe(line,[{distance:120},{meters:170},{distance:10},{distance:0}]);
    assert.equal(a.aadt,8400);assert.equal(b.aadt,8400);assert.equal(c,null);assert.equal(d,null);
    for(const bad of [[],[pt(520,400),pt(700,400)],[pt(520,400),[NaN,42.25]],[[0,0],[0,1]]]){
        assert.deepEqual(api.describe(bad,step),[null]);
    }
    assert.deepEqual(demand.create(null).describe(line,step),[null]);
    assert.deepEqual(api.describe(line,[{}]),[null]);
    const corrupt=build([street()],[]);
    for(const k of Object.keys(corrupt.tiles))corrupt.tiles[k]='####';
    assert.deepEqual(demand.create(corrupt).describe(line,step),[null]);
});
test('public Boston tile pack is self-contained and works in offline browser and node',()=>{
    const ctx=vm.createContext({});
    for(const f of ['road-demand-data','road-demand']){
        vm.runInContext(fs.readFileSync(path.join(__dirname,'../www/js/'+f+'.js'),'utf8'),ctx);
    }
    assert.ok(pack.roadRows>20000&&pack.volumeRows>5000);
    assert.ok(demand.groups[4].n>=20&&demand.groups[4].p75>=demand.groups[4].p50);
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.RoadDemand.groups)),demand.groups);
    // Public MassDOT Road Inventory 2025 segment OBJECTID 392886, not a recorded drive.
    const link=[[-71.098647,42.395280],[-71.097718,42.394774]];
    const [sample]=ctx.RoadDemand.describe(link,[{name:'Broadway',distance:95}]);
    assert.ok(sample.coverage>.95&&sample.volumeCoverage>.95);
    assert.equal(sample.aadt,13118);assert.equal(sample.lanes,4);
    assert.equal(ctx.RoadDemand.describe([[127,37],[127.01,37]],step)[0],null);
});
