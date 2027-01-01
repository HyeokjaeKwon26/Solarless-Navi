// Run from the repository root with app-v1.3.133 and app-v1.3.134 available locally.
// Exercise the same approach points with archived OSM responses. No live traffic,
// GPS jitter or physical sign observations are included in this comparison.
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), zlib = require('node:zlib');
const {execFileSync} = require('node:child_process');
const RoadGraph = require('../js/road-network');
let response;
const versions = ['app-v1.3.133','app-v1.3.134'].map(tag => {
    const source = execFileSync('git',['show',tag+':js/geocoder.js'],{encoding:'utf8'});
    const ctx = {window:{},console,AbortController,setTimeout,clearTimeout,URL,fetch:async url=>{
        if(!url.includes('overpass-api'))throw Error(url);
        return {ok:true,json:async()=>response};
    }};
    vm.runInNewContext(source,ctx);
    return ctx.window.Geocoder;
});
async function compare(area,useName) {
    const {elements}=JSON.parse(zlib.gunzipSync(fs.readFileSync('tests/fixtures/'+area+'.osm.json.gz')));
    const nodes=new Map(elements.filter(e=>e.type==='node').map(n=>[n.id,n]));
    const graph=RoadGraph.build({version:1,savedAt:Date.now(),elements});
    const ways=elements.filter(e=>e.type==='way'&&e.tags?.highway).map(w=>{
        const geometry=w.nodes.map(id=>nodes.get(id));
        if(!geometry.every(Boolean))return null;
        const x=geometry.map(n=>n.lon),y=geometry.map(n=>n.lat);
        return {...w,geometry,west:Math.min(...x),east:Math.max(...x),south:Math.min(...y),north:Math.max(...y)};
    }).filter(Boolean);
    const results={area,useName,ways:ways.length,eligible:0,covered:[0,0],mismatch:[0,0],extra:0,lost:0};
    for(const edge of graph.edges){
        if(edge.length<15)continue;
        const w=ways.find(w=>w.id===edge.way);
        if(!w||!w.tags.name||![w.nodes[0],w.nodes.at(-1)].includes(edge.to))continue;
        const dir=w.nodes.indexOf(edge.from)<w.nodes.indexOf(edge.to)?'forward':'backward';
        const expected=versions[1].parseMaxspeed(w.tags['maxspeed:'+dir]??w.tags.maxspeed,'US');
        if(!expected||Object.keys(w.tags).some(k=>k.startsWith('maxspeed')&&/conditional|variable|lanes/.test(k)))continue;
        const [lng,lat]=edge.b.map((b,k)=>b+(edge.a[k]-b)*3/edge.length);
        // Keep every potentially relevant way. The matcher checks the distance
        // to the polyline and discards candidates outside its 25 m radius.
        response={elements:ways.filter(v=>lng>=v.west-.0007&&lng<=v.east+.0007&&lat>=v.south-.0005&&lat<=v.north+.0005)};
        const pair=await Promise.all(versions.map(v=>v.fetchCurrentRoadSpeedLimitAndRules(lat,lng,{countryCode:'US',roadContext:{heading:edge.heading,name:useName?edge.name:null,ref:useName?edge.ref:null}})));
        results.eligible++;
        pair.forEach((r,i)=>{
            if(r.errorCode)throw Error(r.errorCode);
            if(r.speedLimitKmh==null)return;
            results.covered[i]++;
            if(Math.abs(r.speedLimitKmh-expected.speedLimitKmh)>.001)results.mismatch[i]++;
        });
        if(pair[0].speedLimitKmh==null&&pair[1].speedLimitKmh!=null)results.extra++;
        if(pair[0].speedLimitKmh!=null&&pair[1].speedLimitKmh==null)results.lost++;
    }
    console.log(results);
    assert.ok(results.eligible > 0);
    assert.deepEqual(results.mismatch, [0, 0]);
    assert.equal(results.lost, 0);
    assert.ok(results.extra > 0);
}
(async () => {
    for (const region of ['boston-20261216-roads120', 'dc-20261216']) {
        for (const useName of [true, false]) await compare(region, useName);
    }
})();
