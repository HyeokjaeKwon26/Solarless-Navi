// Public whole-city checks. Print only totals. Optional local snapshots feed
// compare-hump-timing.cjs and must not be committed or bundled with the APK.
const fs=require('node:fs'),path=require('node:path');
const H=require('../js/speed-humps'),raw=globalThis.fetch;
const store=process.env.HUMP_VALIDATION_CACHE;
if(store)fs.mkdirSync(store,{recursive:true});
globalThis.fetch=async(url,opts)=>{
    const response=await raw(url,{...opts,headers:{Origin:'https://localhost'}});
    if(!['*','https://localhost'].includes(response.headers.get('access-control-allow-origin')))throw Error('CORS');
    return response;
};
const list=Object.keys(H.cities),results=[];
globalThis.localStorage={
    setItem(k,v){
        const id=k.slice('solarless_humps_v1_'.length),{rows,count}=JSON.parse(v);
        if(store)try{fs.writeFileSync(path.join(store,id+'.json'),v);}catch(e){console.error(id,e.code);process.exitCode=1;}
        const mode=rows[0][4]==='section'?'section':'point';
        results.push({id,mode,count,normalized:rows.length});
    },removeItem(){}
};
async function work(){
    while(list.length){
        const id=list.shift();
        try{await H.importCity(id);}
        catch(e){console.error(id,e.message);process.exitCode=1;}
    }
}
Promise.all([work(),work(),work()]).then(()=>{
    if(results.length!==Object.keys(H.cities).length)process.exitCode=1;
    console.log(JSON.stringify(results.sort((a,b)=>a.id.localeCompare(b.id)),null,2));
});
