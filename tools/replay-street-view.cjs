/* Offline A/B. Run from the project root with precise validation ZIPs.
 * No external tiles or network. Step ends approximate turn points. Report
 * projection tests, not actual device frames or counterfactual trip times. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {decode}=require('./analyze-validation.cjs');
const {chromium}=require('playwright');
const N=require('../js/navigation-map');
const A=process.argv.slice(2).map(f=>decode(fs.readFileSync(f))).sort((a,b)=>a.session.started-b.session.started);
if(!A.length||A.some(a=>!a.session.precise))throw Error('Pass precise ZIPs as arguments');
const coord=x=>[x.lng,x.lat];
const baseline=f=>execFileSync('git',['show','app-v1.3.114:js/'+f+'.js'],{encoding:'utf8'});
function replay(track,api){
 const lines=new Map(track.session.guidance.events.filter(e=>e.kind==='path'&&e.detail?.coordinates).map(e=>[e.path,e.detail.coordinates]));
 let state={},key,seen=false,events=[];
 for(const x of track.rows){
    if(key!==x.screen?.selected){key=x.screen?.selected;state={};seen=false;}
    const line=lines.get(key);
    if(!line?.length||x.reason!=='unmatched'){state={};seen=false;continue;}
    let d=Infinity;
    for(let j=1;j<line.length;j++){
        const sx=Math.cos(x.lat*Math.PI/180)*111195;
        const a=line[j-1],b=line[j],u=(b[0]-a[0])*sx,v=(b[1]-a[1])*111195;
        const dx=(x.lng-a[0])*sx,dy=(x.lat-a[1])*111195;
        const t=Math.min(1,Math.max(0,(dx*u+dy*v)/(u*u+v*v||1)));
        d=Math.min(d,Math.hypot(dx-t*u,dy-t*v));
    }
    state=api.evaluateOffRoute(state,{timestamp:x.at,fixAt:x.at,distanceMeters:d,accuracy:x.accuracy,
      lat:x.lat,lng:x.lng,matchReason:x.reason,heading:x.heading,speedKmh:x.speed});
    if(!seen&&state.shouldReroute){
        events.push({offsetSec:Math.round((x.at-track.session.started)/1000),meters:Math.round(d),parallel:!!state.side?.confirmed});
        seen=true;
    }
 }
 return events;
}
const prior={exports:{}};
require('vm').runInNewContext(baseline('route-state'),{module:prior});
const current=require('../js/route-state');
function scene(no,x){
 const p=A[no].routes[x.route],q=p.coordinates;
 const steps=p.timing.map(s=>s.meters).reduce((ar,d)=>ar.concat(d+(ar.at(-1)||0)),[]).filter(d=>d>x.progress+1);
 const distGps=x.progress;
 if(!steps.length||steps[0]-distGps>500||steps[0]>=p.timing.reduce((t,s)=>t+s.meters,0)-3)return null;
 const model={coordinates:q,cumulative:[0],maneuvers:[]};
 for(let k=1;k<q.length;k++)model.cumulative.push(model.cumulative.at(-1)+N.meters(q[k-1],q[k]));
 const at=d=>N.slice(model,d-1,d).at(-1);
 const next={progressMeters:steps[0],distanceFromCar:steps[0]-distGps,name:"Next",type:'turn',location:at(steps[0])};
 if(steps[1]-steps[0]>=8&&steps[1]-steps[0]<=180)next.following={name:'After',location:at(steps[1]),distanceAfter:steps[1]-steps[0],type:"turn"};
 const state={no,name:x.at,recorded:x.screen.zoom,position:coord(x),live:true,wanted:true,visible:true,autoZoom:true,available:true,reliable:true,bearing:x.heading,heading:x.heading,headingUp:true,top:140,left:32,bottom:135,index:x.geometryIndex,progress:distGps,remaining:x.eta?.remainingM,model,segments:q.slice(1).map((b,i)=>({p1:q[i].slice().reverse(),p2:b.slice().reverse()})),maneuver:next,speed:x.speed,band:x.speed>36?'normal':'city',details:{style:true},reducedMotion:true};
 return state;
}

function areaReduction(line){
    const roads=require('../js/auto-roads');
    function area(compact){
        const region=roads.windowAt(line,0,compact);
        return region?.boxes.reduce((sum,[s,w,n,e])=>sum+(e-w)*(n-s)*Math.cos((n+s)*Math.PI/360),0);
    }
    const wide=area(false),slim=area(true);
    return wide&&slim?Math.round((1-slim/wide)*1000)/10:null;
}
const examples=[],totals=[];
for(const [no,track] of A.entries()){
 const keys=new Set();
 const eligible=track.rows.filter(x=>x.reason==='matched'&&x.screen?.engine==='3d'&&
    Number.isFinite(x.heading)&&Number.isFinite(x.progress)&&track.routes[x.route]?.coordinates?.length&&track.routes[x.route].timing?.length);
 for(const x of eligible){
    const key=x.route+'-'+Math.floor(x.progress/75)+'-'+(x.speed<3);
    if(keys.has(key))continue;
    const s=scene(no,x);
    if(!s)continue;
    examples.push(s);keys.add(key);
 }
 totals.push({version:track.session.version,samples:track.rows.length,scenes:keys.size,
    reducedRetryBoxPct:areaReduction(track.routes[0].coordinates),
    before:replay(track,prior.exports),after:replay(track,current)});
}
(async()=>{
 const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try{
 for(const tag of ['before','after']){
 const code=tag==='before'?baseline('driving-view'):fs.readFileSync('js/driving-view.js','utf8');
 const pg=await b.newPage({viewport:{width:390,height:754},deviceScaleFactor:1.5});
 pg.on('pageerror',e=>console.error(e.message));
 await pg.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.hostname!=='localhost')return route.abort();
    if(url.pathname==='/')return route.fulfill({
        contentType:'text/html',
        body:'<style>body{margin:0}#m{width:100vw;height:100vh}</style>'+
          '<link rel="stylesheet" href="/css/maplibre-gl.css"><div id="m"></div>'+
          ['maplibre-gl','route-presentation','driving-view','navigation-map']
              .map(name=>'<script src="/js/'+name+'.js"></script>').join('')
    });
    if(!/^\/(js|css)\/[a-zA-Z0-9.\-]+$/.test(url.pathname))return route.abort();
    if(url.pathname==='/js/driving-view.js')return route.fulfill({contentType:'application/javascript',body:code});
    return route.fulfill({path:path.resolve('www'+url.pathname),
        contentType:url.pathname.endsWith('.css')?'text/css':'application/javascript'});
 });
 await pg.goto('http://localhost/');
 const out=await pg.evaluate(async examples=>{
 let results=[],m,failed=false, loaded;
 maplibregl.setWorkerUrl('http://localhost/js/maplibre-gl-worker.mjs');const shape={version:8,sources:{},layers:[]};
 window.NavigationMap={...NavigationMap,create:()=>({update(){},destroy(){}})};
 const ready=new Promise(resolve=>{loaded=resolve;});
 const cam=DrivingView.create({container:document.getElementById('m'), library:{Marker:maplibregl.Marker,Map:class extends maplibregl.Map{constructor(o){super(o);m=this}}},color:()=>"#0066ff",uncertain:()=>false,onActive:a=>{if(a)loaded()},onFailure:()=>{failed=true;loaded()}});

 let tick=Date.now();Date.now=()=>tick;
 for (let a of examples){
    tick+=1500;
    const s={...a,theme:shape};s.frame=DrivingView.followFrame(s,754,null,1);
    cam.update(s);if(!results.length)await Promise.race([ready,new Promise(res=>setTimeout(res,4000))]);
    if(failed||!m)throw Error('Map failed to initialize');
    cam.recenter();
    const zoom=m.getZoom(),pitch=m.getPitch(),p=m.project(a.maneuver.location);
    const on=p.y>s.top&&p.y<754-s.bottom&&p.x>0&&p.x<390;
    cam.update({...s,reliable:false,referencePoint:s.position,maneuver:null,band:null});
    cam.resize();
    results.push({trip:a.no,zoom,near:a.maneuver.distanceFromCar<=150,on,
       jump:Math.abs(m.getZoom()-zoom)>.01||Math.abs(m.getPitch()-pitch)>.01});
 }
 return results;
 },examples);
 await pg.close();
 for(const [i,t] of totals.entries()){
    const r=out.filter(x=>x.trip===i);
    t[tag+'Camera']={wide:r.filter(x=>x.zoom<15.5).length,jump:r.filter(x=>x.jump).length,
        near:r.filter(x=>x.near).length,nearVisible:r.filter(x=>x.near&&x.on).length};
 }
 }
 console.log(JSON.stringify(totals,null,2));
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
