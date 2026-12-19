'use strict';
// One factor at a time, using the same observer as the driver review. No GPS inputs.
const assert=require('node:assert/strict');
global.CanopyLight=require('../js/canopy-light');
const shade=require('../js/shade-exposure');
const grid={regions:[{west:-72,south:42,w:512,h:512}],side:512,step:6,dx:13700,dy:18532};
const changes={
    roofLower:{roof:-2},roofTaller:{roof:2},winter:{month:1},
    lowSeat:{eye:1.1},highSeat:{eye:2.3},poorAccuracy:{accuracy:15},
    east3m:{x:3},north3m:{y:3},cloud:{beam:45}
};
function run({tree,altitude,offset,height},{month=7,roof=0,eye=1.5,accuracy=4,x=0,y=0,beam=600}={}){
    const read=(id,i,j)=>{
        const obstacle=i>=87&&i<=94&&j>=77&&j<=82;
        return {measured:true,z:0,roof:!tree&&obstacle?height+roof:0,tree:tree&&obstacle?height:0};
    };
    const p=shade.probe(read,grid,-72+(80.5+x/6)/grid.dx,42+(80.5+(y+offset)/6)/grid.dy,
        90,{altitude,azimuth:90},eye,'left',month,0,null,{accuracy});
    // Keep source uncertainty separate from the amount of light available.
    return {blocked:p.blocked,hold:p.boundary||p.uncertain,attenuation:beam*p.blocked};
}
const rows=[];
for(const tree of [false,true])for(const altitude of [5,10,15,25,35])
for(let offset=-24;offset<=24;offset+=2)for(let height=5;height<=30;height+=.5)
    rows.push({tree,altitude,offset,height});
const out={synthetic:rows.length};
for(const [key,edit] of Object.entries(changes)){
    const a=out[key]={n:0,creditChanged:0,attenuationChanged:0,withheld:0};
    for(const r of rows){
        if((edit.roof&&r.tree)||(edit.month&&!r.tree))continue;
        const b=run(r),c=run(r,edit);
        a.n++;a.creditChanged+=+(b.blocked!==c.blocked);
        a.attenuationChanged+=+(b.attenuation!==c.attenuation);a.withheld+=+!!c.hold;
        if(edit.accuracy)assert.equal(c.blocked,0);
        if(edit.roof<0)assert(c.blocked<=b.blocked);
        if(edit.roof>0)assert(c.blocked>=b.blocked);
    }
}
assert.equal(out.cloud.creditChanged,0);
assert(out.winter.creditChanged>0 && out.north3m.creditChanged>0 && out.highSeat.creditChanged>0);
console.log(JSON.stringify(out,null,2));
