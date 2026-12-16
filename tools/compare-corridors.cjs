// A controlled stress test for clipped map edges. Artificial coordinates,
// not driver records. Same ordered street segments for both implementations.
'use strict';
const vm=require('node:vm'),cp=require('node:child_process');
const G=require('../js/road-network'),current=require('../js/sun-paths');
function fixture(i,clipped,blocked){
    const lat=30+i%18,lon=-110+i%21,u=1/111195,v=u/Math.cos(lat*Math.PI/180);
    const sign=i%2?1:-1,len=620+(i%30)*10,y=sign*(66+i%31);
    const coords=[[-180,0],[-88,0],[0,0],[len,0],[len+88,0],[len+180,0],[0,y],[len,y]]
        .map(([x,z])=>[lon+v*x,lat+u*z]);
    const elements=coords.map(([lon,lat],id)=>({id,lat,lon,type:'node'}));
    const way=(id,nodes,tags)=>elements.push({type:'way',id,nodes,tags:{oneway:'yes',maxspeed:'35',...tags}});
    way(1,clipped?[1,2,3,4]:[0,1,2,3,4,5],{highway:'primary'});
    way(2,blocked&&i%3===0?[3,7,6,2]:[2,6,7,3],{highway:'residential',...(blocked&&i%3===1?{access:'private'}:{})});
    if(blocked&&i%3===2)elements.push({type:'relation',id:9,tags:{type:'restriction',restriction:'no_right_turn'},
        members:[{role:'from',type:'way',ref:1},{role:'via',type:'node',ref:2},{role:'to',type:'way',ref:2}]});
    const graph=G.build({elements,version:1,savedAt:Date.now()});
    return {graph,raw:{geometry:{coordinates:coords.slice(0,6)},duration:(len+360)/10},
        light:e=>e.way===1?{glare:.85,direct:1}:{glare:.1,direct:.1}};
}
if(require.main===module){
    const context={RoadGraph:G};
    vm.runInNewContext(cp.execFileSync('git',['show','app-v1.3.95:js/sun-paths.js'],{encoding:'utf8'}),context);
    const result=[];
    for(const clipped of [false,true])for(const blocked of [false,true]){
        const counts={clipped,blocked,n:120,before:0,after:0};
        for(let i=0;i<counts.n;i++){
            const {graph,raw,light}=fixture(i,clipped,blocked);
            for(const [key,m] of [['before',context.SunPaths],['after',current]]){
                const found=m.probes(graph,raw,light,{mode:'glareFree',weight:75});
                if(found.length)counts[key]++;
            }
        }
        result.push(counts);
    }
    console.log(JSON.stringify(result,null,2));
}
module.exports={fixture};
