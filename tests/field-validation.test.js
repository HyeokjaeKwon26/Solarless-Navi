const test=require('node:test');
const assert=require('node:assert/strict');
const E=require('../js/field-evidence.js');
const {decode,compare}=require('../tools/analyze-validation.cjs');
const {series,report}=require('../tools/validation-report.cjs');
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
test('offline chart is identical for both exports and excludes absolute time, paths and supplied text',()=>{
    const {trip,rows}=fixture();
    rows[1].glare=true;
    rows[1].lat=42.456789;
    trip.routes[0].mode='</script><img src="https://invalid.example">';
    const full=decode(E.archive(trip,rows,true));
    const html=report(full);
    assert.equal(html,report(decode(E.archive(trip,rows,false))));
    for(const privateData of [String(start),'42.456789','Private Street','invalid.example'])assert.equal(html.includes(privateData),false);
    assert.deepEqual(series(full).points.map(p=>p.t),[0,1000,2000,3000]);
    assert.equal(series(full).points[2].edge,10);
    assert.equal(series(full).miss,1);
});
test('missing sensor readings and unreliable locations leave gaps in the offline chart',()=>{
    const {trip,rows}=fixture();
    rows[0].sensor.lightFresh=false;
    rows[0].sensor.imageFresh=false;
    rows[0].valid=false;
    const [first]=series(decode(E.archive(trip,rows,false))).points;
    for(const key of ['plan','live','screen','lux','center','edge','delta','shade'])assert.equal(first[key],null);
    assert.equal(first.scored,false);
    assert.throws(()=>report({rows:[]}),/Empty/);
});

test('multiple exported drives reject a spurious threshold when the later days disagree',()=>{
    const day=(index,drift=false,version='1.3.70')=>{
        const {trip,rows}=fixture();
        const started=start+86400000*index;
        const samples=Array.from({length:12},(_,seq)=>{
            const glare=seq%2===0;
            const risk=glare?(drift?.47:.74):(drift?.12:.49);
            return {...rows[0],seq,at:started+seq*60000,glare,live:{risk,evidence:true}};
        });
        return decode(E.archive({...trip,version,started,ended:started+720000},samples,false));
    };
    const training=[day(0),day(1)];
    const stable=compare([...training,day(2),day(3)]);
    assert.equal(stable.thresholdEvaluation.recommendedThreshold,.5);
    assert.equal(stable.automaticCalibration,false);
    const shifted=compare([...training,day(2,true),day(3,true)]);
    assert.equal(shifted.thresholdEvaluation.reason,'no-held-out-improvement');
    assert.equal(shifted.thresholdEvaluation.recommendedThreshold,null);
    assert.equal(compare([...training,day(2),day(3,false,'other')]).thresholdEvaluation.reason,'mixed-versions');
});

const R=require('../js/field-review.js');
const {compareEvidence}=require('../tools/validation-comparison.cjs');

test('the original forecast stays intact when a single OSRM edge crosses a shadow',()=>{
    const physics=require('../js/solar-physics.js');
    const saved=globalThis.SolarPhysics;
    globalThis.SolarPhysics=physics;
    try{
        const api={RoadLight:require('../js/road-light.js'),SolarPhysics:physics,
            SunCalc:{getPosition:()=>({azimuth:90,altitude:7})}};
        const s={...segment,p1:[42,-71],segmentDurationSec:40,lightSpan:{length:200,parts:[
            {from:0,to:100,at:start,ratio:0,pitch:0,source:'scene'},
            {from:100,to:200,at:start,ratio:1,pitch:0,source:'scene'}
        ]}};
        const [cell]=E.freezeCells([s],1);
        s.lightSpan.parts[1].ratio=0;
        s.passTime=new Date(0);
        const live={sunAltitude:7,sunAzimuth:90,dni:0};
        const first=E.matchPoint(cell,.25,live,api);
        const second=E.matchPoint(cell,.75,live,api);
        assert.equal(first.passAt,start-10000);
        assert.equal(second.passAt,start+10000);
        assert.equal(first.evidence,true);
        assert.ok(first.risk>.45);
        assert.equal(first.clockRisk,first.risk);
        assert.equal(first.lightRisk,0);
        assert.equal(second.risk,0);
        assert.equal(second.openRisk,first.risk);
        assert.equal(E.matchPoint(cell,.51,live,api).evidence,false);
        assert.equal(E.matchPoint(cell,1.1,live,api),null);
        assert.equal(E.matchPoint(cell,.1,null,api),null);
        assert.equal(s.glareRisk,.1);
    }finally{globalThis.SolarPhysics=saved;}
});
test('geometry lookup survives skipped degenerate edges without assigning the neighbouring road',()=>{
    const segments=[{geometryIndex:0},{geometryIndex:2},{geometryIndex:3}];
    assert.deepEqual([0,1,2,3,4].map(i=>E.lookup(segments,i)),[0,null,1,2,null]);
    assert.equal(E.lookup([{},{}],1),1);
});
test('blind prompts and route taps ignore future risks and never bridge lost fixes or a resume',()=>{
    const rows=Array.from({length:240},(_,seq)=>({seq,route:0,at:start+seq*1000,accuracy:5,valid:true,lat:30,lng:40+seq/10000}));
    const prompts=R.prompts(rows);
    assert.equal(prompts.length,6);
    assert.deepEqual(R.prompts(rows.map((r,i)=>({...r,signal:i%2?'bright-center':'darker',glare:false,live:{risk:i/300}}))),prompts);
    rows[12].resumed=true;
    rows.splice(5,1);
    const p=R.layout(R.project(rows),300,150);
    assert.equal(p[5].link,false);
    assert.equal(p[11].link,false);
    assert.equal(p[12].link,true);
    assert.equal(R.nearest(p,p[40].x,p[40].y,0),40);
    assert.equal(R.nearest(p,0,0,0),-1);
    assert.deepEqual(R.prompts([]),[]);
    assert.deepEqual(R.layout(R.project([]),0,0),[]);
});
test('light edge position uses the sensor clock, rejects gaps and does not invent motion while stopped',()=>{
    const {trip,rows}=fixture();
    rows[2].sensor.light.at-=750;
    const examine=()=>compare([decode(E.archive(trip,rows,false))]).trips[0].boundaryCandidates;
    const [edge]=examine();
    assert.equal(edge.receiptOffsetMeters,10);
    assert.equal(edge.offsetMeters,2.5);
    assert.equal(edge.sensorLagMs,750);
    assert.equal(edge.withinGpsAccuracy,true);
    rows[2].resumed=true;
    assert.deepEqual(examine(),[]);
    rows[2].resumed=false;
    rows[0].accuracy=20;
    assert.deepEqual(examine(),[]);
    rows[0].accuracy=5;
    rows.forEach(r=>r.progress=5);
    assert.deepEqual(examine(),[]);
});
test('paired diagnostics keep common denominators, withhold unobserved rates and separate voluntary labels',()=>{
    const {rows}=fixture();
    for(const r of rows)r.matched={...r.planned,risk:.8,clockRisk:.1,clockEvidence:true,occlusion:0};
    rows[0].glare=true;rows[0].reviewMethod='interval';
    rows[1].live.evidence=false;rows[1].glare=false;
    rows[2].glare=false;rows[2].reviewMethod='manual';
    const out=compareEvidence(rows);
    assert.equal(out.pointVsPassage.count,2);
    assert.equal(out.pointVsPassage.excluded,1);
    assert.equal(out.pointVsPassage.beforeOnlyCorrect,1);
    assert.equal(out.pointVsPassage.afterOnlyCorrect,1);
    assert.equal(out.pointVsClockOnly.count,3);
    assert.equal(out.intervalOnly.count,1);
    assert.equal(out.intervalOnly.before.falseAlarmRate,null);
    assert.equal(out.intervalOnly.after.missRate,1);
    assert.equal(out.manualLabels,1);
});
test('live markers survive redacted export, stay separate from blind comparison and validate their fix age',()=>{
    const {trip,rows}=fixture();
    trip.marks=[{seq:1,at:start+1450,ageMs:450,reason:'linked',lat:42,lng:-71},
        {seq:null,at:start+5000,ageMs:5000,reason:'stale'}];
    rows[1].glare=true;rows[1].reviewMethod='live';
    const item=decode(E.archive(trip,rows,false));
    const stats=compare([item]);
    assert.equal(item.session.marks[0].lat,undefined);
    assert.equal(stats.comparison.liveLabels,1);
    assert.equal(stats.comparison.intervalLabels,0);
    assert.equal(stats.trips[0].timeOnlyCount,1);
    assert.equal(stats.trips[0].liveMarks[0].ageMs,450);
    assert.equal(stats.trips[0].liveMarks[0].confirmed,true);
    trip.marks[0].ageMs=500;
    assert.throws(()=>decode(E.archive(trip,rows,false)),/Invalid live mark/);
    const noFix=decode(E.archive({...trip,marks:trip.marks.slice(1)},[],false));
    assert.equal(compare([noFix]).trips[0].timeOnlyCount,1);
});

test('a live mark retains its GPS point even when the model changed during the preceding 3 seconds',()=>{
    const {trip,rows}=fixture();
    rows[0].live.risk=.8;rows[1].live.risk=.7;
    rows[2].glare=true;rows[2].reviewMethod='live';
    trip.marks=[{seq:2,at:start+2400,ageMs:400,reason:'linked'}];
    const data=()=>decode(E.archive(trip,rows,false));
    const mark=compare([data()]).trips[0].liveMarks[0];
    assert.equal(mark.seq,2);
    assert.deepEqual(mark.prior3s,{samples:3,known:3,spanMs:2000,meters:20,firstSeq:0,minRisk:.1,maxRisk:.8,crossesThreshold:true});
    assert.equal(series(data()).points[2].tap.prior.crossesThreshold,true);
    rows[2].resumed=true;
    assert.equal(compare([data()]).trips[0].liveMarks[0].prior3s.crossesThreshold,null);
    rows[2].resumed=false;rows[1].route=-1;
    assert.equal(compare([data()]).trips[0].liveMarks[0].prior3s.samples,1);
    rows[1].route=0;rows[1].live.evidence=false;rows[0].live.evidence=false;
    assert.equal(compare([data()]).trips[0].liveMarks[0].prior3s.known,1);
    assert.equal(report(data()).includes(String(start)),false);
});

test('time-only HTML report carries relative mark times and no invented risk or raw coordinates',()=>{
    const {trip}=fixture();
    trip.marks=[{seq:null,at:start+1100,ageMs:null,reason:'no-fix'}];
    const d=decode(E.archive(trip,[],true));
    assert.deepEqual(series(d).unlinked,[1100]);
    assert.deepEqual(series(d).points,[]);
    assert.equal(report(d).includes(String(start)),false);
    assert.equal(compare([d]).trips[0].liveMarks[0].prior3s,null);
});
