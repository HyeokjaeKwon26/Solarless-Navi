const fs=require('node:fs'),assert=require('node:assert/strict');
const base='dist-release/audit101/';
const rows=v=>['NE','SO','MW','KR','WE'].flatMap(r=>require('../../'+base+v+'-'+r+'.json'));
const a=rows(100),b=rows(101);
assert.equal(a.length,90);assert.equal(a.length,b.length);
const road={cases:a.length,matchedRoutes:0,pairedEstimates:0,changedEstimates:0,changedCases:0,changedTimes:0,
    changedStrongSeconds:0,changedChoices:{fast:0,choice:0,shade:0},exposureSeconds:[0,0],meanAbsDifference:0};
for(const [i,prev] of a.entries()){
    const next=b[i];
    assert.equal(prev.when,next.when);assert.equal(prev.id,next.id);
    assert.equal(prev.all.length,next.all.length);
    for(const k of Object.keys(road.changedChoices))if(prev[k]?.id!==next[k]?.id)road.changedChoices[k]++;
    let changed=false;
    for(const p of prev.all){
        const q=next.all.find(t=>t.id===p.id);assert.ok(q);road.matchedRoutes++;
        if(Math.abs(q.seconds-p.seconds)>.001)road.changedTimes++;
        if(Math.abs(q.glare-p.glare)>.001)road.changedStrongSeconds++;
        const x=p.estimate?.weighted,y=q.estimate?.weighted;
        assert.equal(Number.isFinite(x),Number.isFinite(y));
        if(!Number.isFinite(x))continue;
        road.pairedEstimates++;road.exposureSeconds[0]+=x;road.exposureSeconds[1]+=y;
        road.meanAbsDifference+=Math.abs(x-y);
        if(Math.abs(x-y)>.001){road.changedEstimates++;changed=true;}
    }
    if(changed)road.changedCases++;
}
road.meanAbsDifference=+(road.meanAbsDifference/road.pairedEstimates).toFixed(3);
road.exposureSeconds=road.exposureSeconds.map(s=>+s.toFixed(3));
const field=JSON.parse(fs.readFileSync(base+'field.json','utf8'));
const localTiming=fs.readFileSync(base+'bench2.log','utf8').trim().split(/\r?\n/).filter(v=>v.startsWith('{')).map(v=>JSON.parse(v));
const results={versions:['1.3.100','1.3.101'],field,road,localTiming};
console.log(JSON.stringify(results,null,2));
