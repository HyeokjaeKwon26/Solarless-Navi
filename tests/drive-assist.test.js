const test=require('node:test');
const assert=require('node:assert/strict');
const A=require('../js/drive-assist');
const T=require('../js/trip-tools');
const S=require('../js/route-state');
const H=require('../js/service-health');
const vm=require('node:vm'),fs=require('node:fs');
const point=i=>({name:'Stop '+i,coords:{lat:42+i*.001,lng:-71}});
test('eight intermediates are optimized by directed time, with both ends pinned',async()=>{
    const rows=Array.from({length:9},(_,i)=>point(i+1));
    const times=Array.from({length:10},()=>Array(10).fill(100));
    let previous=0;
    for(const id of [8,7,6,5,4,3,2,1,9]){times[previous][id]=1;previous=id;}
    const snapshot=JSON.stringify(rows);
    let calls=0;
    const result=await T.optimize(point(0).coords,rows,true,async url=>{
        calls++;assert.match(url,/table\/v1\/driving/);assert.match(url,/exclude=toll/);
        const pins=times.map(()=>({distance:2}));return {ok:true,json:async()=>({code:'Ok',durations:times,sources:pins,destinations:pins})};
    });
    assert.equal(calls,1);assert.equal(result.savedSeconds,891);
    assert.deepEqual(result.points.map(p=>p.name),[8,7,6,5,4,3,2,1,9].map(i=>'Stop '+i));
    assert.equal(JSON.stringify(rows),snapshot);
    assert.throws(()=>T.order(rows,times.slice(1)));
    assert.throws(()=>T.order(rows,times.map(row=>row.map(()=>null))));
    assert.throws(()=>T.planFor([...rows,point(10)]));
    assert.throws(()=>T.planFor([rows[0],rows[0]]));
    assert.throws(()=>T.planFor([{...rows[0],dwell:-1}]));
});
test('dwell propagates to later solar predictions without counting stopped minutes as driving',()=>{
    const raw={duration:120,geometry:{coordinates:[[-71,42],[-71,42.01]]}};
    const rows=A.timeline([{raw,dwell:30},{raw,dwell:0}],0,(_a,_b,bearing,at)=>{assert.equal(bearing,0);return at.getTime()>1800000?.9:0;});
    assert.deepEqual(rows,[{arrival:120000,seconds:0},{arrival:2040000,seconds:120}]);
});
test('jitter when parked, nearby parallel-road conflicts and old samples do not accumulate reroutes',()=>{
    const fix=(timestamp,opts)=>({timestamp,distanceMeters:70,accuracy:6,speedKmh:25,lat:42,lng:-71,...opts});
    for(const options of [{speedKmh:0},{uncertain:true}]){
        let s={};for(let i=0;i<12;i++)s=S.evaluateOffRoute(s,fix(i*1000,options));
        assert.equal(s.shouldReroute,false);assert.equal(s.confirmed,false);
    }
    let s={};const attempts=[];
    for(let i=0;i<32;i++){
        s=S.evaluateOffRoute(s,fix(i*1000));
        if(s.shouldReroute)attempts.push(i);
    }
    assert.deepEqual(attempts,[2,10,26]);
    assert.equal(S.evaluateOffRoute(s,fix(34000,{lat:42.001})).shouldReroute,true);
});
test('side of pin uses final direction and rejects turns, near-center, and distant points',()=>{
    const line=[[-71,42],[-71,42.001]];
    assert.equal(A.side(line,{lat:42.001,lng:-71.0002}),'left');
    assert.equal(A.side(line,{lat:42.001,lng:-70.9998}),'right');
    for(const p of [{lat:42.001,lng:-71},{lat:42.02,lng:-71.0002},{lat:42.001,lng:-70.99}])assert.equal(A.side(line,p),'');
    assert.equal(A.side([line[0],[-71.00009,42.001],line[1]],{lat:42.001,lng:-70.9998}),'');
});
test('lane emphasis stays within mapped choices and ambiguous or sparse lanes never invent an edge',()=>{
    const m={type:'turn',lanes:{total:4,valid:[2,3]},following:{distanceAfter:110,type:'turn',modifier:'right'}};
    assert.equal(A.laneAdvice(m).preferred,3);
    assert.equal(A.laneAdvice({...m,lanes:{total:4,valid:[1,3]}}).preferred,null);
    assert.equal(A.laneAdvice({...m,lanes:null}),null);
    assert.equal(A.laneAdvice({...m,following:{...m.following,distanceAfter:20}}).preferred,null);
});
test('KO and EN commands require explicit verbs for route changes',()=>{
    for(const [q,t] of [['다음 경유지 건너뛰어','skip'],['add stop at Costco','stop'],['스타벅스 경유지 추가해줘','stop'],['안내 다시 말해줘','repeat'],['avoid glare','glare'],['근처 주유소 찾아줘','nearby'],['recenter','recenter'],['도착 시간','eta'],['다른 길 찾아줘','alternatives'],['지도 확대해줘','zoom'],['mute','mute'],['keep route','cancel']])assert.equal(A.command(q)?.type,t,q);
    assert.equal(A.command('do not skip stop'),null);assert.equal(A.command('constructor'),null);
});
test('zoom bands hold speed around city and highway boundaries',()=>{
    assert.equal(A.band('city',32),'city');assert.equal(A.band('road',32),'road');
    assert.equal(A.band('fast',69),'fast');assert.equal(A.band('road',69),'road');
    assert.equal(A.band('fast',55),'road');assert.equal(A.band('road',80),'fast');
});
test('provider health measures latency and excludes cancellation from failure counts',async()=>{
    let now=0;const h=H.create(()=>now);
    await h.run('a',async()=>{now+=150;return {ok:true};});
    assert.equal(h.status('a').latency,150);
    await assert.rejects(h.run('a',async()=>{throw Object.assign(Error(),{name:'AbortError'});}));
    assert.equal(h.status('a').samples,1);
    await h.run('a',async()=>({ok:false,status:429}));
    assert.throws(()=>h.check('a'));h.check('b');
});
test('vehicle personalization off by default, blinded-only, cannot suppress a standard warning',()=>{
    function make(settings){
        const w={localStorage:{getItem:()=>JSON.stringify(settings)},GlareFeedback:{evaluateThreshold:rows=>({recommendedThreshold:rows.length>=40?.35:null})}};
        vm.runInNewContext(fs.readFileSync('js/driver-profile.js','utf8'),{window:w});return w.DriverProfile;
    }
    const s={glareRisk:.4,occlusionRatio:0};
    assert.equal(make(null).adjust(s,10),s);
    const p=make({on:true,vehicle:'suv',visor:30});
    assert.equal(p.get().eye,1.55);
    p.calibrate(Array(40).fill({blinded:false}));assert.equal(p.adjust(s,12).glareRisk,.4);
    p.calibrate(Array(40).fill({blinded:true}));assert.ok(p.adjust(s,12).glareRisk>.45);
    assert.ok(p.adjust({...s,glareRisk:.46},37).glareRisk>.45);
    assert.equal(p.adjust({...s,occlusionRatio:1},10).glareRisk,.4);
});