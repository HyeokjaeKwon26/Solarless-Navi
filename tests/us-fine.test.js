const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const crypto=require('node:crypto');
const zlib=require('node:zlib');
const GradeTiles=require('../js/grade-tiles.js');
globalThis.fflate=require('../js/fflate.js');
const source=fs.readFileSync(require.resolve('../js/us-fine.js'),'utf8');
const routes=require('../docs/data/us-route-candidates.json').routes;

function fixture(){
    // A four-by-four cell stores two interior grid points and two halo points on each axis.
    const body=Buffer.alloc(32);
    for(let i=0;i<16;i++){
        const delta=i%4?16:16*(Math.floor(i/4)*4-4);
        body[i]=delta&255;
        body[i+16]=delta>>8;
    }
    const valid=zlib.deflateSync(body);
    body[5]=0;
    body[21]=128;
    const missing=zlib.deflateSync(body);
    const packed=Buffer.concat([Buffer.from('header'),valid,missing]);
    const index={tag:'fixture',scale:2,span:2,units:16,west:-180,north:90,prefix:'f',
        entries:{p:[packed.length,'']},cells:{}};
    for(const x of [0,1,2])index.cells['f'+x+'-0']=['p',6,valid.length];
    index.cells['f3-0']=['p',6+valid.length,missing.length];
    let calls=0;
    const g={UsFineIndex:index,Uint8Array,GradeTiles:{...GradeTiles,decode(...args){
        calls++;
        return GradeTiles.decode(...args);
    }}};
    vm.runInNewContext(source,g);
    return {index,packed,fine:g.UsFine,count:()=>calls};
}

test('US metre grid resolves packs, signed heights and interpolation',()=>{
    const {fine,packed}=fixture();
    const packs={},read=fine.reader(packs);
    assert.equal(fine.pack(-179.75,89.75),'p');
    assert.equal(fine.pack(-100,40),null);
    assert.equal(fine.pack(NaN,41),null);
    assert.equal(read(-179.75,89.75),null);
    packs.p=packed;
    assert.equal(read(-179.75,89.75),1);
    assert.equal(read(-179.5,89.5),3.5);
    assert.equal(read(-180,90),-1.5);
    assert.equal(read(-176.75,89.75),null);
    assert.equal(read(-150,35),null);
});

test('US metre grid bounds decoded memory to two cells, handles bad bytes and late arrivals',()=>{
    const {fine,index,packed,count}=fixture();
    const packs={p:packed};
    const read=fine.reader(packs);
    for(const x of [0,0,1,0,2,1])read(x-179.75,89.75);
    assert.equal(count(),4);
    packs.p=Buffer.alloc(10);
    assert.equal(read(-179.75,89.75),null);
    packs.p=Buffer.alloc(packed.length);
    assert.equal(read(-179.75,89.75),null);
    packs.p=packed;
    assert.equal(read(-179.75,89.75),1);
    index.cells['f3-0'][1]=-1;
    assert.equal(read(-176.75,89.75),null);
});

test('US metre grid skips empty subregions before downloading or decoding',()=>{
    const {fine,index,packed,count}=fixture();
    index.presence={'f0-0':'BAAAAAAAAAAAAA'};
    assert.equal(fine.pack(-180,90),'p');
    assert.equal(fine.pack(-179.75,89.75),null);
    assert.equal(fine.reader({p:packed})(-179.75,89.75),null);
    assert.equal(count(),0);
});

function published(){
    const g={GradeTiles,Uint8Array};
    vm.runInNewContext(fs.readFileSync(require.resolve('../js/us-fine-index.js'),'utf8')+'\n'+source,g);
    return g;
}

test('US fine packs obey transfer budget, contiguous offsets and public route coverage',()=>{
    const {UsFine,UsFineIndex:index}=published();
    assert.match(index.tag,/^terrain-us-fine-v[1-9][0-9]*$/);
    const packs=Object.entries(index.entries);
    assert.ok(packs.length>0&&packs.length<99);
    for(const [name,[size,hash]] of packs){
        assert.ok(size>0&&size<=2000000);
        assert.match(hash,/^[a-f0-9]{64}$/);
        let start=0;
        for(const [,offset,n] of Object.values(index.cells).filter(v=>v[0]===name).sort((a,b)=>a[1]-b[1])){
            assert.equal(offset,start);
            assert.ok(n>0);
            start+=n;
        }
        assert.equal(start,size);
    }
    for(const row of Object.values(routes).flat()){
        const points=row.geometry.coordinates;
        assert.ok(points.filter(p=>UsFine.pack(...p)).length>=points.length*.98);
    }
});

const directory=process.env.US_FINE_ASSETS;
test('published US fine archive decoded by the production reader',
    {skip:!directory&&process.env.GITHUB_ACTIONS!=='true'},()=>{
    assert.ok(directory,'US_FINE_ASSETS must be set by GitHub Actions');
    const {UsFine,UsFineIndex:index}=published();
    const file=name=>fs.readFileSync(path.join(directory,name));
    const manifest=JSON.parse(file('manifest.json'));
    assert.equal(manifest.tag,index.tag);
    assert.deepEqual(manifest.entries,structuredClone(index.entries));
    const packs={},vertices=new Map();
    for(const [id,[size,hash]] of Object.entries(index.entries)){
        const b=file('fine-'+id+'.bin');
        assert.equal(b.length,size);
        assert.equal(crypto.createHash('sha256').update(b).digest('hex'),hash);
        packs[id]=b;
    }
    const read=UsFine.reader(packs);
    const actual={},dense=[0,0],lateral=[0,0];
    const add=(p,result)=>{
        const {key}=GradeTiles.position(...p,index);
        if(!vertices.has(key))vertices.set(key,[]);
        vertices.get(key).push([p,result]);
        result[1]++;
    };
    for(const [group,rows] of Object.entries(routes)){
        actual[group]=rows.map(row=>{
            const points=row.geometry.coordinates;
            const result=[0,0];
            for(const p of points)add(p,result);
            for(let i=1;i<points.length;i++){
                const [x,y]=points[i-1],[u,v]=points[i];
                const metre=111195,lon=metre*Math.cos((y+v)*Math.PI/360);
                const dx=(u-x)*lon,dy=(v-y)*metre,length=Math.hypot(dx,dy);
                if(!length)continue;
                const steps=Math.ceil(length/10);
                for(let k=0;k<steps;k++){
                    const t=(k+.5)/steps;
                    const a=x+t*(u-x),b=y+t*(v-y);
                    add([a,b],dense);
                    for(const m of [-3.6,3.6])add([a-m*dy/(length*lon),b+m*dx/(length*metre)],lateral);
                }
            }
            return result;
        });
    }
    for(const jobs of vertices.values())for(const [p,result] of jobs){
        const h=read(...p);
        if(Number.isFinite(h)){
            assert.ok(h>=-500&&h<2048);
            result[0]++;
        }
    }
    assert.deepEqual(actual,manifest.vertexCoverage);
    console.log('%s reader verified %d files',index.tag,Object.keys(packs).length);
    console.log('US fine midpoint and ±3.6m valid/total',dense,lateral);
    for(const [n,total] of [dense,lateral])assert.ok(n>=total*.98);
    const combined=Object.values(actual).flat();
    console.log('US fine valid/total',combined.reduce(([a,b],[c,d])=>[a+c,b+d],[0,0]));
});
