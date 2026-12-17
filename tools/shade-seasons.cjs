// A sensitivity check on one archived OD. Compare identical routes pairwise
// with a common warm-cache observer, independently of each policy's inputs.
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const dir='dist-release/shade98/';
const read=id=>JSON.parse(fs.readFileSync(dir+id+'-NE-seasons.json'));
const old=read('97'),height=read('97L'),current=read('98'),full=read('98L');
const seat=JSON.parse(fs.readFileSync(dir+'98L-NE-seasons-no-lidar.json'));
const cols={v97:old,v97Sedan:height,v98:current,leftOnly:seat,left:full};
const when=(r,i)=>r.id+' '+r.when;
assert.ok(Object.values(cols).every(x=>x.length===60));
const data=full.map((row,i)=>{
    const scores=new Map(row.all.map(r=>[r.id,{eta:r.seconds,outdoor:r.sun,driver:r.estimate?.weighted??r.sun}]));
    const byName={};
    for(const [name,rows] of Object.entries(cols)){
        const other=rows[i];
        assert.equal(when(other),when(row));
        assert.deepEqual(other.all.map(r=>[r.id,r.seconds]),row.all.map(r=>[r.id,r.seconds]));
        if(name==='leftOnly')assert.ok(other.all.every(r=>!(r.estimate?.covered>0)));
        const key=other.shade.id;
        assert.ok(scores.has(key));
        byName[name]={id:key,...scores.get(key)};
    }
    return {when:row.when,...byName};
});
const round=x=>Math.round(100*x)/100;
const metrics=['eta','outdoor','driver'];
const avg=(xs,f)=>round(xs.reduce((s,x)=>s+f(x),0)/xs.length);
const summary={};
for(const name of Object.keys(cols)){
    const fields=Object.fromEntries(metrics.map(k=>[k,avg(data,r=>r[name][k])]));
    summary[name]={...fields,changesFrom97:data.filter(r=>r[name].id!==r.v97.id).length};
}
const pairs={};
for(const [a,b] of [['v97','v98'],['v97Sedan','leftOnly'],['v97Sedan','left'],['leftOnly','left']]){
    const changed=data.filter(r=>r[a].id!==r[b].id);
    const saves=changed.filter(r=>r[b].driver<r[a].driver-.01);
    const loses=changed.filter(r=>r[b].driver>r[a].driver+.01);
    pairs[a+'-to-'+b]={changed:changed.length,lower:saves.length,higher:loses.length,
        meanDelta:Object.fromEntries(metrics.map(k=>[k,avg(data,r=>r[b][k]-r[a][k])])),
        changes:changed.map(r=>({when:r.when,...Object.fromEntries(metrics.map(k=>[k,round(r[b][k]-r[a][k])]))}))};
}
console.log(JSON.stringify({conditions:data.length,summary,pairs},null,2));
