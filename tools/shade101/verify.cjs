// Offline rebuild check. Validate every published sector against the runtime reader.
'use strict';
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const crypto=require('node:crypto'),assert=require('node:assert/strict');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
global.fflate=require('fflate');
require('../../js/shade-index.js');
global.ShadeExposure=require('../../js/shade-exposure.js');
const H=require('../../js/shade-horizon.js'),{limits}=require('./build.cjs');
const directory=process.argv.slice(2).find(s=>!s.startsWith('--'))||'dist-release/shade101/assets';
const metadata=JSON.parse(fs.readFileSync(path.join(directory,'horizon.json')));
const {tag,source,provenance,entries}=metadata;
assert.deepEqual({tag,source,provenance,entries},H.index);
assert.equal(provenance,global.ShadeIndex.provenanceSha256);
assert.deepEqual(metadata.regions,global.ShadeIndex.regions);
const counts={assets:0,bytes:0,directions:0,finite:0,checked:0,obscured:0,unsupported:0};
const trace=process.argv.includes('--trace');
let readBase,tests=0,samples=0;
if(trace){
    const tiles={},input='dist-release/shade99/verified-tiles';
    for(const [id,[n,digest]] of Object.entries(global.ShadeIndex.entries)){
        const b=fs.readFileSync(path.join(input,'shade-'+id+'.bin'));
        assert.equal(b.byteLength,n);assert.equal(hash(b),digest);
        tiles[id]=b;
    }
    readBase=global.ShadeExposure.reader(tiles,global.ShadeIndex);
}
function checkRay(id,x,y,az,max){
    const home=readBase(id,x,y);
    if(!home?.measured)return;
    const a=az*Math.PI/180,dx=Math.sin(a),dy=Math.cos(a);
    for(let j=13;j<=50;j++){
        const target=readBase(id,x+dx*j+dy*2.5/6,y+dy*j-dx*2.5/6);
        assert.ok(target&&!target.uncertainHeight);
        const top=Math.max(target.roof,target.tree);
        if(top>0){
            const angle=Math.atan2(top+target.z-home.z,j*6)*180/Math.PI;
            assert.ok(angle<=max+1e-8);
        }
        samples++;
    }
    tests++;
}
for(const [key,[length,digest]] of Object.entries(entries)){
    const body=fs.readFileSync(path.join(directory,'horizon-'+key+'.bin'));
    assert.equal(body.byteLength,length);assert.equal(hash(body),digest);
    assert.ok(length<=170000);
    const area=128*128,raw=zlib.inflateSync(body,{maxOutputLength:area*12});
    assert.equal(raw.byteLength,area*12);
    const [id,x,y,sector]=key.split('-').map(Number),r=metadata.regions[id];
    const read=H.reader({[id+'-'+x+'-'+y]:new Uint8Array(1),['h:'+key]:body});
    assert.ok(read);
    counts.assets++;counts.bytes+=length;
    for(let s=0;s<8;s++)for(let j=0;j<area;j++){
        const v=raw[s*area+j],n=raw[(8+(s>>1))*area+j]>>((s%2)*4)&15;
        if(v!==255){
            assert.ok((v>>4)<15&&(v&15)<15);
            if(n!==15){
                assert.ok(limits[n]>=Math.max(v>>4,v&15));
                counts.finite++;
            }
            counts.directions++;
        }else assert.equal(n,15);
        if((j*8+s)%211!==0)continue;
        const lon=r.west+(x*512+4*(j%128)+2)/r.dx,lat=r.south+(y*512+4*(j>>7)+2)/r.dy;
        const az=(sector*8+s-4)*15;
        const expected=v===255?null:{roof:v>>4,tree:v&15,ceiling:limits[n]??null};
        if(global.ShadeExposure.locate(global.ShadeIndex,lon,lat)?.id!==id)continue;
        const hit=read(lon,lat,az);
        assert.deepEqual(hit,expected);
        assert.deepEqual(read(lon,lat,az+360),expected);
        counts.checked++;
        if(trace&&Number.isFinite(hit?.ceiling)){
            const cx=x*512+4*(j%128),cy=y*512+4*(j>>7);
            checkRay(id,cx+.01,cy+.01,az-7.499,hit.ceiling);
            checkRay(id,cx+3.99,cy+3.99,az+7.499,hit.ceiling);
        }
        if(!hit)counts.unsupported++;
        else if(hit.roof||hit.tree)counts.obscured++;
    }
}
for(const [a,b] of Object.entries({assets:'tiles',bytes:'bytes',directions:'valid',finite:'finite'}))
    assert.equal(counts[a],metadata.stats.reduce((n,r)=>n+r[b],0));
console.log(JSON.stringify(counts));
if(trace)console.log(JSON.stringify({tests,samples}));
