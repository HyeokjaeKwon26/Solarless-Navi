// Reuse the 90-case offline release fixture, including its hash-verified tile
// loaders. Pin the old engine to the 1.3.103 commit. No live routing, traffic,
// learning, weather or device-corridor search. Do not interpret differences
// between models as measured reductions in glare or delay.
// From repository root: node tools/compare-route104.cjs [--jobs=2]
'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
// --against108 uses the same offline fixtures and unchanged per-release clock API.
const compare108=process.argv.includes('--against108');
const regions=['NE','SO','MW','WE','KR'],out=compare108?'dist-release/audit109-90':'dist-release/audit104-90';
const baseline=compare108?'app-v1.3.108':'7c4a34e1dc40e6c11cfeedd9f218a2a6aa93f9b3';

function run(){
    const args=process.argv.slice(2),before=args.includes('--before');
    const region=args.find(x=>x.startsWith('--region='));
    assert.ok(region&&regions.includes(region.slice(9)));
    process.argv=[...process.argv.slice(0,2),'dist-release/ui79','--audit101',region,...(before?['--before']:[])];
    const file=path.resolve(__dirname,'solar-cases.cjs');
    let code=fs.readFileSync(file,'utf8').replaceAll('\r\n','\n');
    // Do not change the shared release harness or route solver. Fail rather
    // than silently skipping a hook when future fixture layouts change.
    function edit(anchor,body){
        assert.ok(code.includes(anchor),'Offline fixture changed at '+anchor);
        code=code.replace(anchor,()=>body);
    }
    edit("const out=current?'dist-release/audit101'", "const out=current?'"+out+"'");
    edit("base?'100':'101'",compare108?"base?'108':'109'":"base?'103':'104'");
    edit("'app-v1.3.'+parseInt(prefix,10)+':js/'","'"+baseline+":js/'");
    edit("current&&!base?['canopy-light','shade-horizon']", "current?['canopy-light','shade-horizon']");
    edit("'road-timing','road-network'", "'road-timing','eta-progress','road-network'");
    // A cold-start estimate only. Match app.js's departure quote exactly
    // without any local profile or private trip history.
    const priorMetrics=code.slice(code.indexOf('function metrics('),code.indexOf('async function compareDetours('));
    assert.ok(priorMetrics.startsWith('function metrics(')&&priorMetrics.includes('route.analyzed'));
    edit(priorMetrics,`
function quote(r){
    const t=r.durationSec;
    const signalSec=base&&!${compare108}?Math.max(EtaProgress.allowance(t,EtaProgress.remainingCycles(r.routeSteps)),
        EtaProgress.junctionReserve({base:t,meters:r.distanceMeters,controls:r.controls})):
        EtaProgress.departureReserve(r);
    const seconds=Math.round(t+signalSec);
    return {signalSec,seconds,scenario:EtaProgress.scenario(r,seconds),personal:false,low:seconds,high:seconds};
}
function metrics(route, timing=false) {
    const prediction=quote(route);
    if(!base)assert.equal(route.passage?.durationSec,prediction.seconds,'passage clock differs from HUD');
    const raw=hash(JSON.stringify(route.raw.geometry.coordinates)).slice(0,16);
    const profile=hash(JSON.stringify([route.raw.duration,route.raw.distance,route.raw.legs])).slice(0,16);
    const g=ShadowRouter.glareMetrics(route.analyzed);
    return {id:raw,profile,solar:route.passage?.durationSec??route.durationSec,eta:prediction.seconds,
        estimate:route.analyzed.shadeEstimate?.weighted,mode:route.analyzed.analysisMode,
        strong:g.strongSeconds,continuous:g.longestSeconds,sun:route.analyzed.sunlitTimeSeconds};
}
`);
    edit("preferredRouteRole:shade?", "passageQuote:quote,preferredRouteRole:shade?");
    edit('result.routes.fastest.durationSec)/60','result.routes.fastest.passage?.durationSec??result.routes.fastest.durationSec)/60');
    vm.compileFunction(code,['require','__dirname'],{filename:file})(require,__dirname);
}

function summary(){
    const aggregate={baseline,cases:0,matched:0,pairedShade:0,changed:{eta:0,solar:0,strong:0,sun:0,shade:0,scene:0},
        passageMismatch:[0,0],passageGapSec:[0,0],largestPassageGapSec:[0,0],multipleCandidates:0,
        changedChoices:{fast:0,choice:0,shade:0},alternatives:{choice:[0,0],shade:[0,0]},overBudget:[0,0],rows:[]};
    const D=require('../js/detour-policy.js');
    for(const region of regions){
        const [a,b]=(compare108?[108,109]:[103,104]).map(k=>JSON.parse(fs.readFileSync(out+'/'+k+'-'+region+'.json')));
        assert.equal(a.length,18);assert.equal(b.length,a.length);
        for(const [i,v] of a.entries()){
            const w=b[i];
            assert.equal(v.id,w.id);assert.equal(v.when,w.when);
            assert.equal(v.all.length,w.all.length);
            aggregate.cases++;
            if(v.all.length>1)aggregate.multipleCandidates++;
            const changed=[];
            for(const role of ['fast','choice','shade']){
                if(v[role].id!==w[role].id){aggregate.changedChoices[role]++;changed.push(role);}
                if(role==='fast')continue;
                for(const [j,current] of [v,w].entries()){
                    if(current[role].id!==current.fast.id)aggregate.alternatives[role][j]++;
                    if(current[role].solar>current.fast.solar+D.limit('auto',current.fast.solar)+.001)
                        aggregate.overBudget[j]++;
                }
            }
            if(changed.length)aggregate.rows.push({id:w.id,when:w.when,changed});
            for(const r of v.all){
                const s=w.all.find(x=>x.id===r.id);assert.ok(s);assert.equal(s.profile,r.profile);
                aggregate.matched++;
                for(const [j,model] of [r,s].entries()){
                    const gap=Math.abs(model.solar-model.eta);
                    if(gap>.001)aggregate.passageMismatch[j]++;
                    aggregate.passageGapSec[j]+=gap;
                    aggregate.largestPassageGapSec[j]=Math.max(aggregate.largestPassageGapSec[j],gap);
                }
                for(const f of ['eta','solar','strong','sun']){
                    assert.ok(Number.isFinite(r[f])&&Number.isFinite(s[f]),f);
                    if(Math.abs(r[f]-s[f])>.001)aggregate.changed[f]++;
                }
                if(s.mode!==r.mode)aggregate.changed.scene++;
                if(Number.isFinite(r.estimate)&&Number.isFinite(s.estimate)){
                    aggregate.pairedShade++;
                    if(Math.abs(r.estimate-s.estimate)>.001)aggregate.changed.shade++;
                }
            }
        }
    }
    assert.equal(aggregate.cases,90);
    assert.equal(aggregate.matched,209);
    assert.equal(aggregate.passageMismatch[1],0);
    assert.equal(aggregate.overBudget[1],0);
    aggregate.meanPassageGapSec=aggregate.passageGapSec.map(x=>+(x/aggregate.matched).toFixed(2));
    console.log(JSON.stringify(aggregate,null,2));
}
async function all(){
    const jobs=regions.flatMap(r=>[[r,true],[r,false]]);
    const runner=async()=>{
        while(jobs.length){
            const [region,prior]=jobs.shift();
            await new Promise((resolve,reject)=>{
                const p=spawn(process.execPath,[__filename,'--region='+region,...(compare108?['--against108']:[]),...(prior?['--before']:[])],{stdio:'inherit',windowsHide:true});
                p.once('error',reject);p.once('exit',n=>n?reject(Error(region+' failed '+n)):resolve());
            });
        }
    };
    const workers=Number(process.argv.find(x=>x.startsWith('--jobs='))?.slice(7)||2);
    assert.ok(Number.isInteger(workers)&&workers>=1&&workers<=6,'Expected --jobs=1..6');
    await Promise.all(Array.from({length:workers},runner));
    summary();
}
if(process.argv.includes('--summary'))summary();
else if(process.argv.some(x=>x.startsWith('--region=')))run();
else all().catch(e=>{console.error(e);process.exitCode=1;});
