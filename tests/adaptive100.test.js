'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const N=require('../js/navigation-map'),S=require('../js/shade-exposure'),E=require('../js/field-evidence');
const R=require('../js/route-state'),ETA=require('../js/eta-progress'),G=require('../js/road-network');
const J=require('../js/junction-preview'),P=require('../js/sun-paths');
test('driving exposure overlay excludes lateral sunlight, unverified weather and passed geometry',()=>{
    const s={p1:[42,-71],p2:[42,-70.999],heading:90,sunAzimuth:92,sunAltitude:10,occlusionRatio:0,
        shadeState:'confirmed-clear',glareRisk:.7,passTime:new Date(5000),irradiance:{model:'OPEN_METEO_FORECAST',dni:290}};
    const overlay=(extra={},x=-70.9995)=>N.shadeData([{...s,...extra}],0,true,5000,[x,42]).features;
    assert.deepEqual(overlay()[0].geometry.coordinates[0],[-70.9995,42]);
    for(const f of [{sunAzimuth:180},{glareRisk:.003},{peripheralGlare:true},{sunAltitude:-1},
        {shadeBoundary:true},{irradiance:null},{irradiance:{model:'clear',dni:600}},{occlusionRatio:null},
        {irradiance:{model:'OPEN_METEO_FORECAST',dni:50}}])assert.equal(overlay(f).length,0);
    assert.equal(overlay({},-70.999).length,0);
});
test('driver point stays on approach, no stale location after loss of progress',()=>{
    const layout={kind:'branch',reach:72,locate:m=>[48,46+Math.min(m,72)/4]};
    assert.equal(J.vehicle(layout,100).approaching,true);
    assert.deepEqual(J.vehicle(layout,20),{x:48,y:51,approaching:false});
    for(const m of [null,NaN,-1])assert.equal(J.vehicle(layout,m),null);
});
test('predicted light, driver evidence and actual warning are distinct',()=>{
    const row=(at,warningRisk,glare)=>({valid:true,at,live:{risk:warningRisk,heading:317,sunAzimuth:232},
        warningRisk,glare,screenRisk:.9,motion:{visual:true},lat:42,lng:-71});
    const r=E.review([row(0,.8,true),row(15000,.01),row(16000,.6,false),row(17000,0,true),
        row(18000,.1,false),row(22000,.9)], [{seq:3,at:18000}]);
    assert.deepEqual(r.labels,{hit:1,falseAlarm:1,correctNegative:1,miss:1,unknown:0});
    assert.equal(r.events[0].offsetMs,-2000);assert.equal(r.events[0].headingGap,85);
    assert.equal(r.possible,3);assert.equal(r.events[0].samples,4);
    assert.ok(!JSON.stringify(r).includes('lng'));
});
test('paired timing checks require matched evidence at all three times',()=>{
    const option=(w,c=.9,p='driver')=>({analyzed:{shadeEstimate:{profile:p,coverage:c,shifts:w.map(weighted=>({weighted,coverage:c}))}}});
    const base=option([100,105]);
    assert.deepEqual(S.paired(base,option([80,90])).savings,[20,15]);
    assert.equal(S.paired(base,option([80,115])).stable,false);
    for(const missing of [option([80]),option([80,90],.71),option([80,90],.94,'other'),option([80,NaN])])
        assert.equal(S.paired(base,missing),null);
});
test('ray steps cannot turn a single cell into independent overhead observations',()=>{
    const index={regions:[{west:0,south:30,w:80,h:80}],side:16,dx:1,dy:1,step:6};
    const shoot=(cols,lanes=0)=>S.ray((id,x,y)=>({z:0,measured:true,tree:cols.includes(x)?18:0}),
        index,12.1,42.5,90,{altitude:46,azimuth:90},1.5,null,7,lanes);
    assert.equal(shoot([13]).blocked,0);
    const near=shoot([12,13]);assert.equal(near.near,true);assert.ok(near.blocked>0&&near.blocked<S.foliage(42,7));
});
test('cache reuse bounded to a single scene and 1.2 MB, cold cost never increases',()=>{
    const index={regions:[{west:0,south:30,w:120,h:80}],side:10,dx:1,dy:1,step:6,entries:{}};
    const line=Array.from({length:10},(_,i)=>[i*10+1,31]);
    line.forEach((_,i)=>index.entries['0-'+i+'-0']=[200000,'test']);
    const keys=S.tileKeys([line],index,0,[[{p1:[31,91],p2:[31,92],sunAltitude:40,segmentDurationSec:80,irradiance:{dni:400}}]]);
    assert.ok(keys.has('0-9-0'));assert.ok(keys.size<=6);
    let count=0;global.fflate={unzlibSync(){count++;return new Uint8Array(213);}};
    try{for(const batch of [3,3,4])S.reader({'0-0-0':true},index,batch)(0,1,1);assert.equal(count,2);}
    finally{delete global.fflate;}
});
test('opposite course with GPS drift alone waits, a progressing car keeps the fast trigger',()=>{
    let r={};const fix={distanceMeters:4,accuracy:6,speedKmh:15,oppositeDirection:true,lat:42,lng:-71};
    for(let i=0;i<4;i++)r=R.evaluateOffRoute(r,{...fix,timestamp:i*1000,lng:-71+i*.000003});
    assert.equal(r.shouldReroute,false);
    assert.equal(R.evaluateOffRoute(r,{...fix,timestamp:4000,lng:-70.9998}).shouldReroute,true);
    assert.equal(R.evaluateOffRoute(r,{...fix,timestamp:4000,forkConfirmed:true}).shouldReroute,true);
});
test('queue risk broadens only the upper estimate and never replaces direct traffic',()=>{
    const route={durationSec:600,timeBreakdown:{signals:3,uncertaintySec:65,queueTailSec:140}};
    assert.deepEqual(ETA.scenario(route,600),{low:535,high:725});
    assert.equal(ETA.scenario({...route,traffic:{coverage:.3}},600),null);
});
test('directed recovery accepts the legal approach, never an illegal shortcut',()=>{
    const nodes=[[0,0],[.001,0],[.002,0],[.002,.001],[.001,.001],[.001,-.001]];
    const edges=[[0,1],[1,2],[2,3],[3,1],[1,5]].map(([from,to],id)=>({from,to,a:nodes[from],b:nodes[to],
        id,seconds:10,heading:G.bearing(nodes[from],nodes[to])}));
    const a=[.0005,0],b=[.001,-.0005];
    const graph={pack:{},edges,snap:p=>[{edge:edges[p===a?0:4],t:.5}],outgoing:i=>edges.filter(e=>e.from===i),
        permitted:(x,y)=>x.id!==0||y.id!==4};
    const run=()=>P.search(graph,a,b,()=>({glare:0}),{maxSeconds:65});
    assert.deepEqual(run()[0].points,[a,...nodes.slice(1,4),nodes[1],b]);
    edges[2].service=true;assert.equal(run().length,0);
});
