const fs=require('fs'),zip=require('fflate'),vm=require('vm'),z=require('zlib'),cp=require('child_process');
// Offline Greater Boston audit. Pass a JSON array of [street name, lon-lat line]
// from local OSM data, the two tile directories, then precise validation ZIPs.
// Only aggregate counts are emitted. Do not commit caches, GPS or street files.
const path=require('node:path');
const [roads,humpDir,controlDir,...archives]=process.argv.slice(2);
const cache=process.env.HUMP_VALIDATION_CACHE;
if(!roads||!archives.length||!cache)throw Error('Set HUMP_VALIDATION_CACHE and pass streets.json humps-dir controls-dir trip.zip ...');
const streets=JSON.parse(fs.readFileSync(roads,'utf8'));
function init(old){
    const ctx={document:{},localStorage:{getItem:key=>{
        const id=key.slice('solarless_humps_v1_'.length);
        if(['Boston','Somerville'].includes(id))return fs.readFileSync(path.join(cache,id+'.json'),'utf8');
    }}};
    if(!old)for(const name of ['municipal-humps','toronto-zones','hump-corridors','hump-zones'])vm.runInNewContext(fs.readFileSync('js/'+name+'.js','utf8'),ctx);
    for(const name of ['speed-humps','road-controls'])vm.runInNewContext(old?cp.execFileSync('git',['show','app-v1.3.87:js/'+name+'.js'],{encoding:'utf8'}):fs.readFileSync('js/'+name+'.js','utf8'),ctx);
    const H=ctx.SpeedHumps,C=ctx.RoadControls;
    const tile=f=>JSON.parse(z.inflateSync(fs.readFileSync(f)));
    C.register('-143_84',tile(path.join(controlDir,'controls--143_84.bin')));
    H.register('-18_10',tile(path.join(humpDir,'humps--18_10.bin')));
    return {H,C};
}
const both=[init(true),init(false)],edges=[];
const area=streets.filter(([s,line])=>line.some(([x,y])=>x>-71.20&&x< -71.07&&y>42.25&&y<42.43));
for(const [name,line] of area)for(let i=1;i<line.length;i++){
 const [x,y]=line[i-1],[u,v]=line[i];
 if(Math.abs(u-x)+Math.abs(v-y)>0)edges.push([name,x,y,(u-x)*82300,(v-y)*111195]);
}
for(const file of archives){
 const arc=zip.unzipSync(fs.readFileSync(file)),read=s=>JSON.parse(zip.strFromU8(arc[s+'.json']));
 if(!read('session').precise)throw Error('This audit requires an opt-in precise export');
 const samples=read('samples'),plans=read('routes'),sum={version:read('session').version,total:samples.length,valid:0,uniqueStreet:0,zones:{},spans:0,insideMeters:0,impulses:samples.filter(s=>s.impulseCandidate).length};
 const track=both[1].H.trackStreet();
 sum.offlineMatches=0;sum.confirmedNames=0;sum.conflictingNames=0;
 let last=0;
 for(const s of samples){
   const local=track(s.lng,s.lat,s.heading,s.speed,s.valid?s.accuracy:Infinity,s.at);
   if(local)sum.offlineMatches++;
   if(!s.valid||!(s.accuracy>0&&s.accuracy<=15))continue;
   sum.valid++;
   const names=new Set();
   for(const [name,x,y,dx,dy] of edges){
      const a=(s.lng-x)*82300,b=(s.lat-y)*111195;
      if(Math.abs(a)>Math.abs(dx)+10||Math.abs(b)>Math.abs(dy)+10)continue;
      const t=Math.max(0,Math.min(1,(dx*a+dy*b)/(dx*dx+dy*dy)));
      if(Math.hypot(a-dx*t,b-dy*t)<=10)names.add(name);
   }
   if(names.size!==1)continue;
   sum.uniqueStreet++;
   const name=[...names][0],zone=both[1].H.section(s.lng,s.lat,name);
   if(local){
       if(local===name)sum.confirmedNames++;else sum.conflictingNames++;
   }
   if(zone){sum.zones[zone]=(sum.zones[zone]||0)+1;if(!last||s.at-last.at>5000)sum.spans++;else sum.insideMeters+=Math.hypot(82300*(s.lng-last.lng),111195*(s.lat-last.lat));last=s;}
 }
 sum.insideMeters=Math.round(sum.insideMeters);
 sum.planPins=both.map(({C})=>plans.reduce((n,p)=>n+C.match(p.coordinates).filter(h=>h.kind==='bump').length,0));
 console.log(sum);
}
for(const {C} of both){
 const b=new Set(),a=new Set(),s=new Set();
 for(const [name,line] of area)for(const h of C.match(line,[{name,distance:Infinity}]).filter(h=>h.kind==='bump')){
   const key=[h.lon,h.lat].join(',');
   a.add(key);if(h.source==='Boston')b.add(key);if(h.source==='Somerville')s.add(key);
 }
 console.log('local ways, unique hits, Boston, Somerville',area.length,a.size,b.size,s.size)
}
