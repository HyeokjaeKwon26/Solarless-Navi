// Validate a release directory and optionally replay local validation ZIPs.
// Only aggregate counts are printed, no coordinates, street names or personal files.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),zlib=require('node:zlib'),fflate=require('fflate');
const H=require('../js/speed-humps'),C=require('../js/road-controls');
require('../js/hump-index');require('../js/control-index');
const [dir,legacy,...files]=process.argv.slice(2);
const m=JSON.parse(fs.readFileSync(path.join(dir,'humps.json')));
assert.equal(HumpIndex.tag,m.tag);assert.deepEqual(m.entries,HumpIndex.entries);
assert.deepEqual(m.types,H.types);
const counts={},tiles=new Map();
let bytes=0;
function verify(file,[size,digest,count]){
    const data=fs.readFileSync(file);
    assert.equal(data.length,size);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'),digest);
    const rows=JSON.parse(zlib.inflateSync(data));
    assert.equal(rows.length,count);
    return rows;
}
for(const [key,entry] of Object.entries(m.entries)){
    assert.ok(entry[0]<=760000);
    const rows=verify(path.join(dir,'humps-'+key+'.bin'),entry);
    for(const [x,y,type,...angles] of rows){
        assert.ok([x,y,type,...angles].every(Number.isInteger)&&Math.abs(x)<=180e6&&Math.abs(y)<=90e6);
        assert.equal(Math.floor(x/4e6)+'_'+Math.floor(y/4e6),key);
        assert.ok(H.types[type]&&angles.length&&angles.every(n=>n>=0&&n<720));
        const t=H.types[type];counts[t]=(counts[t]||0)+1;
    }
    bytes+=entry[0];tiles.set(key,rows);
}
assert.deepEqual(counts,m.totals);
console.log({sources:m.sources.length,tiles:tiles.size,bytes,counts});
if(files.length){
    const cp=require('node:child_process'),vm=require('node:vm');
    const old={exports:{}};
    vm.runInNewContext(cp.execFileSync('git',['show','app-v1.3.85:js/road-controls.js'],{encoding:'utf8'}),{module:old});
    for(const file of files){
        const archive=fflate.unzipSync(fs.readFileSync(file));
        const read=n=>JSON.parse(fflate.strFromU8(archive[n+'.json']));
        const routes=read('routes'),samples=read('samples');
        const report={plans:routes.length,old:0,current:0,raised:0,nearGps:0,groups:0};
        for(const [i,r] of routes.entries()){
            assert.ok(r.coordinates,'Replay requires a precise export');
            const line=r.coordinates;
            const cells=span=>new Set(line.map(([x,y])=>Math.floor(x/span)+'_'+Math.floor(y/span)));
            for(const key of cells(.5))if(ControlIndex.entries[key]){
                const rows=verify(path.join(legacy,'controls-'+key+'.bin'),ControlIndex.entries[key]);
                for(const api of [C,old.exports])api.register(key,rows);
            }
            for(const key of cells(4))if(tiles.has(key))H.register(key,tiles.get(key));
            const before=old.exports.match(line).filter(h=>h.kind==='bump');
            const all=C.match(line),hits=all.filter(h=>h.kind==='bump');
            report.old+=before.length;report.current+=hits.length;
            report.raised+=hits.filter(h=>h.type==='crossing').length;
            const shown=new Set();
            for(const h of hits){
                if(!shown.has(h.at)){
                    report.groups++;
                    for(const a of H.group(all,h))shown.add(a.at);
                }
                if(samples.some(s=>s.route===i&&s.valid&&s.accuracy<=15&&
                    111195*Math.hypot((s.lng-h.lon)*Math.cos(h.lat*Math.PI/180),s.lat-h.lat)<10))report.nearGps++;
            }
        }
        console.log(report);
    }
}
