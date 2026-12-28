'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const G=require('../js/road-network'),D=require('../js/device-routing');
const ctx={};
vm.runInNewContext(fs.readFileSync('js/nrel-spa.js','utf8'),ctx);
globalThis.NrelSpaCore=ctx.NrelSpaCore;
const point=(x,y=0)=>[x/111195,y/111195];
function roads(tags={},ban=false,height=120,run=100){
    const elements=[[0,0],[100,0],[1100,0],[1200,0],[100+run,height],[1100-run,height],[100+run,-height],[1100-run,-height]]
        .map(([x,y],i)=>({type:'node',id:i+1,lon:point(x)[0],lat:point(y)[0]}));
    for(const [id,nodes] of [[10,[1,2]],[20,[2,3]],[30,[3,4]],[40,[2,5,6,3]],[50,[2,7,8,3]]]){
        elements.push({type:'way',id,nodes,tags:{name:'R'+id,oneway:'yes',maxspeed:'35',
            highway:'secondary',...(id===40?{highway:'residential',...tags}:{})}});
    }
    if(ban)elements.push({type:'relation',id:88,tags:{type:'restriction',restriction:'no_left_turn'},
        members:[{type:'way',role:'from',ref:10},{type:'node',role:'via',ref:2},{type:'way',role:'to',ref:40}]});
    return G.build({version:1,savedAt:Date.now(),bounds:[-.01,-.01,.02,.02],elements},Date.now(),{device:true});
}
const plan=(g,opt={})=>D.plan(g,point(30),point(1170),{mode:'glareFree',dateMs:Date.UTC(2026,2,21,12),
    streetSearch:true,solarDeadline:Date.now()+585,...opt});
const local=r=>r.legs[0].steps.some(s=>s.name==='R40');
test('equal-time alternatives on opposite sides of a street survive daylight exploration',t=>{
    const now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const g=roads();
    for(const mode of ['glareFree','shade','fastest']){
        const original=plan(g,{mode,streetSearch:false}),result=plan(g,{mode});
        assert.deepEqual(result.routes.slice(0,original.routes.length),original.routes);
        assert.equal(result.routes.length,3);
        assert.equal(result.search.streetAdded,1);
        assert(result.routes.some(local));
        const [base,a,b]=result.routes;
        assert.equal(a.duration,b.duration);
        assert(a.duration>base.duration&&a.duration<=base.duration*1.35);
        assert.equal(a.geometry.coordinates[2][1],-b.geometry.coordinates[2][1]);
        for(const r of result.routes)assert.deepEqual(r.legs[0].steps.flatMap(s=>s.geometry.coordinates.slice(0,-1)),
            r.geometry.coordinates);
    }
});
test('different way IDs on a nearby alignment do not count as a new corridor',()=>{
    const g=roads({},false,23,25);
    const before=plan(g,{streetExpansion:false}),after=plan(g);
    assert.equal(after.search.streetAdded,0);
    assert.deepEqual(after.routes,before.routes);
});
test('private, restricted, reverse, toll, service and turn-prohibited streets cannot supplement the route',()=>{
    for(const tags of [{access:'private'},{'motor_vehicle:forward':'no'},{oneway:'-1'},
        {toll:'yes'},{highway:'service',service:'alley'},{maxwidth:'2.0'}]){
        assert(!plan(roads(tags),{tollFree:true}).routes.some(local));
    }
    assert(!plan(roads({},true)).routes.some(local));
});
test('additional search respects the detour ledger, recovery, speculative calls and near deadlines',()=>{
    const g=roads();
    assert.equal(plan(g,{maxExtraSec:23}).routes.length,1);
    assert.equal(plan(g,{detour:'pct10'}).routes.length,1);
    for(const opts of [{recovery:true},{observation:true},{retainEdges:true},{searchDeadline:Date.now()+800},
        {streetSearch:false},{streetExpansion:false},{solarDeadline:Date.now()+50},{solarDeadline:undefined}]){
        const result=plan(g,opts);
        assert.equal(result.search.streetAdded,undefined);
        assert(result.routes.length<3);
    }
});
test('a live comparison without a moving-fix object still disables extra street exploration',async()=>{
    for(const [opts,expected] of [[{},true],[{comparisonRoute:{}},false],[{moving:{}},false],[{recovery:true},false]]){
        const controller=new AbortController(),requests=[];
        let network=0;
        const app={AbortController,DOMException,URLSearchParams,fetch(){network++;throw Error('unexpected request');},
            RoadPack:{devicePlan:async(a,b,options)=>{requests.push(options.streetExpansion);controller.abort();}}};
        app.window=app;
        vm.runInNewContext(fs.readFileSync('js/shadow-router.js','utf8'),app);
        await assert.rejects(app.ShadowRouter.fetchAndAnalyzeRoutes({lat:0,lng:0},{lat:0,lng:.01},new Date(),false,
            {...opts,signal:controller.signal}),{name:'AbortError'});
        assert.deepEqual(requests,[expected]);
        assert.equal(network,0);
    }
});
