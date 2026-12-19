// Build only from the public, pinned shade-world-v1 rasters, never from trip logs.
'use strict';
const fs=require('node:fs'), path=require('node:path'),zlib=require('node:zlib');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const source='dist-release/shade99/verified-tiles',dest='dist-release/shade101/assets';
const tile=512,coarse=128,step=6,scale=4,bin=24,dirs=24,area=coarse*coarse;
const rad=Math.PI/180,limits=[0,4,6,8,10,12,14,16,18,20,24,28,32,36,45];
const palette=new Float64Array(limits.map(n=>Math.tan(n*rad)));
function readRegion(index,id){
    const {w,h}=index.regions[id];
    const field=new Uint8Array(w*h),code=new Uint8Array(w*h),ground=new Uint8Array(w*h);
    for(const [key,entry] of Object.entries(index.entries)){
        const [region,x,y]=key.split('-').map(Number);
        if(region!==id)continue;
        const data=fs.readFileSync(path.join(source,'shade-'+key+'.bin'));
        assert.equal(data.length,entry[0]);assert.equal(hash(data),entry[1]);
        const n=tile*tile,b=zlib.inflateSync(data,{maxOutputLength:n*2+n/4});
        assert.ok(b.length===n*2+n/8||b.length===n*2+n/4);
        for(let j=0;j<tile&&j+tile*y<h;j++)for(let i=0;i<tile&&i+tile*x<w;i++){
            const k=j*tile+i,p=(tile*y+j)*w+tile*x+i;
            field[p]=b[k];code[p]=b[n+k];ground[p]=b[n*2+(k>>3)]>>(k&7)&1;
        }
    }
    return {field,ground,code,w,h};
}
// Height differences cancel the regional z0 datum. Group into 24 m blocks.
function prepare(grid){
    const {field,ground,code,w,h}=grid;
    const width=Math.ceil(w/scale),height=Math.ceil(h/scale);
    const floors=new Uint16Array(width*height),eyes=new Float32Array(width*height),tops=new Int16Array(width*height);
    const heights=[];
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const p=y*width+x;
        let top=0,partial=false;
        heights.length=0;
        for(let j=0;j<scale;j++)for(let i=0;i<scale;i++){
            const u=x*scale+i,v=y*scale+j,k=v*w+u,c=code[k];
            if(u>=w||v>=h||!field[k]){partial=true;continue;}
            if(ground[k])heights.push(2*field[k]);
            if(c>=101&&c<=124)partial=true;
            if(c>=4)top=Math.max(top,2*field[k]+(c>=132?c-128:c));
        }
        tops[p]=partial?-1:top;
        if(heights.length>=4){
            heights.sort((a,b)=>a-b);
            floors[p]=heights[0];
            eyes[p]=heights[heights.length>>1]+1.5;
        }
    }
    // Pixel-to-pixel displacement relative to the two block centres is bounded
    // by 24 * sqrt(2) m, plus 2.5 m for the current eye/left/right offsets.
    const radius=37,stencil=[];
    for(let j=-15;j<=15;j++)for(let i=-15;i<=15;i++){
        const r=bin*Math.hypot(i,j);
        if(r<72-radius||r>300+radius)continue;
        const centre=Math.atan2(i,j)/rad;
        const margin=Math.asin(Math.min(1,radius/r))/rad+7.5;
        stencil.push({i,j,inv:1/Math.max(72,r-radius),offset:j*width+i,
            first:Math.ceil((centre-margin)/15)+24,last:Math.floor((centre+margin)/15)+24});
    }
    const rays=[];
    for(let d=0;d<dirs;d++)for(const extra of [-5,0,5]){
        const a=(d*15+extra)*rad,cells=[];
        let previous=-1;
        for(let k=13;k<=50;k++){
            const dx=Math.floor(2+Math.sin(a)*k),dy=Math.floor(2+Math.cos(a)*k);
            const offset=dy*w+dx;
            if(previous===offset)continue;
            previous=offset;
            cells.push({dx,dy,offset,inv:1/(k*step)});
        }
        rays.push(cells);
    }
    return {...grid,width,height,tops,floors,eyes,stencil,rays};
}
const median=(a,b,c)=>a+b+c-Math.max(a,b,c)-Math.min(a,b,c);
function render(region,tx,ty){
    const {width,height,w,h,field,code,tops,floors,eyes,stencil,rays}=region;
    const data=Buffer.alloc(area*dirs*1.5,255);
    const bound=new Float64Array(dirs),roofs=new Float64Array(3),trees=new Float64Array(3);
    let valid=0,finite=0,tree=0,roof=0,cells=0;
    for(let y=ty*coarse;y<Math.min(height,(ty+1)*coarse);y++)
    for(let x=tx*coarse;x<Math.min(width,(tx+1)*coarse);x++){
        const p=y*width+x,eye=eyes[p],floor=floors[p];
        if(!eye)continue;
        const u=x*scale,v=y*scale,origin=v*w+u,idx=(y%coarse)*coarse+(x%coarse);
        bound.fill(0);
        for(const s of stencil){
            const top=x+s.i<0||x+s.i>=width||y+s.j<0||y+s.j>=height?-1:tops[p+s.offset];
            if(top>=0&&top<=floor)continue;
            const slope=top<0?Infinity:(top-floor)*s.inv;
            for(let k=s.first;k<=s.last;k++)if(slope>bound[k%dirs])bound[k%dirs]=slope;
        }
        let observed=false;
        for(let d=0;d<dirs;d++){
            let usable=true;
            for(let j=0;j<3;j++){
                let firstR=0,secondR=0,firstT=0,secondT=0,n=0;
                const line=rays[d*3+j];
                for(const cell of line){
                    const k=origin+cell.offset,c=code[k];
                    if(u+cell.dx<0||u+cell.dx>=w||v+cell.dy<0||v+cell.dy>=h||
                        !field[k]||(c>=101&&c<=124))continue;
                    n++;
                    if(c<4)continue;
                    const slope=(field[k]*2+(c>=132?c-128:c)-eye-2.5)*cell.inv;
                    if(c>=132){
                        if(slope>firstR){secondR=firstR;firstR=slope;}else if(slope>secondR)secondR=slope;
                    }else if(slope>firstT){secondT=firstT;firstT=slope;}
                    else if(slope>secondT)secondT=slope;
                }
                if(n<line.length*.8){usable=false;break;}
                roofs[j]=secondR;trees[j]=secondT;
            }
            if(!usable)continue;
            const r=Math.min(14,Math.floor(Math.atan(median(roofs[0],roofs[1],roofs[2]))/rad));
            const t=Math.min(14,Math.floor(Math.atan(median(trees[0],trees[1],trees[2]))/rad));
            data[d*area+idx]=(r<<4)|t;
            let a=0;
            while(a<15&&palette[a]<bound[d])a++;
            const byte=dirs*area+(d>>1)*area+idx,bits=(d%2)*4;
            data[byte]=(data[byte]&~(15<<bits))|(a<<bits);
            if(a<15)finite++;
            if(r>0)roof++;
            if(t>0)tree++;
            valid++;observed=true;
        }
        if(observed)cells++;
    }
    return {data,stats:{cells,valid,finite,tree,roof}};
}
function split(data,k){
    const b=Buffer.alloc(area*12);
    for(let i=0;i<8;i++){
        const d=(k*8+i+20)%24;
        data.copy(b,i*area,d*area,(d+1)*area);
        if(i%2===0){
            const p=dirs*area+(d>>1)*area;
            data.copy(b,(8+(i>>1))*area,p,p+area);
        }
    }
    return b;
}
function buildRegion(id,index){
    const region=prepare(readRegion(index,id)),r=index.regions[id],entries={};
    const stats={id,name:r.name,tiles:0,bytes:0,cells:0,valid:0,finite:0,tree:0,roof:0};
    for(const key of Object.keys(index.entries)){
        const [n,x,y]=key.split('-').map(Number);
        if(id!==n)continue;
        const {data,stats:s}=render(region,x,y);
        if(!s.valid)continue;
        for(let k=0;k<3;k++){
            const group=split(data,k),g=key+'-'+k;
            if(group.every(x=>x===255))continue;
            const b=zlib.deflateSync(group,{level:7});
            assert.ok(b.length<=170000,'over budget '+g+' '+b.length);
            fs.writeFileSync(path.join(dest,'horizon-'+g+'.bin'),b);
            entries[g]=[b.length,hash(b)];
            stats.bytes+=b.length;stats.tiles++;
        }
        for(const k in s)stats[k]+=s[k];
    }
    console.log(stats.id,stats.name,stats.tiles,stats.bytes,stats.valid);
    return {entries,stats};
}
function install(manifest){
    const template=fs.readFileSync('tools/shade101/runtime.js','utf8');
    assert.ok(template.includes('/*catalog*/null'));
    const text=template.replace('/*catalog*/null',()=>JSON.stringify(manifest));
    for(const base of ['js','www/js'])fs.writeFileSync(path.join(base,'shade-horizon.js'),text);
}
const {Worker,isMainThread,parentPort,workerData}=require('worker_threads');
async function main(){
    require('../../js/shade-index.js');
    const raw=fs.readFileSync(path.join(source,'shade.json')),index=JSON.parse(raw);
    assert.deepEqual(index,global.ShadeIndex);
    assert.equal(index.tag,'shade-world-v1');assert.equal(index.step,step);assert.equal(index.side,tile);
    const origin=fs.readFileSync(path.join(source,'sources.json'));
    assert.equal(hash(origin),index.provenanceSha256);
    fs.mkdirSync(dest,{recursive:true});
    const manifest={tag:'shade-horizon-v1',source:index.tag,provenance:index.provenanceSha256,entries:{}};
    const detail=[],results=[];
    let next=0;
    async function run(){
        while(next<index.regions.length){
            const id=next++;
            results[id]=await new Promise((resolve,reject)=>{
                const job=new Worker(__filename,{workerData:{id,index}});
                job.once('message',resolve);
                job.once('error',reject);
                job.once('exit',status=>{if(status)reject(Error('Worker exit '+status));});
            });
        }
    }
    await Promise.all(Array.from({length:4},run));
    for(const result of results){
        detail.push(result.stats);
        Object.assign(manifest.entries,result.entries);
    }
    const metadata={...manifest,algorithm:'SolarLess Navi 24 m directional derivative, v1, 2026-12-18',
        sourceHash:hash(raw),attribution:'Original data credits and licences follow. Sources unchanged. See docs/LIDAR_101.md.',
        regions:index.regions,stats:detail,sourceUrl:'https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+index.tag+'/sources.json'};
    fs.writeFileSync(path.join(dest,'horizon.json'),JSON.stringify(metadata,null,2)+'\n');
    if(process.argv.includes('--install'))install(manifest);
    console.log(Object.keys(manifest.entries).length,Math.max(...Object.values(manifest.entries).map(x=>x[0])));
}
if(require.main===module){
    if(isMainThread)main();
    else parentPort.postMessage(buildRegion(workerData.id,workerData.index));
}
module.exports={prepare,render,split,limits,install,main};
