const test = require('node:test');
const assert = require('node:assert/strict');
const presentation = require('../js/route-presentation');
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
