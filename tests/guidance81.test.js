const test=require('node:test');
const assert=require('node:assert/strict');
const Trace=require('../js/guidance-trace');
const Timing=require('../js/road-timing');
const controls=require('../js/road-controls');
const E=require('../js/field-evidence');
const {decode,analyze}=require('../tools/analyze-validation.cjs');

test('a reroute may select a new path before the map changes, including same-shape refinements',()=>{
    const t=Trace.create();
    const route=(n,sec)=>({id:'private'+n,durationSec:sec,analyzed:{coordinates:[[n,42],[n+.1,42]],segments:[{}]}});
    const a=route(-71,60),b=route(-72,80);
    t.select(a,'fastest',0);
    t.render('2d',a.analyzed.segments,2,16,0);
    t.select(b,'fastest',1);
    t.voice({utteranceId:'web-42',text:'Turn onto Test Street',status:'requested',timestamp:99});
    const voice=t.flush().at(-1);
    assert.equal(voice.display,1);assert.equal(voice.path,2);
    assert.equal(voice.detail.text,'Turn onto Test Street');
    t.render('3d',b.analyzed.segments,0,17,50);
    const refined=route(-72,90);
    t.select(refined,'fastest',2);
    assert.equal(t.paths,2);
    assert.equal(t.sample().path,2);
    assert.deepEqual(t.flush().map(e=>e.kind),['map','selected']);
    t.candidates({routes:{fastest:a,all:[a,b]},exclusions:[{raw:{duration:44},reason:'closure'}]},
        'fastest',5,a,'departure',r=>({seconds:r.durationSec+10}));
    const rows=t.flush()[0].rows;
    assert.deepEqual(rows.map(r=>r.reason),['fastest','slower','closure']);
    assert.equal(rows[1].personalizedSec,90);
    assert.doesNotMatch(JSON.stringify(rows),/private/);
});

test('ZIP keeps chronology and hides every sensitive trace field by default',()=>{
    const t=Trace.create();
    t.path([[-71,42],[-72,42]]);
    t.voice({utteranceId:'web-12',text:'Test Street',status:'requested',timestamp:12});
    t.add('banner',{visible:true},{road:'Test Street'});
    t.add('reroute-ready',{elapsedMs:235});
    const trip={started:10,ended:100,version:'1.3.81',routes:[],guidance:{...t.stats(),events:t.flush()}};
    for(const precise of [false,true]){
        const data=decode(E.archive(trip,[],precise));
        assert.equal(data.session.guidance.events.length,4);
        assert.equal(JSON.stringify(data).includes('Test Street'),precise);
        assert.equal(JSON.stringify(data).includes('coordinates'),precise);
        const summary=analyze(data).guidanceLog;
        assert.equal(summary.decisions[0].elapsedMs,235);
        assert.doesNotMatch(JSON.stringify(summary),/Test Street|coordinates/);
    }
});

const date=new Date(2026,10,2,10);
test('local street and arterial residuals respect traffic, speed and the total cap',()=>{
    const engine=Timing({RoadControls:controls});
    const plan=(highway,speed,allow=true)=>engine.plan([[0,0],[.01,0]],[{highway,distance:speed*100/3.6,duration:100}],100,date,allow);
    assert.equal(plan('motorway',80).extra,0);
    assert.equal(plan('residential',20).extra,0);
    assert.equal(plan('residential',50,false).extra,0);
    assert.equal(plan('residential',50).extra,16);
    assert.equal(plan('primary',50).extra,0);
    assert.equal(plan(undefined,50).extra,0);
    const busy=Timing({RoadControls:{plan:()=>({controls:Array.from({length:20},(_,i)=>({kind:'signal',at:10*i,major:true}))})}});
    const result=busy.plan([], [{duration:100,distance:1500}],100,date);
    assert.equal(result.extra,32);
    assert.equal(result.steps[0].duration,132);
    assert.ok(Math.abs(result.controls.reduce((s,h)=>s+h.seconds,0)+result.breakdown.roadSec-32)<1e-6);
});

test('directional dwell needs distinct days, includes green, excludes GPS gaps and obeys clear and opt out',()=>{
    const h={kind:'signal',at:80,lat:42,lon:-71,major:true,bearing:90};
    const route={controls:[h]},db=new Map();
    const store={getItem:k=>db.get(k),setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)};
    const engine=Timing({RoadControls:{plan:()=>({controls:[{...h}]})}});
    const plan=()=>engine.plan([], [{distance:1000,duration:90}],90,date);
    let at=+date;
    const run=(day,wait,skip=false)=>{
        at=+date+day*86400000;
        engine.start(at);
        const pass=(p,v)=>{at+=1000;engine.sample(route,{isSnapped:true,accuracy:5,progressMeters:p,timestamp:at,speedKmh:v});};
        pass(30,30);pass(60,wait?0:30);
        for(let i=0;i<wait;i++)pass(60,0);
        if(skip)at+=7000;
        pass(87,28);
    };
    engine.configure(store,false,()=>at);run(0,25);assert.equal(db.size,0);
    engine.configure(store,true,()=>at);run(0,25,true);assert.equal(engine.count,0);
    run(0,0);run(1,30);run(2,25);assert.equal(plan().breakdown.learnedStops,0);
    run(3,35);assert.equal(engine.count,4);assert.equal(plan().breakdown.learnedStops,1);
    assert.ok(plan().extra>8);
    h.bearing=270;assert.equal(plan().breakdown.learnedStops,0);h.bearing=90;
    assert.doesNotMatch([...db.values()][0],/lat|lon|bearing/);
    engine.clear();assert.equal(db.size,0);assert.equal(plan().breakdown.learnedStops,0);
});
