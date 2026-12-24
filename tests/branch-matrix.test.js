'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const G=require('../js/road-network');
const D=require('../js/device-routing');
const B=require('../js/branch-preparation');
// Opt in when the historical tag is present. Timing is diagnostic only.
const old=process.env.BRANCH_TIMINGS==='1'?require('../tools/replay-branches-117.cjs').baseline():null;
const oldPlanner=old?.('device-routing');

// Independent synthetic layouts. The active route and the actual departure
// always differ. Rotate the entire grid and vary its size and block lengths.
function layout(i,side){
    const n=6+i,w=111+(i*13)%35,h=107+(i*7)%37,rot=(7+30*i)*Math.PI/180;
    const point=(x,y)=>[(x*Math.cos(rot)-y*Math.sin(rot))/111195,(x*Math.sin(rot)+y*Math.cos(rot))/111195];
    const elements=[];
    const node=(id,x,y)=>{
        const [lon,lat]=point(x,y);
        elements.push({type:'node',id,lon,lat});
    };
    const way=(id,nodes)=>elements.push({type:'way',id,nodes,tags:{highway:'residential',name:'Street '+id}});
    const id=(x,y)=>1+x+(n+1)*y;
    node(0,-180,0);
    way(1,[0,1]);
    const grid=Array.from({length:n+1},(_,k)=>k);
    for(const x of grid){
        for(const y of grid)node(id(x,y),x*w,side*y*h);
        way(100+x,grid.map(y=>id(x,y)));
        way(200+x,grid.map(y=>id(y,x)));
    }
    const now=Date.now(),pack={version:1,savedAt:now,bounds:[-.05,-.05,.05,.05],elements};
    const g=G.build(pack,now,{device:true});
    D.prime(g);
    const prior=old?.('road-network').build(pack,now,{device:true});
    if(prior)oldPlanner.prime(prior);
    return {g,prior,point,side,w,h,end:point((n-.41)*w,side*n*h),speed:18+i*2};
}
function exercise({g,prior,point,side,w,h,speed,end},scenario){
    // For a missed turn keep going straight. For the other cases the
    // planned route continues straight and the vehicle takes a side road.
    const missed=scenario==='missed',drift=scenario==='drift';
    const turn=m=>point(0,m*side),straight=m=>point(m,0);
    const branch=missed?straight:turn;
    const line=[straight(-66),straight(0),missed?turn(h):straight(w),point(w,h*side)];
    const now=Date.now(),accuracy=4;
    function fixes(along,m){
        const heading=G.bearing(along(0),along(20));
        return [-2,-1,0].map(dt=>{
            const [lng,lat]=along(m+dt*speed/3.6);
            return {at:now+dt*1000,speed,accuracy,heading,lng,lat};
        });
    }
    const lead=drift?32:-47,along=drift?branch:straight,track=fixes(along,lead);
    const request={start:along(lead),end,track,speed,accuracy,heading:track.at(-1).heading,
        line,deadline:now+1000,dateMs:now,detour:'auto',mode:'fastest'};
    const start=branch(47),actual=fixes(branch,47);
    const opts={heading:actual.at(-1).heading,track:actual,expandedSearch:true,recovery:true,endpointAccess:true,
        streetSearch:false,detour:'auto',mode:'fastest',minLead:{speed,accuracy,at:now}};
    const a=performance.now(),hint=B.prepare(g,request),b=performance.now();
    assert.equal(hint.reason,'ready');
    assert.ok(hint.candidates.length>=1&&hint.candidates.length<=2);
    assert.equal(hint.candidates[0].kind,drift?'drift':'branch');
    const cachedBranches=hint.candidates;
    const t0=performance.now(),baseline=oldPlanner?.plan(prior,start,end,opts),t1=performance.now();
    const c=performance.now(),plain=D.plan(g,start,end,opts),d=performance.now();
    const cached=D.plan(g,start,end,{...opts,cachedBranches}),e=performance.now();
    assert.ok(plain?.routes[0]);
    assert.equal(cached?.search.branchHit,true);
    assert.equal(cached.search.expanded,0);
    assert.ok(G.distance(cached.routes[0].geometry.coordinates[0],start)<.001);
    for(const key of ['duration','distance'])assert.ok(Math.abs(cached.routes[0][key]-plain.routes[0][key])<.001);
    const back=fixes(m=>branch(-m),-47);
    const reversed=D.plan(g,start,end,{...opts,cachedBranches,heading:back.at(-1).heading,track:back});
    assert.ok(!reversed?.search.branchHit);
    if(prior)assert.ok(Math.abs(baseline.routes[0].duration-cached.routes[0].duration)<.001);
    return {baseline:t1-t0,prepare:b-a,plain:d-c,cached:e-d,expanded:plain.search.expanded};
}

test('60 rotated grid departures and 60 opposite controls, no speculative guidance or ETA drift',t=>{
    function run(){
        const samples=[];
        for(let i=0;i<12;i++)for(const side of [-1,1]){
            const graph=layout(i,side);
            for(const kind of ['missed','picked',...(side===1?['drift']:[])])samples.push(exercise(graph,kind));
        }
        assert.equal(samples.length,60);
        return samples;
    }
    run();
    if(old){
        const samples=Array.from({length:5},run).flat();
        const stats={layouts:60,repetitions:5};
        for(const key of ['baseline','prepare','plain','cached','expanded']){
            const values=samples.map(s=>s[key]).sort((a,b)=>a-b);
            const f=n=>Number(values[Math.ceil(values.length*n)-1].toFixed(3));
            stats[key]={median:f(.5),p95:f(.95)};
        }
        t.diagnostic(JSON.stringify(stats));
    }
});
