const test=require('node:test'),assert=require('node:assert/strict');
const S=global.ShadeExposure=require('../js/shade-exposure');
global.SolarPhysics=require('../js/solar-physics');
global.RoutePresentation=require('../js/route-presentation');
global.CanopyLight=require('../js/canopy-light');
const M=require('../js/glare-motion'),W=require('../js/weather-radiation');
const E=require('../js/field-evidence'),R=require('../js/field-review');
const rayIndex={regions:[{west:-72,south:42,w:512,h:512}],side:512,step:6,dx:13700,dy:18532};
const point=[-72+80.5/13700,42+80.5/18532];
function cast(read,altitude=5,options={}){
    return S.probe(read,rayIndex,...point,90,{altitude,azimuth:90},1.5,null,1,0,null,options);
}
test('low sun checks distant roofs, never uses an unverified obstruction or a single ray for shade',()=>{
    const roof=(id,x,y)=>({measured:true,z:0,roof:x>=96&&x<102?24:0});
    assert.equal(cast(roof).kind,'roof');
    assert.equal(cast(roof,45).blocked,0);
    assert.equal(cast(roof,5,{accuracy:18}).blocked,0);
    assert.equal(cast(()=>null),null);
    assert.equal(cast(roof,5,{horizon:()=>({ceiling:null})}).kind,'roof');
    assert.equal(cast((id,x,y)=>y>80.6?null:roof(id,x,y)).blocked,0);
    const open=cast(()=>({measured:true,z:0,roof:0}),5,{horizon:()=>({roof:13,tree:13,ceiling:15})});
    assert.equal(open.blocked,0);assert.equal(open.sky.roof,13);
});
test('low sun is capped at 300m and high sun avoids the distant scan',()=>{
    let max=0;
    const read=(id,x)=>{max=Math.max(x,max);return {measured:true,z:0};};
    cast(read,1);assert.ok(max<=131&&max>=130);max=0;
    cast(read,30);assert.ok(max<=93);
});
test('a continuous curved approach can have a visual preview without a 28 degree junction',()=>{
    const path=[46,33,20,9].map(heading=>({heading,segmentDurationSec:.8,occlusionRatio:0,
        irradiance:{model:'OPEN_METEO_FORECAST',dni:800},sunAltitude:5,sunAzimuth:0,glareRisk:0}));
    assert.equal(M.ahead(path,0,0,30),null);
    assert.deepEqual(M.sweep(path,0,0,30,46),{turn:'left',seconds:2.4,sweep:true});
    for(const patch of [{shadeFresh:false},{occlusionRatio:1},{shadeBoundary:true},{heading:240},
        {irradiance:{...path[0].irradiance,weather:{volatile:true}}}]){
        const a=structuredClone(path);Object.assign(a[1],patch);
        assert.equal(M.sweep(a,0,0,30,46),null);
    }
    assert.equal(M.sweep(path,0,0,0,46),null);
});
test('a sudden exit requires trusted continuous travel and cannot manufacture a spoken warning',()=>{
    const tracker=M.create();
    const segment={heading:25,sunAltitude:6,sunAzimuth:0,glareRisk:0,
        irradiance:{model:'OPEN_METEO_FORECAST',dni:750}};
    const run=(at,occ,route=1)=>tracker.evaluate({...segment,occlusionRatio:occ},
        {at,speed:25,accuracy:5,heading:25,snap:2,progress:at/200,route});
    run(0,1);run(1000,1);
    const out=run(2000,0);
    assert.equal(out.motion.exit,true);assert.equal(out.warningRisk,0);
    assert.equal(out.cue,'shade-exit');assert.equal(run(3000,0).motion.exposureMs,1000);
    run(4000,1);run(5000,1);assert.equal(run(6000,0,2).motion.exit,false);
});
test('instant DNI wins, then the preceding interval midpoint, preserving zero, missing and legacy semantics',()=>{
    const times=[0,900000,1800000],cloud={times,total:[],low:[],mid:[],high:[]};
    const radiation={times,dni:[600,400,20],instant:[170,0,30],direct:[10,10,10],diffuse:[20,20,20],shortwave:[30,30,30]};
    const profile={radiationPeriodSec:900,locations:[{requestedLat:1,requestedLng:1,cloud,radiation}]};
    const at=t=>W.interpolateAt(profile,1,1,t);
    assert.equal(at(900000).dni,0);assert.equal(at(900000).volatile,true);
    radiation.instant=[];assert.equal(at(450000).dni,400);assert.equal(at(450000).timing,'center');
    assert.equal(at(1800000).dni,20);assert.equal(at(1800001),null);
    delete profile.radiationPeriodSec;assert.equal(at(450000).dni,500);
    radiation.dni[1]=null;assert.equal(at(450000),null);
});
test('rear light explains the ambient proxy without changing labels, visibility, or warnings',()=>{
    const sun={sunAltitude:6,sunAzimuth:180,heading:0,dni:550,occlusion:0};
    assert.equal(E.ambient(sun,0),E.ambient({...sun,heading:180},0));
    assert.equal(E.ambient({...sun,occlusion:1},0),0);
    assert.equal(E.ambient(sun,null),null);assert.ok(!('risk' in sun));
});
test('frame matching rejects old, turned, uncalibrated or off-screen sun windows',()=>{
    const frame={target:'projected',at:1200,aimAt:1000,sunClip:.6,sunContrast:50,ringClip:.02,relativeY:40};
    const row={at:2000,route:2,valid:true,heading:359,live:{sunAltitude:8}};
    const prev={...row,at:1000,heading:1};
    assert.equal(E.frame(frame,row,prev).signal,'localized');
    assert.equal(E.frame({...frame,ringClip:.8},row,prev).signal,'diffuse');
    for(const patch of [{at:4000},{aimAt:990},{target:'outside-or-unknown'},{sunContrast:null}])
        assert.equal(E.frame({...frame,...patch},row,prev),undefined);
    assert.equal(E.frame(frame,row,{...prev,heading:95}),undefined);
    assert.equal(E.frame(frame,{...row,resumed:true},prev),undefined);
});
test('review keeps the original random-independent sample and adds blind, spaced prompts',()=>{
    const rows=Array.from({length:900},(_,i)=>({at:i*1000,valid:true,accuracy:4,
        live:{sunAltitude:7},display:{kind:i%2?'warning':'none'}}));
    const a=R.balanced(rows);
    for(const i of R.prompts(rows))assert.equal(a.tags.get(i),'interval');
    for(const type of ['alert','quiet','random'])assert.equal([...a.tags.values()].filter(s=>s===type).length,2);
    assert.deepEqual(a,R.balanced(rows.map(r=>({...r,glare:true,sunLabel:'sun'}))));
    for(let i=1;i<a.picks.length;i++)assert.ok(a.picks[i]-a.picks[i-1]>=15);
});
test('camera, manual shade, driver report, render and voice records stay independent',()=>{
    const a={valid:true,sensor:{image:{at:10}},solarFrame:{signal:'localized'},glare:false,
        display:{kind:'none'},sunLabel:'partial'};
    const b={...a,glare:true,display:{kind:'off'},sunLabel:'unknown'};
    const summary=E.channels([a,b,{valid:true,sunLabel:'sun',glareRequest:{at:2},sensor:{}}]);
    assert.equal(summary.glare.correctNegative,1);assert.equal(summary.glare.unknown,1);
    assert.equal(summary.camera.localized,1);assert.equal(summary.requests,1);
    assert.equal(summary.seat.partial,1);assert.equal(summary.seat.shadow,0);
});
test('cached height readings cannot leak across cells or tiles at equal offsets',()=>{
    const f=global.fflate=require('fflate'),index={...rayIndex,side:16};
    const build=code=>{const raw=new Uint8Array(544);raw.fill(code,0,256);return f.zlibSync(raw);};
    const a=S.reader({'0-0-0':build(9),'0-1-0':build(16)},index);
    assert.equal(a(0,5,2).z,6);
    assert.equal(a(0,21,2).z,20);
    assert.equal(a(0,5,2).z,6);
    assert.equal(a(0,37,2),null);
});
