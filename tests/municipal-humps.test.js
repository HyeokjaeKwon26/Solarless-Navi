const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const H=require('../js/speed-humps'),C=require('../js/road-controls'),E=require('../js/field-evidence');
const {review}=require('../tools/review-hump-impacts.cjs');
const zip=require('fflate');
function city(t){
    const cache=new Map(),urls=[];
    const ctx={URLSearchParams,AbortController,setTimeout,clearTimeout,
        localStorage:{setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)},
        fetch:async url=>{
            urls.push(url);
            const p=new URL(url).searchParams;
            const rows=t.features;
            return Response.json(p.has('returnCountOnly')?{count:rows.length}:{features:rows.slice(+p.get('resultOffset'),+p.get('resultOffset')+2)});
        }};
    for(const name of ['municipal-humps','hump-zones','speed-humps','road-controls'])
        vm.runInNewContext(fs.readFileSync(require.resolve('../js/'+name),'utf8'),ctx);
    return {api:ctx.SpeedHumps,match:ctx.RoadControls.match,cache,urls};
}
const point=(properties,coordinates)=>({properties,geometry:{type:'Point',coordinates}});
test('registry contains public fixed destinations, with reviewed exceptions disabled',()=>{
    assert.equal(Object.keys(H.cities).length,36);
    for(const [name,c] of Object.entries(H.cities)){
        assert.match(c.endpoint,/^https:\/\/[^?]+\/(?:Map|Feature)Server\/\d+$/,name);
        assert.match(c.license,/^https:\/\//);
        assert.ok(c.bounds[0]<c.bounds[2]&&c.bounds[1]<c.bounds[3]);
        for(const k of c.kind?[c.kind]:Object.values(c.types))assert.ok(H.types.includes(k),name);
    }
    assert.ok(!H.cities.RanchoCordova&&!H.cities.SaintPaul&&!H.cities.NewHaven);
});
test('Brookline and Cambridge require matching names and geography, city-only zones never become pins',()=>{
    for(const [x,y,s] of [[-71.132,42.334,'Tappan St.'],[-71.138,42.335,'Beaconsfield Road'],
        [-71.14,42.332,'Buckminster Rd'],[-71.136,42.332,'Clark Road'],[-71.14,42.332,'Clinton Road']]){
        assert.equal(H.section(x,y,s),'Brookline');
        assert.equal(H.section(x,y,'Harvard Street'),null);
        assert.equal(H.section(x+1,y,s),null);
    }
    assert.equal(H.section(-71.129,42.379,'Buckingham Street'),'Cambridge');
    assert.equal(H.section(-71.103,42.376,'Buckingham Street'),null);
    assert.equal(H.section(-71.14,42.377,'Lakeview Avenue'),null);
    assert.equal(H.section(-71.1405,42.382,'Lakeview Avenue'),'Cambridge');
    assert.equal(H.section(-71.132,42.334,null),null);
    const line=[[-71.132,42.333],[-71.132,42.335]],steps=[{name:'Tappan Street',distance:222,duration:20}];
    assert.equal(C.match(line,steps).length,0);
    assert.equal(C.plan(line,steps,20,new Date()).extra,0);
    assert.ok(global.TorontoZones.length>900);
    for(const [name,x,y,u,v] of global.TorontoZones)assert.equal(H.section((x+u)/2e5,(y+v)/2e5,name),'Toronto');
});
test('free drive confirms successive moving fixes on an offline street and rejects crossings, noise and GPS gaps',()=>{
    const track=H.trackStreet();
    const fix=(i,h=310,speed=24,accuracy=6)=>track(-71.1354-(i+2)*.000063,42.334234+(i+2)*.0000393,h,speed,accuracy,1000*i);
    assert.equal(fix(0),null);
    assert.equal(fix(1),'Tappan Street');
    assert.equal(fix(2,42),null);
    assert.equal(fix(3),null);
    assert.equal(fix(4,310,24,25),null);
    assert.equal(fix(5),null);
    assert.equal(fix(6),'Tappan Street');
    assert.equal(fix(12),null);
    assert.equal(fix(13,310,0),null);
    assert.equal(fix(14),null);
    assert.equal(fix(15),'Tappan Street');
    assert.equal(fix(16,130),null);
    assert.equal(track(-71.131,42.39,90,25,6,17000),null);
    assert.equal(track(-71.128933,42.3322747,110,25,6,18000),null);
    assert.equal(track(-71.12887,42.33225,110,25,6,19000),null);
    assert.equal(track(-71.135526,42.3343126,130,25,6,21000),null);
    assert.equal(track(-71.135463,42.3342733,130,25,6,22000),'Tappan Street');
});
test('multiple pages, status, street and geometry checks reject a parallel road and a conflicting projection',async t=>{
    const {api,match,urls}=city(t);
    const item=(id,flag,type='Speed Hump',x=-71.10)=>point({ObjectId:id,Location:'Gilman St',Type:type,Installed_:flag},[x,42.39]);
    t.features=[item(1,'y'),item(2,'n'),item(3,'y','Crossing Island'),item(4,'y'),item(5,'y','Raised Crosswalk',-70)];
    await api.importCity('Somerville');
    assert.equal(api.count('Somerville'),1);
    assert.equal(urls.length,4);
    assert.ok(urls.every(u=>!u.includes('-71.1')&&!u.includes('42.39')));
    const road=x=>[[x,42.389],[x,42.391]],steps=[{name:'Gilman Street',distance:500}];
    assert.equal(match(road(-71.1),steps).length,1);
    assert.equal(match(road(-71.1),[{...steps[0],name:'Gilman Road'}]).length,0);
    assert.equal(match(road(-71.10015),steps).length,0);
    assert.equal(match(road(-71.1),[{...steps[0],intersections:[{classes:['tunnel']}]}]).length,0);
    assert.equal(match([...road(-71.10004),...road(-71.09996).reverse()],steps).length,0);
    assert.equal(match([...road(-71.1),...road(-71.09993).reverse()],steps).length,1);
});
test('refresh rejects bad pages, missing fields and implausible drops but honors explicit removals',async t=>{
    const {api,cache}=city(t);
    const item=(i,Status='Constructed')=>point({OBJECTID:i,Street:'Main St',Status},[-122.2+i*.001,37.81]);
    t.features=[item(1),item(2),item(3),item(4)];
    await api.importCity('Oakland');
    const initial=[...cache.values()][0];
    for(const bad of [[item(1)],[item(1),item(2),item(1),item(2)],[],[item(1),item(2),item(3),point({OBJECTID:4},[-122.2,37.81])]]){
        t.features=bad;await assert.rejects(api.importCity('Oakland'));
        assert.equal(api.count('Oakland'),4);assert.equal([...cache.values()][0],initial);
    }
    t.features=[1,2,3,4].map(i=>item(i,'Removed'));
    await api.importCity('Oakland');
    assert.equal(api.count('Oakland'),0);
});
test('virtual markings, proposed and unsupported treatments do not trigger navigation',async t=>{
    const {api}=city(t);
    t.features=['Asphalt - City','Virtual','Virtual+','Speed Table'].map((HumpType,i)=>
        point({OBJECTID:i,Status:i===3?'Proposed':'Installed',HumpType},[-80.16,25.88+i*.001]));
    await api.importCity('NorthMiami');assert.equal(api.count('NorthMiami'),1);
    t.features=['FUTURE -- IN DESIGN','2019','TBD - 2021 - DESIGN PHASE','2099'].map((date_install,i)=>
        point({objectid:i,date_install,route_nam:'Main Rd'},[-157.8,21.33+i*.001]));
    await api.importCity('Hawaii');assert.equal(api.count('Hawaii'),1);
});
test('corridors follow line segments, advisory points never create distance claims, polygon size is capped',async t=>{
    const {api,match}=city(t);
    const coords=[[-73.99,40.7],[-73.99,40.701],[-73.989,40.701]];
    t.features=[{properties:{OBJECTID:1,on_street:'21 STREET',humps:2,date_insta:1580000000000},
        geometry:{type:'MultiLineString',coordinates:[coords]}}];
    await api.importCity('NewYork');
    assert.equal(api.section(-73.99,40.7005,'21st St.'),'NewYork');
    assert.equal(api.section(-73.989,40.7001,'21st St.'),null);
    assert.equal(match(coords,[{name:'21st St',distance:222}]).length,0);
    t.features=[point({OBJECTID_12_13:1,Primary_Street:'Lane Rd',Status:'Installed'},[-118.24,34.01])];
    await api.importCity('LosAngeles');assert.equal(api.section(-118.24,34.01,'Lane Road'),'LosAngeles');
    api.removeCity('LosAngeles');assert.equal(api.section(-118.24,34.01,'Lane Road'),null);
    t.features=[.00005,.02].map((d,i)=>({properties:{OBJECTID:i,OPERATIONAL_STATE:'ACTIVE',ASSET_SUB_TYPE:'SPEED TABLE',LOCATION:'Bugden Avenue'},
        geometry:{type:'Polygon',coordinates:[[[149.10,-35.3],[149.10+d,-35.3],[149.10+d,-35.3+d],[149.10,-35.3]]]}}));
    await api.importCity('Canberra');assert.equal(api.count('Canberra'),1);
});
test('sensor review requires distinct trips, a tight cluster, reliable sampling and explicit precise export',()=>{
    const trip=(started,x=0,heading=90)=>({session:{started,precise:true,type:'solarless-validation'},
        samples:[0,1].map(i=>({valid:true,at:1000*i,accuracy:5,lat:42,lng:-71+i*.0001+x,speed:30,heading,route:1,
            impulseCandidate:i?{at:500,peakMS2:3,mappedWithin20m:false}:null,humpArea:'Brookline',sensor:{}}))});
    const a=trip(1),b=trip(2,.00004);
    assert.equal(review([a,a]).repeated.length,0);
    assert.equal(review([a,trip(3,.00004,270)]).repeated.length,0);
    assert.equal(review([a,trip(3,.001)]).repeated.length,0);
    const group=review([a,b]).repeated[0];
    assert.equal(group.drives,2);assert.equal(group.lng,-70.99993);assert.equal(group.status,'needs-field-check');
    b.samples[1].impulseCandidate.mappedWithin20m=true;
    assert.equal(review([a,b]).repeated.length,0);
    b.session.precise=false;assert.equal(review([b]).candidates,0);
    for(const precise of [false,true]){
        const data=zip.unzipSync(E.archive({routes:[]},a.samples,precise));
        const decoded=zip.strFromU8(data['samples.json']);
        assert.equal(decoded.includes('Brookline'),precise);assert.equal(decoded.includes('"lat"'),precise);
    }
});
