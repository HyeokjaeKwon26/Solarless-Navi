const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../js/field-evidence.js');
const {decode,compare}=require('../tools/analyze-validation.cjs');
const zip=require('fflate');

const start=1750000000000;
const segment={passTime:new Date(start),occlusionRatio:0,shadeState:'confirmed-clear',glareRisk:.1,
    heading:90,roadPitch:1,sunAltitude:12,irradiance:{model:'OPEN_METEO_FORECAST',dni:655}};
function fixture(){
    const plan=E.plan({analyzed:{segments:[segment],coordinates:[[-71,42],[-71.1,42.1]]}},start,'glareFree',5);
    const trip={started:start,ended:start+3000,version:'1.3.70',code:74,reason:'arrived',camera:true,routes:[plan]};
    const rows=[];
    for(const [seq,lux] of [12000,12000,2000,1800].entries()){
        const at=start+1000*seq;
        const sensor=E.mark({cameraState:'active',light:{at,lux},image:{at,centerBright:.15,brightFraction:.1}},at);
        const r={seq,at,lat:42,lng:-71,street:'Private Street',segment:0,route:0,progress:seq*10,valid:true,sensor,accuracy:5,
            planned:plan.segments[0],live:{...plan.segments[0],occlusion:seq>=1?1:0,passAt:at}};
        r.signal=E.classify(r,rows.at(-1));
        rows.push(r);
    }
    return {trip,rows};
}
test('immutable planned predictions survive weather refreshes and use bounded geometry',()=>{
    const s={...segment};
    const a={segments:[s,s],coordinates:[[1,2],[3,4],[5,6]]};
    const p=E.plan({analyzed:a},start,'shade',1);
    s.glareRisk=.99;a.coordinates[0][0]=100;
    assert.equal(p.segments[0].risk,.1);
    assert.equal(p.segments[0].passAt,start);
    assert.deepEqual(p.coordinates,[[1,2],[3,4]]);
    assert.equal(p.truncated,true);
});
test('stale, missing and saturated measurements cannot masquerade as positive glare observations',()=>{
    const at=start;
    const r={valid:true,at,sensor:E.mark({image:{at:at-5000,centerBright:.8,brightFraction:.5},light:{at:at-6000,lux:8000}},at)};
    assert.equal(E.classify(r),'unknown');
    assert.equal(E.classify({...r,sensor:E.mark(null,at)}),'unknown');
    assert.equal(E.classify({...r,sensor:E.mark({image:{at,centerBright:1,brightFraction:1}},at)}),'observed');
    assert.equal(E.classify({...r,valid:false}),'unknown');
    assert.equal(E.summary([r]).labels,0);
});
test('both ZIP variants preserve timing while coordinates require opt-in and names always stay local',()=>{
    const {trip,rows}=fixture();
    for(const precise of [false,true]){
        const file=E.archive(trip,rows,precise);
        const decoded=decode(file);
        const text=JSON.stringify(decoded);
        assert.equal(text.includes('Private Street'),false);
        assert.equal(text.includes('"coordinates"'),precise);
        assert.equal(text.includes('"lat"'),precise);
        assert.equal(decoded.rows[1].live.passAt,start+1000);
        assert.deepEqual(Object.keys(zip.unzipSync(file)).sort(),['routes.json','samples.json','session.json','timeline.csv']);
    }
});
test('analyzer keeps inferred edges separate from human observations, exclusions and calibration',()=>{
    const {trip,rows}=fixture();
    rows[0].glare=true;rows[3].glare=false;rows[3].live.evidence=false;
    const session=decode(E.archive(trip,rows,true));
    const out=compare([session]);
    assert.equal(out.automaticCalibration,false);
    assert.equal(out.thresholdEvaluation.eligible,false);
    assert.equal(out.trips[0].live.miss,1);
    assert.equal(out.trips[0].live.excluded,1);
    assert.equal(out.trips[0].boundaryCandidates[0].offsetMeters,10);
    assert.equal(out.trips[0].review[0].notes[0],'driver-miss');
    assert.throws(()=>compare([session,session]),/Duplicate/);
    rows[1].valid=false;
    assert.deepEqual(compare([decode(E.archive(trip,rows,false))]).trips[0].boundaryCandidates,[]);
});
test('invalid time order, unrecognized files and partial ZIPs fail closed',()=>{
    const {trip,rows}=fixture();
    rows[1].at=rows[0].at;
    assert.throws(()=>decode(E.archive(trip,rows,false)),/Invalid sample/);
    assert.throws(()=>decode(zip.zipSync({'unexpected.txt':new Uint8Array()})),/Unexpected/);
    assert.throws(()=>decode(zip.zipSync({})),/Incomplete/);
});
test('a two-hour trial fits the Android export and local analysis budgets',()=>{
    const {trip,rows}=fixture();
    const points=Array.from({length:7200},(_,seq)=>({...rows[0],seq,at:start+seq*1000}));
    const file=E.archive(trip,points,true);
    assert.ok(file.length<9*1024*1024);
    assert.equal(decode(file).rows.length,7200);
});
