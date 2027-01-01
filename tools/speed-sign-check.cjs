// Offline replay of directed road midpoints. This checks consistency with
// explicit OSM tags, and cannot verify the physical sign or recent changes.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),z=require('node:zlib');
const RoadGraph=require('../js/road-network');
const ctx={window:{},console};
vm.runInNewContext(fs.readFileSync(__dirname+'/../js/geocoder.js','utf8'),ctx);
const geo=ctx.window.Geocoder;
for(const area of ['boston-20261216-roads120','dc-20261216']){
    const {elements}=JSON.parse(z.gunzipSync(fs.readFileSync(__dirname+'/../tests/fixtures/'+area+'.osm.json.gz')));
    const graph=RoadGraph.build({version:1,savedAt:Date.now(),elements});
    const ways=new Map(elements.filter(e=>e.type==='way').map(w=>[w.id,w]));
    const result={area,segments:0,explicit:0,shown:0,wrong:0,unverified:0};
    for(const edge of graph.edges){
        if(edge.length<15)continue;
        const way=ways.get(edge.way);
        const dir=way.nodes.indexOf(edge.from)<way.nodes.indexOf(edge.to)?'forward':'backward';
        const expected=geo.parseMaxspeed(way.tags['maxspeed:'+dir]??way.tags.maxspeed,'US');
        const limit=geo.localRoadLimit((edge.a[1]+edge.b[1])/2,(edge.a[0]+edge.b[0])/2,
            {accuracy:5,heading:edge.heading,name:edge.name,ref:edge.ref},[graph],'US');
        result.segments++;
        if(expected)result.explicit++;
        if(limit==null)continue;
        result.shown++;
        if(!expected)result.unverified++;
        else if(Math.abs(limit-expected.speedLimitKmh)>.001)result.wrong++;
    }
    console.log(result);
    assert.ok(result.shown>0);
    assert.equal(result.wrong+result.unverified,0);
}
