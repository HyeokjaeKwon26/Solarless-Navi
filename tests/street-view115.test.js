'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const state=require('../js/route-state');
const cam=require('../js/driving-view'),auto=require('../js/auto-roads');
const effort=require('../js/turn-effort'),routes=require('../js/journey-upgrades');
const search=require('../js/solar-exploration');
function trace(override={}){
    let s={};
    return Array.from({length:10},(_,i)=>{
        s=state.evaluateOffRoute(s,{lat:i*5/111195,lng:0,timestamp:i*1000,fixAt:i*1000,
            distanceMeters:31,accuracy:4,matchReason:'unmatched',heading:0,speedKmh:18,...override});
        return s;
    });
}
test('a coherent track in the snap gap can request one recovery without reporting a match',()=>{
    const a=trace();
    assert.equal(a.filter(s=>s.shouldReroute).length,1);
    assert.equal(a.findIndex(s=>s.shouldReroute),5);
    assert(a[5].side.confirmed);
});
test('stop, drift, bad fix, outage and conflicting observations cannot arm side recovery',()=>{
    for(const change of [{speedKmh:0},{lat:0},{accuracy:14},{fixAt:0},{heading:90},
        {matchReason:'reacquiring'},{matchReason:'matched'},{matchReason:'ambiguous'},
        {uncertain:true},{distanceMeters:16},{pending:true},{online:false}]){
        assert(!trace(change).some(s=>s.shouldReroute),JSON.stringify(change));
    }
});
test('fit selects the immediate junction and ignores distant chained labels',()=>{
    const points=[[1,1],[2,2]];
    const policy=(d,gap)=>cam.fitPolicy({speed:20,maneuver:{distanceFromCar:d,following:{distanceAfter:gap}}},points);
    assert.equal(policy(110,160).targets.length,1);
    assert.equal(policy(110,60).targets.length,2);
    assert.equal(policy(410,60).targets.length,0);
    assert(policy(115,160).floor>=16);
});
test('curve lookahead accumulates bends and rejects alternating digitization noise',()=>{
    const segments=bearings=>bearings.map(deg=>({p1:[0,0],p2:[Math.cos(deg*Math.PI/180)*.0001,Math.sin(deg*Math.PI/180)*.0001]}));
    const s={segments:segments([0,10,20,30,40]),reliable:true,autoZoom:true,speed:23,band:'city'};
    assert(cam.curve(s));assert(cam.policy(s).zoom>17.3);
    assert(!cam.curve({...s,segments:segments([0,10,0,10,0])}));
});
test('narrow retry covers entire long drive with bounded overlapping areas',()=>{
    const line=[[0,0],[.04,0],[.04,.05]],w=auto.windowAt(line,0,true);
    assert(w.boxes.length<=32);
    const q=require('../js/journey-preparation').samples(line,20);
    for(const [x,y] of q.points)assert(w.boxes.some(([s,l,n,r])=>x>l+.00041&&x<r-.00041&&y>s+.00041&&y<n-.00041));
    const footprint=b=>b.reduce((a,[s,l,n,r])=>a+(n-s)*(r-l),0);
    assert(footprint(w.boxes)<footprint(auto.windowAt(line).boxes));
});
const location=[.01,.02];
const pair=()=>[{maneuver:{type:'turn',modifier:'right'},distance:69,duration:7},
    {maneuver:{type:'turn',modifier:'left',location,bearing_before:0},distance:400,duration:40,driving_side:'right',
        intersections:[{location,lanes:[true,false,false,false].map(valid=>({valid}))}]}];
test('lane transfer requires same-junction valid lane evidence and respects left-hand traffic',()=>{
    const [s,n]=pair(),a=effort.assess(s,n);
    assert(a.weave&&a.span===3&&a.across&&!a.exposed);
    assert(effort.delay(a,1,true,false)>effort.delay(a,0,true,false));
    assert.equal(effort.delay(a,1,false,true),0);
    assert(!effort.assess({...s,distance:300},n).weave);
    assert(!effort.assess(s,{...n,intersections:[]}).weave);
    assert(!effort.assess(s,{...n,driving_side:'left'}).across);
    assert(effort.assess(s,{...n,tags:{turn_protection:'unprotected'}}).exposed);
    n.intersections[0].location=[1,1];
    assert(!effort.assess(s,n).weave);
});
test('easier driving distinguishes a documented four-lane weave from the same number of ordinary turns',()=>{
    const base={durationSec:600,routeSteps:pair()},other={durationSec:615,routeSteps:pair()};
    other.routeSteps[1].intersections=[];
    assert.equal(routes.complexity(base).weaves,1);
    assert(routes.comfort(base,other,2).eligible);
    assert(!routes.comfort(base,{...other,durationSec:750},2).eligible);
});
test('bypass memory needs three separate days, stays on device and honors deletion/expiry',()=>{
    const db=new Map(),storage={getItem:k=>db.get(k),setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)};
    let at=1700000000000;
    const [s,n]=pair(),arm=()=>effort.observe({...n.maneuver,bearingBefore:0,distanceFromCar:12},{at,accuracy:4},at);
    const bypass=()=>effort.bypass({at,speed:22,accuracy:4,heading:0,lng:.01,lat:.0203},at);
    effort.configure(storage,false,()=>at,()=> 'local');
    arm();assert(!bypass());assert.equal(db.size,0);
    effort.configure(storage,true,()=>at,()=> 'local');
    for(let i=0;i<3;i++){
        at+=86400000;arm();assert(bypass());arm();assert(!bypass());
        assert.equal(effort.assess(s,n).avoided,i===2);
    }
    assert(![...db.values()][0].includes('0.01'));
    at+=46*86400000;assert(!effort.assess(s,n).avoided);
    effort.clear();assert.equal(db.size,0);
    effort.configure(storage,false);
});
test('long dogleg gets a legal local shortcut probe, with no assumed rejoin',()=>{
    const coords=[[0,0],[.002,0],[.01,0],[.01,.01],[.002,.01],[.002,.02]];
    const j={location:coords[1],in:2,out:1,bearings:[0,90,270],entry:[true,true,false]};
    const main={geometry:{coordinates:coords},legs:[{steps:[{intersections:[j]}]}]};
    const [p]=search.shortcuts(main);
    assert(p?.shortcut&&p.anchors.length&&!p.rejoin);
    const via=[p.lng,p.lat];
    const leg=coordinates=>({steps:[{geometry:{coordinates}}]});
    const shape={legs:[leg([coords[0],coords[1],via]),leg([via,[.002,.01],coords.at(-1)])]};
    assert(search.followsJunction(shape,p,[{}, {distance:0,location:via}]));
    shape.legs[1].steps[0].tags={access:'private'};
    assert(!search.followsJunction(shape,p,[{}, {distance:0,location:via}]));
    j.entry[0]=false;assert.deepEqual(search.shortcuts(main),[]);
});
test('device-only street diversity preserves the fastest path and skips private streets',()=>{
    const G=require('../js/road-network'), D=require('../js/device-routing');
    const positions=[[0,0],[.001,0],[.003,0],[.004,0],[.0014,.00025],[.0026,.00025]];
    const opts={mode:'fastest',maxExtraSec:80,detour:3,dateMs:Date.now()};
    function run(streetSearch,access){
     const elements=positions.map(([lon,lat],i)=>({type:'node',id:i+1,lon,lat}));
     for(const [id,nodes] of [[10,[1,2]],[20,[2,3]],[30,[3,4]],[40,[2,5,6,3]]]){
      elements.push({type:'way',id,nodes,tags:{name:'R'+id,highway:'residential',oneway:'yes',...(id===40&&access?{access}:{})}});
     }
     const g=G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.01,.01],elements},Date.now(),{device:true});
     const r=D.plan(g,[.00025,0],[.00375,0],{...opts,streetSearch,solarDeadline:Date.now()+500});
     return r?.routes?.map(q=>q.duration);
    }
    const original=run(false),expanded=run(true);
    assert.equal(original.length,1);
    assert.equal(expanded.length,2);
    assert.equal(expanded[0],original[0]);
    assert(expanded[1]>expanded[0]&&expanded[1]<=expanded[0]+80);
    assert.deepEqual(run(true,'private'),original);
});
test('short lead requires a slow aligned continuation and never bypasses a turn',()=>{
    const {assess}=require('../js/moving-recovery');
    const f={lng:0,lat:0,accuracy:3,at:10000,heading:0,speed:13};
    const check=(type,lng,heading=0)=>assess({
        geometry:{coordinates:[[0,0],[0,14/111195],[lng,.0006]]},
        routeSteps:[{maneuver:{type:'depart'},distance:14},
          {maneuver:{type,modifier:'slight right'},distance:50}]
    },f,{...f,heading},f.at);
    assert.equal(check('continue',.00003).reason,'aligned-continuation');
    assert.equal(check('continue',.00003,90).reason,'short-lead');
    assert.equal(check('continue',.001).reason,'short-lead');
    assert.equal(check('turn',.00003).reason,'short-lead');
});
