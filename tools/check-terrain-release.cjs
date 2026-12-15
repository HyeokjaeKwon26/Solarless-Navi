// Offline release audit. See docs/TERRAIN_1.3.78.md for directory layout.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const timing=process.argv.includes('--controls');
const regionOnly=process.argv.find(v=>v.startsWith('--region='))?.slice(9);
if(regionOnly)assert.ok(['NE','SO','WE','MW','KR'].includes(regionOnly));
const dir=path.resolve(process.argv[2]||'dist-release/ui78');
const file=(group,name)=>fs.readFileSync(path.join(dir,group,name));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
global.window=global.self=global;
global.Capacitor={isNativePlatform:()=>true};
global.fflate=require('fflate');
for(const name of [...(timing?['control-index','road-controls','us-fine-index','us-fine','ma-roads-index']:[]),'brookline-grid','grade-index','grade-tiles','ma-terrain-index','us-terrain-index','regional-terrain-index','regional-terrain','road-terrain-index','road-terrain',
    'world-terrain-index','world-terrain','road-light','glare-motion','nrel-spa','solar-physics','suncalc',
    'weather-radiation','shadow-router','scene-shadow','journey-upgrades','departure-window',
    'departure-shadows','route-comparison']){
    vm.runInThisContext(fs.readFileSync('www/js/'+name+'.js','utf8'),{filename:name});
}
const layers=[
    ...(timing?[[ControlIndex,'control-assets','controls-','.bin'],[UsFineIndex,'us-fine-assets','fine-','.bin'],[MaRoadsIndex,'ma-roads-assets','road-','.bin']]:[]),
    [MaTerrainIndex,'ma-assets','ma-','.bin'],
    [UsTerrainIndex,'us-assets','dem-','.bin'],
    [RegionalTerrainIndex,'regional-assets','','.z'],
    [RoadTerrainIndex,'terrain-assets','road-','.bin'],
    [WorldTerrainIndex,'world-assets','tile-','.png']
];
async function check(){
    if(!regionOnly||regionOnly==='NE')for(const [index,folder,prefix,suffix] of layers){
        let count=0,bytes=0;
        for(const [k,entry] of Object.entries(index.entries)){
            const b=file(folder,prefix+k+suffix);
            assert.ok(await GradeTiles.verify(b,entry),k);
            if(index===WorldTerrainIndex)assert.equal(WorldTerrain.png(b).length,65536);
            else if(index===MaTerrainIndex||index===UsTerrainIndex)
                assert.ok(GradeTiles.decode(b,index===MaTerrainIndex?index.span+2:902).some(n=>n!==-32768),k);
            else if(index===RegionalTerrainIndex){
                const [,x,y]=k.split('-'),u=+x+512,v=+y+512;
                const lon=u*360/2**22-180,lat=Math.atan(Math.sinh(Math.PI*(1-2*v/2**22)))*180/Math.PI;
                assert.equal(RegionalTerrain.source(lon,lat,{[k]:b}),k.split('-')[0]);
            }
            else if(timing&&index===ControlIndex)assert.equal(JSON.parse(fflate.strFromU8(fflate.unzlibSync(b))).length,entry[2]);
            else if(!timing||index!==UsFineIndex)assert.ok(RoadTerrain.reader({[k]:b}),k);
            count++;bytes+=b.length;
        }
        console.log(index.tag,{count,bytes});
    }
    if(!process.argv.includes('--routes'))return;
    const scenes=fs.readdirSync('data/scene').map(k=>[k,
        k==='kr'&&process.env.SOLARLESS_KR_SCENE_MANIFEST
            ? JSON.parse(fs.readFileSync(path.resolve(process.env.SOLARLESS_KR_SCENE_MANIFEST),'utf8'))
            : require('../data/scene/'+k+'/manifest.json')]);
    const pack=new Map(),used=new Set(),errors=[];
    for(const [,m] of scenes)for(const p of Object.values(m.packs))pack.set(m.baseUrl+'/'+p.path,p.sha256);
    const resources=new Map();
    for(const [index,group,prefix,suffix] of [...layers,[GradeIndex,'dem','dem-','.bin']]){
        for(const [key,entry] of Object.entries(index.entries)){
            const name=prefix+key+suffix;
            resources.set('https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/'+index.tag+'/'+name,[group,name,entry]);
        }
    }
    global.fetch=async url=>{
        try{
            for(const [key,m] of scenes)if(url.endsWith(key+'/manifest.json'))return Response.json(m);
            if(resources.has(url)){
                const [group,name,entry]=resources.get(url),b=file(group,name);
                assert.equal(b.length,entry[0]);assert.equal(hash(b),entry[1]);return new Response(b);
            }
            const sha=pack.get(url);
            assert.ok(sha,'unlisted resource');
            const candidate=scenes.find(([key,m])=>key==='kr'&&process.env.SOLARLESS_KR_SCENE_RELEASE&&Object.values(m.packs).some(p=>m.baseUrl+'/'+p.path===url));
            let bytes;
            if(candidate){
                const m=candidate[1],relative=url.slice(m.baseUrl.length+1),parts=relative.split('/');
                const directory=parts.length===1||parts[0]===m.releaseTag ? process.env.SOLARLESS_KR_SCENE_RELEASE : process.env.SOLARLESS_KR_SCENE_PRIOR;
                assert.ok(directory,'missing local prior Korean scene release');
                bytes=fs.readFileSync(path.join(directory,decodeURIComponent(parts.at(-1))));
            }else bytes=file('packs',sha+'.zip');
            assert.equal(hash(bytes),sha);used.add(sha);
            await new Promise(resolve=>setTimeout(resolve,12));
            return new Response(bytes);
        }catch(e){errors.push(e);throw e;}
    };
    const compare=require('./check-route-detours.cjs');
    let cases=0,candidates=0,lateral=0,canopy=0;
    const baseline=process.argv.find(x=>x.startsWith('--baseline='))?.slice(11);
    const sources={},original=RoadLight.prepare;
    global.RoadLight={...RoadLight,prepare(input,...args){
        const light=original(input,...args);
        if(input?.compareTerrain)for(const h of light?.hits||[]){
            if(h.surface?.lateral?.count)lateral++;
            if(h.surface?.canopy)canopy++;
            const name=h.surface?.source;
            if(name)sources[name]=(sources[name]||0)+1;
        }
        return light;
    }};
    for(const region of regionOnly?[regionOnly]:['NE','SO','WE','MW','KR']){
        const replay=enabled=>{
            global.FieldJournal={status:()=>({enabled})};
            return compare(region,undefined,timing);
        };
        const off=await replay(false),on=await replay(true);
        if(errors.length)throw errors[0];
        assert.deepEqual(on,off,region+' diagnostic data changed guidance');
        if(baseline){
            const expected=JSON.parse(fs.readFileSync(path.join(baseline,'detours-'+region+'.json')));
            if(timing){
                let withControls=0,changed=0,cost=0,n=0,changedChoice=0,fast=0,light=0,removed=0,added=0;
                for(const [i,row] of on.entries()){
                    const old=expected[i];
                    assert.equal(row.id,old.id);assert.equal(row.when,old.when);
                    if(row.all.some(r=>r.controls.length))withControls++;
                    if(row.after.id!==old.after.id)changedChoice++;
                    if(!row.fast)fast++;
                    // check-route-detours still requires all primary candidates. The extra reserve
                    // depends on the predicted strong-light seconds of the fastest route.
                    added+=row.all.filter(r=>!old.all.some(p=>p.id===r.id)).length;
                    for(const prior of old.all){
                        const r=row.all.find(r=>r.id===prior.id);
                        if(!r){
                            assert.ok(old.all.length>old.oldCount,'lost a primary candidate');
                            console.log('reserve omitted',row.id,row.when,prior.id);
                            removed++;continue;
                        }
                        assert.equal(r.seconds-r.extra,prior.seconds);
                        cost+=r.extra;n++;
                        if(r.seconds!==prior.seconds)changed++;
                        if(r.strong!==prior.strong)light++;
                    }
                }
                console.log({region,withControls,changed,cost,n,changedChoice,fast,light,removed,added});
            }else assert.deepEqual(JSON.parse(JSON.stringify(on)),expected,region+' changed since 1.3.77');
        }
        fs.writeFileSync(path.join(process.env.SOLARLESS_TERRAIN_REPORT_DIR||dir,(timing?'timed-':'detours-')+region+'.json'),JSON.stringify(on));
        cases+=on.length;candidates+=on.reduce((n,row)=>n+row.all.length,0);
        console.log(region,on.length,'matched');
    }
    if(!regionOnly)assert.ok(sources.road1&&(sources.us3dep||sources.usFine)&&sources.world12);
    console.log({cases,candidates,packs:used.size,sources,lateral,canopy});
}
check().catch(e=>{console.error(e);process.exitCode=1;});
