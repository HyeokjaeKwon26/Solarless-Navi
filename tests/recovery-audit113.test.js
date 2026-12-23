'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {recovery,route,line}=require('../tools/recovery-audit113.cjs');
const Policy=require('../js/recovery-policy');
const ETA=require('../js/eta-progress');
const Timing=require('../js/road-timing')({});
const P=require('../js/route-presentation');

test('device guidance completes before a stalled feed and a cancelled job cannot update the next route',async()=>{
    for(const abort of [false,true]){
        const controller=new AbortController();
        let release;
        const stall=new Promise(resolve=>{release=resolve;});
        const task=recovery(false,stall,(_,opt)=>{opt.signal=controller.signal;});
        const timer=setTimeout(release,2000);
        const result=await task;
        clearTimeout(timer);
        assert(result.verified);
        assert.equal(result.received,false);
        assert.equal(result.feeds,1);
        if(abort)controller.abort();
        release();await new Promise(r=>setImmediate(r));
        assert.equal(result.callbacks(),abort?0:1);
    }
});
test('a known full closure blocks a local route even without connectivity',async()=>{
    for(const online of [false,true]){
        let crossed=false,blocked=false;
        const now=Date.now();
        const outcome=await recovery(false,0,(c,opt)=>{
            c.navigator.onLine=online;
            const feed=c.PublicTraffic.parseMA({feed_info:{update_date:new Date(now).toISOString()},
                features:[{id:'road',geometry:route.geometry,properties:{start_date:new Date(now-50000).toISOString(),
                    end_date:new Date(now+50000).toISOString(),vehicle_impact:'all-lanes-closed',
                    core_details:{road_names:['Test Road'],direction:'eastbound'},is_start_date_verified:true,
                    is_end_date_verified:true,is_start_position_verified:true,is_end_position_verified:true}}]});
            c.PublicTraffic.snapshot=()=>({feeds:[feed],refresh:false});
            c.PublicTraffic.load=async()=>[feed];
            const evaluate=c.PublicTraffic.evaluate;
            c.PublicTraffic.evaluate=(r,f)=>{const checks=evaluate(r,f);blocked ||= checks.blocked;return checks;};
            opt.onProgress=()=>{crossed=true;};
            opt.onRoadPreview=()=>{crossed=true;};
        }).catch(()=>null);
        assert(blocked);assert.equal(crossed,false);assert.equal(outcome,null);
    }
});
test('only mild incremental exposure can avoid an early U-turn',()=>{
    const candidate=(uturn,burden,strongSeconds=1,longestSeconds=1)=>({
        analysisMode:'scene',weatherMode:'forecast',durationSec:uturn?600:636,
        analyzed:{coordinates:line,segments:[{}],avgGlareRisk:uturn ? .2 : .208,burden,strongSeconds,longestSeconds},
        routeSteps:[{distance:300,maneuver:{type:'turn',modifier:uturn?'uturn':'right'}}]});
    const original=candidate(true,15);
    const choose=(other,minutes=2)=>Policy.choose({routes:{glareFree:original,fastest:original,all:[original,other]}},
        'glareFree',minutes,x=>x).route;
    const forward=candidate(false,19);
    assert.equal(choose(forward),forward);
    for(const alt of [candidate(false,16,2),candidate(false,16,1,3),candidate(false,21),
        {...forward,weatherMode:'unknown'},{...forward,traffic:{blocked:true}}])assert.equal(choose(alt),original);
    assert.equal(choose(forward,0),original);
});
test('five percent observed leaves the other signals, never double prices the observed ones',()=>{
    const controls=Array.from({length:10},(_,i)=>({kind:'signal',at:150+i*500,seconds:25}));
    const steps=[{distance:500,duration:120},{distance:4800,duration:580}];
    const t={durationSec:700,distanceMeters:5300,controls,routeSteps:steps};
    const expected=ETA.departureReserve(t);
    assert(expected>40);
    const traffic={coverage:.05,observedRanges:[[0,180],[150,265]],steps};
    const mixed=Timing.overlay({controls,steps:[{...steps[0],roadDelta:20,waits:[{at:150,seconds:25}]},
        {...steps[1],waits:controls.slice(1).map(c=>({at:c.at-500,seconds:25}))}]},traffic);
    assert.equal(mixed.controls[0].seconds,0);
    assert.equal(mixed.controls[1].seconds,25);
    assert(Math.abs(mixed.extra-(225+20*.47))<.001);
    assert(Math.abs(mixed.steps.reduce((sum,s)=>sum+s.duration,0)-700-mixed.extra)<.001);
    assert(ETA.departureReserve({...t,controls:mixed.controls,traffic})>0);
    assert.equal(ETA.departureReserve({...t,traffic:{...traffic,coverage:1}}),0);
    assert.equal(ETA.departureReserve({...t,offline:true}),0);
    assert.equal(ETA.departureReserve({...t,offline:true,staticTiming:true}),expected);
});
test('strong glare requires current shade and a stable forecast',()=>{
    const s={glareRisk:.8,occlusionRatio:0,irradiance:{model:'OPEN_METEO_FORECAST'}};
    assert.equal(P.assessment(s).warningRisk,.8);
    for(const change of [{shadeFresh:false},{irradiance:null},{occlusionRatio:null},
        {irradiance:{...s.irradiance,weather:{volatile:true}}}]){
        const r=P.assessment({...s,...change});
        assert(r.uncertain);assert.equal(r.warningRisk,0);
    }
});

test('a late closure waits for the busy planner, then uses the remaining road only once',()=>{
    const src=require('node:fs').readFileSync('js/app.js','utf8');
    const body=src.slice(src.indexOf('function applyRecoveryTraffic()'),src.indexOf('async function refreshRemainingJourney('));
    let count=0;
    const c={recoveryTraffic:{feeds:['closed'],generation:3,committed:()=>true,signal:{aborted:false}},
        isLiveNavActive:true,isFreeDriveMode:false,isRealTimeMode:true,routeAnalysisGeneration:3,
        pendingRouteRequestKey:null,routeAbortController:{},journeyRefreshBusy:false,
        navigationTransitionPending:false,liveDestinationBackup:null,drivingFixRejected:false,
        lastProcessedNavigationAccuracy:5,navigationRouteProgress:{result:{isSnapped:true},snap:{progressMeters:320}},
        lastGpsTimestamp:Date.now(),selectedRouteObj:route,FieldJournal:{trace(){}},
        JourneyPolicy:{remaining:(r,s)=>({duration:100,coordinates:line.slice(4),steps:r.legs[0].steps})},
        PublicTraffic:{evaluate:(r,feeds)=>{
            assert.equal(r.geometry.coordinates.length,line.length-4);assert.equal(feeds[0],'closed');
            return {blocked:true,closures:[1]};
        }},journeyControls:{considerClosure(){count++;}}};
    require('node:vm').runInNewContext(body,c);
    c.applyRecoveryTraffic();
    c.routeAbortController=null;c.journeyRefreshBusy=true;c.applyRecoveryTraffic();
    c.journeyRefreshBusy=false;c.liveDestinationBackup={};c.applyRecoveryTraffic();assert.equal(count,0);
    c.liveDestinationBackup=null;c.applyRecoveryTraffic();c.applyRecoveryTraffic();assert.equal(count,1);
    c.recoveryTraffic={generation:2};c.applyRecoveryTraffic();assert.equal(count,1);assert.equal(c.recoveryTraffic,null);
});
