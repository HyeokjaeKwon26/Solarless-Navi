// Test data only. Run with the US South scene-v3 2026-12-14 generated folder.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib'),{createHash}=require('node:crypto');
const source=process.argv[2]||'dist-release/scene-refresh-20261214-south/build-latest/generated';
const read=file=>JSON.parse(fs.readFileSync(path.join(source,file)));
const manifest=read('manifest.json'),tiles=['64_19.json','64_20.json'],sites=new Map();
assert.equal(manifest.osmExtractTimestamp,'2026-12-14T21:21:21Z');
for(const file of tiles){
    const tile=read(file);
    assert.equal(tile.buildings.length,manifest.tiles.find(i=>i.path===file).buildings);
    for(const d of tile.buildings){
        if(!['osm-height','osm-building-levels'].includes(d.heightSource)||d.polygon.length<4||
            d.polygon.length>180||!d.polygon.some(([lat,lng])=>lat>38.888&&lat<38.908&&lng>-77.054&&lng< -77.010)) continue;
        const {id,height,heightSource,heightLower,heightUpper,minHeight,polygon}=d;
        sites.set(id,{id,height,heightSource,heightLower,heightUpper,minHeight,polygon});
    }
}
assert.equal(sites.size,1136);
const input=JSON.stringify({
    source:'US South scene-v3 via Geofabrik, © OpenStreetMap contributors',
    license:'ODbL 1.0 https://www.openstreetmap.org/copyright',
    osmExtractTimestamp:manifest.osmExtractTimestamp, tiles, buildings:[...sites.values()]
});
fs.writeFileSync(path.join(__dirname,'../tests/fixtures/dc-scene-20261214.json.gz'),gzipSync(input,{level:9}));
console.log(createHash('sha256').update(input).digest('hex'));
