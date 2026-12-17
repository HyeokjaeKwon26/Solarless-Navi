// Public USGS 3DEP EPT. Cache raw inputs outside git and retry only missing nodes.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base='https://usgs-lidar-public.s3.amazonaws.com/MA_CentralEastern_1_2021/';
const dest=path.resolve(process.argv[2]||'dist-release/shade98/ept');
const boxes=[[-71.19,42.22,-71.04,42.41],[-71.68,42.23,-71.59,42.34]];
fs.mkdirSync(dest,{recursive:true});
async function get(key,type){
    const name=key+(type==='data'?'.laz':'.json'),file=path.join(dest,name);
    if(!fs.existsSync(file)){
        for(let i=0;i<5;i++)try{
            const r=await fetch(base+(type?'ept-'+type+'/':'')+name,{signal:AbortSignal.timeout(30000)});
            if(!r.ok)throw Error(r.status+' '+name);
            const bytes=Buffer.from(await r.arrayBuffer());
            if(type==='data')assert.equal(bytes.toString('ascii',0,4),'LASF');else JSON.parse(bytes);
            fs.writeFileSync(file,bytes);
            break;
        }catch(e){if(i===4)throw e;await new Promise(resolve=>setTimeout(resolve,1200*(i+1)));}
    }
    return type==='data'?fs.statSync(file).size:JSON.parse(fs.readFileSync(file));
}
async function run(){
    const {bounds}=await get('ept',''),nodes=[];
    const lat=y=>Math.atan(Math.sinh(y/6378137))*180/Math.PI,lon=x=>x/111319.49079327357;
    function inside(k){
        const [depth,i,j,h]=k.split('-').map(Number);
        if(depth>9)return false;
        const span=(bounds[3]-bounds[0])/(2**depth);
        const x=bounds[0]+i*span,y=bounds[1]+j*span,z=bounds[2]+h*span;
        return z<=350&&z+span>=-30&&boxes.some(([a,b,c,d])=>lon(x+span)>=a&&lon(x)<=c&&lat(y+span)>=b&&lat(y)<=d);
    }
    async function walk(k){
        const table=await get(k,'hierarchy');
        for(const [key,n] of Object.entries(table))if(inside(key)){
            if(n===-1&&key!==k)await walk(key);
            else if(n>0)nodes.push([key,n]);
        }
    }
    await walk('0-0-0-0');
    console.log('nodes',nodes.length);
    let i=0,bytes=0;
    async function task(){
        while(i<nodes.length){
            const [key]=nodes[i++];
            const size=await get(key,'data');
            bytes+=size;
            if(i%500===0)console.log(i,bytes);
        }
    }
    await Promise.all(Array.from({length:6},task));
    fs.writeFileSync(path.join(dest,'index.json'),JSON.stringify({base,boxes,nodes:nodes.sort()}));
    console.log('complete',nodes.length,bytes);
}
run().catch(e=>{console.error(e);process.exitCode=1;});
