const test=require('node:test'),assert=require('node:assert/strict');
const H=require('../js/speed-humps'),C=require('../js/road-controls'),E=require('../js/field-evidence');
const timing=require('../js/road-timing')({RoadControls:C});
const point=(lat,type)=>[1000000,lat,H.types.indexOf(type),0];
const line=[[1,1],[1,1.004]];
const steps=[{name:'Oak St',distance:445,duration:44.5,highway:'residential'}];
const time=new Date(2026,4,14,12);
test('all five surfaces have distinct localized labels and raised crossing takes precedence',()=>{
    assert.equal(H.fromTags({traffic_calming:'choker; table',highway:'crossing'}),'crossing');
    assert.equal(H.fromTags({traffic_calming:'table'}),'table');
    assert.equal(H.fromTags({traffic_calming:'chicane'}),undefined);
    for(const ko of [true,false])assert.equal(new Set(H.types.map(k=>H.label(k,ko))).size,5);
    assert.match(H.speech([{type:'crossing'}],true),/횡단보도가/);
});
test('a late typed tile upgrades a legacy pin without charging twice or showing on the wrong road',()=>{
    C.register('2_2',[[1000000,1001000,5,0]]);
    const old=C.match(line);
    const route={analyzed:{coordinates:line},controls:old,routeSteps:steps};
    assert.equal(C.onRoute(route).length,1);
    H.register('0_0',[point(1001000,'crossing'),point(1001480,'table'),point(1001990,'hump'),
        [1000200,1002400,1,0],[1000000,1002600,3,180]]);
    const hits=C.onRoute(route);
    assert.deepEqual(hits.map(x=>x.type),['crossing','table','hump']);
    assert.equal(C.match([...line].reverse()).length,1);
    assert.equal(C.pins(hits,0,hits[0]).length,3);
    assert.equal(C.pins(hits,140,null).length,2);
    assert.equal(C.pins(hits,300,null).length,0);
    assert.equal(C.pins(hits,NaN,null).length,0);
    const m=new Map();
    C.sync(m,hits,x=>x.at<200,(x,icon)=>{assert.match(icon,/svg/);return {remove(){}};});
    assert.equal(m.size,2);
    C.sync(m,[],()=>true,()=>{});assert.equal(m.size,0);
});
test('speed lead, series cutoff, turn protection, clear bilingual speech and cooldown',()=>{
    const items=C.match(line),cue={...items[0],distance:42};
    const group=H.group(items,cue);
    assert.equal(group.length,3);
    assert.match(H.speech(group,true),/세 곳/);assert.match(H.speech(group,false),/^3 speed bumps/);
    assert.equal(H.group([items[0],{...items[1],kind:'stop'},items[2]],cue).length,1);
    assert.equal(H.group([items[0],{...items[1],bearing:90}],cue).length,1);
    assert.equal(H.group([items[0],{...items[1],at:300}],cue).length,1);
    assert.ok(H.lead(65)>H.lead(20));
    assert.ok(H.canSpeak(cue,36,250,10000,12000));
    for(const args of [[36,40,10000,12000],[36,250,2000,12000],[36,250,10000,4000],[5,300,9000,9000],[12,300,10000,12000]])
        assert.equal(H.canSpeak(cue,...args),false);
});
test('time residual is bounded, uses braking and recovery once and leaves live traffic untouched',()=>{
    const base=timing.plan(line,steps,44.5,time);
    assert.equal(base.breakdown.humps,3);
    assert.ok(base.breakdown.humpSec>0&&base.breakdown.humpSec<=base.extra);
    assert.ok(Math.abs(base.steps[0].duration-44.5-base.extra)<1e-6);
    assert.equal(timing.plan(line,steps,44.5,time,false).extra,0);
    assert.equal(H.delay({type:'bump'},2,100,false),0);
    assert.equal(H.delay({type:'hump'},30,100,false),0);
    assert.ok(H.delay({type:'hump'},12,100,false)>H.delay({type:'hump'},12,30,false));
    assert.ok(H.delay({type:'bump'},10,100,false)>H.delay({type:'table'},10,100,false));
    assert.equal(H.burden({controls:[]}),0);
    assert.equal(H.burden({timeBreakdown:{humps:20}}),8);
});
test('municipal import uses a fixed city query, respects street names, preserves old data on incomplete pages and removes pins',async t=>{
    const calls=[],saved=new Map();
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
    Object.defineProperty(globalThis,'localStorage',{value:{setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)},configurable:true});
    const prev=globalThis.fetch;
    t.after(()=>{globalThis.fetch=prev;if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage;});
    let missing=false;
    globalThis.fetch=async url=>{
        calls.push(url);
        return Response.json(url.includes('returnCountOnly')?{count:1}:{features:missing?[]:[{
            properties:{OBJECTID:1,Name:'14-16 Maple St'},geometry:{coordinates:[-71.08,42.32]}}]});
    };
    await H.importCity('Boston');assert.equal(H.count('Boston'),1);
    assert.ok(calls.every(url=>!url.includes('42.32')&&!url.includes('-71.08')));
    const route={analyzed:{coordinates:[[-71.08,42.318],[-71.08,42.322]]},routeSteps:[{...steps[0],name:'Maple Street'}]};
    assert.equal(C.match(route.analyzed.coordinates,steps).length,0);
    route.controls=C.match(route.analyzed.coordinates,route.routeSteps);
    assert.equal(route.controls[0].source,'Boston');
    assert.equal(C.onRoute(route).length,1);
    missing=true;await assert.rejects(H.importCity('Boston'));
    assert.equal(H.count('Boston'),1);
    H.removeCity('Boston');assert.equal(saved.size,0);
    assert.equal(C.onRoute(route).length,0);
});
test('impact candidates require movement, fresh sensor data and location quality, no coordinates in metadata',()=>{
    const row={valid:true,accuracy:5,at:15000,speed:35,progress:63};
    const reading={impulse:{at:14800,peak:3.15}};
    const found=E.impulseCandidate(row,reading,[{kind:'bump',at:65}]);
    assert.deepEqual(found,{at:14800,peakMS2:3.15,mappedWithin20m:true});
    for(const bad of [{speed:0},{accuracy:25},{valid:false},{resumed:true},{at:29000}])
        assert.equal(E.impulseCandidate({...row,...bad},reading,[]),undefined);
    assert.equal(E.impulseCandidate(row,{},[]),undefined);
    assert.equal(E.impulseCandidate({...row,progress:null},reading,[]).mappedWithin20m,null);
});

test('automatic city layer requests only relevant data, deduplicates, refreshes and backs off after failure',async()=>{
    const vm=require('node:vm'),fs=require('node:fs');
    const saved=new Map(),urls=[];
    let now=Date.now(),success=true;
    const ctx={navigator:{connection:{}},document:{},Date:{now:()=>now},URLSearchParams,AbortController,
        setTimeout,clearTimeout,Capacitor:{isNativePlatform:()=>true},
        localStorage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)},
        fetch:async url=>{
            urls.push(url);
            if(!success)throw Error('unreachable');
            const [x,y,props]=url.includes('Seattle')||url.includes('Cushions')?[-122.35,47.6,{UNITDESC:'Pine St'}]:
                url.includes('dcgis')?[-77,38.9,{VERT_DEF_TYPE:'Speed_Hump'}]:[-71.08,42.32,{Name:'Maple Street'}];
            return Response.json(url.includes('returnCountOnly')?{count:1}:
                {features:[{properties:{OBJECTID:1,...props},geometry:{coordinates:[x,y]}}]});
        }};
    vm.runInNewContext(fs.readFileSync(require.resolve('../js/speed-humps'),'utf8'),ctx);
    const api=ctx.SpeedHumps,lines=[[[-71.08,42.32]]];
    await api.ensureCities([[[127,37]]]);
    ctx.navigator.onLine=false;await api.ensureCities(lines);
    ctx.navigator.onLine=true;ctx.navigator.connection.saveData=true;await api.ensureCities(lines);
    ctx.navigator.connection.saveData=false;ctx.document.hidden=true;await api.ensureCities(lines);
    ctx.document.hidden=false;assert.equal(urls.length,0);
    await Promise.all([api.ensureCities(lines),api.ensureCities(lines)]);
    assert.equal(api.count('Boston'),1);assert.equal(api.cityCount,1);assert.equal(urls.length,2);
    await api.ensureCities([...lines,[[-77,38.9],[-122.35,47.6]]]);
    assert.equal(urls.length,6);assert.equal(api.cityCount,3);
    assert.ok(urls.every(u=>!u.includes('geometry=')&&!u.includes('-71.08')));
    now+=31*86400000;success=false;
    await api.ensureCities(lines);await api.ensureCities(lines);
    assert.equal(api.count('Boston'),1);assert.equal(urls.length,7);
    now+=16*60000;success=true;await api.ensureCities(lines);
    assert.equal(urls.length,9);assert.equal(saved.size,3);
});
