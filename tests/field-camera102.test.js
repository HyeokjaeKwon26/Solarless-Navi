const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../js/field-evidence');
const R=require('../js/field-review');
const {decode,analyze}=require('../tools/analyze-validation.cjs');
function sample(seq,peak,glare){
    const at=100000+seq*1000;
    const f={at:at-250,aimAt:at-1000,target:'projected',sunClip:peak ? .35 : 0,
        ringClip:0,sunContrast:peak?71:0,relativeY:44};
    const row={seq,at,route:-1,heading:8,valid:true,accuracy:5,
        live:{sunAltitude:12,evidence:true,risk:.8,occlusion:0},
        sensor:E.mark({light:{at,lux:peak?3:3000},image:f},at)};
    row.solarFrame=E.frame(f,row,{...row,at:f.aimAt});
    if(glare!==undefined)row.glare=glare;
    return row;
}
test('driver is the only glare reference, including dark cabins and bright unlabelled samples',()=>{
    const rows=[sample(0,true,false),sample(1,false,true),sample(2,true),sample(3,true,null)];
    const a=E.validation(rows);
    assert.equal(a.passage.falseAlarm,1);assert.equal(a.passage.hit,1);
    assert.equal(a.driver.paired,2);assert.equal(a.driver.withoutPeak,1);assert.equal(a.driver.unrated,1);
    assert.equal(a.driver.unsure,1);
    assert.equal(E.classify(rows[1],rows[0]),'rear-no-peak');
    assert.equal(E.classify(rows[2],rows[1]),'rear-localized');
    for(const r of rows)r.sensor.light.lux=99999;
    assert.deepEqual(a,E.validation(rows));
});
test('a late capture can recover a numeric reading only for the same fix without loosening motion or clock checks',()=>{
    const previous=sample(0,false);
    function replay(override={},patch={},delay=1340){
        const row=Object.assign(sample(1,false),{speed:33},override);
        const prior={...row.sensor.image,...patch};
        const image={at:previous.at+delay,target:'stale',previousSun:prior};
        row.sensor=E.mark({image},row.at,row,previous);
        assert.equal(row.sensor.image.previousSun,undefined);
        row.solarFrame=E.frame(row.sensor.image,row,previous);
        return E.validation([row]).rear;
    }
    assert.equal(replay().recovered,1);
    assert.equal(replay({},{sunClip:.1,sunContrast:50}).localized,1);
    for(const blocked of [{heading:20},{route:3},{resumed:true},{accuracy:19},{speed:2},{valid:false},{at:105000}]){
        assert.equal(replay(blocked).recovered,0);
    }
    for(const bad of [{aimAt:50000},{at:101201},{at:99999},{target:'outside-or-unknown'}]){
        assert.equal(replay({},bad).recovered,0);
    }
    assert.equal(replay({},{},1200).recovered,0);
    assert.equal(replay({},{},2050).recovered,0);
});
test('duplicate and missing frames, uncertain light, night, turns and off-axis targets never vote',()=>{
    const a=sample(0,true,true),bad=sample(2,true,true),stale=sample(3,true,true),night=sample(4,true,true);
    const other=sample(5,true,true),sky=sample(6,true,true);
    bad.sensor.image.target='outside-or-unknown';
    stale.sensor.image.at-=5000;
    night.live.sunAltitude=-1;
    other.solarFrame=undefined;
    sky.solarFrame.signal='diffuse';
    const v=E.validation([a,{...a},bad,stale,night,other,sky]);
    assert.equal(v.driver.paired,1);assert.equal(v.rear.usable,1);
    assert.equal(v.rear.stale,1);assert.equal(v.rear.diffuse,1);assert.equal(v.rear.outside,1);
    assert.equal(v.rear.other,1);
    assert.equal(E.validation([{valid:true,sensor:{}}]).driver.paired,0);
});
test('sampling keeps the interval controls and adds blinded camera examples independent of lux and labels',()=>{
    const rows=Array.from({length:600},(_,i)=>sample(i,i%2));
    const a=R.balanced(rows);
    assert.deepEqual(a,R.balanced(rows.map(r=>({...r,glare:true,sensor:{...r.sensor,light:null}}))));
    for(const i of R.prompts(rows))assert.equal(a.tags.get(i),'interval');
    for(const tag of ['rear-peak','rear-quiet'])assert.ok([...a.tags.values()].includes(tag));
});
test('ZIP export and local analysis agree on camera support without counting missing ratings as negatives',()=>{
    const rows=[sample(0,true,false),sample(1,false),sample(2,true,true)];
    rows[0].sunLabel='partial';
    const trip={started:90000,ended:105000,code:106,version:'1.3.102',camera:true,alignment:'preview',cameraYaw:-7,routes:[]};
    const decoded=decode(E.archive(trip,rows,false));
    assert.equal(decoded.session.cameraYaw,-7);
    assert.equal(decoded.session.alignment,'preview');
    assert.deepEqual(decoded.session.validation,analyze(decoded).validation);
    assert.equal(decoded.session.validation.driver.seatRatings,1);
    assert.equal(decoded.session.validation.driver.withPeak,1);
    assert.equal(decoded.session.validation.driver.noGlare,1);
    assert.ok(!JSON.stringify(decoded).includes('pixels'));
});
