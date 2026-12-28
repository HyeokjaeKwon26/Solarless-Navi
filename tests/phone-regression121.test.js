'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {compare,summarize}=require('../tools/phone-regression-121.cjs');
const trip=(version,started,rows=[],events=[])=>({session:{version,started,guidance:{events}},rows});
const summarizeOne=(rows,events)=>summarize([trip('1.3.120',1,rows,events)]);
const a='1.3.120',b='1.3.121';

test('quantiles pool measurements, never inter-trip gaps, resumes, invalid accuracy or missing lag',()=>{
    const row=i=>({valid:true,at:i*1000,accuracy:i+1,lat:45,street:'private'});
    const rows=Array.from({length:20},(_,i)=>row(i));
    rows[0].display={at:42,kind:'none'};
    rows[1].display={at:900};
    rows.push({...row(200),resumed:true,valid:false});
    const report=compare([trip(a,1,rows),trip(a,500000,[{valid:false,at:700000}]),
        trip(b,900000,[row(0),row(1),row(3)])],a,b);
    const baseline=report.versions[a],delta=report.comparison.candidateMinusBaseline;
    assert.equal(baseline.reportedAccuracyP95M,19);
    assert.equal(baseline.activeIntervals,19);
    assert.equal(baseline.excludedResumes,1);
    assert.equal(baseline.recordedIntervalP95Ms,1000);
    assert.equal(baseline.fixToGlareDisplayCheckP95Ms,42);
    assert.equal(delta.recordedIntervalP95Ms,1000);
    assert.equal(delta.fixToGlareDisplayCheckP95Ms,null);
    assert.equal(delta.batteryPointsPerHour,null);
    assert.doesNotMatch(JSON.stringify(report),/private|street|"lat"/);
});
test('engine start, end-to-end start and reroute callback clocks stay separate, even with an early callback',()=>{
    const v=(source,id,status,at,extra={})=>({kind:'voice',source,id,status,at,...extra});
    const events=[v('web','w','requested',400),v('android-foreground','g','requested',430),
        v('android-foreground','g','started',550,{engineGroup:'g',elapsedMs:120}),
        v('native-foreground','w','accepted',575,{engineGroup:'g'}),
        v('web','x','requested',700),v('native-foreground','x','accepted',760,{engineGroup:'pending'}),
        v('web','y','requested',800),v('web','y','started',900),v('web','y','started',1200),
        {kind:'recovery-stage',stage:'spoken',elapsedMs:4000}];
    const r=summarizeOne([],events);
    assert.equal(r.speechRequests,3);
    assert.equal(r.pairedStarts,2);
    assert.equal(r.startCoveragePercent,66.67);
    assert.equal(r.androidStartP95Ms,120);
    assert.equal(r.requestToSpeechStartP95Ms,150);
    assert.equal(r.recoveryToSpeechP95Ms,4000);
    assert.equal(summarizeOne([],events.slice(0,2)).requestToSpeechStartP95Ms,null);
});
test('battery rates require 30 continuous unplugged minutes and complete trace metadata',()=>{
    const power=Array.from({length:31},(_,i)=>({kind:'power',at:i*60000,thermal:2,temperatureC:34,
        charging:false,plugged:false,percent:90-Math.floor(i/5)}));
    const valid=summarizeOne([],power);
    assert.equal(valid.batteryPointsPerHour,12);
    assert.equal(valid.batteryDropPoints,6);
    assert.equal(valid.peakThermal,2);
    assert.equal(valid.peakTemperatureC,34);
    for(const change of [{charging:true},{plugged:true},{plugged:null},{percent:96},{percent:null},{at:0}]){
        const rows=power.map((e,i)=>i===5?{...e,...change}:e);
        assert.equal(summarizeOne([],rows).batteryPointsPerHour,null);
    }
    assert.equal(summarizeOne([],power.filter((_,i)=>i!==12)).batteryPointsPerHour,null);
    assert.equal(summarizeOne([],power.slice(0,30)).batteryPointsPerHour,null);
    const partial=trip(a,1,[],power);partial.session.guidance.dropped=1;
    assert.equal(summarize([partial]).batteryPointsPerHour,null);
    assert.equal(summarizeOne([],[]).peakTemperatureC,null);
});
test('duplicate drives, missing releases and non-version labels never produce comparisons',()=>{
    assert.throws(()=>compare([trip(a,1),trip(b,1)],a,b));
    assert.throws(()=>compare([trip(a,1),trip(a,2)],a,b));
    assert.throws(()=>compare([trip(a,1),trip('driver address',2)]));
    assert.throws(()=>compare([trip(a,1),trip(b,2)],a,a));
});
