// Local OSM line input in the same format as replay-municipal-humps.cjs.
// Retain only advisory geometry and nearby competing road segments. No traces.
const fs=require('node:fs'),assert=require('node:assert/strict');
const zones=require('../js/hump-zones')(s=>s);
const input=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const segments=[],names=[];
function eachEdge(name,line,fn){
    for(let i=1;i<line.length;i++){
        const [x,y]=line[i-1],[u,v]=line[i];
        if(!(x> -71.16&&x< -71.10&&y>42.32&&y<42.41))continue;
        const parts=Math.ceil(Math.hypot((x-u)*82300,(y-v)*111195)/20);
        if(parts>100)continue;
        const mix=j=>[x+(u-x)*j/parts,y+(v-y)*j/parts];
        for(let j=0;j<parts;j++)fn(name,...mix(j),...mix(j+1));
    }
}
function pack(id,x,y,u,v){
    return [id,Math.round(x*1e6)+71000000,Math.round(y*1e6)-42000000,
        Math.round(u*1e6)+71000000,Math.round(v*1e6)-42000000];
}
const index=new Map();
for(const [name,line] of input)eachEdge(name,line,(n,x,y,u,v)=>{
    const a=(x+u)/2,b=(y+v)/2;
    if(!zones.section(a,b,n))return;
    if(!names.includes(n))names.push(n);
    segments.push(pack(names.indexOf(n),x,y,u,v));
    const key=Math.floor(a*1000)*100000+Math.floor(b*1000);
    if(!index.has(key))index.set(key,[]);
    index.get(key).push([n,a,b]);
});
const guards=[];
for(const [name,line] of input)eachEdge(name,line,(n,x,y,u,v)=>{
    const a=(x+u)/2,b=(y+v)/2;
    const key=Math.floor(a*1000)*100000+Math.floor(b*1000);
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
        if(!index.get(key+i*100000+j)?.some(([k,p,q])=>n!==k&&Math.hypot((p-a)*82300,(q-b)*111195)<46))continue;
        guards.push(pack(names.indexOf(n),x,y,u,v));return;
    }
});
assert.equal(names.length,19);
const rows=[...new Set([...segments,...guards].map(row=>row.join(',')))].map(s=>s.split(',').map(Number));
assert(rows.length>500&&rows.length<5000);
console.log(names.length,segments.length,guards.length,rows.length);
const header='// © OpenStreetMap contributors · ODbL 1.0 · https://www.openstreetmap.org/copyright\n';
fs.writeFileSync('js/hump-corridors.js',header+'globalThis.HumpCorridors='+JSON.stringify({names,rows})+';\n');
