// node tools/build-road-demand.cjs [directory-containing-ri91.json-and-ti91.json]
// Public domain source attribution, reproducibility and limitations: docs/ROAD_DEMAND_91.md.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {signature}=require('../js/road-demand');
const bounds=[-71.20,42.25,-71.03,42.40];
const root='https://gis.massdot.state.ma.us/arcgis/rest/services/Roads/';
const baseFields='OBJECTID,route_id,from_measure,to_measure,St_Name,F_F_Class,Num_Lanes,Opp_Lanes,';
const layers=[
    ['ri91','8229299cfba240b89fdbbca333db0a00','RoadInventoryYearEndFiles/FeatureServer/11','1=1','Speed_Lim,Op_Dir_SL,Oneway'],
    ['ti91','7d1b621999a94265b9a7d6516e68ca63','TrafficInventoryYearEnd/FeatureServer/1','AADT_Year IS NOT NULL','AADT,AADT_Year,AADT_Deriv,K_Factor,D_Factor']
];
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
async function get(url){
    const r=await fetch(url,{signal:AbortSignal.timeout(45000)});
    if(!r.ok)throw Error('MassDOT HTTP '+r.status);
    return Buffer.from(await r.arrayBuffer());
}
async function load(layer,local){
    const [key,item,service,filter,fields]=layer;
    const q=root+service+'/query?geometry='+bounds.join(',')+'&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outSR=4326&geometryPrecision=6&where='+encodeURIComponent(filter);
    if(!local){
        const metadata=JSON.parse(await get('https://www.arcgis.com/sharing/rest/content/items/'+item+'?f=json'));
        if(!/data is in the public domain/i.test(metadata.licenseInfo)||metadata.url!==root+service)throw Error('Review MassDOT terms and endpoint for '+item);
    }
    const raw=local?fs.readFileSync(path.join(local,key+'.json')):await get(q+'&orderByFields=OBJECTID&f=geojson&outFields='+baseFields+fields);
    const doc=JSON.parse(raw),rows=doc.features;
    if(doc.exceededTransferLimit||doc.properties?.exceededTransferLimit||!rows||rows.length<1000||rows.some(f=>!f.properties?.OBJECTID)||
        new Set(rows.map(f=>f.properties.OBJECTID)).size!==rows.length)throw Error('Invalid or partial data for '+key);
    if(!local&&JSON.parse(await get(q+'&returnCountOnly=true&f=json')).count!==rows.length)throw Error('Incomplete MassDOT response');
    console.log(key,rows.length,hash(raw));
    return rows;
}
const xy=p=>[Math.round((p[0]+71.2)*82200),Math.round((p[1]-42.25)*111195)];
function simplify(line){
    const pts=line.map(xy);
    const out=[pts[0]];
    function walk(i,j){
        let worst=1.8*1.8,m=-1;
        const [x,y]=pts[i],dx=pts[j][0]-x,dy=pts[j][1]-y;
        for(let k=i+1;k<j;k++){
            const u=pts[k][0]-x,v=pts[k][1]-y,t=Math.max(0,Math.min(1,(dx*u+dy*v)/(dx*dx+dy*dy||1)));
            const sq=(u-dx*t)**2+(v-dy*t)**2;
            if(sq>worst){m=k;worst=sq;}
        }
        if(m>=0){walk(i,m);walk(m,j);}
        else if(dx||dy)out.push(pts[j]);
    }
    walk(0,pts.length-1);
    return out;
}
const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function encode(n){
    if(!Number.isInteger(n)||n<0||n>=2**30)throw Error('invalid integer');
    let s='';
    while(n>31){s+=chars[(n&31)+32];n>>>=5;}
    return s+chars[n];
}
const delta=n=>encode(n<0?-n*2-1:n*2);
const speed=v=>Number.isInteger(v)&&v>=5&&v<=85&&v%5===0?v/5:0;
const total=p=>p.Num_Lanes>=1&&p.Num_Lanes<=6&&p.Opp_Lanes>=0&&p.Opp_Lanes<=6?p.Num_Lanes+(p.Opp_Lanes||0):0;
function volumeIndex(features){
    const index=new Map(),samples=new Map();
    for(const f of features){
        const p=f.properties,lanes=total(p);
        if(!lanes||!p.St_Name||!(p.AADT_Year>=2015&&p.AADT_Year<=2024)||
           ![1,2,3,4,6,7,9,10,11,12,14,19,20,21,23,24].includes(p.AADT_Deriv)||
           !(p.AADT>0&&p.AADT<=400000&&p.AADT/lanes<=30000)||!(p.F_F_Class>=1&&p.F_F_Class<=6))continue;
        const values=index.get(p.route_id)||[];
        values.push(p);index.set(p.route_id,values);
        // Prevent centreline fragmentation from counting one repeated daily estimate hundreds of times.
        const group=samples.get(p.F_F_Class)||new Map();
        group.set([p.route_id,p.AADT,lanes].join('|'),p.AADT/lanes);
        samples.set(p.F_F_Class,group);
    }
    const groups={};
    for(const [id,g] of samples){
        if(g.size<20)continue;
        const sorted=Array.from(g.values()).sort((a,b)=>a-b);
        const quantile=q=>Math.round(sorted[Math.floor((sorted.length-1)*q)]);
        groups[id]={p50:quantile(.5),p75:quantile(.75),n:g.size};
    }
    function find(p){
        // Same official route ID and overlapping linear measure. Never transfer
        // a parallel carriageway's traffic using a nearest-point-only join.
        const rows=index.get(p.route_id);
        if(!rows||!p.St_Name)return null;
        const span=p.to_measure-p.from_measure;
        if(!(span>0))return null;
        const byValue=new Map();
        for(const v of rows){
            if(p.St_Name!==v.St_Name||p.F_F_Class!==v.F_F_Class||total(p)!==total(v))continue;
            const share=(Math.min(p.to_measure,v.to_measure)-Math.max(p.from_measure,v.from_measure))/span;
            if(share<=0)continue;
            const k=v.AADT+'|'+v.K_Factor;
            byValue.set(k,{row:v,weight:(byValue.get(k)?.weight||0)+share});
        }
        const candidates=Array.from(byValue.values()).filter(v=>v.weight>=.65);
        return candidates.length===1?candidates[0].row:null;
    }
    return {find,groups};
}
function build(roads,traffic){
    const {find,groups}=volumeIndex(traffic);
    const tiles={};
    let roadRows=0,volumeRows=0;
    for(const {geometry,properties:p} of roads){
        const lanes=total(p);
        if(!lanes||!Number.isInteger(p.F_F_Class)||p.F_F_Class<1||p.F_F_Class>7||!p.St_Name||geometry?.type!=='LineString'||geometry.coordinates.length<2)continue;
        const name=signature(p.St_Name);
        if(!name)continue;
        const dir=p.Oneway==='FT'?1:p.Oneway==='TF'?2:0;
        const pts=simplify(geometry.coordinates);
        if(pts.length<2)continue;
        const v=find(p),k=v?.K_Factor>=4&&v.K_Factor<=20?v.K_Factor:0;
        const flags=p.F_F_Class|(lanes<<3)|(speed(p.Speed_Lim)<<7)|(speed(p.Op_Dir_SL)<<12)|(dir<<17)|(k<<19);
        const prefix=encode(name)+encode(flags)+encode(v?.AADT||0)+encode(pts.length);
        const buckets=new Set();
        let tail='';
        for(let j=1;j<pts.length;j++){
            const [a,b]=pts[j-1],[c,d]=pts[j];
            tail+=delta(c-a)+delta(d-b);
            for(let x=Math.max(0,Math.floor((Math.min(a,c)-15)/320));x<=Math.min(43,Math.floor((Math.max(a,c)+15)/320));x++){
                for(let y=Math.max(0,Math.floor((Math.min(b,d)-15)/320));y<=Math.min(52,Math.floor((Math.max(b,d)+15)/320));y++){
                    buckets.add(x+256*y);
                }
            }
        }
        for(const id of buckets){
            const [a,b]=pts[0];
            tiles[id]=(tiles[id]||'')+prefix+delta(a-320*(id%256))+delta(b-320*Math.floor(id/256))+tail;
        }
        if(buckets.size){roadRows++;if(v)volumeRows++;}
    }
    return {version:1,bounds,groups,roadRows,volumeRows,tiles};
}
async function main(){
    const [roads,traffic]=await Promise.all(layers.map(layer=>load(layer,process.argv[2])));
    const pack=build(roads,traffic);
    const output='/* MassDOT Road Inventory 2025 + Traffic Inventory 2024, public domain. See docs/ROAD_DEMAND_91.md. Generated by tools/build-road-demand.cjs. */\n'+
        '(function(root){const data='+JSON.stringify(pack)+';if(typeof module==="object"&&module.exports)module.exports=data;else root.RoadDemandData=data;})(globalThis);\n';
    const compressed=zlib.deflateRawSync(output).length;
    console.log(pack.groups,{roads:pack.roadRows,volume:pack.volumeRows,tiles:Object.keys(pack.tiles).length,bytes:output.length,compressed,sha256:hash(output)});
    if(pack.volumeRows<1000||pack.roadRows<5000||compressed>550000)throw Error('Check output coverage / size');
    for(const dir of ['js','www/js'])fs.writeFileSync(path.join(__dirname,'..',dir,'road-demand-data.js'),output);
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={build,speed,volumeIndex};
