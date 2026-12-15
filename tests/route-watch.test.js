const test=require('node:test');
const assert=require('node:assert/strict');
const watch=require('../js/route-watch');
const live=require('../js/live-alternatives');
const {command}=require('../js/drive-assist');
const trace=require('../js/guidance-trace');
const origin=[-71,42],point=(x,y)=>[origin[0]+x/82636,origin[1]+y/111195];
const road=[origin,point(0,2600)],detour=[origin,point(0,480),point(220,700),point(220,920),point(0,1250),point(0,2600)];
test('only diverging portions are drawn, even on a sparse road, and moving too near the split invalidates them',()=>{
    assert.equal(watch.separate(road,[origin,point(6,1200),road[1]]),null);
    const split=watch.separate(road,detour);
    assert.ok(split.at>460&&split.at<530);
    assert.equal(split.lines.length,1);
    assert.ok(split.anchors.length>2);
    assert.ok(split.lines[0].every(p=>p[1]>point(0,440)[1]&&p[1]<point(0,1300)[1]));
    const current={progress:100,speed:40,accuracy:8};
    assert.ok(watch.safe(split,current,current));
    assert.ok(!watch.safe(split,current,{...current,progress:435}));
    assert.ok(!watch.safe(split,current,{...current,speed:115}));
    assert.equal(watch.separate(road,detour).key,split.key);
});
test('slow progress requires two windows of movement, invalid fixes reset the clock',()=>{
    const m=watch.monitor(),route={};
    const sample=(i,patch)=>m.observe({route,progress:3*i,fixAt:i*1000,snapped:true,accuracy:6,remainingSec:900-i*.3,...patch},i*1000);
    for(let i=0;i<42;i++)assert.equal(sample(i).creeping,false);
    assert.equal(sample(42).creeping,true);
    assert.ok(!sample(43,{accuracy:55}).creeping);
    for(let i=44;i<144;i++)assert.ok(!sample(i,{progress:132}).creeping);
    assert.ok(!sample(144,{sky:'bright'}).skyChanged);
    assert.ok(sample(145,{sky:'dim'}).skyChanged);
    assert.ok(!sample(146,{route:{},sky:'bright'}).skyChanged);
    assert.equal(watch.weather({segments:[{weather:{},irradiance:{dni:25}}]}),'dim');
    assert.equal(watch.weather({segments:[{irradiance:{dni:750}}]}),null);
});
test('battery and thermal states bound background work independently of charging',()=>{
    for(const [state,expected] of [[{batteryPercent:10},2],[{batteryPercent:23},1],[{batteryPercent:10,charging:true},0],
        [{batteryTemperatureC:45,charging:true},2],[{thermalStatus:2},1],[{thermalStatus:3},2],[{},0]])assert.equal(watch.constrained(state),expected);
});
function fixture(){
    const state={live:true,realtime:true,mode:'fastest',budget:2,route:{},session:1,start:{},end:{lat:1,lng:2},
        meters:4000,turn:800,speed:40,progress:100,accuracy:7,snapped:true,fixAt:0};
    const candidate={durationSec:600,analyzed:{coordinates:detour}},baseline={durationSec:900,analyzed:{coordinates:road}};
    const seen=[],commits=[],shown=[];
    const ctrl=live.create({now:()=>state.fixAt,state:()=>state,remaining:()=>({duration:900,coordinates:road}),metrics:()=>({}),
        aligned:()=>true,key:()=>seen.length,search:async base=>{seen.push(base);return {baseline,data:{routes:{fastest:candidate,all:[candidate]}}};},
        display:x=>shown.push(x),commit:(d,r)=>commits.push(r)});
    async function tick(i){state.fixAt=i*1000;await ctrl.tick();}
    return {ctrl,state,tick,seen,commits,shown};
}
test('only exact bilingual commands can accept the still-visible offer, and only once',async()=>{
    for(const text of ['변경해 줘','경로 변경','switch route','Switch to the new route.'])assert.equal(command(text)?.action,'switch');
    for(const text of ['그대로 가','유지','Stay on this route'])assert.equal(command(text)?.action,'keep');
    for(const text of ['바꾸지 마','do not switch','switch route later','keep driving to the stop'])assert.notEqual(command(text)?.action,'switch');
    for(const choice of ['switch','keep','timeout','new-trip','bad-gps','late','turn']){
        const {ctrl,state,tick,commits}=fixture();
        assert.equal(ctrl.listen(),null);
        await tick(0);await tick(300);
        const token=ctrl.listen();assert.ok(token);
        if(choice==='timeout')await tick(314);
        if(choice==='new-trip')state.session++;
        if(choice==='bad-gps')state.snapped=false;
        if(choice==='late')state.progress+=315;
        if(choice==='turn')state.turn=120;
        ctrl.respond(token,choice==='keep'?'keep':'switch');
        assert.equal(ctrl.respond(token,'switch'),false);
        assert.equal(commits.length,Number(choice==='switch'));
    }
});
test('one moving hour respects rolling caps, suppresses repeat branches and never auto-switches',async()=>{
    for(const [patch,count] of [[{delay:65},12],[{reduced:true},5],[{constrained:true},0],[{meters:50000},7]]){
        const {state,tick,commits,seen,shown}=fixture();
        Object.assign(state,patch);
        for(let i=0;i<3600;i++){state.progress=i*8;await tick(i);}
        assert.equal(seen.length,count);
        assert.equal(commits.length,0);
        assert.equal(shown.filter(Boolean).length,Math.min(1,count));
        if(count)assert.ok(seen.at(-1).fixAt>=3000000);
        await tick(3999);
        if(count)assert.equal(seen.length,count+1);
    }
});
test('arrival compares only the followed choice with elapsed time, never the unobserved route',()=>{
    const base={durationSec:900,analyzed:{coordinates:road}},alt={durationSec:600,analyzed:{coordinates:detour}};
    for(const result of ['accepted','kept','rerouted','stopped']){
        const t=trace.create(),now=Date.now();
        t.select(base,'fastest',0);
        t.offer({routes:{all:[alt]}},base,{route:alt,saved:300,reason:'time'},{trigger:'queue'},now,r=>({seconds:r.durationSec}),new Map());
        t.resolveOffer('offer-'+now,result==='kept'?'kept':'accepted');
        if(result!=='kept')t.select(alt,'fastest',1);
        if(result==='rerouted')t.select(base,'fastest',2);
        t.finishOffers(result==='stopped'?'stopped':'arrived',now+650000);
        const row=t.flush().find(e=>e.kind==='offer-outcome');
        assert.equal(row.errorSec,result==='accepted'?50:result==='kept'?-250:null);
    }
});
