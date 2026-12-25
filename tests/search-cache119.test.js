const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

test('overlapping prefix cache preserves branches, expiry, newly inserted rows and deletion',async()=>{
    let now=100000;
    const office=(city,lon)=>({geometry:{coordinates:[lon,42.36]},properties:{name:'Alpha Health',city}});
    const first=office('Boston',-71.07),second=office('Brookline',-71.1);
    const rows=[[first],[first,second],[second],[first]];
    const context={Date:{now:()=>now},AbortController,setTimeout,clearTimeout,
        fetch:async()=>({ok:true,json:async()=>({features:rows.shift()})})};
    context.window=context;
    vm.runInNewContext(fs.readFileSync('js/geocoder.js','utf8'),context);
    const engine=context.Geocoder;
    const lookup=query=>engine.searchPlaces(query,null,{includeNominatim:false});
    const titles=()=>Array.from(engine.instantPlaces('Alpha'),x=>x.displayName);
    assert.deepEqual(titles(),[]);
    await lookup('Al');
    assert.deepEqual(titles(),['Alpha Health, Boston']);
    await lookup('Alp');
    assert.deepEqual(titles(),['Alpha Health, Boston','Alpha Health, Brookline']);
    now+=30000;
    await lookup('Alph');
    now+=270000;
    assert.deepEqual(titles(),['Alpha Health, Brookline']);
    now+=30000;
    assert.deepEqual(titles(),[]);
    await lookup('Alpha');
    assert.deepEqual(titles(),['Alpha Health, Boston']);
    engine.clearSearchCache();
    assert.deepEqual(titles(),[]);
});
