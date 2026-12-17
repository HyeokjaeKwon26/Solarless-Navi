// Equal geometry, weather assumptions, speed, candidate pool, and detour cap.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),D=require('../../js/detour-policy');
const base='dist-release/shade99/',read=f=>JSON.parse(fs.readFileSync(base+f+'.json'));
function compare(suffix){
    const stats={cases:0,candidates:0,withinCap:0,choices:0,fastChanges:0,glareChanges:0,shadeChanges:0,changedCandidates:0,
        affectedCases:0,lower:0,higher:0,laneCases:0,municipalCases:0,affectedByArea:{},oldChoiceRevalued:0,newChoice:0};
    const sample=()=>({cases:0,candidates:0,withObstacle:0,common:0,outdoor:0,covered:0,trees:0,roofs:0});
    const versions=[sample(),sample()];
    for(const area of ['NE','SO','MW','WE','KR']){
        const before=read('98'+suffix+'-'+area),after=read('99'+suffix+'-'+area);
        assert.equal(before.length,18);assert.equal(after.length,18);
        for(const [i,row] of after.entries()){
            const old=before[i],key=row.id+' '+row.when;
            assert.equal(old.id+' '+old.when,key);
            assert.deepEqual(row.all.map(r=>[r.id,r.seconds]),old.all.map(r=>[r.id,r.seconds]));
            stats.cases++;
            stats.candidates+=row.all.length;
            stats.fastChanges+=+(row.fast.id!==old.fast.id);
            stats.glareChanges+=+(row.choice.id!==old.choice.id);
            stats.shadeChanges+=+(row.shade.id!==old.shade.id);
            const cap=row.fast.seconds+D.limit('auto',row.fast.seconds)+.001;
            const allowed=row.all.filter(r=>r.seconds<=cap&&row.comparable.includes(r.id)&&old.comparable.includes(r.id));
            stats.withinCap+=allowed.length;
            stats.choices+=+(allowed.length>1);
            const score=id=>{
                const r=allowed.find(a=>a.id===id);assert.ok(r,key);
                return r.estimate?.weighted??r.sun;
            };
            stats.oldChoiceRevalued+=score(old.shade.id);stats.newChoice+=score(row.shade.id);
            for(const [j,v] of [old,row].entries()){
                const a=versions[j],list=v.all.map(r=>r.estimate),cov=list.map(s=>s?.coverage||0);
                a.cases+=+cov.some(c=>c>0);
                a.candidates+=cov.filter(c=>c>0).length;
                a.withObstacle+=+list.some(s=>s?.tree+s?.roof>0);
                const eligible=allowed.map(r=>v.all.find(t=>t.id===r.id).estimate?.coverage||0);
                a.common+=+(eligible.length>1&&Math.min(...eligible)>=.70&&Math.max(...eligible)-Math.min(...eligible)<=.15);
                for(const s of list){
                    a.outdoor+=s?.outdoor||0;a.covered+=s?.covered||0;a.trees+=s?.tree||0;a.roofs+=s?.roof||0;
                }
            }
            stats.laneCases+=+row.all.some(a=>a.estimate?.laneSec>0);
            stats.municipalCases+=+row.all.some(a=>a.estimate?.updatedSec>0);
            let changed=false;
            for(const [j,r] of row.all.entries()){
                const a=old.all[j];
                assert.ok(Math.abs(a.glare-r.glare)<.01&&Math.abs(a.sun-r.sun)<.01&&Math.abs(a.energy-r.energy)<.001,key);
                const delta=(r.estimate?.weighted??r.sun)-(a.estimate?.weighted??a.sun);
                if(Math.abs(delta)>.01){
                    changed=true;stats.changedCandidates++;
                    if(delta<0)stats.lower++;else stats.higher++;
                }
            }
            if(changed){stats.affectedCases++;stats.affectedByArea[row.id]=(stats.affectedByArea[row.id]||0)+1;}
        }
    }
    assert.equal(stats.cases,90);assert.equal(stats.fastChanges+stats.glareChanges,0);
    return {...stats,v98:versions[0],v99:versions[1]};
}
const result={standard:compare(''),sedanLeft:compare('L'),field:read('field')};
const output=JSON.stringify(result,(_,v)=>typeof v==='number'?Math.round(v*100)/100:v,2)+'\n';
fs.writeFileSync('docs/data/shade-replay-1.3.99.json',output);
console.log(output);
