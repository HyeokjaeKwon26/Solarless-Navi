const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const {followFrame}=require('../js/driving-view');
function env(store=new Map()){
    const ctx={TextEncoder,console,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}};
    ctx.window=ctx;
    for(const f of ['geocoder','place-library'])vm.runInNewContext(fs.readFileSync('js/'+f+'.js','utf8'),ctx);
    return ctx;
}
test('bounded device search stores only result fields and supports reload, expiry, clearing and opt-out',()=>{
    const store=new Map();
    const {PlaceLibrary:lib}=env(store);
    for(let i=0;i<50;i++)lib.remember([{source:'photon',lat:42,lng:-71,shortTitle:'Cafe '+i,displayName:'Cafe '+i+', Salem',query:'private',distKm:12}],0);
    const raw=store.get('solarless_place_results_v1');
    assert.equal(JSON.parse(raw).length,40);
    assert.ok(Buffer.byteLength(raw)<49152);
    assert.doesNotMatch(raw,/private|distKm/);
    const reboot=env(store);
    assert.equal(reboot.Geocoder.instantPlaces('Cafe 49 Salem',null)[0].shortTitle,'Cafe 49');
    reboot.PlaceLibrary.setEnabled(false);
    reboot.PlaceLibrary.remember([{source:'photon',lat:42,lng:-71,displayName:'ignored'}],0);
    assert.equal(reboot.PlaceLibrary.stats().cached,0);
    assert.equal(store.has('solarless_place_results_v1'),false);
    reboot.PlaceLibrary.setEnabled(true);
    store.set('solarless_place_results_v1',JSON.stringify(JSON.parse(raw).map(p=>({...p,at:Date.now()-8*86400000}))));
    assert.equal(env(store).PlaceLibrary.stats().cached,0);
});
test('local search area keeps aliases, checks bounds, expires and never changes street numbers',()=>{
    const {Geocoder:g,PlaceLibrary:lib}=env();
    const elements=lib.compile([
        {id:1,type:'way',center:{lat:42.36,lon:-71.07},tags:{name:'Cafe Lumière','name:ko':'빛카페','addr:street':'Oak Street','addr:housenumber':'45'}},
        {id:2,type:'node',lat:43,lon:-71.07,tags:{name:'Outside'}}
    ],[42.35,-71.08,42.37,-71.06]);
    assert.equal(elements.length,1);
    lib.attach({elements,savedAt:Date.now()});
    assert.equal(g.instantPlaces('빛카페',null).length,1);
    assert.equal(g.instantPlaces('Cafe Lumire',null)[0]?.correction,'lumiere');
    assert.equal(g.instantPlaces('45 Oak st',null).length,1);
    assert.equal(g.instantPlaces('46 Oak st',null).length,0);
    lib.attach({elements,savedAt:Date.now()-8*86400000});
    assert.equal(g.instantPlaces('Cafe Lumiere',null).length,0);
});
test('dynamic camera uses the visible road, holds during pan and respects north-up, PiP and GPS loss',()=>{
    const s={live:true,reliable:true,headingUp:true,top:100,bottom:100,speed:40};
    const frame=followFrame(s,800,null,0);
    assert.equal(frame.y,610);
    assert.equal(followFrame({...s,speed:100},800,null,0).y,610);
    assert.equal(followFrame({...s,speed:100,maneuver:{distanceFromCar:85}},800,null,0).y,610);
    const turning={...s,maneuver:{distanceFromCar:80}};
    for(const [clearHeight,expectedAhead] of [[320,256],[360,288],[400,328],[480,408],[600,510]]){
        const y=followFrame(turning,clearHeight+200,null,0).y;
        assert.ok(Math.abs(y-100-expectedAhead)<.01);
        assert.ok(100+clearHeight-y>=36);
    }
    const transition=followFrame({...s,atStop:true},800,frame,80);
    assert.ok(transition.y>568&&transition.y<610);
    assert.equal(followFrame({...s,speed:100,reducedMotion:true},800,frame,80).y,610);
    assert.equal(followFrame({...s,atStop:true,speed:0},800,null,0).y,568);
    assert.ok(Math.abs(followFrame({...s,landscape:true},800,null,0).y-508)<.01);
    assert.ok(Math.abs(followFrame({...s,landscape:true,top:80,bottom:80},340,null,0).y-198.8)<.01);
    assert.equal(followFrame({...s,panning:true},800,frame,100),frame);
    for(const opts of [{headingUp:false},{pip:true},{reliable:false}])assert.equal(followFrame({...s,...opts},800,frame,80).y,400);
    assert.equal(followFrame({...s,live:false},800,frame,80),null);
});
