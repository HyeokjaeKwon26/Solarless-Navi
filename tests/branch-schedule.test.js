'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Scheduler=require('../js/branch-schedule');
const G=require('../js/road-network');
const D=require('../js/device-routing');
const M=require('../js/moving-recovery');
const p=(x,y=0)=>[x/111195,y/111195];
const node=(id,x,y)=>({id,type:'node',lon:p(x,y)[0],lat:p(x,y)[1]});
const way=(id,nodes,name='Way',tags={})=>({id,nodes,type:'way',tags:{name,highway:'residential',...tags}});
const build=elements=>G.build({elements,version:1,bounds:[-.01,-.01,.01,.01],savedAt:Date.now()},Date.now(),{device:true});
const fix=(at,x,y=0)=>({lat:p(x,y)[1],lng:p(x,y)[0],at,heading:90,speed:20,accuracy:3});
const line=Array.from({length:500},(_,i)=>p(i*5));

test('look-ahead only sends local geometry, gives priority to drift and caps repeated work across legs',()=>{
    const s=Scheduler.create();
    function probe(now,progress,override={}){
        return s.sample({enabled:true,now,key:'1',fix:fix(now,progress),progress,gap:0,line,...override});
    }
    for(const args of [{enabled:false},{fix:fix(6000,100)},{fix:{...fix(10000,100),accuracy:11}},
        {fix:{...fix(10000,100),heading:null}},{fix:{...fix(10000,100),speed:0}},{gap:80},{progress:2480}])
        assert.equal(probe(10000,100,args),null);
    const first=probe(10000,100,{turnMeters:70});
    assert.equal(first.trigger,'turn');
    assert.ok(first.line.length<60&&first.line[0][0]<p(100)[0]&&first.line.at(-1)[0]>=p(320)[0]);
    assert.equal(probe(15000,175,{gap:15}),null);
    s.complete({elapsedMs:1},15000);
    assert.equal(probe(15100,175,{gap:15}).trigger,'drift');
    s.complete({elapsedMs:1},15150);
    assert.equal(probe(28100,190,{turnMeters:5}),null);
    for(const t of [29000,43000]){
        const batch=probe(t,260,{turnMeters:50,key:String(t)});
        assert.ok(batch);s.complete({elapsedMs:20},t+20);
    }
    s.reset();
    assert.equal(probe(54000,410,{turnMeters:60}),null);
    assert.ok(probe(71000,510,{turnMeters:70}));
});

test('backoff after a slow or timed-out batch and low duty cycle on straight roads',()=>{
    const s=Scheduler.create();
    const sample=(now,progress)=>s.sample({enabled:true,now,key:'r',line,progress,gap:0,fix:fix(now,progress)});
    assert.equal(sample(0,10).trigger,'crossing');
    s.complete({reason:'time-limit',elapsedMs:80},80);
    assert.equal(sample(30000,220),null);
    assert.equal(sample(32000,230).trigger,'crossing');
    s.complete({reason:'no-branch'},32100);
    assert.equal(sample(53000,390),null);
    assert.equal(sample(64000,500).trigger,'crossing');
});

test('after a stop only a corroborated crossing of a single named continuation resolves an ambiguous origin',()=>{
    const now=Date.now(),a=fix(now-1000,-4,1.6),b=fix(now,1.6,2.9);
    const m=M.create();m.observe({...a,at:now-2000,speed:0});m.observe(a);m.observe(b);
    const {previous,track}=m.request(now);
    assert.deepEqual(previous,a);
    assert.equal(track,undefined);
    function plan(prev,tags={},side='yes'){
        const g=build([node(1,-30),node(2,0),node(3,120),node(4,0,-110),
            way(1,[1,2]),way(2,[2,3],'Way',tags),way(3,[4,2],'Joining',{oneway:side})]);
        return D.plan(g,[b.lng,b.lat],p(115),{heading:90,recovery:true,expandedSearch:true,minLead:{...b,previous:prev}});
    }
    assert.ok(plan(previous)?.routes[0]);
    assert.equal(plan(undefined),null);
    assert.equal(plan({...a,heading:0}),null);
    assert.equal(plan({...a,at:now-3500}),null);
    assert.equal(plan(a,{bridge:'yes'}),null);
    assert.equal(plan(a,{},'no'),null);
});

test('a confirmed direction can prove a long approach when a shorter turn is prohibited, never by heading alone',()=>{
    const now=Date.now(),track=[-2,-1,0].map(i=>fix(now+i*1000,20+i*5.55));
    const via={type:'relation',id:100,tags:{type:'restriction',restriction:'no_straight_on'},
        members:[{role:'from',type:'way',ref:10},{role:'via',type:'node',ref:2},{role:'to',type:'way',ref:20}]};
    const g=build([node(1,0),node(2,145),node(3,145,248),node(4,290,248),node(5,290),node(6,430),
        way(10,[1,2]),way(20,[2,5]),way(30,[2,3,4,5],'Detour',{oneway:'yes'}),way(40,[5,6],'End'),via]);
    const opts={heading:90,expandedSearch:true,recovery:true,minLead:track[2],track};
    const go=options=>D.plan(g,p(20),p(340),options);
    const path=go(opts)?.routes[0];
    assert.ok(path?.directedDetour);
    assert.ok(Math.abs(path.distance-816)<1);
    assert.equal(go({...opts,track:undefined}),null);
    assert.equal(go({...opts,track:[fix(now-2000,31),fix(now-1000,25),track[2]]}),null);
    assert.equal(go({...opts,searchDeadline:now-1}),null);
});

test('rolling worker allowance survives leg changes, cancels and slow batches',()=>{
    const s=Scheduler.create();
    const run=(now,gap=15)=>s.sample({enabled:true,now,key:String(now),line,progress:150,gap,fix:fix(now,150)});
    assert.equal(run(0).budgetMs,65);
    s.complete({elapsedMs:60},60);
    assert.equal(run(12000).budgetMs,40);
    s.complete({elapsedMs:34},12034);
    assert.equal(run(24000),null);
    assert.equal(run(61000,1).budgetMs,24);
    s.reset();
    assert.equal(run(70000).budgetMs,42);
});
