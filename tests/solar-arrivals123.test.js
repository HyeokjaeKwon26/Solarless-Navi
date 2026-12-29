'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const S=require('../js/sun-paths');

// Two simple paths reach the same directed approach. Only the last block
// changes exposure. The sun cost must not move the car's arrival clock.
function fixture(){
    const points=[[0,0],[1,0],[2,0],[1,1],[3,0],[4,0]];
    const edges=[[0,1,10,90],[1,2,10,90],[1,3,15,0],[3,2,15,135],[2,4,10,90],[4,5,40,90]]
        .map(([from,to,seconds,heading],id)=>({from,to,id,seconds,heading,a:points[from],b:points[to]}));
    const graph={edges,pack:{},outgoing:id=>edges.filter(e=>e.from===id),permitted:()=>true,
        snap:p=>p===points[0]?[{edge:edges[0],t:0}]:[{edge:edges[5],t:1}]};
    const options={maxSeconds:100,timeAlternatives:true,scoreBucketSec:15,includeEdgeIds:true};
    const exposure=(e,t)=>e.id===5&&t<60?{glare:1,direct:1}:{};
    const run=(opt={},score=exposure)=>S.search(graph,points[0],points[5],score,{...options,...opt});
    return {run,graph,edges};
}
test('the later legal merge can have a better downstream solar phase without changing ETA',()=>{
    for(const mode of ['shade','glareFree']){
        const {run}=fixture();
        assert.deepEqual(run({mode,timeAlternatives:false}).map(x=>x.time),[70]);
        const paths=run({mode});
        assert.deepEqual(paths.map(x=>[x.time,x.glare,x.direct]),[[99,0,0],[70,40,40]]);
        assert.deepEqual(paths[0].edgeIds,[0,2,3,4,5]);
        assert.deepEqual(run({mode,maxSeconds:98}).map(x=>x.time),[70]);
        assert.deepEqual(run({mode},()=>({})).map(x=>x.time),[70]);
    }
});
test('turn delays precede lighting on the next block even for fractional approaches',()=>{
    const {run,graph,edges}=fixture();
    const old=graph.snap;
    graph.snap=p=>old(p).map(h=>h.edge.id===0?{...h,t:.5}:h);
    const samples=[];
    run({},(e,t)=>{if(e===edges[2])samples.push(t);return {};});
    assert.deepEqual(samples,[5+3+15/2]);
});
test('a later arrival never overrides turn state, a toll, a closure or a deadline',()=>{
    const {graph,edges,run}=fixture();
    edges[3].toll=true;
    assert.deepEqual(run({tollFree:true}).map(x=>x.time),[70]);
    graph.solarAllowed=e=>e.id!==3;
    assert.deepEqual(run().map(x=>x.time),[70]);
    delete graph.solarAllowed;
    assert.deepEqual(run({solarDeadline:Date.now()-1}),[]);
    graph.advance=(state,prev,e)=>e.id===3?{key:'pending'}:e.id===5&&state?false:state;
    assert.deepEqual(run().map(x=>x.time),[70]);
    delete graph.advance;
    graph.permitted=(prev,e)=>prev.id!==3||e.id!==4;
    assert.deepEqual(run().map(x=>x.time),[70]);
});
test('a downstream street can never be used to loop through a later approach',()=>{
    const {run,edges}=fixture();
    // Move the shared downstream block into the side street. The side
    // approach would now revisit node 3 and must be discarded.
    edges[5].to=3;
    assert.deepEqual(run().map(x=>x.time),[70]);
});
test('device planner certifies a different street only while the downstream shadow moves',t=>{
    const when=Date.UTC(2026,1,16,17,30);
    t.mock.method(Date,'now',()=>when);
    const G=require('../js/road-network'),device=require('../js/device-routing'),P=require('../js/solar-physics');
    const ctx={};
    require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../js/nrel-spa'),'utf8'),ctx);
    globalThis.NrelSpaCore=ctx.NrelSpaCore;
    t.after(()=>{delete globalThis.NrelSpaCore;});
    const lat=38.90,lng=-77.037;
    const point=(x,y=0)=>[lng+x/111195/Math.cos(lat*Math.PI/180),lat+y/111195];
    const points=[[0,0],[100,0],[350,0],[100,100],[350,100],[450,0],[1200,0],[100,-8],[350,-8]];
    const elements=points.map(([x,y],i)=>({type:'node',id:i+1,lon:point(x,y)[0],lat:point(x,y)[1]}));
    for(const [id,nodes] of [[20,[1,2,3,6,7]],[30,[2,4,5,3]],[40,[2,8,9,3]]]){
        elements.push({type:'way',id,nodes,tags:{highway:'residential',oneway:'yes',maxspeed:'36',name:'R'+id}});
    }
    const g=G.build({version:1,bounds:[lat-.01,lng-.01,lat+.01,lng+.03],savedAt:when,elements},when,{device:true});
    const a=point(25),b=point(1170);
    // Controlled moving occluder with the app's real solar clock. The short
    // paths arrive in full sun, the farther side street after the shade moves in.
    function plan(seconds,options={}){
        const az=P.spaPosition(new Date(when+1000*seconds),lat,(a[0]+b[0])/2).azimuth;
        return device.plan(g,a,b,{mode:'shade',dateMs:when,heading:90,streetSearch:true,
            streetExpansion:false,solarDeadline:when+585,
            rasterShade:(p,h,sun)=>p[0]<point(450)[0]||sun.azimuth>=az?1:0,...options});
    }
    const open=plan(100),allSun=plan(125),allShade=plan(65);
    assert.deepEqual(allSun.routes,allShade.routes);
    assert.deepEqual(open.routes.slice(0,2),allSun.routes);
    assert.equal(open.solarSearch.additional,1);
    assert.deepEqual(open.routes.map(r=>Math.round(r.duration)),[114,128,146]);
    assert(open.routes[2].legs[0].steps.some(s=>s.name==='R30'));
    for(const opts of [{maxExtraSec:20},{solarDeadline:when+90},{recovery:true},
        {solarWeather:{dateMs:when,coverSec:1800,dni:30,maxDni:50}}]){
        assert.equal(plan(100,opts).solarSearch?.additional||0,0);
    }
});
test('a low cumulative dose is not displaced by a short uninterrupted peak in the last two slots',t=>{
    const {dcPad}=require('../tools/device-coverage-116.cjs').samples();
    const {sites,initSpa}=require('../tools/device-conditions.cjs');
    const G=require('../js/road-network'),D=require('../js/device-routing');
    const dateMs=Date.UTC(2026,1,16,13,30);
    t.mock.method(Date,'now',()=>dateMs);
    initSpa();t.after(()=>{delete globalThis.NrelSpaCore;});
    const atlas=S.createAtlas();
    for(const b of sites())atlas.building(b);
    const graph=G.build({version:1,savedAt:dateMs,...dcPad},dateMs,{device:true});
    // Frozen public DC holdout pair 953, independent of private drive data.
    const a=[-77.0498949,38.902035999999995],b=[-77.04175165,38.903736300000006];
    const search=S.search,frontiers=[];
    t.mock.method(S,'search',(...args)=>{
        const labels=search(...args);
        frontiers.push(labels.slice());
        return labels;
    });
    const plan=D.plan(graph,a,b,{dateMs,mode:'glareFree',heading:74.87939462184556,weight:75,
        streetSearch:true,expandedSearch:true,endpointAccess:true,solarScene:atlas.finish(),solarDeadline:dateMs+585});
    const labels=frontiers[1];
    const dose=labels.reduce((p,q)=>p.glare<=q.glare?p:q);
    const balanced=labels.reduce((p,q)=>p.glare+p.longest<=q.glare+q.longest?p:q);
    assert(dose.glare<balanced.glare&&dose.longest>balanced.longest);
    assert(plan.routes.length<=5);
    for(const label of [dose,balanced]){
        assert(plan.routes.some(r=>Math.abs(r.duration-label.time)<.001));
    }
});
