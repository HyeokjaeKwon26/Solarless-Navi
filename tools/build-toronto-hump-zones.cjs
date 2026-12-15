// Derived from Toronto's Traffic Calming Database and Centreline Intersection.
// Contains information licensed under the Open Government Licence – Toronto.
const fs=require('node:fs'),assert=require('node:assert/strict');
async function read(id,fields){
    const out=[];
    for(let offset=0;offset<100000;){
        const url='https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/datastore_search?'+
            new URLSearchParams({resource_id:id,limit:5000,offset,fields,sort:'_id asc'});
        const {result}=await (await fetch(url,{signal:AbortSignal.timeout(30000)})).json();
        assert(result?.records?.length);
        out.push(...result.records);offset=out.length;
        if(offset===result.total)return out;
    }
    throw Error('Unexpected size');
}
(async()=>{
    const roads=await read('36971a14-e910-47d4-832f-152e69e99ef7',
        'intersection1Id,intersection2Id,status,streetName,numSpeedBumps,numSpeedCushions,numSpeedHumps');
    const locations=await read('17eb3392-518c-490e-b968-81912b07af81','INTERSECTION_ID,geometry,DATE_EXPIRY');
    const points=new Map();
    for(const x of locations){
        if(+String(x.DATE_EXPIRY).slice(0,4)<2100||!x.geometry)continue;
        const g=JSON.parse(x.geometry);
        if(g?.type==='Point')points.set(String(x.INTERSECTION_ID),g.coordinates.slice(0,2).map(n=>Math.round(n*1e5)));
    }
    const rows=[];
    for(const r of roads){
        if(r.status!=='Completed'||!(Number(r.numSpeedBumps)+Number(r.numSpeedHumps)+Number(r.numSpeedCushions)>0))continue;
        const a=points.get(String(r.intersection1Id)),b=points.get(String(r.intersection2Id));
        if(!a||!b||!r.streetName||[a,b].some(([x,y])=>!(x>-79800e2&&x<-79000e2&&y>43400e2&&y<43900e2)))continue;
        const length=Math.hypot((a[0]-b[0])*.8,(a[1]-b[1])*1.11);
        if(length>=35&&length<=1800)rows.push([r.streetName,...a,...b]);
    }
    console.log(roads.length,locations.length,rows.length);
    assert(rows.length>300&&rows.length<=3000);
    fs.writeFileSync('js/toronto-zones.js','// Contains information licensed under the Open Government Licence – Toronto.\nglobalThis.TorontoZones='+JSON.stringify(rows)+';\n');
})().catch(e=>{console.error(e);process.exitCode=1});
