const test=require('node:test');
const assert=require('node:assert/strict');
const {create,rank,eligible}=require('../js/live-alternatives');
const {road}=require('../js/junction-presentation');
const route=(durationSec,strongSeconds=0,sunlitTimeSeconds=0)=>({
    durationSec,analyzed:{strongSeconds,sunlitTimeSeconds,directSolarEnergyWhM2:sunlitTimeSeconds/5,
        longestSeconds:strongSeconds/2,burden:strongSeconds*2}
});
const metrics=a=>a;
test('visible sign omits its own number and keeps independent names in both languages',()=>{
    for(const ko of [false,true]){
        for(const name of ['MA-9','ma 9','MA9',''])assert.equal(road({ref:'MA 9',name},true,ko),'');
        assert.equal(road({ref:'MA 9',name:'Boylston Street'},true,ko),'Boylston Street');
        assert.equal(road({ref:'MA 9',name:'MA 9A'},true,ko),'MA 9A');
        assert.equal(road({ref:'MA 9'},false,ko),'MA 9');
    }
});
test('preference and budget protect against marginal or mismatched comparisons',()=>{
    const base=route(900,180,600),candidate=route(960,90,420);
    const check=(r,mode,budget=2)=>rank(base,r,base,{mode,budget},metrics)?.reason;
    assert.equal(check(candidate,'glareFree'),'glare');
    assert.equal(check(candidate,'shade'),'sun');
    assert.equal(check(candidate,'fastest'),undefined);
    assert.equal(check(candidate,'shade',0),undefined);
    assert.equal(check(route(780,180,600),'fastest'),'time');
    assert.equal(check(route(825),'fastest'),'time');
    assert.equal(check(route(826),'fastest'),undefined);
    assert.equal(check(route(720,240),'glareFree'),undefined);
    assert.equal(check({...candidate,weatherMode:'forecast'},'glareFree'),undefined);
    assert.equal(check({...candidate,traffic:{blocked:true}},'shade'),undefined);
});
function fixture(){
    let now=0;
    const state={live:true,free:false,realtime:true,mode:'fastest',budget:2,route:{},session:1,start:{},end:{lat:1,lng:2},
        meters:4000,turn:800,progress:100,accuracy:7,snapped:true,fixAt:0};
    const candidate=route(600),result={baseline:route(900),data:{routes:{fastest:candidate,all:[candidate]}}};
    const stats={calls:0,offers:0,commits:0,visible:false};
    const api={now:()=>now,state:()=>state,remaining:()=>({duration:900}),metrics,aligned:()=>true,key:()=>1,
        search:async()=>{stats.calls++;return result;},display:value=>{stats.visible=!!value;if(value)stats.offers++;},
        commit:(data,r)=>{assert.equal(r,candidate);stats.commits++;}};
    const ctrl=create(api);
    async function tick(ms){now=ms;state.fixAt=now;await ctrl.tick();}
    return {api,ctrl,tick,state,stats,result};
}
test('no background probes on stale, constrained, free-drive, low accuracy, off-route or near-turn fixes',()=>{
    const {state}=fixture();
    assert.ok(eligible(state,0));
    for(const patch of [{fixAt:-10001},{constrained:true},{free:true},{accuracy:36},{snapped:false},{turn:500},
        {busy:true},{meters:900},{realtime:false},{live:false}])assert.ok(!eligible({...state,...patch},0));
});
test('one offer after a sustained slowdown, no response never commits, max three queries in 30 minutes',async()=>{
    const {ctrl,state,stats,tick}=fixture();
    state.delay=45;await tick(0);await tick(89000);assert.equal(stats.calls,0);
    await tick(90000);assert.equal(stats.visible,true);
    await tick(115000);ctrl.accept();assert.equal(stats.visible,false);
    for(let i=116000;i<=1800000;i+=1000)await tick(i);
    assert.deepEqual(stats,{calls:3,offers:1,commits:0,visible:false});
});
test('keep cancels a repeat and only a fresh deliberate choice commits once',async()=>{
    for(const action of ['keep','accept','off-corridor','new-route','new-goal','near-turn','busy']){
        const {ctrl,api,state,stats,tick}=fixture();
        await tick(0);await tick(299999);assert.equal(stats.calls,0);await tick(300000);
        if(action==='keep')ctrl.clear();
        if(action==='new-route')state.route={};
        if(action==='new-goal')state.end.lat=3;
        if(action==='near-turn')state.turn=100;
        if(action==='busy')state.busy=true;
        if(action==='off-corridor')api.aligned=()=>false;
        ctrl.accept();ctrl.accept();await tick(600000);
        assert.equal(stats.commits,action==='accept'?1:0);assert.equal(stats.offers,1);
    }
});
test('an obsolete response cannot revive a dismissed or replaced trip',async()=>{
    const {ctrl,api,state,stats,tick,result}=fixture();
    let release,signal;
    api.search=(s,r,sig)=>{signal=sig;return new Promise(done=>{release=done;});};
    await tick(0);const pending=tick(300000);
    state.session++;await tick(301000);assert.ok(signal.aborted);release(result);await pending;ctrl.accept();
    assert.equal(stats.offers+stats.commits,0);
});
test('backlog allows an earlier comparison, never auto-commits and expires on recovery',async()=>{
    const {state,tick,stats}=fixture();
    Object.assign(state,{delay:60,congested:true,speed:20,turn:330,accuracy:4});
    await tick(0);await tick(59000);
    assert.equal(stats.calls,0);
    await tick(60000);
    assert.equal(stats.calls,1);
    assert.equal(stats.offers,1);
    assert.equal(stats.commits,0);
    state.congested=false;
    await tick(61000);
    assert.equal(stats.visible,false);
    assert.equal(stats.commits,0);
    state.congested=true;
    await tick(180000);
    assert.equal(stats.calls,1);
    assert.equal(eligible({...state,turn:260},180000),false);
    assert.equal(eligible({...state,speed:70},180000),false);
    assert.equal(eligible({...state,accuracy:28},180000),false);
});
test('queue savings require an independent margin and conservative ranges',()=>{
    const base=route(600),r=route(510),s={mode:'fastest',congested:true,delay:30,budget:0};
    assert.equal(rank(base,r,r,s,metrics)?.reason,'time');
    assert.equal(rank(base,r,r,{...s,congested:false},metrics)?.minimum,60);
    assert.equal(rank(base,r,r,s,metrics,{lowCurrent:569,highAlternative:510}),null);
    assert.equal(rank(base,route(511),r,s,metrics),null);
});
