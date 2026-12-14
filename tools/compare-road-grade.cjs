// Local reconstruction audit for a precise validation ZIP. Never output coordinates.
'use strict';
const fs=require('node:fs'),vm=require('node:vm'),cp=require('node:child_process'),path=require('node:path');
const G=require('../js/grade-tiles'),S=require('../js/scene-shadow');
const current=require('../js/road-terrain');
const baseline='bb64476292ee78f81d0fc284af8cbcc8585d4273';
function version(ref){
    const context=vm.createContext({fflate:require('fflate'),RoadTerrain:current});
    for(const name of ['road-terrain','road-light']){
        const file='js/'+name+'.js';
        vm.runInContext(ref?cp.execFileSync('git',['show',ref+':'+file],{encoding:'utf8'}):
            fs.readFileSync(path.resolve(__dirname,'..',file),'utf8'),context,{timeout:2000});
    }
    return context;
}
function build(trip,dir){
    require('../js/grade-index');require('../js/road-terrain-index');
    global.fflate=require('fflate');
    const load=(folder,name,entry)=>{
        if(!entry)return null;
        const b=fs.readFileSync(path.join(dir,folder,name));
        if(b.length!==entry[0]||require('node:crypto').createHash('sha256').update(b).digest('hex')!==entry[1])
            throw Error('Mismatched terrain file');
        return b;
    };
    const before=version(baseline),after=version(),routes=[];
    for(const [index,r] of trip.routes.entries()){
        const line=r.coordinates,axis=[0],roads={},dem={};
        if(!line?.length||line.length<2)continue;
        for(const [i,[x,y]] of line.entries()){
            const grid=G.position(x,y)?.key;
            const key=Math.floor((x+72)*40+1e-10)+'-'+Math.floor((43-y)*40+1e-10);
            if(RoadTerrainIndex.entries[key])roads[key]??=load('terrain-assets','road-'+key+'.bin',RoadTerrainIndex.entries[key]);
            if(grid)dem[grid]??=load('dem','dem-'+grid+'.bin',GradeIndex.entries[grid]);
            if(i)axis.push(axis.at(-1)+S.calculateDistanceMeters(line[i-1][1],line[i-1][0],y,x));
        }
        const length=axis.at(-1);
        if(!Object.keys(roads).length||!(length>0))continue;
        function pos(d){
            let i=1,hi=line.length-1;
            while(i<hi){const j=(hi+i)>>1;if(axis[j]<d)i=j+1;else hi=j;}
            return line[i-1].map((v,k)=>v+(line[i][k]-v)*(d-axis[i-1])/(axis[i]-axis[i-1]||1));
        }
        const profiles=[before,after].map(ctx=>{
            const read=ctx.RoadTerrain.reader(roads),fine=G.reader(dem);
            return d=>ctx.RoadLight.resolveSurface(pos,d,length,[],fine,null,read).surface;
        });
        const samples=[];
        for(const r of trip.rows){
            if(!r.valid||r.route!==index||!Number.isFinite(r.progress)||r.progress<0)continue;
            const d=Math.min(length,r.progress),[a,b]=profiles.map(f=>f(d));
            if(a?.source!=='road1'||b?.source!=='road1'||![a.pitch,b.pitch,a.half].every(Number.isFinite)||a.half!==b.half)continue;
            samples.push([d,a.half,a.pitch,b.pitch]);
        }
        if(samples.length)routes.push({axis,line,samples});
    }
    return routes;
}
function grade(trip,dir){
    const routes=build(trip,dir);
    if(!routes.length)return {matched:0};
    const result=cp.execFileSync(process.env.PYTHON||'python',[path.join(__dirname,'grade-reference.py'),path.join(dir,'terrain-work')],
        {input:JSON.stringify(routes),encoding:'utf8',timeout:120000});
    return JSON.parse(result);
}
module.exports={grade};
