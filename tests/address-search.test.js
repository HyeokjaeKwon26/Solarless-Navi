const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
function geocoder(fetch) {
    const context = { fetch, console, AbortController, setTimeout, clearTimeout };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(fs.readFileSync('js/geocoder.js', 'utf8'), context);
    return context.Geocoder;
}
const reply = data => ({ ok: true, json: async () => data });
const feature = (house, street, name = '', locality = '') => ({ geometry: { coordinates: [-71.157, 42.3007] }, properties: {
    housenumber: house, street, name, locality, city: 'Brookline', state: 'Massachusetts', country: 'United States'
} });
test('nearby businesses at one address remain separate selectable destinations', async () => {
    const api=geocoder(async()=>reply({features:[feature('94','Gerry Road','North Clinic'),feature('94','Gerry Road','South Pharmacy')]}));
    const results=await api.searchPlaces('clinic',null,{includeNominatim:false});
    assert.equal(results.length,2);
    assert.deepEqual(results.map(result=>result.shortTitle).join('|'),'North Clinic|South Pharmacy');
});
test('invalid provider coordinates cannot become destination candidates', async () => {
    const invalid=feature('94','Gerry Road');invalid.geometry.coordinates=[-71,142];
    const api=geocoder(async()=>reply({features:[invalid,feature('94','Gerry Road')]}));
    const results=await api.searchPlaces('94 Gerry Road',null,{includeNominatim:false});
    assert.equal(results.length,1);assert.equal(results[0].lat,42.3007);
});
test('submitted search reports a partial outage and retries instead of caching a false no-match', async () => {
    let offline = true;
    let calls = 0;
    const api = geocoder(async url => {
        if (url.includes('photon')) return reply({features:[]});
        calls++;
        if (offline) throw new Error('network unavailable');
        return reply([{lat:'42.3006881',lon:'-71.1570098',
            display_name:'94, Gerry Road, Brookline, Massachusetts, 02467',
            address:{house_number:'94',road:'Gerry Road'}}]);
    });
    await assert.rejects(api.searchPlaces('94 gerry road'), {code:'SEARCH_UNAVAILABLE'});
    offline = false;
    const results = await api.searchPlaces('94 gerry road');
    assert.equal(calls, 2);
    assert.equal(results[0].lat, 42.3006881);
    assert.match(results[0].displayName, /Brookline/);
});

test('empty successful search can be retried without reloading the app', async () => {
    let available = false;
    const api = geocoder(async () => reply({features:available ? [feature('94','Gerry Road')] : []}));
    assert.equal((await api.searchPlaces('94 Gerry Rd', null, {includeNominatim:false})).length, 0);
    available = true;
    assert.equal((await api.searchPlaces('94 Gerry Rd', null, {includeNominatim:false})).length, 1);
});
test('numbered autocomplete rejects the screenshot bus stops, wrong number and a matching locality on another road', async () => {
    const urls = [];
    const api = geocoder(async url => { urls.push(url); return reply({ features: [
        feature('', 'Independence Drive', 'Independence Dr opp Gerry Rd'),
        feature('1985', 'Gerry-Ellington Road', 'East Side Overland Hiking Trail'),
        feature('94', 'Alton Tannery Road', '', 'Gerry'),
        feature('194', 'Gerry Road'),
    ] }); });
    const results = await api.searchPlaces('94 gerry rd', null, { includeNominatim: false });
    assert.equal(results.length, 0);
    assert.equal(urls.length, 1);
    assert.match(decodeURIComponent(urls[0]), /q=94 gerry road/);
    assert.ok(urls.every(url => !url.includes('nominatim')));
});
test('matching Photon address includes house number and ranks before farther submitted addresses', async () => {
    const api = geocoder(async url => url.includes('photon') ? reply({ features: [feature('94', 'Gerry Road')] }) : reply([
        { lat: '42.5261573', lon: '-71.0308517', display_name: '94, Gerry Road, Lynnfield, Massachusetts', address: { house_number: '94', road: 'Gerry Road' } }
    ]));
    const results = await api.searchPlaces('94 gerry rd', {lat:42.30,lng:-71.157});
    assert.equal(results.length, 2);
    assert.equal(results[0].shortTitle, '94 Gerry Road');
    assert.match(results[0].displayName, /Brookline/);
    assert.match(results[1].displayName, /Lynnfield/);
});
test('city qualifier filters the same street in the wrong town and supports missing GPS', async () => {
    const api = geocoder(async url => url.includes('photon') ? reply({ features: [] }) : reply([
        { lat: '42.30', lon: '-71.157', display_name: '94, Gerry Road, Brookline, Massachusetts', address: { house_number: '94', road: 'Gerry Road' } },
        { lat: '42.526', lon: '-71.03', display_name: '94, Gerry Road, Lynnfield, Massachusetts', address: { house_number: '94', road: 'Gerry Road' } }
    ]));
    const results = await api.searchPlaces('94 Gerry Rd Brookline');
    assert.equal(results.length, 1);
    assert.match(results[0].displayName, /Brookline/);
    assert.equal(results[0].distKm, null);
});
test('aborted search never poisons the query cache with missing results', async () => {
    let count = 0;
    const controller = new AbortController();
    const api = geocoder(async () => { if (!count++) controller.abort(); return reply({ features: [feature('94','Gerry Road')] }); });
    await assert.rejects(api.searchPlaces('94 Gerry Rd', null, {includeNominatim:false,signal:controller.signal}), {code:'ABORTED'});
    assert.equal((await api.searchPlaces('94 Gerry Rd', null, {includeNominatim:false})).length, 1);
    assert.equal(count, 2);
});

test('state abbreviations remain in the provider query and match structured region codes', async () => {
    const requests = [];
    const api = geocoder(async url => {
        requests.push(url);
        return url.includes('photon') ? reply({features:[]}) : reply([
            {lat:'41.5',lon:'-72.5',display_name:'94, Gerry Road, Hartford, Connecticut',address:{house_number:'94',road:'Gerry Road','ISO3166-2-lvl4':'US-CT'}}
        ]);
    });
    const results = await api.searchPlaces('94 Gerry Rd Hartford CT');
    assert.equal(results.length, 1);
    assert.match(decodeURIComponent(requests[0]), /q=94 Gerry road Hartford CT/);
});

const office = {
    geometry:{coordinates:[-71.0788755,42.3915308]},
    properties:{name:'Mass General Brigham',osm_id:409647473,osm_type:'W',housenumber:'399',
        street:'Revolution Drive',city:'Somerville',state:'MA',postcode:'02145'}
};
const nearOffice = {geometry:{coordinates:[-71.07,42.36]},properties:{...office.properties,city:'Boston',osm_id:1,postcode:'02111'}};
const boston = {lat:42.36,lng:-71.07};
const query = 'Mass general Brigham somerville';
const nomOffice = {name:office.properties.name,display_name:'Mass General Brigham, 399, Revolution Drive, Somerville, Massachusetts, 02145',
    address:{house_number:'399',road:'Revolution Drive',city:'Somerville'},lat:'42.3915308',lon:'-71.0788755',osm_type:'way',osm_id:409647473};

test('business and city outrank a nearer branch; both providers resolve one OSM place', async () => {
    const api=geocoder(async url=>reply(url.includes('photon')?{features:[nearOffice,office]}:[nomOffice]));
    const items=await api.searchPlaces(query,boston);
    assert.equal(items.length,2);
    assert.equal(items[0].shortTitle,'Mass General Brigham');
    assert.match(items[0].displayName,/Somerville/);
    assert.ok(items[0].distKm>items[1].distKm);
    assert.ok(items[1].unconfirmed);
    assert.equal(api.instantPlaces('MGB Somer',boston).length,1);
    assert.equal(api.instantPlaces('399 Revolution Dr 02145',boston).length,1);
    assert.equal(api.instantPlaces('399 Revolution Dr 02146',boston).length,0);
    assert.equal(api.instantPlaces('398 Revolution Dr',boston).length,0);
});

test('one typo includes swaps, insertions, omissions and substitutions; numeric tokens stay exact', async () => {
    let calls=0;
    const api=geocoder(async()=>{calls++;return reply({features:[office]});});
    await api.searchPlaces(query,boston,{includeNominatim:false});
    for(const word of ['brighma','briigham','brighm','brighan']) {
        const hits=api.instantPlaces('Mass General '+word+' Somerville',boston);
        assert.equal(hits[0]?.correction,'brigham',word);
    }
    assert.equal(api.instantPlaces('399 Revolutoin Dr',boston)[0]?.correction,'revolution');
    assert.equal(api.instantPlaces('Mass General Brigham 02146',boston).length,0);
    assert.equal(api.instantPlaces('Mass Genral Brighma Somerville',boston).length,0);
    assert.equal(api.instantPlaces('Bri',boston)[0].correction,'');
    assert.equal(calls,1);
});

test('saved places work without network, folding accents, punctuation and legacy numbered labels',()=>{
    const api=geocoder(()=>{throw Error('instant search must be local');});
    const saved=[{...boston,shortTitle:'Renée’s Café',displayName:'Renée’s Café, Salem',saved:'recent'},
        {...boston,shortTitle:'Work',displayName:'94, Gerry Road, Brookline',saved:'favorite'}];
    assert.equal(api.instantPlaces("Renee's cafe Sal",null,saved)[0]?.shortTitle,'Renée’s Café');
    assert.equal(api.instantPlaces('94 Gery Rd',null,saved)[0]?.correction,'gerry');
    assert.equal(api.instantPlaces('94 Gerry St',null,saved).length,0);
    assert.equal(api.instantPlaces('94 Gerry Rd Lynnfield',null,saved).length,0);
    assert.equal(api.instantPlaces('',null,saved).length,2);
});

test('explicit cold typo recovery validates original query, and never expands automatic or numbered requests',async()=>{
    const calls=[];
    const api=geocoder(async url=>{
        const q=new URL(url).searchParams.get('q');calls.push(q);
        return reply(url.includes('photon')?{features:q==='mass general somerville'?[nearOffice,office]:[]}:[]);
    });
    const typo='mass general brighma somerville';
    assert.equal((await api.searchPlaces(typo,null,{includeNominatim:false})).length,0);
    assert.deepEqual(calls,[typo]);
    const results=await api.searchPlaces(typo);
    assert.equal(results.length,1);
    assert.equal(results[0].correction,'brigham');
    assert.match(results[0].displayName,/Somerville/);
    assert.equal(calls.length,5);
    await api.searchPlaces('399 Revolution Dr Somerville');
    assert.equal(calls.length,7);
});

test('fast results are usable while a shared slow suggestion is outstanding; cancelling one subscriber keeps the other',async()=>{
    let release,photonCalls=0;
    const api=geocoder(async url=>{
        if(!url.includes('photon'))return reply([nomOffice]);
        photonCalls++;
        return new Promise(resolve=>{release=()=>resolve(reply({features:[office]}));});
    });
    const controller=new AbortController();
    const typing=api.searchPlaces(query,boston,{includeNominatim:false,signal:controller.signal});
    const seen=[];
    const submission=api.searchPlaces(query,boston,{onResults:list=>seen.push(list[0].shortTitle)});
    controller.abort();
    await assert.rejects(typing,{code:'ABORTED'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(seen,['Mass General Brigham']);
    release();
    assert.equal((await submission).length,1);
    assert.equal(photonCalls,1);
});

test('submitted POI search recovers a typo before a slow autocomplete finishes; no wrong branch or double retry',async()=>{
    const queries=[];
    let release;
    const api=geocoder(async url=>{
        const q=new URL(url).searchParams.get('q');
        queries.push([q,Date.now()]);
        if(url.includes('photon'))return new Promise(resolve=>release=()=>resolve(reply({features:[office]})));
        return reply(q==='mass general, somerville'?[nomOffice,{...nomOffice,osm_id:2,display_name:'Mass General Brigham, Newton'}]:[]);
    });
    let early;
    const result=api.searchPlaces('Mass General Brighma Somerville',null,{onResults:items=>{early??=items;}});
    try{
        for(let n=0;!early&&n<60;n++)await new Promise(resolve=>setTimeout(resolve,40));
        assert.equal(early?.length,1);
        assert.equal(early[0].correction,'brigham');
        assert.ok(queries[2][1]-queries[0][1]>=990);
    }finally{release();}
    assert.equal((await result).length,1);
    assert.equal(queries.length,3);
});

test('editing while waiting for the rescue slot prevents the extra request',async()=>{
    const controller=new AbortController();
    const requests=[];
    const api=geocoder(async (url,{signal})=>{
        requests.push(url);
        if(url.includes('photon'))return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted'))));
        return reply([]);
    });
    const result=api.searchPlaces(query,null,{signal:controller.signal});
    await new Promise(resolve=>setImmediate(resolve));
    controller.abort();
    await assert.rejects(result,{code:'ABORTED'});
    assert.equal(requests.length,2);
});
test('query normalization keeps postal codes, multiword localities and numbered roads distinct',()=>{
    const api=geocoder();
    assert.equal(api.queryInfo('９４,   Gerry Rd., Brookline MA 02467').clean,'94 Gerry road, Brookline MA 02467');
    assert.equal(api.queryInfo('02145 Somerville').numbered,false);
    assert.equal(api.queryInfo('12345 Jackson St').numbered,true);
    assert.equal(api.rescueQuery(api.queryInfo('Columbia University, New York, NY')),'columbia, new york ny');
    assert.equal(api.rescueQuery(api.queryInfo('Mass General Brighma Somerville MA')),'mass general, somerville ma');
    for(const q of ['399 Revolution Drive', 'Museum New York 10001', 'Harvard Street Boston','Bank'])assert.equal(api.rescueQuery(api.queryInfo(q)),'');
});
