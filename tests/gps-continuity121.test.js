'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Nearby=require('../js/nearby-roads'),Graph=require('../js/road-network');
const Guidance=require('../js/navigation-guidance'),Continuity=require('../js/drive-continuity');
const deg=1/111195,route={analyzed:{coordinates:[[0,0],[.08,0]]}};
const fix=(i,y=0,extra={})=>({timestamp:100000+i*1000,lng:(100+i*15)*deg,lat:y*deg,
    accuracy:5,speedKmh:54,heading:90,...extra});
function parallel(gap=7,service=false){
    return Graph.build({version:1,savedAt:100000,elements:[0,gap].flatMap((y,i)=>[
        {type:'node',id:i*2+1,lon:0,lat:y*deg},{type:'node',id:i*2+2,lon:.01,lat:y*deg},
        {type:'way',id:i+11,nodes:[i*2+1,i*2+2],tags:{highway:i&&service?'service':'residential',oneway:'yes'}}
    ])},100000);
}
function sample(graph,previous,f){
    return Nearby.assess(graph,f,Guidance.match(route,f),previous);
}
test('three independent centered readings can clear a marginal hold, never a midpoint or a separated fix',()=>{
    const g=parallel();
    const a=sample(g,undefined,fix(0,1)),b=sample(g,a,fix(1,1)),c=sample(g,b,fix(2,1));
    assert.deepEqual([a.hold,b.hold,c.hold],[true,true,false]);
    assert.equal(c.resolved,true);
    assert.equal(c.preferred,c.way);
    assert(c.paths.length===2&&c.paths[0].cost===0&&c.paths[1].cost>=8);
    assert.equal(sample(g,c,fix(3,3.5)).status,'ambiguous');
    assert.equal(sample(g,c,fix(3,7)).status,'conflict');
    for(const f of [fix(3,1,{accuracy:16}),fix(3,1,{speedKmh:0}),fix(3,1,{heading:null}),
        fix(3,1,{timestamp:102030}),fix(3,1,{timestamp:109000}),fix(3,1,{lng:fix(2,1).lng})]){
        assert.equal(sample(g,c,f).hold,true);
    }
    const changed=parallel();changed.pack.savedAt++;
    assert.equal(sample(changed,c,fix(3,1)).hold,true);
    const access=parallel(7,true);
    let n;
    for(let i=0;i<8;i++)n=sample(access,n,fix(i,1));
    assert(n.hold&&!n.resolved);
});
test('same road name cannot bridge a missing or prohibited connection',()=>{
    const graph=parallel(),a=graph.edges[0],b={...a,id:2,from:a.to,to:9};
    const c=sample(graph,sample(graph,undefined,fix(0,1)),fix(1,1));
    graph.edges.push(b);
    const candidates=graph.nearby;
    graph.nearby=(...args)=>candidates(...args).map(x=>x.edge===a?{...x,edge:b}:x);
    graph.permitted=()=>false;
    const next=sample(graph,c,fix(2,1));
    assert(!next.resolved);
    assert(!next.candidates.find(p=>p.edge===2).connected);
});
function track(count,error,interval=1000){
    let snap,nearby;
    return Array.from({length:count},(_,i)=>{
        const x=100+i*15*interval/1000;
        const f=Object.freeze(fix(i,0,{timestamp:100000+i*interval,lng:(x+error(i))*deg,accuracy:10}));
        snap=Guidance.match(route,f,snap);
        nearby=Nearby.assess(null,f,snap,nearby);
        const marker=Nearby.marker(route,snap,nearby,Guidance.next);
        assert.equal(snap.timestamp,f.timestamp);
        assert(Math.abs(snap.lng-f.lng)<1e-10);
        assert(!marker||marker.offset<=5);
        return {x,snap,nearby,marker};
    });
}
const jitter=i=>i%2?-6:6;
test('marker filtering is causal, bounded, and disengages on clean tracks, bias, abrupt motion or a gap',()=>{
    const rows=track(100,jitter);
    assert.deepEqual(track(20,jitter),rows.slice(0,20));
    assert.equal(rows.findIndex(r=>r.marker),10);
    const error=rows.reduce((n,{x,snap,marker})=>n+Math.abs((marker??snap).lng/deg-x),0);
    assert(error/rows.length<3);
    for(const input of [()=>0,i=>i>=15?25:0])assert(track(50,input).every(r=>!r.nearby.motion.active));
    assert.equal(track(50,i=>i<27?jitter(i):0).at(-1).nearby.motion.active,false);
    const {nearby,snap,marker}=rows[20];
    assert(marker);
    for(const f of [fix(21,0,{heading:0}),fix(21,0,{speedKmh:0}),fix(21,0,{accuracy:80}),
        fix(23),fix(21,60),fix(21,0,{timestamp:120000})]){
        const n=sample(null,nearby,f);
        assert(!n.motion?.active);
    }
    for(const s of [{...snap,isSnapped:false},{...snap,stationary:true},{...snap,remainingMeters:55},{...snap,distMeters:15}])
        assert.equal(Nearby.marker(route,s,nearby,Guidance.next),null);
    assert.equal(Nearby.marker(route,snap,nearby,()=>({distanceFromCar:64})),null);
    assert.equal(Nearby.marker(route,snap,{...nearby,hold:true},Guidance.next),null);
    const trace=Continuity.context({...snap,marker},nearby);
    assert(trace.noisy&&trace.markerShiftM>0);
    assert.doesNotMatch(JSON.stringify(trace),/lat|lng|coordinates|heading/);
});
test('faster GPS readings reach the route matcher and marker at their original timestamps',()=>{
    const rows=track(45,jitter,250);
    assert(rows.some(r=>r.marker));
    assert(rows.every((r,i)=>r.snap.timestamp===100000+250*i&&r.snap.isSnapped));
});
