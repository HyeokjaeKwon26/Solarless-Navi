#!/usr/bin/env node
// Pinned MA and national downloads, local files only. No road or turn inference.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const A=require('../js/road-atlas'),N=require('../js/nation-atlas'),C=require('../js/atlas-cache');
const ma=require('../js/road-atlas-index'),atlas=require('../js/nation-index');
const {pairs,places}=require('../tests/fixtures/nation124.json');
const [, ,oldDir,newDir]=process.argv;
assert(oldDir&&newDir,'usage: node tools/nation-compare124.cjs MA_DIR NATIONAL_DIR');
function verified(dir,a){
    const b=fs.readFileSync(path.join(dir,a.name));
    assert.equal(b.byteLength,a.bytes);assert.equal(createHash('sha256').update(b).digest('hex'),a.sha256);return b;
}
async function main(){
    const r={scope:'Both directions. Optional prefetch only, no road access or guidance inferred. Endpoints only.',ma:ma.tag,nation:atlas.tag,positive:0,oldBoth:0,newBoth:0,negative:0,unexpected:0};
    for(const [group,batch] of Object.entries(pairs)){
        const negative=['disconnected','nearWater','crossAtlas','abroad','border','short'].includes(group);
        for(const [a,b] of batch){
            let oldBoth=true,newBoth=true;
            for(const [s,t] of [[a,b],[b,a]]){
                const first=places[s].slice(0,2),last=places[t].slice(0,2),line=[first,last];
                const legacy=C.assets(A,ma,line);
                const old=legacy.length?await A.plan(first,last,x=>verified(oldDir,x)):null;
                let now=old;
                if(!legacy.length){
                    const assets=N.assets(atlas,line);
                    if(assets.length){
                        const blocks=Object.fromEntries(assets.map(asset=>[asset.name,verified(newDir,asset)]));
                        now=await N.advise(first,last,blocks,line,{deadline:Date.now()+1500});
                    }
                }
                oldBoth=oldBoth&&!!old?.advisory;newBoth=newBoth&&!!now?.advisory;
                if(negative&&now)r.unexpected++;
                assert.equal(!!now?.advisory,!negative,s+' -> '+t);
            }
            if(negative)r.negative++;
            else {r.positive++;r.oldBoth+=Number(oldBoth);r.newBoth+=Number(newBoth);}
        }
    }
    console.log(JSON.stringify(r,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
