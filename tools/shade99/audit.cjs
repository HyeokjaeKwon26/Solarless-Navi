// Exercise the installed WebView code path with independently downloaded release bytes.
// Both the locations and the date in this test are synthetic.
'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),z=require('node:zlib');
const folder='dist-release/shade99/verified-tiles/';
const source=JSON.parse(fs.readFileSync(folder+'sources.json'));
const context=vm.createContext({atob,crypto:globalThis.crypto,setTimeout,clearTimeout,AbortController,
    Capacitor:{isNativePlatform:()=>true},console,fetch:async url=>{
        const name=url.split('/').pop();
        assert.match(name,/^shade-\d+-\d+-\d+\.bin$/);
        assert.equal(url,'https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+context.ShadeIndex.tag+'/'+name);
        return new Response(fs.readFileSync(folder+name));
    }});
context.window=context.self=context;
context.importScripts=(...names)=>names.forEach(name=>vm.runInContext(fs.readFileSync('www/js/'+name,'utf8'),context,{filename:name}));
context.importScripts('grade-tiles.js','solar-worker.js','fflate.js','shade-index.js','shade-exposure.js');
const {ShadeIndex:index,ShadeExposure:S}=context;
(async()=>{
    const stats=source.counts.map(({name})=>({name,samples:0,rayResults:0,workerChecks:0}));
    const cells=512*512;
    for(const [key,item] of Object.entries(index.entries)){
        const [id,x,y]=key.split('-').map(Number),region=index.regions[id],report=stats[id];
        const b=await context.GradeTiles.load(key,null,false,{index,file:'/shade-'});
        assert.equal(b?.length,item[0],key);
        const samples={[key]:b};
        const read=S.reader(samples,index),raw=z.inflateSync(b);
        for(let i=0;i<cells;i+=197){
            if(!(raw[cells*2+(i>>3)]&(1<<(i&7))))continue;
            const xx=x*512+i%512,yy=y*512+(i>>9);
            const lon=region.west+(xx+.5)/region.dx,lat=region.south+(yy+.5)/region.dy;
            const p=S.locate(index,lon,lat);
            assert.ok(p,key);
            if(p.id!==id)continue;
            const cell=read(p.id,p.x,p.y),c=raw[cells+i];
            assert.ok(cell?.measured);
            assert.equal(cell.z,(raw[i]-1)*2+(region.z0??-10));
            assert.equal(cell.tree,c>=4&&c<=100?c:0);
            assert.equal(cell.roof,c>=132?c-128:0);
            assert.equal(!!cell.uncertainHeight,c>=101&&c<=124);
            report.samples++;
            if(report.rayResults>=24)continue;
            const model=S.ray(read,index,lon,lat,0,{altitude:25,azimuth:90},1.5,null,7,3);
            if(!model)continue;
            report.rayResults++;
            if(report.workerChecks)continue;
            const timestamp=Date.UTC(2026,lat<0?11:5,21,10)-Math.round(lon/15*3600000);
            const options={coordinates:[[lon,lat],[lon,lat+.00004]],startTimestamp:timestamp,timeLookup:[0,10],durationSec:10};
            let plain,loaded;
            context.postMessage=m=>{if(m.id===1)plain=m.result;else loaded=m.result;};
            context.onmessage({data:{...options,id:1}});
            context.onmessage({data:{...options,id:2,shadeContext:{tiles:samples,approaches:[[lon,lat+.00004,0,3]]}}});
            assert.ok(loaded?.segments?.length);
            assert.equal(loaded.segments[0].glareRisk,plain.segments[0].glareRisk);
            assert.equal(loaded.sunlitTimeSeconds,plain.sunlitTimeSeconds);
            if(loaded.shadeEstimate?.covered||loaded.shadeEstimate?.unknownSec)report.workerChecks++;
        }
    }
    console.table(stats);
    assert.ok(stats.every(row=>row.samples&&row.rayResults&&row.workerChecks));
    console.log('PASS',stats.reduce((n,r)=>n+r.samples,0),'measured cells and',stats.length,'worker checks');
})();
