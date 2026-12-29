#!/usr/bin/env node
// node tools/compare-atlas-123.cjs ASSETS CASES [SELECTED_CELLS [LOCAL_GENERATED_INDEX]]
// No network. 1.3.122 receives an oracle line and its first automatic window,
// not manual coverage or incremental windows. A hint is NOT certified guidance.
'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const Cache=require('../js/atlas-cache');
const Current=require('../js/auto-roads'),Districts=require('../js/road-districts');
const index=process.argv[5]?require(path.resolve(process.argv[5])):require('../js/road-atlas-index');
const atlasModule={exports:{}};
vm.compileFunction(fs.readFileSync(require.resolve('../js/road-atlas'),'utf8'),['module','require'])(
    atlasModule,name=>{assert.equal(name,'./road-atlas-index');return index;});
const Atlas=atlasModule.exports;
const release='app-v1.3.122';
function previous(){
    const files={};
    for(const name of ['road-network','journey-preparation','auto-roads']){
        const text=execFileSync('git',['show',release+':js/'+name+'.js'],
            {encoding:'utf8',cwd:__dirname});
        const mod={exports:{}};
        vm.compileFunction(text,['module','require'])(mod,k=>files[k]);
        files['./'+name]=mod.exports;
    }
    return files['./auto-roads'];
}
function summary(nums){
    const sorted=nums.slice().sort((a,b)=>a-b);
    const pct=p=>sorted[Math.ceil(sorted.length*p)-1];
    return {p50:pct(.5),p95:pct(.95),max:sorted.at(-1)};
}
function oldWindow(auto,{start,end,referenceLine}){
    const w=auto.windowAt(referenceLine);
    const inside=([x,y])=>w.boxes.some(([s,l,n,r])=>s<=y&&y<=n&&l<=x&&x<=r);
    return inside(start)&&inside(end);
}
// Count opportunities, not downloads. Assume a warm advisory and a valid
// preceding full window every 7 km. Network and byte quotas are not modeled.
function follow(line,points,counts){
    const now=Date.now();
    let area=Current.plan(line,0,[],now,false),seen=false,step=0;
    while(Number.isFinite(area?.next)){
        const start=area.next;
        const previous={savedAt:now,sha256:'a'.repeat(64),boxes:area.boxes};
        area=Current.plan(line,start,[previous],now,false);
        if(!area)break;
        assert(area.next>start);
        step++;counts.windows++;
        const extra=Districts.supplement(area,points);
        if(!extra)continue;
        assert(extra.boxes.length===area.boxes.length+1);
        if(step===1)counts.firstOnly++;
        seen=true;counts.offers++;
        area=extra;
    }
    if(seen)counts.pairsWithOffer++;
}
async function main(){
    const [folder,cases,selected]=process.argv.slice(2);
    const inputs=JSON.parse(fs.readFileSync(cases,'utf8'));
    const manifest=JSON.parse(fs.readFileSync(path.join(folder,'atlas-manifest.json'),'utf8'));
    for(const [k,v] of Object.entries(index))assert.deepEqual(v,manifest[k]);
    const bytes=new Map();
    for(const pkg of [index.index,...index.parts]){
        const blob=fs.readFileSync(path.join(folder,pkg.name));
        assert.equal(blob.length,pkg.bytes);
        assert.equal(createHash('sha256').update(blob).digest('hex'),pkg.sha256);
        bytes.set(pkg.name,blob);
    }
    const auto=previous(),cells=[],times=[],fresh=[],cold=[],corridors=[],used=new Set();
    const uncappedFollowupOpportunities={windows:0,offers:0,pairsWithOffer:0,firstOnly:0};
    let finite=0,baseline=0,matched=0,nopath=0,errorM=0;
    assert.equal(inputs.length,200);
    for(const item of inputs){
        const {start,end,expectedM}=item;
        assert(Atlas.supports(start,end));
        if(expectedM!==null){
            finite++;
            if(oldWindow(auto,item))baseline++;
        }
        const fetched=[];
        const t=performance.now();
        const result=await Atlas.plan(start,end,a=>{
            fetched.push(a.name);used.add(a.name);return bytes.get(a.name);
        });
        times.push(+(performance.now()-t).toFixed(2));
        assert(fetched.length>=2&&fetched.length<=3&&new Set(fetched).size===fetched.length);
        cold.push(fetched.reduce((s,name)=>s+bytes.get(name).length,0));
        fresh.push(cold.at(-1)-index.index.bytes);
        assert(cold.at(-1)<=2*1048576);
        assert.deepEqual(fetched,Cache.assets(Atlas,index,[start,end]).map(a=>a.name));
        if(expectedM===null){
            assert.equal(result,null);
            nopath++;corridors.push(null);continue;
        }
        assert(result?.advisory);
        assert(!result.steps&&!result.geometry&&!result.coordinates);
        assert(Math.abs(result.distanceM-expectedM)<1e-5);
        matched++;
        errorM=Math.max(errorM,Math.abs(result.distanceM-expectedM));
        assert.equal(result.cells[0],Atlas.cellFor(start));
        assert(result.cells.includes(Atlas.cellFor(end)));
        for(const id of result.cells)assert(Atlas.packageFor(id));
        follow(item.referenceLine,result.points,uncappedFollowupOpportunities);
        cells.push(result.cells.length);
        corridors.push(result.cells);
    }
    assert(finite>0&&matched===finite&&matched+nopath===200);
    if(selected)fs.writeFileSync(selected,JSON.stringify(corridors));
    const result={sourceUTC:index.sourceUTC,pairs:inputs.length,reachableReference:finite,
        v122FirstWindowBothEndpoints:baseline,advisoryMatches:matched,
        noReferenceAndNoAdvisory:nopath,maxErrorM:errorM,visitedCells:summary(cells),
        atlasBytes:index.index.bytes,packageBytes:index.parts.reduce((s,p)=>s+p.bytes,0),
        coldBytes:summary(cold),uncachedEndpointsBytes:summary(fresh),
        uniqueBytesAcross200:Array.from(used).reduce((s,name)=>s+bytes.get(name).length,0),
        desktopDecodeAndPlanMs:summary(times),uncappedFollowupOpportunities,
        scope:'Directional distance hints only. No traffic, turns, driving certification or measured network.'};
    console.log(JSON.stringify(result,null,2));
}
main().catch(err=>{console.error(err);process.exitCode=1;});
