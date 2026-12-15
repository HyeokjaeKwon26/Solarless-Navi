#!/usr/bin/env node
// Compare GitHub's recorded size and SHA-256 for every referenced pack.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(process.argv[2]||'dist-release/scene-west-individual-review-20261215-v5');
const dir=path.join(root,'release'),m=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json')));
const tags=[m.releaseTag,m.packaging.baselineReleaseTag], assets=new Map();
for(const tag of tags){
 const view=JSON.parse(execFileSync('gh',['release','view',tag,'--repo','HyeokjaeKwon26/Solarless-Navi','--json','tagName,isDraft,assets'],{encoding:'utf8',maxBuffer:16*1024*1024}));
 if(view.tagName!==tag)throw Error(`Wrong release ${tag}`);
 assets.set(tag,new Map(view.assets.map(a=>[a.name,a])));
}
for(const pack of Object.values(m.packs)){
 const [tag,name,...rest]=pack.path.split('/'),a=assets.get(tag)?.get(name);
 if(rest.length||!a||a.size!==pack.bytes||a.digest!==`sha256:${pack.sha256}`)throw Error(`GitHub mismatch ${pack.path}`);
}
const files=fs.readdirSync(dir).filter(f=>fs.statSync(path.join(dir,f)).isFile());
if(files.length!==m.stats.releaseAssetCount||assets.get(m.releaseTag).size!==files.length)throw Error('New release asset count mismatch');
for(const file of files){
 const data=fs.readFileSync(path.join(dir,file)),a=assets.get(m.releaseTag).get(file),hash=crypto.createHash('sha256').update(data).digest('hex');
 if(!a||a.size!==data.length||a.digest!==`sha256:${hash}`)throw Error(`New asset mismatch ${file}`);
}
const result={checkedAt:new Date().toISOString(),newRelease:m.releaseTag,newAssets:files.length,referencedPacks:Object.keys(m.packs).length,
 baselineRelease:m.packaging.baselineReleaseTag,method:'GitHub asset size and SHA-256 digest versus verified local manifest and release files'};
fs.writeFileSync(path.join(root,'github-assets-validation.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result));
