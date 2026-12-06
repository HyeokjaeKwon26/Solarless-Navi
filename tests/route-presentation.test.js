const test = require('node:test');
const assert = require('node:assert/strict');
const presentation = require('../js/route-presentation');

test('screened portions are a solid overlay with distinct building and terrain intervals',()=>{
    const segments=[0,1,2,3,4].map(i=>({p1:[0,i],p2:[0,i+1],segmentDurationSec:10}));
    const mask=Uint8Array.of(1,0,0,0,1),shield=Uint8Array.of(0,1,1,2,0);
    const timeline=presentation.glareTimeline(segments,mask,shield);
    assert.equal(timeline.strongSeconds,20);
    assert.equal(timeline.longest.seconds,10);
    assert.deepEqual(timeline.screenedRuns.map(r=>[r.start,r.seconds,r.source]),[[10,20,1],[30,10,2]]);
    assert.equal(presentation.sampleAt(timeline,30).source,2);
    const runs=presentation.segmentRuns(segments,0,Infinity,mask,shield);
    assert.equal(runs.length,3);
    assert.equal(runs[1].style.color,presentation.screenedColor);
    assert.equal(runs[1].style.dashArray,null);
    assert.equal(runs[1].points.length,4);
});

test('a departure preview highlights only its own intervals, even on previously confirmed shade',()=>{
    const segments=[0,1,2,3].map(i=>({p1:[0,i],p2:[0,i+1],segmentDurationSec:30,confirmedShade:true,glareRisk:0}));
    const mask=Uint8Array.from([1,0,1,1]);
    const runs=presentation.segmentRuns(segments,0,Infinity,mask);
    assert.equal(runs.length,2);
    assert.equal(runs[1].style.color,presentation.colors.uncertain);
    assert.equal(runs[1].points.length,3);
    const preview=presentation.glareTimeline(segments,mask);
    assert.equal(preview.uncertainSeconds,90);
    assert.equal(preview.longest.start,60);
    assert.equal(presentation.glareTimeline(segments).strongSeconds,0);
});

test('glare review uses elapsed time, preserves gaps in confidence and reaches the final bend', () => {
    const low = {segmentDurationSec:1};
    const high = {segmentDurationSec:12,glareRisk:.8,occlusionRatio:0,irradiance:{model:'OPEN_METEO_FORECAST'}};
    const unknown = {...high,occlusionRatio:null,segmentDurationSec:20};
    const timeline = presentation.glareTimeline([...Array(301).fill(low),high,{segmentDurationSec:0},unknown,low,high]);
    assert.deepEqual(timeline.longest, {first:301,last:303,start:301,seconds:32});
    assert.equal(timeline.strongSeconds,44);
    assert.equal(timeline.uncertainSeconds,20);
    assert.equal(presentation.sampleAt(timeline,301).uncertain,false);
    assert.equal(presentation.sampleAt(timeline,313).uncertain,true);
    assert.equal(presentation.sampleAt(timeline,323).fraction,.5);
    assert.equal(presentation.sampleAt(timeline,Infinity),null);
    assert.equal(presentation.sampleAt(timeline,500).fraction,1);
    assert.equal(presentation.sampleAt(timeline,-1).index,0);
    assert.equal(presentation.sampleAt(presentation.glareTimeline([]),0),null);
    assert.equal(presentation.elapsedLabel(86,'ko-KR'),'1분 26초');
    assert.equal(presentation.elapsedLabel(119.9,'en'),'2 min');
    assert.equal(presentation.elapsedLabel(.2,'en'),'<1 s');
});
test('route colors preserve priority and distinguish modeled from estimated shade', () => {
    assert.equal(presentation.segmentColor({glareRisk:0.46,occlusionRatio:0,irradiance:{model:'OPEN_METEO_FORECAST'}}), presentation.colors.glare);
    assert.equal(presentation.segmentColor({glareRisk:0.46,occlusionRatio:null}), presentation.colors.uncertain);
    assert.equal(presentation.assessment({glareRisk:.9,occlusionRatio:null}).warningRisk, 0);
    assert.equal(presentation.segmentStyle({glareRisk:.9,occlusionRatio:null}).dashArray, '7 7');
    assert.equal(presentation.assessment({glareRisk:.9,occlusionRatio:0,irradiance:{model:'BIRD'}}).uncertain, true);
    assert.equal(presentation.segmentColor({glareRisk:0.45,confirmedShade:true}), presentation.colors.shade);
    assert.equal(presentation.segmentColor({shadeState:'estimated-shade',shadeScore:0.51}), presentation.colors.estimated);
    assert.equal(presentation.segmentColor({shadeState:'estimated-shade',shadeScore:0.5}), presentation.colors.normal);
    assert.equal(presentation.segmentColor({shadeState:'uncertain',shadeScore:1}), presentation.colors.normal);
    assert.equal(presentation.segmentColor({shadeState:'night'}), presentation.colors.normal);
});

test('batched route lines retain every bend, split gaps and styles, and bound the live redraw', () => {
    const points = Array.from({length:102}, (_,i)=>[i%3,i]);
    const segments = points.slice(1).map((p2,i)=>({p1:points[i],p2}));
    assert.deepEqual(presentation.segmentRuns(segments)[0].points,points);
    segments[40].glareRisk = .9;
    segments[45].p1 = [50,50];
    const runs = presentation.segmentRuns(segments, 4, 32);
    assert.deepEqual(runs.map(run=>run.start), [4,36,40,41,45,77]);
    assert.equal(runs[2].style.dashArray, '7 7');
    for (const run of runs) {
        assert.ok(run.points.length <= 33);
        for (let i=1; i<run.points.length; i++) {
            const segment = segments[run.start+i-1];
            assert.deepEqual(run.points.slice(i-1,i+1),[segment.p1,segment.p2]);
            assert.deepEqual(run.style,presentation.segmentStyle(segment));
        }
    }
});
test('fallback explanations distinguish no candidates, limits, and no modeled improvement', () => {
    for (const lang of ['ko','en']) for (const reason of ['no-candidates','budget','ratio','no-improvement','incomparable']) {
        assert.ok(presentation.fallbackText(reason,lang).length > 20);
        assert.ok(!presentation.fallbackText(reason,lang).includes('undefined'));
    }
});
test('both legends describe every rendered color and explain the estimates', () => {
    for(const language of ['en-US','ko-KR']){
        const labels=presentation.labels(language);
        assert.equal(labels.items.length,Object.keys(presentation.colors).length);
        assert.ok(labels.note && labels.saver && labels.previewAddress && labels.previewGps);
    }
    assert.match(presentation.labels('en-US').note,/not field-verified/);
    assert.match(presentation.labels('ko-KR').note,/교통 정체 표시가 아닙니다/);
});
