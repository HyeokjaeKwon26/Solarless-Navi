// Compare the same trips and GPS events with the prior APK's JavaScript.
const fs=require('node:fs'), vm=require('node:vm'), cp=require('node:child_process');
const assert=require('node:assert/strict');
const geometry=require('../docs/data/us-route-candidates.json').routes;
const oldTag='app-v1.3.55';
process.env.TZ='America/New_York';
function engine(tag) {
    const x=vm.createContext({Date,AbortController,setTimeout,clearTimeout});
    x.self=x.window=x;
    for(const name of ['navigation-guidance','segment-eta','eta-learning','live-alternatives']) {
        const file='www/js/'+name+'.js';
        const source=tag?cp.execFileSync('git',['show',tag+':'+file],{encoding:'utf8'}):fs.readFileSync(file,'utf8');
        vm.runInContext(source,x,{filename:file});
    }
    return x;
}
const days=[];
for(let day=1;days.length<18;day++) {
    const d=new Date(2026,5,day,8);
    if(d.getDay()>0&&d.getDay()<6)days.push(+d);
}
const cases=[['Boston to Brookline','NE-S',1.2],['Chicago to Hyde Park','MW-S',.88],['Atlanta to Decatur','SO-S',1]];
function replayEta(x, shift=false) {
    const results=[];
    for(const [name,id,factor] of (shift?[cases[0]]:cases)){
        const raw=geometry[id][0],route={durationSec:Math.round(raw.duration),analyzed:{coordinates:raw.geometry.coordinates},raw};
        const base=route.durationSec,key=x.EtaLearning.routeKey(route),records=[],predictions=[];
        for(const [i,at] of days.entries()){
            const jitter=[-.02,.01,0,.02,-.01,.015,-.015][i%7];
            const actual=Math.round(base*((shift && i>=8?1:factor)+jitter));
            // Predict before observing this trip; seed only the first eight days.
            const estimate=x.EtaLearning.estimate(records,key,at,base);
            if(i>=8)predictions.push({at,actual,seconds:Math.round(base*estimate.factor),applied:estimate.applied});
            records.push({key,slot:x.EtaLearning.slot(at),at,base,actual});
        }
        results.push({name,base,predictions});
    }
    return results;
}
const mae=rows=>Math.round(10*rows.reduce((n,v)=>n+Math.abs(v.actual-v.seconds),0)/rows.length)/10;
async function replayOffer(x,kind){
    const at=days[0],segments=[
        {p1:[42,-71],p2:[42.01,-71],segmentDurationSec:120,glareRisk:.1},
        {p1:[42.01,-71],p2:[42.014,-71],segmentDurationSec:58,glareRisk:.8}];
    const model=(seconds,strong,longest,burden)=>({durationSec:seconds,analysisMode:'scene',weatherMode:'forecast',
        analyzed:{analysisMode:'scene',segments,startTimestamp:at,strongSeconds:strong,longestSeconds:longest,burden,sunlitTimeSeconds:300}});
    const baseline=model(900,220,180,650),road=kind==='continuous'?model(930,225,100,540):
        kind==='history'||kind==='uncertain'?model(850,220,180,650):model(910,100,80,410);
    const s={live:true,free:false,realtime:true,mode:['history','uncertain'].includes(kind)?'fastest':'glareFree',
        budget:2,route:baseline,session:1,start:{},end:{lat:42,lng:-71},meters:5000,turn:900,accuracy:6,snapped:true};
    let now=at,shown=null,committed=0;const requests=[];
    const ctrl=x.LiveAlternatives.create({now:()=>now,state:()=>s,remaining:()=>({duration:900}),key:()=>1,aligned:()=>true,
        metrics:a=>a,simple:()=>true,commit:()=>{committed++;},
        quote:r=>['history','uncertain'].includes(kind)&&r===baseline?{seconds:1080,low:kind==='uncertain'?890:1040,personal:true}:{seconds:r.durationSec,high:r.durationSec},
        search:async()=>{requests.push((now-at)/1000);return {baseline,data:{routes:{fastest:road,all:[road]}}};},
        display:v=>{if(v && !shown)shown={at:(now-at)/1000,reason:v.reason};}});
    for(let sec=0;sec<=600;sec+=5){
        now=at+sec*1000;Object.assign(s,{progress:sec*6,fixAt:now,glare:sec>=120&&sec<180?.8:0});
        if(kind==='near-turn')s.turn=200;
        if(kind==='eco')s.constrained=true;
        await ctrl.tick();
    }
    assert.equal(committed,0);
    return {requests,firstOffer:shown,automaticChanges:committed};
}
(async()=>{
    const result={older:oldTag,current:JSON.parse(fs.readFileSync('app-release.json')).versionName,eta:{},offers:{}};
    for(const [name,tag] of [['before',oldTag],['after',null]]){
        const x=engine(tag),runs=replayEta(x);
        const shifted=replayEta(x,true)[0];
        result.eta[name]={abruptReturnToBase:{mae:mae(shifted.predictions),trips:shifted.predictions},cases:runs.map(r=>({name:r.name,mae:mae(r.predictions),predictions:r.predictions})),
            mae:mae(runs.flatMap(r=>r.predictions))};
        result.offers[name]={};
        for(const kind of ['upcoming','continuous','history','uncertain','near-turn','eco']){
            result.offers[name][kind]=await replayOffer(x,kind);
        }
    }
    assert.ok(result.eta.after.mae<result.eta.before.mae);
    const {before,after}=result.offers;
    assert.ok(after.upcoming.firstOffer.at<before.upcoming.firstOffer.at);
    assert.equal(after.continuous.firstOffer.reason,'continuous');assert.equal(before.continuous.firstOffer,null);
    assert.equal(after.history.firstOffer.reason,'time');assert.equal(before.history.firstOffer,null);
    for(const k of ['uncertain','near-turn','eco'])assert.equal(after[k].firstOffer,null);
    if(process.argv[3]) {
        const reference=require('../docs/data/route-detours-1.3.55.json').replay;
        const after=['NE','MW','SO','WE','KR'].flatMap(region=>JSON.parse(fs.readFileSync(
            require('node:path').join(process.argv[3],'detours-'+region+'.json'))));
        assert.equal(after.length,90);
        const seen=new Set();
        for(const r of after){
            const key=r.id+' '+r.when;
            assert.ok(!seen.has(key));seen.add(key);
            const prev=reference.find(p=>p.id===r.id && p.when===r.when);
            assert.deepEqual(r.all,prev.candidates,key+' geometry, drive time and glare');
            assert.equal(r.after.id,prev.newChoice,key+' automatic recommendation');
            assert.ok(r.fast && prev.fastUnchanged,key+' fastest route');
        }
        result.routing={cases:after.length,candidates:after.reduce((n,r)=>n+r.all.length,0),
            changedDefault:0,changedCandidatesOrGlare:0};
    }
    if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify({mae:[result.eta.before.mae,result.eta.after.mae],offers:result.offers},null,1));
})().catch(error=>{console.error(error);process.exitCode=1;});
