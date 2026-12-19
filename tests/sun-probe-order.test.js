'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const S=require('../js/sun-paths'),G=require('../js/road-network');

function corridor(){
    const points=[[-.001,0],[0,0],[.006,0],[.007,0],[0,.001],[.006,.001],[0,-.00055],[.006,-.00055]];
    const nodes=points.map(([lon,lat],id)=>({type:'node',id,lon,lat}));
    const street=(id,ns)=>({type:'way',id,nodes:ns,tags:{highway:'residential',oneway:'yes',maxspeed:'36'}});
    const elements=[...nodes,street(1,[0,1,2,3]),street(2,[1,4,5,2]),street(3,[1,6,7,2])];
    const graph=G.build({version:1,savedAt:Date.now(),elements});
    const [a,,,b]=points,raw={geometry:{coordinates:points.slice(0,4)},duration:89};
    return {a,b,graph,raw};
}
const sun=(edge,t)=>{
    const risk=edge.way===1?.95:edge.way===3?.25:t<0||t>220?1:.01;
    return {glare:risk,direct:risk};
};

test('the first local verification slot favours a consistent corridor in both solar modes',()=>{
    for(const mode of ['glareFree','shade']){
        const {a,b,graph,raw}=corridor();
        const prior=S.probes(graph,raw,sun,{mode,robust:false,extra:45});
        const probes=S.probes(graph,raw,sun,{mode,extra:45});
        assert.ok(prior[0].lat>0);
        assert.ok(probes[0].lat<0);
        assert.equal(probes.length,prior.length);
        const direct=S.search(graph,a,b,sun,{mode,robust:true,includeEdgeIds:true,maxSeconds:140});
        assert.ok(direct[0].points.some(p=>p[1]<0));
        for(const l of direct){
            assert.equal(l.points.length,l.edgeIds.length+1);
            for(let i=0;i<l.edgeIds.length;i++){
                const edge=graph.edges[l.edgeIds[i]];
                assert.ok(G.distance(l.points[i],edge.a)<.01&&G.distance(l.points[i+1],edge.b)<.01);
                if(i)assert(graph.permitted(graph.edges[l.edgeIds[i-1]],edge));
            }
        }
        const minimal=S.search(graph,a,b,sun,{mode,robust:false});
        assert.equal(minimal[0].edgeIds,undefined);
        assert.deepEqual(S.probes(graph,raw,sun,{mode,extra:5}),[]);
        assert.deepEqual(S.probes(graph,raw,sun,{mode,maxSeconds:75}),[]);
    }
});

test('the constrained path performs no shifted checks and partial edge IDs remain aligned',()=>{
    const {graph,raw}=corridor();
    const start=[-.00057,0],end=[.00674,0];
    let outside=0;
    const score=(e,t)=>{if(t<0||t>220)outside++;return sun(e,t);};
    const result=S.search(graph,start,end,score,{mode:'glareFree',robust:false,includeEdgeIds:true});
    assert.equal(outside,0);
    assert.deepEqual(result[0].edgeIds,[0,3,4,5,2]);
    assert.ok(G.distance(result[0].points[0],start)<.01);
    assert.ok(G.distance(result[0].points.at(-1),end)<.01);
    S.probes(graph,raw,score,{mode:'glareFree',robust:true});
    assert.ok(outside>0);
});

test('reusing topology cannot leak toll, closure, or frame costs between searches',()=>{
    const {a,b,graph}=corridor();
    const via=graph.edges.find(e=>e.way===3);
    via.toll=true;
    const withSide=tollFree=>S.search(graph,a,b,sun,{tollFree,maxSeconds:129})
        .some(l=>l.points.some(p=>p[1]<0));
    assert.equal(withSide(true),false);
    assert.equal(withSide(false),true);
    via.service=true;
    assert.equal(withSide(false),false);
    via.service=false;
    via.seconds+=200;
    assert.equal(withSide(false),false);
    via.seconds-=200;
    assert.equal(withSide(false),true);
    graph.pack.bounds=[0,-1,1,1];
    assert.equal(withSide(false),false);
});

test('binning scores respects route clock phase, signed departures and fresh weather',()=>{
    const {a,b,graph}=corridor();
    for(const phase of [0,17,53,137]){
        const opts={mode:'glareFree',offsetSec:phase,robust:true,shiftSec:300};
        const score=(e,t)=>({glare:((Math.floor(t/60)+12)%3)/3,direct:e.way===2?0:1});
        const plain=S.search(graph,a,b,score,opts);
        const cached=S.search(graph,a,b,score,{...opts,scoreBucketSec:60});
        assert.deepEqual(cached,plain);
        assert.equal(S.search(graph,a,b,()=>({}),{...opts,scoreBucketSec:60})[0].glare,0);
    }
});

test('only the declared score buckets eliminate repeated full-edge sunlight calculations',()=>{
    const {a,b,graph}=corridor();
    function run(scoreBucketSec){
        let calls=0;
        const labels=S.search(graph,a,b,(edge,t)=>{
            calls++;return sun(edge,Math.floor(t/60)*60+30);
        },{robust:true,scoreBucketSec});
        return {calls,labels};
    }
    const plain=run(undefined),memo=run(60);
    assert.deepEqual(memo.labels,plain.labels);
    assert.ok(memo.calls<plain.calls);
});

test('rounding across the glare threshold alone cannot trigger the additional time scans',()=>{
    const {a,b,graph}=corridor();
    let scans=0;
    const score=(e,t)=>{
        if(t<0||t>220)scans++;
        return {glare:e.way===1?.450001:e.heading===90?.45:0};
    };
    const result=S.search(graph,a,b,score,{mode:'glareFree',robust:true});
    assert.ok(result.length>1);
    assert.ok(Math.max(...result.map(p=>p.longest))-Math.min(...result.map(p=>p.longest))>50);
    assert.ok(Math.max(...result.map(p=>p.glare))-Math.min(...result.map(p=>p.glare))<1);
    assert.equal(scans,0);
});

test('local passage starts at the earlier junction wait, with a distance fallback',()=>{
    const {graph,raw}=corridor();
    // Extend the original route beyond the pack on both ends.
    const line=[[-.03,0],...raw.geometry.coordinates,[.03,0]];
    graph.pack.bounds=[-.01,-.002,.01,.009];
    const route={geometry:{coordinates:line},duration:500};
    function first(clock){
        let ts=Infinity;
        S.probes(graph,route,(e,t)=>{ts=Math.min(ts,t);return sun(e,t);},
            {mode:'glareFree',robust:false,passageSec:clock});
        assert(Number.isFinite(ts));
        return ts;
    }
    const timed=first(new Float64Array([0,320,331,390,410,500]));
    assert.ok(timed>320&&timed<330);
    assert.ok(first(null)<250);
    assert.equal(first([1,2]),first(null));
    assert.equal(first([0,320,331,390,300,500]),first(null));
});

test('asymmetric passage sensitivity and signed bounds remain independent of signal duration',()=>{
    const row={p1:[42,-71],heading:90,passTime:new Date(),segmentDurationSec:100};
    const seen=[];
    const at=p=>S.sensitivity({segments:[row,row]},(_,shift)=>{
        seen.push(shift);return {glare:shift<0?.1:.7,direct:.4};
    },p);
    const a=at({spreadSec:20,lateSec:80});
    assert.deepEqual(seen,[-5,20,-15,60]);assert.equal(a.shiftSec,80);
    seen.length=0;
    assert.equal(at({spreadSec:NaN,lateSec:-9}).shiftSec,30);
    assert.deepEqual(seen,[-7.5,7.5,-22.5,22.5]);
    assert.equal(at({spreadSec:1000}).shiftSec,600);
    const comp=S.compare(a,{early:[30,30],late:[80,100]},'glareFree');
    assert.equal(comp.worstDelta,-10);
    assert.equal(comp.bestDelta,60);
    assert.equal(comp.stable,false);
    assert.equal(comp.reversed,false);
});
