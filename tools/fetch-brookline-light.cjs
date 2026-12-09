const fs=require('fs'),path=require('path');
const work=path.resolve(process.argv[2]||'dist-release/precision54');
const base='https://usgs-lidar-public.s3.amazonaws.com/MA_CentralEastern_1_2021/',dest=path.join(work,'ept');fs.mkdirSync(dest,{recursive:true});
async function load(key,folder){
 let f=path.join(dest,key+(folder==='ept-data'?'.laz':'.json'));
 if(!fs.existsSync(f)){
  for(let i=0;i<3;i++)try{
   const r=await fetch(base+folder+'/'+path.basename(f),{signal:AbortSignal.timeout(20000)});
   if(!r.ok)throw Error(r.status);let bytes=Buffer.from(await r.arrayBuffer());if(folder==='ept-data'&&bytes.toString('ascii',0,4)!=='LASF')throw Error('LAS');
   fs.writeFileSync(f,bytes);break;
  }catch(e){if(i===2)throw e;await new Promise(r=>setTimeout(r,2000));}
 }
 if(folder!=='ept-data')return JSON.parse(fs.readFileSync(f));
 return fs.statSync(f).size;
}
function within(key){
 const [d,x,y,z]=key.split('-').map(Number),w=165432/2**d;
 const x0=-8020239+w*x,y0=5144835+w*y,z0=-82144+z*w;
 if(z0>190||z0+w< -20)return false;
 const lon=x0/111319.49079327357,lat=(Math.atan(Math.exp(y0/6378137))*2-Math.PI/2)*180/Math.PI;
 const dy=w*.739/111195,dx=w/111319;
 if(lon+dx< -71.153||lon> -71.119)return false;
 const center=L=>42.33603+(L+71.15081)*.211;
 return lat+dy>center(lon)-.00225&&lat<center(lon+dx)+.00225;
}
let nodes=[];
async function walk(key){
 const h=await load(key,'ept-hierarchy');
 for(let [id,n] of Object.entries(h))if(within(id)){
  if(n<0)await walk(id);else if(n>0)nodes.push([id,n]);
 }
}
(async()=>{await walk('0-0-0-0');
 let levels={};for(let [id,n] of nodes){let l=id.split('-')[0];levels[l]??=[0,0];levels[l][0]++;levels[l][1]+=n;}
 console.log(levels);fs.writeFileSync(path.join(work,'nodes.json'),JSON.stringify(nodes));
 let todo=nodes.filter(([id])=>+id.split('-')[0]<=10),bytes=0;
 async function job(){while(todo.length){let [key]=todo.shift();bytes+=await load(key,'ept-data');}}
 await Promise.all(Array.from({length:4},job));console.log('bytes',bytes);
})();