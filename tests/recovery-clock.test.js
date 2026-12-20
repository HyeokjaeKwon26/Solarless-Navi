'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const D=require('../js/device-routing'),G=require('../js/road-network');
const E=require('../js/eta-progress'),P=require('../js/journey-preparation');

function run(type='plain'){
    const m=111195;
    const node=(id,x,y=0)=>({id,type:'node',lat:y/m,lon:x/m});
    const way=(id,nodes,extra)=>({id,type:'way',nodes,tags:{name:'Through',highway:'primary',...extra}});
    const elements=[node(1,-90),node(2,-20),node(3,0),node(4,200),node(5,0,4),node(6,0,40),
        way(20,[1,2]),way(21,[2,3],type==='reverse'?{oneway:'-1'}:type==='bridge'?{bridge:'yes',layer:'1'}:{}),
        way(22,[3,4]),way(23,[3,5,6],{name:'Side',highway:'residential'})];
    if(type==='parallel')elements.push(node(7,-50,-2),node(8,200,-2),way(24,[7,8]));
    if(type==='fork')elements.push(node(7,60,6),way(24,[2,7]));
    if(type==='restricted')elements.push({type:'relation',id:99,tags:{type:'restriction',restriction:'no_straight_on'},
        members:[{type:'way',role:'from',ref:21},{type:'node',role:'via',ref:3},{type:'way',role:'to',ref:22}]});
    const g=G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.01,.01],elements},Date.now(),{device:true});
    const track=[-22,-9,4].map((x,i)=>({lng:x/m,lat:1/m,speed:type==='slow'?31:46.8,heading:90,accuracy:4,at:i*1000}));
    return D.plan(g,[4/m,1/m],[170/m,0],{heading:90,track,recovery:type!=='normal'});
}
test('two closely spaced junctions need a unique legal through movement and consistent GPS',()=>{
    assert.ok(run());
    for(const t of ['normal','parallel','reverse','bridge','restricted','fork','slow'])assert.equal(run(t),null,t);
});

test('recovery margins preserve the requested area, stay bounded and follow both turn directions',()=>{
    for(const sign of [-1,1]){
        const route=[[0,0],[.027,0],[.027,sign*.027]],pts=P.samples(route,500).points;
        const {boxes}=P.corridor(route);
        let count=0;
        for(const [i,[x,y]] of pts.entries()){
            const [s,w,n,e]=boxes[i];
            for(const d of [y-s,(x-w)*Math.cos(y*Math.PI/180),n-y,(e-x)*Math.cos(y*Math.PI/180)]){
                assert.ok(d*111195>=349.99&&d*111195<=570.01);
                if(d*111195>351)count++;
            }
        }
        assert.ok(count>12&&count<=Math.ceil(pts.length*1.25));
        assert.ok(boxes.length<=32);
    }
    const short=P.corridor([[0,0],[.01,0]]);
    assert.equal(short.boxes[0][2],350/111195);
});

test('corridor compaction retains restriction members, shared nodes, names, tagged points and addresses',()=>{
    const nodes=Array.from({length:10},(_,i)=>({type:'node',id:i+1,...(i===4?{tags:{barrier:'gate'}}:{})}));
    const way=(id,vertices,tags={})=>({type:'way',id,nodes:vertices,tags:{highway:'footway',...tags}});
    const data=[...nodes,way(11,[1,2],{highway:'residential'}),way(12,[2,3,4,5,6]),
        way(13,[6,7]),way(14,[8,9],{name:'Walk'}),way(15,[9,10],{'addr:housenumber':'10'}),
        {type:'relation',id:16,members:[{type:'way',ref:13},{type:'node',ref:4}]}];
    assert.deepEqual(P.compactCorridor(data),data.filter(x=>![3,12].includes(x.id)));
    assert.equal(data.length,16);
});

function corridor(){
    return {durationSec:900,distanceMeters:4000,
        controls:Array.from({length:10},(_,i)=>({at:i*400+200,kind:'signal',seconds:20})),
        timeBreakdown:{signals:10,controlSec:200,queueSec:80},
        routeSteps:Array.from({length:10},()=>({distance:400,duration:90,timingGroup:'arterial'}))};
}
test('departure capacity reserve is capped, allocated exactly once and leaves original steps untouched',()=>{
    const r=corridor(),saved=JSON.stringify(r);
    const plan=E.arterialPlan(r);
    assert.equal(plan.seconds,180);
    assert.equal(E.departureReserve(r),180);
    const clock=E.passage(r);
    assert.equal(clock.durationSec,1080);
    assert.equal(clock.steps.reduce((n,s)=>n+s.duration,0),1080);
    for(const s of clock.steps)assert.deepEqual(s.waits,[{at:200,seconds:18}]);
    assert.equal(JSON.stringify(r),saved);
    assert.equal(E.passage(r,{personal:true}).durationSec,r.durationSec);
    r.timeBreakdown.priorSec=30;
    assert.ok(E.arterialPlan(r).seconds<90);
});
test('never price missing data, light traffic, repeated signal heads, learned or already priced queues',()=>{
    for(const flags of [{offline:true},{traffic:{coverage:.4}},{remainingForecast:{traffic:{coverage:.6}}}])
        assert.equal(E.arterialPlan({...corridor(),...flags}),null);
    for(const flags of [{learnedStops:1},{typicalCoverage:.5},{priorSec:40},{cycleSec:40},{queueSec:30},
        {signals:6},{queueSec:NaN},{controlSec:0}]){
        const r=corridor();Object.assign(r.timeBreakdown,flags);assert.equal(E.arterialPlan(r),null);
    }
    for(const change of [
        r=>r.controls.forEach((h,i)=>h.at=300+i),r=>r.controls.reverse(),
        r=>r.controls.forEach(h=>h.seconds=0),r=>r.routeSteps.forEach(s=>s.timingGroup='local'),
        r=>r.routeSteps[0].distance=NaN
    ]){const r=corridor();change(r);assert.equal(E.arterialPlan(r),null);}
});
test('ongoing arterial reserve decays after free movement and cannot rebound on a later red light',()=>{
    const r=corridor(),flow=E.congestion(),line=[];
    function tick(i,progress,speed){
        flow.observe({eligible:true,route:line,sourceRoute:r,steps:r.routeSteps,controls:r.controls,
            speed,progress,meters:4000-progress,at:i*1000,base:900,accuracy:5,reserve:0,delay:0});
        return flow.state().arterial;
    }
    assert.equal(tick(0,0,36),180);
    let last=180;
    for(let i=1;i<=80;i++){
        const current=tick(i,10*i,36);
        assert.ok(current<=last);last=current;
    }
    assert.equal(last,0);
    for(let i=81;i<=120;i++)assert.equal(tick(i,800,0),0);
    flow.reset();
    assert.equal(tick(130,3000,30),0);
});
