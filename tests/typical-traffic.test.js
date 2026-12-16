'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const geo=require('../js/public-traffic');
const date=new Date('2026-12-15T22:00:00Z'); // 17:00 Tuesday EST
const base='https://services1.arcgis.com/ceiitspzDAHrdGO1/arcgis/rest/services/MassDOT_Corridors_and_API_Service_Update/FeatureServer';
const line=[[-71.17,42.31],[-71.17,42.32],[-71.17,42.33]];
const meters=geo.distance(line[0],line[2]);
const steps=[{duration:100,distance:meters,ref:'I 95'}];
function fixture(t,respond,when=date){
    const calls=[];
    t.mock.method(Date,'now',()=>+when);
    t.mock.method(globalThis,'fetch',async(url,options)=>{
        assert.equal(options.credentials,'omit');
        assert.equal(options.referrerPolicy,'no-referrer');
        calls.push(url);
        return new Response(JSON.stringify(respond(url)));
    });
    const id=path.resolve(__dirname,'../js/typical-traffic.js');
    delete require.cache[id];
    const api=require(id);
    return {api,calls};
}
function mass(url){
    if(url===base+'/2?f=json')return {editingInfo:{dataLastEditDate:+date-3600000}};
    if(url.startsWith(base+'/0/query?'))return {features:[{
        geometry:{type:'LineString',coordinates:line},properties:{SegID:'test',Corridor:'I-95'}
    }]};
    if(url.startsWith(base+'/2/query?'))return {features:[{
        attributes:{DayOfWeekNum:2,MilitaryTime:17,SegmentId:'test',TravelTime:3,Speed:meters/(1609.344*.05),Miles:meters/1609.344}
    }]};
    throw Error('unexpected request');
}
test('typical times require fresh table edits, scoped public requests and no private coordinates',async t=>{
    const {api,calls}=fixture(t,()=>({editingInfo:{dataLastEditDate:+date-32*86400000,lastEditDate:+date}}));
    await api.warm([[2,48],[0,0]],date);
    await api.warm(line,new Date('2024-01-01'));
    assert.equal(calls.length,0);
    await Promise.all([api.warm(line,date),api.warm(line,date)]);
    await api.warm(line,date);
    assert.deepEqual(calls,[base+'/2?f=json']);
    assert.deepEqual(api.describe(line,steps,date),[null]);
});
test('fresh MassDOT minutes, complete directed geometry and road ref are checked together',async t=>{
    const {api,calls}=fixture(t,mass);
    await api.warm(line,date);
    assert.equal(calls.length,3);
    assert.ok(decodeURIComponent(calls.find(x=>x.includes('/2/query?'))).includes('DayOfWeekNum=2 AND MilitaryTime=17'));
    assert.ok(!calls.some(x=>x.includes('-71.17')||x.includes('42.31')));
    const [out]=api.describe(line,steps,date);
    assert.ok(Math.abs(out.seconds-180)<.001);
    assert.equal(out.coverage,1);
    assert.equal(out.source,'MassDOT');
    const split=api.describe(line,[{...steps[0],distance:meters/2},{...steps[0],distance:meters/2}],date);
    assert.ok(split.every(d=>Math.abs(d.seconds-90)<.001));
    assert.deepEqual(api.describe(line,[{...steps[0],ref:'I 93'}],date),[null]);
    assert.deepEqual(api.describe(line.toReversed(),steps,date),[null]);
    assert.deepEqual(api.describe(line.map(([x,y])=>[x+.00013,y]),steps,date),[null]);
    assert.deepEqual(api.describe([line[0],[-71.169,42.32],line[2]],steps,date),[null]);
    assert.deepEqual(api.describe(line,steps,new Date(+date+3600000)),[null]);
    assert.deepEqual(api.describe(line,steps,new Date(+date+3590000)),[null]);
    assert.deepEqual(api.describe([],[],date),[]);
    const roadClock=require('../js/road-timing')({TypicalTraffic:api,RoadControls:{plan:()=>({controls:[]})}});
    const integrated=roadClock.plan(line,steps,100,date);
    assert.ok(integrated.breakdown.typicalSec>0&&integrated.breakdown.typicalSec<=55.01);
    assert.equal(integrated.breakdown.priorSec,0);
    assert.equal(roadClock.plan(line,steps,100,date,false).extra,undefined);
    Date.now.mock.mockImplementation(()=>+date+5*3600000);
    assert.deepEqual(api.describe(line,steps,date),[null]);
});
test('NYC historical median requires independent dates for identical intact links and same local hour',async t=>{
    const ny=[[-73.98,40.72],[-73.98,40.723],[-73.98,40.726]];
    function encode(values){
        let prev=[0,0],out='';
        for(const p of values)for(const i of [1,0]){
            const val=Math.round(p[i]*1e5),delta=val-prev[i];prev[i]=val;
            let x=delta<0?~(delta<<1):delta<<1;
            while(x>=32){out+=String.fromCharCode(63+32+(x&31));x>>>=5;}
            out+=String.fromCharCode(63+x);
        }
        return out;
    }
    const when=new Date('2026-03-10T21:00:00Z'); // 17:00 EDT, four prior Tuesdays were EST
    const sample=(day,n,sec)=>({link_id:'a',n,sec,day:day+'T00:00:00.000',link_points:ny.map(p=>p[1]+','+p[0]).join(' '),
        encoded_poly_line:encode(ny),encoded_poly_line_lvls:'BBB'});
    const rows=[sample('2026-03-03',12,61),sample('2026-02-24',12,64),sample('2026-02-17',12,50),
        sample('2026-02-10',1,5),sample('2026-03-04',12,200)];
    const {api,calls}=fixture(t,()=>rows,when);
    await api.warm(ny,when);
    assert.equal(calls.length,1);
    const where=new URL(calls[0]).searchParams.get('$where');
    assert.match(where,/2026-03-03T17:00:00/);
    assert.ok(!where.includes('-73.98'));
    const step=[{distance:geo.distance(ny[0],ny[2]),duration:45}];
    const [out]=api.describe(ny,step,when);
    assert.equal(out.source,'NYC DOT');
    assert.equal(out.seconds,61);
    assert.deepEqual(api.describe(ny.toReversed(),step,when),[null]);
    rows[2].encoded_poly_line_lvls='BB';
    const other=new Date(+when+3600000);
    await api.warm(ny,other);
    assert.deepEqual(api.describe(ny,step,other),[null]);
});
test('typical times fail closed on unavailable, malformed and oversized public responses',async t=>{
    let mode=0;
    const {api,calls}=fixture(t,url=>{
        if(!mode)throw Error('offline');
        if(mode===1)return {editingInfo:{dataLastEditDate:+date},padding:'a'.repeat(80000)};
        if(mode===2)return {error:'rate-limited'};
        const answer=mass(url);
        if(url.includes('/2/query?'))answer.features[0].attributes.TravelTime*=60;
        return answer;
    });
    await api.warm(line,date);
    assert.equal(calls.length,1);
    assert.deepEqual(api.describe(line,steps,date),[null]);
    for(mode=1;mode<=3;mode++){
        Date.now.mock.mockImplementation(()=>+date+mode*360000);
        await api.warm(line,date);
        assert.deepEqual(api.describe(line,steps,date),[null]);
    }
    assert.equal(calls.length,6);
});
