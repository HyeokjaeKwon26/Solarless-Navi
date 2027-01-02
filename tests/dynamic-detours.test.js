const test=require('node:test');
const assert=require('node:assert/strict');
const D=require('../js/detour-policy');
const J=require('../js/journey-upgrades');
const L=require('../js/live-alternatives');
const W=require('../js/route-watch');
const route=(durationSec,gain=0)=>({durationSec,analyzed:{coordinates:[[0,0],[0,.01]]},
    tradeoff:{glareBurdenSaved:gain,continuousGlareSecondsSaved:0,strongGlareSecondsSaved:gain,
        glareCheck:{status:'stable'},sunlitTimeReductionSec:gain}});
test('Auto scales in seconds, fixed settings retain their limit and no default can exceed search',()=>{
    const trips=[1,5,10,20,30,60,120,240].map(x=>60*x);
    assert.deepEqual(trips.map(t=>D.recommend('auto',t)),[0,60,120,180,240,360,540,720]);
    assert.deepEqual(trips.map(t=>D.limit('auto',t)),[21,105,210,420,630,1260,1500,1500]);
    for(let t=1;t<=86400;t++){
        const v=D.recommend('auto',t);
        assert(v>=D.recommend('auto',t-1)&&v<=D.limit('auto',t)&&v<=t*.35);
        assert.equal(D.recommend(5,t),D.limit(5,t));
    }
});
test('Reserve the selected leg once. Paid switches and stopped legs cannot mint a new budget',()=>{
    const l=D.ledger();
    l.start(360,90,1);l.charge(70);l.charge(-100);
    assert.equal(l.additional(),200);
    const undo=l.remember();l.next();l.start(720,20,0);
    assert.equal(l.additional(),180);
    assert.equal(l.recommended('auto',600),120);
    undo();assert.equal(l.additional(),200);
    l.reset();l.start(60,50,0);assert.equal(l.additional(),10);
});
test('Rank the 90% band inside the recommendation limit, never relative to a manual-only winner',()=>{
    for(const mode of ['glareFree','shade']){
        const base=route(600),wide=route(805,300),best=route(720,100),cheap=route(660,90),low=route(630,89);
        const data={routes:{fastest:base,all:[base,wide,best,cheap,low]},solarAlternatives:{[mode]:[wide,best,cheap,low]}};
        const choose=()=>J.apply(data,2,{policy:'auto',manualSec:210}).routes[mode];
        assert.equal(choose(),cheap);
        assert(J.canChoose(base,wide,2));
        assert(!J.canChoose(base,wide,2,211));
        cheap.tradeoff.frictionSec=20;
        assert.equal(choose(),best);
        cheap.tradeoff.frictionSec=0;cheap.tradeoff.strongGlareSecondsSaved=-9;
        assert.equal(choose(),best);
        cheap.tradeoff.strongGlareSecondsSaved=90;
        assert.equal(J.apply(data,2,{policy:'pct20'}).routes[mode],best);
    }
});
test('A one-minute route requires manual review and evidence of strong glare reduction',()=>{
    const base=route(60),candidate=route(78,30);
    const data={routes:{fastest:base,all:[base,candidate],glareFree:candidate}};
    J.apply(data,0,{policy:'auto',manualSec:21});
    assert.equal(data.routes.glareFree,base);
    assert(J.canChoose(base,candidate,0));
    assert(!J.canChoose(base,candidate,0,19));
    candidate.tradeoff.glareCheck.status='uncertain';assert(!J.canChoose(base,candidate,0));
});
test('A local bypass survives global similarity and duplicated samples do not occupy slots',()=>{
    const raw=coordinates=>({geometry:{coordinates}});
    const ref=raw([[0,0],[0,.1]]);
    const alt=raw([[0,0],[0,.01],[.001,.011],[.001,.015],[0,.016],[0,.1]]);
    assert.deepEqual(W.branches(ref,[raw([[0,0],[0,.08],[0,.1]]),alt,raw(alt.geometry.coordinates)],()=>true),[alt]);
    const split=W.separate(ref.geometry.coordinates,alt.geometry.coordinates);
    assert(W.safe(split,{progress:0},{progress:25,speed:80}));
    assert(!W.safe(split,{progress:0},{progress:1000,speed:80}));
});
test('Time saved must clear both the continuous curve and the conservative bound',()=>{
    for(const [t,g] of [[10,60],[20,90],[30,120],[60,180],[120,240],[180,300],[240,300]]){
        const base=route(t*60),r=route(t*60-g);
        const check=(seconds,low)=>L.rank(base,r,r,{mode:'fastest',budget:0},()=>({}),
            {alternative:seconds,lowCurrent:low,highAlternative:seconds});
        assert.equal(check(r.durationSec)?.minimum,g);
        assert(!check(r.durationSec+1));
        assert(!check(r.durationSec,r.durationSec+59));
    }
});
test('The distant second hour cannot buy a diversion or consume a depleted trip allowance',()=>{
    const base=route(7200),r=route(7300);
    const seg=(dt,risk)=>({segmentDurationSec:dt,sunAltitude:18,glareRisk:risk,irradiance:{dni:800},directSolarEnergyWhM2:50});
    base.analyzed.segments=[seg(3600,0),seg(1200,1)];
    r.analyzed.segments=[seg(7300,0)];
    const metrics=a=>a===base.analyzed?{strongSeconds:1200,longestSeconds:1200,burden:3000}:
        {strongSeconds:0,longestSeconds:0,burden:0};
    const check=additionalSec=>L.rank(base,r,base,{mode:'glareFree',budget:4,additionalSec},metrics);
    assert(!check(200));base.analyzed.segments=[seg(3400,0),seg(1200,1)];
    assert.equal(L.horizon(base.analyzed).strong,200);
    assert(!check(99));assert.equal(check(100).extraSec,100);
});
test('Advance notice extends beyond turn display, one check per branch and stable arrival shift',()=>{
    const v=L.reevaluation(),s={route:{},start:{},session:1,remainingSec:7200,speed:90,progress:0,
        maneuvers:[{type:'turn',progressMeters:8000},{type:'off ramp',progressMeters:10000}]};
    const e=v.observe(s,0,true);
    assert.equal(e.trigger,'fork');e.checked();
    assert.equal(v.observe(s,1000,true).trigger,null);
    s.remainingSec+=200;assert.equal(v.observe(s,2000,true).trigger,null);
    assert.equal(v.observe(s,12000,true).trigger,'eta-shift');
    s.route={};s.speed=0;assert.equal(v.observe(s,13000,true).trigger,null);
});
test('Sunset triggers one new evaluation on a solar route',()=>{
    const v=L.reevaluation(),s={route:{},session:1,start:{lat:42,lng:-71}};
    const old=globalThis.SunCalc;
    try{
        globalThis.SunCalc={getPosition:date=>({altitude:Number(date)>0?-.1:.1})};
        assert.equal(v.observe(s,0,true).trigger,null);
        const e=v.observe(s,61000,true);assert.equal(e.trigger,'sunset');e.checked();
        assert.equal(v.observe(s,122000,true).trigger,null);
    }finally{globalThis.SunCalc=old;}
});

test('Proactive probes share the same hourly cap and record why no alternative survived',async()=>{
    const old=globalThis.FieldJournal,events=[];
    try{
        globalThis.FieldJournal={trace:(...args)=>events.push(args)};
        for(const reduced of [true,false]){
            let calls=0;
            const s={live:true,realtime:true,mode:'fastest',budget:2,route:{},session:1,start:{},end:{lat:1,lng:2},
                meters:32000,turn:1500,progress:100,accuracy:7,snapped:true,fixAt:0,speed:90,reduced};
            const ctrl=L.create({now:()=>s.fixAt,state:()=>s,remaining:()=>({duration:5400}),
                search:async base=>{calls++;base.noAlternative='same-corridor';return null;}});
            for(let t=0;t<3600;t+=60){
                s.fixAt=t*1000;s.progress=t*25;s.maneuvers=[{type:'fork',progressMeters:s.progress+6000}];
                s.meters=125000-s.progress;
                await ctrl.tick();
            }
            assert.equal(calls,reduced?5:12);
        }
        assert.equal(events.filter(x=>x[1]==='offer-search'&&x[2].trigger==='fork').length,17);
        assert.equal(events.filter(x=>x[1]==='offer-skipped'&&x[2].reason==='same-corridor').length,17);
    }finally{globalThis.FieldJournal=old;}
});
