// Offline release audit. See docs/TERRAIN_1.3.78.md for directory layout.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const dir=path.resolve(process.argv[2]||'dist-release/ui78');
const file=(group,name)=>fs.readFileSync(path.join(dir,group,name));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
global.window=global.self=global;
global.Capacitor={isNativePlatform:()=>true};
global.fflate=require('fflate');
for(const name of ['brookline-grid','grade-index','grade-tiles','ma-terrain-index','us-terrain-index','regional-terrain-index','regional-terrain','road-terrain-index','road-terrain',
    'world-terrain-index','world-terrain','road-light','glare-motion','nrel-spa','solar-physics','suncalc',
    'weather-radiation','shadow-router','scene-shadow','journey-upgrades','departure-window',
    'departure-shadows','route-comparison']){
    vm.runInThisContext(fs.readFileSync('www/js/'+name+'.js','utf8'),{filename:name});
}
const layers=[
    [MaTerrainIndex,'ma-assets','ma-','.bin'],
    [UsTerrainIndex,'us-assets','dem-','.bin'],
    [RegionalTerrainIndex,'regional-assets','','.z'],
    [RoadTerrainIndex,'terrain-assets','road-','.bin'],
    [WorldTerrainIndex,'world-assets','tile-','.png']
];
async function check(){
    for(const [index,folder,prefix,suffix] of layers){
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
            else assert.ok(RoadTerrain.reader({[k]:b}),k);
            count++;bytes+=b.length;
        }
        console.log(index.tag,{count,bytes});
    }
    if(!process.argv.includes('--routes'))return;
    const scenes=fs.readdirSync('data/scene').map(k=>[k,require('../data/scene/'+k+'/manifest.json')]);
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
            const bytes=file('packs',sha+'.zip');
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
    for(const region of ['NE','SO','WE','MW','KR']){
        const replay=enabled=>{
            global.FieldJournal={status:()=>({enabled})};
            return compare(region,undefined);
        };
        const off=await replay(false),on=await replay(true);
        if(errors.length)throw errors[0];
        assert.deepEqual(on,off,region+' diagnostic data changed guidance');
        if(baseline){
            const expected=JSON.parse(fs.readFileSync(path.join(baseline,'detours-'+region+'.json')));
            assert.deepEqual(JSON.parse(JSON.stringify(on)),expected,region+' changed since 1.3.77');
        }
        fs.writeFileSync(path.join(dir,'detours-'+region+'.json'),JSON.stringify(on));
        cases+=on.length;candidates+=on.reduce((n,row)=>n+row.all.length,0);
        console.log(region,on.length,'matched');
    }
    assert.ok(sources.road1&&sources.us3dep&&sources.world12);
    console.log({cases,candidates,packs:used.size,sources,lateral,canopy});
}
check().catch(e=>{console.error(e);process.exitCode=1;});
