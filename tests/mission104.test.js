'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const G=require('../js/guidance-trace'),R=require('../js/route-state'),W=require('../js/route-watch');
const E=require('../js/field-evidence'),Review=require('../js/field-review');

test('a device decision stays associated with the displayed path, speech and passage clocks',()=>{
    const log=G.create(),r={raw:{device:true},durationSec:77,passage:{durationSec:92,spreadSec:12,lateSec:16},
        analyzed:{segments:[{}],coordinates:[[0,0],[0,1]]}};
    const data={analysisPhase:'precision-final',routes:{fastest:r,all:[r]},search:{source:'device',network:0,generated:1}};
    log.select(r,'fastest',0,{request:'departure',stage:'precision-final'});log.candidates(data,'fastest',5,r,'departure',()=>({seconds:92}));
    log.render('2d',r.analyzed.segments,0,16,0,false);
    log.voice({status:'start',text:'test'});
    const events=log.flush(),c=events.find(x=>x.kind==='candidates');
    assert.equal(c.search.network,0);assert.equal(c.rows[0].passageSec,92);
    assert.equal(c.rows[0].etaSec,77);assert.equal(c.rows[0].device,true);
    for(const k of ['selected','map','voice']){
        const e=events.find(x=>x.kind===k);
        assert.equal(e.decision,'departure');assert.equal(e.path,c.baseline);
    }
    log.applied('req-2','complete',r,r);
    log.voice({status:'start',text:'test2'});
    assert.equal(log.flush().at(-1).decision,'req-2');
    const b={durationSec:80,passage:{durationSec:158},analyzed:{coordinates:[[0,0],[1,1]]}};
    log.candidates({...data,routes:{fastest:r,all:[r,b]},solarAlternatives:{glareFree:[b]}},'glareFree',1,r,'req-3');
    log.applied('req-3','preview',r,b,'origin-moved');
    log.voice({status:'start',text:'test3'});
    const next=log.flush(), summary=next.find(x=>x.kind==='candidates');
    assert.equal(summary.eligible,0);
    assert.equal(summary.rows[1].reason,'over-time-budget');
    assert.equal(next.at(-1).decision,'req-2');
    log.select(b,'fastest',1,{request:'req-4',stage:'complete'});
    assert.equal(log.flush().find(e=>e.kind==='selected').decision,'req-4');
});
test('uncertainty can disqualify a solar detour independently of the nominal score',()=>{
    const route={},fastest={};
    const reason=t=>G.decision(route,fastest,fastest,null,'glareFree',3,{timingGlare:t},true);
    assert.equal(reason({stable:false,reversed:false,worstDelta:-15}),'solar-timing');
    assert.equal(reason({overcast:true}),'weak-direct-sun');
});
test('a second confirmed moving fork can recover sooner, but drift and repeats cannot bypass cooldown',()=>{
    const state={lastAttempt:10000,attemptLat:40,attemptLng:-71};
    const sample={forkConfirmed:true,timestamp:14000,distanceMeters:22,lat:40.0008,lng:-71,speedKmh:64,accuracy:6};
    const check=extra=>R.evaluateOffRoute(state,{...sample,...extra}).shouldReroute;
    assert.ok(check({}));
    for(const s of [{accuracy:28},{lat:40.0001},{timestamp:13999},{speedKmh:0},{oppositeDirection:true},
        {pending:true},{uncertain:true},{forkConfirmed:false},{online:false}]){
        assert.equal(check(s),false);
    }
});
test('no offer as the fork approaches on a late fix or sudden speed change',()=>{
    const base={progress:0,speed:90,accuracy:5};
    const state={...base,speed:15,observedAt:12000,fixAt:10000};
    assert.ok(W.safe({at:520},base,state));
    assert.equal(W.safe({at:480},base,state),false);
    assert.equal(W.safe({at:320},base,{...state,fixAt:12000}),false);
    assert.equal(W.safe({at:1220},base,{...state,fixAt:6000}),false);
});
test('blind interval ratings, reported glare and shade-edge diagnostics retain independent denominators',()=>{
    const live={risk:.8,evidence:true,sunAltitude:20,weather:'OPEN_METEO_FORECAST',dni:440,
        obstacle:{known:true,estimate:.95,edge:false}};
    const row={valid:true,live,glareSample:'interval',sunSample:'interval',glare:false,sunLabel:'shadow'};
    const v=E.calibration([row,{...row,glare:true,reviewMethod:'live',sunLabel:null},
        {...row,glare:null,sunLabel:'unknown'},{...row,glare:true,glareSample:'alert',sunSample:'shade-edge',
            live:{...live,obstacle:{...live.obstacle,edge:true}}},{valid:true,live}]);
    assert.equal(v.interval.falseAlarm,1);assert.equal(v.interval.rated,1);assert.equal(v.interval.unknown,1);
    assert.equal(v.interval.matched,1);assert.equal(v.interval.seatUnknown,1);
    assert.equal(v.targeted.hit,1);assert.equal(v.targeted.unresolved,1);assert.equal(v.driver.rated,1);
    const rows=Array.from({length:1800},(_,i)=>({valid:true,at:i*1000,accuracy:5,
        live:{...live,obstacle:{...live.obstacle,edge:i%3===0}}}));
    const balanced=Review.balanced(rows),tags=[...balanced.tags.values()];
    assert.ok(tags.includes('shade-interior')&&tags.includes('shade-edge'));
    for(const i of Review.prompts(rows))assert.equal(balanced.tags.get(i),'interval');
    const reread=Review.balanced(rows.map(r=>({...r,glare:false,sunLabel:'shadow'})));
    assert.deepEqual(reread,balanced);
    const partial={...row,live:{...live,obstacle:{...live.obstacle,known:3}}};
    assert.equal(E.calibration([partial]).interval.unresolved,1);
});
test('explain a skipped forecast point only if the alternative really diverges',()=>{
    const compare=require('../js/route-comparison'),p=require('../js/route-presentation');
    const coords=[[-71,42],[-71,42.002]],s={p1:[42,-71],p2:[42.002,-71],segmentDurationSec:30,
        occlusionRatio:0,glareRisk:.8,irradiance:{model:'OPEN_METEO_FORECAST'}};
    const base={analyzed:{segments:[s],coordinates:coords},routeSteps:[{name:'First',geometry:{coordinates:coords}}]};
    const alt={analyzed:{coordinates:[coords[0],[-71.002,42.001],coords[1]]}};
    assert.deepEqual(compare.avoidedPoint(base,alt,p),{seconds:15,name:'First'});
    assert.equal(compare.avoidedPoint(base,base,p),null);
    s.shadeBoundary=true;
    assert.equal(compare.avoidedPoint(base,alt,p),null);
});
