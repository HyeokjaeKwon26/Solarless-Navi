// Join vetted regional releases. No implicit directory scans, credentials or field logs.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const z=require('node:zlib'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const bytes=512*512,plane=bytes/8;
function inspect(b,entry,allowUpdate){
    assert.equal(b.length,entry[0]);assert.equal(hash(b),entry[1]);assert.ok(b.length<=1200000);
    const raw=z.inflateSync(b,{maxOutputLength:bytes*2+2*plane});
    assert.ok(raw.length===bytes*2+plane||(allowUpdate&&raw.length===bytes*2+2*plane));
    const stats={measured:0,trees:0,roofs:0,unknown:0,updated:0};
    for(let i=0;i<bytes;i++){
        const c=raw[bytes+i];
        if(raw[bytes*2+(i>>3)]&(1<<(i&7))){assert.ok(raw[i]);stats.measured++;}
        if(raw[bytes*2+plane+(i>>3)]&(1<<(i&7)))stats.updated++;
        if(!raw[i]||c<2)continue;
        if(c>=4&&c<=100)stats.trees++;
        else if(c>=132&&c<=228)stats.roofs++;
        else if(c>=101&&c<=124)stats.unknown++;
        else throw Error('Invalid height code '+c);
    }
    assert.ok(stats.measured>0);return stats;
}
function validate(r){
    assert.ok([r.west,r.south,r.w,r.h,r.dx,r.dy,r.z0??-10].every(Number.isFinite));
    assert.ok(Number.isInteger(r.w)&&Number.isInteger(r.h)&&r.w>0&&r.h>0);
    assert.ok(r.west>=-180&&r.south>=-90&&r.dx>0&&r.dy>0&&r.west+r.w/r.dx<=180&&r.south+r.h/r.dy<=90);
    assert.ok(Math.abs(111195/r.dy-6)<.15&&Math.abs(111195*Math.cos((r.south+r.h/r.dy/2)*Math.PI/180)/r.dx-6)<.3);
}
function merge(base='dist-release/shade99',tag='shade-world-v1',install=false){
    assert.match(tag,/^shade-world-v[0-9]+(?:-[0-9a-f]+)?$/);
    const output=path.join(base,'assets');
    fs.mkdirSync(output,{recursive:true});
    const index={tag,step:6,side:512,regions:[],entries:{}};
    const source={},counts=[],inputs=[];
    for(const group of ['ma','us','intl']){
        const from=path.join(base,group,'assets');
        const meta=JSON.parse(fs.readFileSync(path.join(from,'shade.json')));
        assert.equal(meta.step,6);assert.equal(meta.side,512);
        assert.ok(meta.regions.length>0&&Object.keys(meta.entries).length>0);
        if(group==='ma'){
            index.dx=meta.dx;index.dy=meta.dy;
            assert.equal(meta.canopyUpdate.municipality,'Cambridge');
            assert.equal(meta.canopyUpdate.license,'PDDL 1.0');
            assert.equal(meta.regions.length,2);
            assert.equal(Object.keys(meta.entries).length,47);
        }
        const offset=index.regions.length;
        const american=group==='us'?JSON.parse(fs.readFileSync(path.join(base,group,'sources.json'))):null;
        source[group]={hash:meta.hash,source:meta.source,canopy:meta.canopyUpdate};
        for(const [id,v] of meta.regions.entries()){
            const r={...v,dx:v.dx||meta.dx,dy:v.dy||meta.dy};
            validate(r);
            if(group==='ma')Object.assign(r,{name:['Greater Boston','Central MA'][id],acquisition:'2021',source:meta.source});
            if(group==='intl'){
                assert.ok(r.license&&r.attribution&&r.licenseUrl?.startsWith('https://'));
                const first=meta.stats[id].inputs[0];
                r.acquisition=String(first.captureYear||first.captureStart||first.projectCaptureStart||'');
            }
            const ref=r.acquisition?.match(/NOAA InPort (\d+)/);
            if(ref)Object.assign(r,{attribution:'NOAA Digital Coast · InPort '+ref[1],licenseUrl:'https://www.fisheries.noaa.gov/inport/item/'+ref[1]});
            assert.match(r.acquisition,/^(19|20)\d\d/);
            if(american)assert.deepEqual(american[id].region,v);
            inputs.push({...r,records:meta.stats[id],group,files:american?.[id].sources});
            // Keep credits and geographic bounds in the APK. Raw file lists live with the data.
            const {west,south,w,h,dx,dy,z0,name,attribution,licenseUrl,license,acquisition}=r;
            index.regions.push({west,south,w,h,dx,dy,z0,name,attribution,licenseUrl,license,acquisition,group});
            counts.push({name,group,tiles:0,compressed:0,measured:0,trees:0,roofs:0,unknown:0,updated:0});
        }
        for(const k of Object.keys(meta.entries).sort()){
            assert.match(k,/^\d+-\d+-\d+$/);
            const [id,x,y]=k.split('-').map(Number),r=meta.regions[id];
            assert.ok(r&&x*512<r.w&&y*512<r.h);
            const b=fs.readFileSync(path.join(from,'shade-'+k+'.bin')),stats=inspect(b,meta.entries[k],group==='ma'&&id===0);
            const key=[id+offset,x,y].join('-'),c=counts[id+offset];
            c.tiles++;c.compressed+=b.length;
            for(const f of Object.keys(stats))c[f]+=stats[f];
            index.entries[key]=meta.entries[k];
            fs.writeFileSync(path.join(output,'shade-'+key+'.bin'),b);
        }
    }
    assert.ok(counts.every(c=>c.measured&&c.tiles));
    assert.ok(counts[0].updated>0);
    const total=Object.fromEntries(Object.keys(counts[0]).slice(2).map(k=>[k,counts.reduce((s,c)=>s+c[k],0)]));
    assert.ok(total.tiles<900&&total.compressed<180000000);
    const sourceDoc=JSON.stringify({source,inputs,counts,total},null,2)+'\n';
    assert.ok(Buffer.byteLength(sourceDoc)<10000000&&!/([A-Z]:[\\/]|\.codex-attachments|dist-release|[\\/]Users[\\/])/i.test(sourceDoc.replaceAll('https://','')));
    index.provenanceSha256=hash(sourceDoc);
    fs.writeFileSync(path.join(output,'sources.json'),sourceDoc);
    fs.writeFileSync(path.join(output,'shade.json'),JSON.stringify(index,null,2)+'\n');
    const summary=JSON.stringify({tag,counts,total},null,2)+'\n';
    fs.writeFileSync(path.join(base,'summary.json'),summary);
    if(install){
        fs.writeFileSync('docs/data/shade-coverage-1.3.99.json',summary);
        const js='// Regional LiDAR. See the pinned release sources.json for attribution and inputs.\nglobalThis.ShadeIndex='+JSON.stringify(index)+';\n';
        for(const mirror of ['js','www/js'])fs.writeFileSync(mirror+'/shade-index.js',js);
    }
    console.log(tag,index.regions.length,total);return index;
}
module.exports={merge,inspect,validate,hash};
if(require.main===module)merge(process.env.SHADE_WORK,process.env.SHADE_TAG,process.argv.includes('--install'));
