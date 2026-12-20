'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const G=require('../js/road-network'),D=require('../js/device-routing');
const M=require('../js/moving-recovery'),P=require('../js/journey-preparation');
const {fixture}=require('../tools/device-gps-qa.cjs');

test('bounded, isolated movement history is discarded on stops, gaps, bad fixes and reset',()=>{
    const m=M.create(),fix=at=>({lng:at/10000000,lat:0,at,speed:40,heading:90,accuracy:4});
    for(let t=0;t<=5000;t+=100)m.observe(fix(t));
    const first=m.request(5000);
    assert.equal(first.track.length,20);
    m.observe(fix(5100));m.observe(fix(5100));m.observe(fix(5000));
    assert.equal(first.track.at(-1).at,5000);
    assert.equal(m.request(5200).track.at(-1).at,5100);
    for(const jump of [null,{speed:0},{heading:null},{accuracy:12},{accuracy:50}]){
        m.reset();
        for(const t of [10,1000,2000])m.observe(fix(t));
        assert.equal(m.request(2000).track.length,3);
        if(jump)m.observe({...fix(3000),...jump});
        m.observe(fix(jump?4010:5000));
        assert.equal(m.request(5000).track,undefined);
    }
    m.reset();assert.equal(m.request(5100),null);
});

test('a measured straight approach can disambiguate a connected intersection, never cross a parallel or restricted way',()=>{
    for(const type of ['approach','depart','parallel','bridge','fork','reverse','blocked','stale','inaccurate']){
        const {query,pack}=fixture(type,92);
        const g=G.build(pack,Date.now(),{device:true});
        const [a,b,opts]=query(['depart','blocked','fork'].includes(type)?1.7:-1.7,1.2,35,-3);
        assert.equal(D.plan(g,a,b,{heading:opts.heading}),null,type);
        const out=D.plan(g,a,b,opts);
        if(['depart','approach'].includes(type)){
            assert.ok(out,type);
            assert(G.distance(out.waypoints[0].location,a)<1.3);
            const track=opts.track;
            for(const invalid of [
                track.slice(-2),track.concat(track.at(-1)),track.map(x=>({...x,lat:x.lat+.0001})),
                track.map(x=>({...x,at:5000})),track.map(x=>({...x,heading:315})),
                track.map((x,i)=>i===2?{...x,lng:x.lng+1}:x)
            ])assert.equal(D.plan(g,a,b,{...opts,track:invalid}),null,type);
        }else assert.equal(out,null,type);
    }
});

test('newly saved corridors can cover a missed turn while retaining the previous area and budget',()=>{
    const line=[[-.027,0],[0,0],[0,.027]],before=P.samples(line,500),after=P.corridor(line);
    const road=[.0034,0],extra=after.boxes.slice(before.points.length);
    const has=([s,w,n,e])=>s<road[1]&&road[1]<n&&w<road[0]&&road[0]<e;
    assert.equal(after.boxes.slice(0,before.points.length).some(has),false);
    assert(extra.some(has));assert(extra.length*320*320<=before.total*700*.06);
    assert(after.boxes.length<=32);
    const straight=[[-.03,0],[0,0],[.03,0]];
    assert.equal(P.corridor(straight).boxes.length,P.samples(straight,500).points.length);
});
