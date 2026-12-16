'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const {graph,astar,qlearn,beta,proxy}=require('./solar-policies.cjs');
const D=require('../js/detour-policy');
const {decode}=require('./analyze-validation.cjs');
const vm=require('node:vm'),cp=require('node:child_process');
function engine(old){
    const sandbox={}; sandbox.window=sandbox;
    for(const name of ['solar-physics','road-light']){
        const f='js/'+name+'.js';
        vm.runInNewContext(old?cp.execFileSync('git',['show','app-v1.3.95:'+f],{encoding:'utf8'}):fs.readFileSync(f,'utf8'),sandbox);
    }
    return p=>sandbox.RoadLight.glare(p.heading,{altitude:p.sunAltitude,azimuth:p.sunAzimuth},
        {dni:p.dni,model:p.weather},p.occlusion,p.pitch,p.terrainTrial).glareRisk;
}
const old=engine(true),current=engine(false);
function field(files){
    const totals={files:0,excludedEmpty:0,samples:0,markedWindows:0,noGlareDrives:0,noGlareSamples:0,
        aboveThreshold:[0,0,0,0],windowHits:[0,0,0,0],labelsLinked:0,skipped:0};
    for(const file of files){
        if(!fs.statSync(file).size){totals.excludedEmpty++;continue;}
        const {session,rows}=decode(fs.readFileSync(file));
        // Only label the nine exports explicitly described as glare-free.
        const negative=/179(7279746575|7279760004|7374212424|7374221885|7374231511|7442634118|7442647893|7452930124|7452942447)\.zip$/.test(file);
        totals.files++;
        if(negative)totals.noGlareDrives++;
        const values=rows.map(r=>{
            const p=r.live;
            if(!r.valid||!p||![p.sunAzimuth,p.sunAltitude,p.heading,p.dni].every(Number.isFinite)){
                totals.skipped++;return null;
            }
            const v=[proxy(p.heading,p.sunAltitude,p.sunAzimuth,p.dni,p.occlusion,p.pitch||0),
                beta(p.heading,p.sunAltitude,p.sunAzimuth),old(p),current(p)];
            totals.samples++;
            if(negative){
                totals.noGlareSamples++;
                v.forEach((x,i)=>{if(x>.45)totals.aboveThreshold[i]++;});
            }
            return v;
        });
        for(const mark of session.marks){
            totals.markedWindows++;
            const linked=rows.flatMap((p,i)=>values[i]&&p.at>=mark.at-10000&&p.at<=mark.at+2000?[values[i]]:[]);
            if(!linked.length)continue;
            totals.labelsLinked++;
            totals.windowHits.forEach((_,i)=>{if(linked.some(v=>v[i]>.45))totals.windowHits[i]++;});
        }
    }
    return totals;
}
function choices(){
    const totals={},deltas=[],regional={},agg={cases:0,paths:0,withChoice:0,changed:0,weightChanges:0,qSeedChanges:0};
    for(const region of ['NE','MW','SO','WE','KR']){
        const load=v=>JSON.parse(fs.readFileSync('dist-release/compare96/'+v+'-'+region+'.json','utf8'));
        const before=load(95),after=load(96);
        assert.equal(before.length,18);assert.equal(after.length,before.length);
        const local=regional[region]={};
        after.forEach((row,i)=>{
            const prev=before[i];
            assert.equal(row.id+row.when,prev.id+prev.when);
            const paths=row.all;
            assert.deepEqual(paths.map(r=>[r.id,r.seconds]),prev.all.map(r=>[r.id,r.seconds]));
            agg.cases++;agg.paths+=paths.length;
            const allowed=paths.filter(r=>r.seconds<=row.fast.seconds+Math.min(row.fast.seconds*.35,D.limit('auto',row.fast.seconds))+.001);
            if(allowed.length>1)agg.withChoice++;
            const g=graph(allowed),rl=qlearn(g);
            if([1,2,3,4].some(seed=>qlearn(g,.75,seed).id!==rl.id))agg.qSeedChanges++;
            if(qlearn(g,0).id!==qlearn(g,1).id)agg.weightChanges++;
            const selected={fastest:row.fast,astar:astar(g),proposal22:allowed.slice().sort((a,b)=>a.proxy-b.proxy||a.seconds-b.seconds)[0],
                q24:rl,app95:prev.choice,app96:row.choice};
            for(const [key,choice] of Object.entries(selected)){
                // All choices scored on exactly the same frozen 1.3.95 analyzer.
                const ref=prev.all.find(r=>r.id===choice.id);
                assert.ok(ref&&allowed.some(r=>r.id===ref.id));
                // Independent geometry-only check. No SolarLess risk weights,
                // building/forecast inputs or assumed equivalence to discomfort.
                const facing=ref.line.reduce((n,[,,sec,h,alt,az])=>n+
                    (alt>0&&alt<=20&&Math.abs(((h-az)%360+540)%360-180)<=20?sec:0),0);
                for(const bag of [totals,local]){
                    const s=bag[key]??={seconds:0,strong:0,longest:0,changedFromFastest:0,facing:0};
                    s.facing+=facing;
                    for(const name of ['seconds','strong','longest'])s[name]+=ref[name];
                    if(ref.id!==row.fast.id)s.changedFromFastest++;
                }
            }
            if(prev.choice.id!==row.choice.id){
                agg.changed++;
                deltas.push([row.id,row.when,row.choice.seconds-prev.choice.seconds,
                    Math.round(row.choice.strong-prev.choice.strong),Math.round(row.choice.longest-prev.choice.longest)]);
            }
        });
    }
    return {agg,totals,regional,deltas};
}
const files=process.argv.slice(2);
console.log(JSON.stringify({...(files.length?{field:field(files)}:{}),...choices()},
    (_,v)=>typeof v==='number'?Math.round(v*10)/10:v,2));
