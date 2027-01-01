const test=require('node:test');
const assert=require('node:assert/strict');
const nav=require('../js/navigation-guidance');
const diagram=require('../js/junction-preview');
const trace=require('../js/guidance-trace');
function example(gap=14.6){
    const coordinates=[[0,-80],[0,0],[-gap,0],[-gap,-80]].map(c=>c.map(v=>v/111195));
    return {analyzed:{coordinates},maneuvers:['off ramp','turn'].map((type,i)=>({
        type,modifier:'left',name:i?'Oak Street':'Bridge Road',location:coordinates[i+1]
    }))};
}
function fix(x,y,t,heading,speedKmh=22,accuracy=4){
    return {lng:x/111195,lat:y/111195,timestamp:t,accuracy,speedKmh,heading};
}
test('14.6 m chain preserves the primary road and previews both directions',()=>{
    const route=example(), model=nav.model(route);
    const first=nav.next(route,{isSnapped:true,progressMeters:50,speedKmh:27});
    assert.equal(first.name,'Bridge Road');
    assert.equal(first.paired,true);
    assert.equal(diagram.layout(model,first)?.kind,'chain');
    assert.notEqual(diagram.layout(model,{...first,following:{...first.following,modifier:'right'}})?.kind,'chain');
    for(const gap of [6,40])assert.equal(nav.next(example(gap),{isSnapped:true,progressMeters:50,speedKmh:27}).paired,false);
    assert.equal(nav.next(route,{isSnapped:true,progressMeters:0,speedKmh:27}).paired,false);
    assert.equal(nav.next(route,{isSnapped:false,progressMeters:50}),null);
    const plan={prepare:'Take the left exit.',short:'Keep left'};
    const voice=gap=>nav.voiceMessage(plan,{short:'Turn left',distanceAfter:gap},1,100,27,false,()=> '100 meters');
    assert.match(voice(14.6),/Then immediately turn left/);
    assert.doesNotMatch(voice(40),/immediately/);
});
test('hand over after a measured heading change, hold on poor or stale evidence',()=>{
    const route=example(),before=nav.match(route,fix(0,-2,1000,0));
    const next=nav.match(route,fix(-5.5,0,2000,270),before);
    assert.equal(next.handover,true);
    assert.equal(nav.next(route,next).name,'Oak Street');
    for(const f of [fix(-5.5,0,2000,null),fix(-5.5,0,2000,270,0),
        fix(-5.5,0,2000,270,22,18),fix(-5.5,0,6000,270),fix(0,-1,2000,0)]){
        assert.ok(!nav.match(route,f,before).handover);
    }
});
test('turn frames deduplicate fixes, wait for the visible layer and cancel stale callbacks',async t=>{
    const log=trace.create(),route=example();
    log.select(route,'fastest',1);
    const frames=[],arrows=()=>log.flush().filter(x=>x.kind==='turn-frame');
    const original={requestAnimationFrame:global.requestAnimationFrame,Capacitor:global.Capacitor};
    t.after(()=>Object.assign(global,original));
    global.requestAnimationFrame=fn=>frames.push(fn);
    global.Capacitor={Plugins:{FieldValidation:{arrowFrame:()=>({readyAt:Date.now(),drawAt:Date.now()})}}};
    const snap={isSnapped:true,progressMeters:50,speedKmh:27,timestamp:Date.now()};
    const turn=nav.next(route,snap);
    for(let i=0;i<2;i++)log.turnFrame(turn,snap,'2d',()=>true);
    frames.shift()();
    await new Promise(resolve=>setImmediate(resolve));
    const a=arrows();
    assert.deepEqual(a.map(x=>x.stage),['submitted','renderer','webview-draw']);
    assert.equal(a[0].paired,true);
    assert.equal(a[2].id,a[0].id);
    log.turnFrame({...turn,paired:false},snap,'2d',()=>true);
    log.select(example(50),'fastest',2);
    frames.shift()();
    assert.deepEqual(arrows().map(x=>x.stage),['submitted']);
    log.turnFrame(turn,snap,'3d');
    const map={getLayer:()=>true,isSourceLoaded:()=>true,queryRenderedFeatures:()=>[]};
    log.arrowRender(map);
    assert.deepEqual(arrows().map(x=>x.stage),['submitted']);
    log.arrowRender({...map,queryRenderedFeatures:()=>[{}]});
    log.turnFrame(null,snap,'3d');
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(arrows().map(x=>x.stage),['renderer']);
});
