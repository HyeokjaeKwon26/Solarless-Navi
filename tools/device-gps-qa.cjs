// Synthetic stress tests with a known starting carriageway, no user locations.
// The scenario mix is deliberately balanced. This is not an on-road success rate.
// Run from the project root with app-v1.3.108 available in the local Git history.
'use strict';
const assert=require('node:assert/strict');
const {source108,load108}=require('./device-conditions.cjs');
const G=require('../js/road-network'),D=require('../js/device-routing'),M=require('../js/moving-recovery');

function fixture(type,heading,latitude=40){
    const angle=heading*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
    const xy=(x,y)=>[(x*sin+y*cos)/(111195*Math.cos(latitude*Math.PI/180)),latitude+(x*cos-y*sin)/111195];
    const node=(id,x,y)=>{const [lon,lat]=xy(x,y);return {type:'node',id,lon,lat};};
    const way=(id,nodes,tags={})=>({type:'way',id,nodes,tags:{name:'Test '+id,highway:'residential',...tags}});
    const elements=[node(1,-90,0),node(2,0,0),node(3,150,0),node(4,0,80),node(5,0,-80),
        way(10,[1,2]),way(20,[2,3],type==='reverse'?{oneway:'-1'}:{})];
    if(type==='parallel')elements.push(node(6,-90,3),node(7,150,3),way(30,[6,7]));
    else if(type==='bridge')elements.push(way(30,[4,5],{layer:1,bridge:'yes'}));
    else if(type==='fork')elements.push(node(6,140,40),way(30,[2,6]));
    else elements.push(way(30,[4,2,5]));
    if(type==='blocked')elements.push({type:'relation',id:100,tags:{type:'restriction',restriction:'no_straight_on'},
        members:[{role:'from',type:'way',ref:10},{role:'to',type:'way',ref:20},{role:'via',type:'node',ref:2}]});
    const pack={version:1,savedAt:Date.now(),bounds:[latitude-.01,-.01,latitude+.01,.01],elements};
    const query=(x,y,speed,err)=>{
        const recovery=M.create();
        let at;
        for(let i=0;i<4;i++){
            at=1000+500*i;
            const [lng,lat]=xy(x-(3-i)*speed/7.2,y+err*(3-i)/24);
            recovery.observe({lng,lat,heading:(heading+err+360)%360,accuracy:type==='inaccurate'?16:4,
                at,speed});
        }
        const track=recovery.request(type==='stale'?at+4000:at)?.track;
        return [xy(x,y),xy(120,0),{track,heading:(heading+err+360)%360}];
    };
    return {query,pack};
}

function run(){
    const before=load108(source108()),oldG=before('road-network'),oldD=before('device-routing');
    let seed=1902;
    const rand=()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296);
    const results={};
    for(const type of ['ordinary','approach','depart','parallel','bridge','fork','reverse','blocked','stale','inaccurate']){
        const counts=results[type]={queries:0,oldReady:0,newReady:0,losses:0};
        for(let i=0;i<10;i++){
            const heading=rand()*360;
            const {pack,query}=fixture(type,heading,rand()*110-55);
            const g=G.build(pack,Date.now(),{device:true}),old=oldG.build(pack,Date.now(),{device:true});
            for(let j=0;j<100;j++){
                const x=type==='ordinary'?-30+rand()*10:(['depart','blocked','fork'].includes(type)?1:-1)*(.9+2.7*rand());
                const y=type==='parallel'?1.5:(.85+rand()*.8)*(rand()>.5?1:-1);
                const args=query(x,y,23+rand()*34,16*rand()-8);
                const ref=oldD.plan(old,...args),candidate=D.plan(g,...args);
                counts.queries++;
                if(ref)counts.oldReady++;
                if(ref&&!candidate)counts.losses++;
                if(candidate){
                    counts.newReady++;
                    const line=candidate.routes[0].geometry.coordinates;
                    assert(Math.abs((G.bearing(line[0],line[1])-heading+540)%360-180)<1);
                    assert(G.distance(line[0],args[0])<2);
                    assert(G.distance(line.at(-1),args[1])<.01);
                }
            }
        }
        assert.equal(counts.losses,0,type);
        if(['ordinary','approach','depart'].includes(type))assert(counts.newReady>900,type);
        else assert.equal(counts.newReady,0,type);
    }
    return results;
}
module.exports={fixture,run};
if(require.main===module)console.log(JSON.stringify(run(),null,2));
