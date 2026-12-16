const test=require('node:test'),assert=require('node:assert/strict');
const C=require('../js/glare-context'),W=require('../js/weather-radiation');
const S=require('../js/sun-paths');
const {fixture}=require('../tools/compare-corridors.cjs');
const {graph,astar,qlearn,beta,proxy}=require('../tools/solar-policies.cjs');
const clear={p1:[42,-71],heading:270,sunAltitude:9,sunAzimuth:270,glareRisk:.85,
    segmentDurationSec:4,weather:{rainMm:.5},irradiance:{dni:580,model:'OPEN_METEO_FORECAST'},occlusionRatio:0};
const shade={...clear,glareRisk:0,confirmedShade:true,occlusionRatio:1};

test('rain belongs only to its forecast interval and missing rain is not zero',()=>{
    const times=[0,3600000,7200000],a=[500,500,500];
    const cloud={times,total:a,high:a,low:a,mid:a,rain:[0,2,null]};
    const location={requestedLat:42,requestedLng:-71,cloud,radiation:{times,dni:a,direct:a,diffuse:a,shortwave:a}};
    const get=t=>W.interpolateAt({locations:[location]},42,-71,t).rainMm;
    assert.equal(get(60000),2);assert.equal(get(3600000),2);
    assert.equal(get(3600001),null);delete cloud.rain;assert.equal(get(0),null);
});
test('wet reflection needs rain, beam, geometry and open sky',()=>{
    assert.ok(C.wet(clear)>0);
    for(const patch of [{heading:130},{weather:null},{weather:{rainMm:0}},{irradiance:{dni:40}},
        {occlusionRatio:1},{shadeSource:'tunnel'},{sunAltitude:33},{sunAltitude:1,roadPitch:3}]){
        assert.equal(C.wet({...clear,...patch}),0);
    }
});
test('glass needs a tagged vertical face intersecting the reflected ray and sufficient height',()=>{
    const scene=(material,height)=>C.glassIndex({pack:{elements:[{type:'way',nodes:[1,2],
        tags:{building:'yes','building:material':material,height}}]},nodes:new Map([[1,[-71.0003,41.9999]],[2,[-71.0003,42.0001]]])});
    const sunBehind={...clear,sunAzimuth:90};
    assert.ok(C.glass(sunBehind,scene('glass',10)));
    assert.ok(!C.glass(sunBehind,scene('glass',3)));
    assert.ok(!C.glass(sunBehind,scene('concrete',20)));
    assert.ok(!C.glass({...sunBehind,heading:200},scene('glass',20)));
    assert.ok(!C.glass(clear,scene('glass',20)));
});
test('FARS cells are time and location scoped and cannot create a warning',()=>{
    const near=C.historyIndex([[42000,-71000,7]]);
    assert.equal(near([42,-71],new Date(2025,6,1,8)),true);
    assert.equal(near([42,-71],new Date(2025,6,1,15)),false);
    assert.equal(near([42.01,-71],new Date(2025,6,1,7)),false);
    assert.equal(near([42,-71],NaN),false);
});
test('shade exits require evidence and expire for guidance',()=>{
    const a={segments:[shade,clear,shade,clear]};
    assert.equal(C.inspect(a).exits,2);
    assert.equal(C.inspect({segments:[{...shade,segmentDurationSec:1},clear]}).exits,0);
    assert.ok(C.exitAhead(a.segments,0,.2));
    assert.ok(!C.exitAhead([{...shade,shadeFresh:false},clear],0,.2));
    assert.ok(!C.exitAhead([shade,{...clear,occlusionRatio:null}],0,.2));
    assert.ok(!C.exitAhead([shade,{...clear,irradiance:{dni:600}}],0,.2));
    assert.equal(clear.glareRisk,.85);
});
test('stop suggestions require evidence on both departure samples, confirmed detour and ample exposure',()=>{
    const route={segments:Array.from({length:30},()=>({...clear,segmentDurationSec:10,distanceMeters:20}))};
    const place={aheadMeters:160,corridorMeters:20,detour:{extraSeconds:80,arriveSec:90,uturns:0}};
    const estimate=(_,at)=>at<300000?.8:.1;
    const option=C.rest(route,[place],0,0,estimate);
    assert.equal(option.wait,5);assert.ok(option.saved>=180);
    assert.equal(C.rest(route,[{...place,blocked:true}],0,0,estimate),null);
    assert.equal(C.rest(route,[{...place,detour:null}],0,0,estimate),null);
    assert.equal(C.rest(route,[place],0,0,()=>null),null);
    assert.equal(C.rest(route,[place],0,0,()=>.9),null);
    assert.equal(C.rest(route,[place],0,0,(_,at)=>at<300000?.9:null),null);
});
test('0, low and high preferences trade time only among prequalified alternatives',()=>{
    global.ShadowRouter={glareMetrics:a=>a};
    const r=(durationSec,burden)=>({durationSec,analyzed:{burden,longestSeconds:0}});
    const a=r(600,180),b=r(650,125),c=r(690,110);
    assert.deepEqual(C.rank(a,[b,c],0),[]);
    assert.deepEqual(C.rank(a,[b,c],10),[]);
    assert.deepEqual(C.rank(a,[b,c],50),[b]);
    assert.deepEqual(C.rank(a,[b,c],100),[c,b]);
    assert.equal(C.setWeight(-1),0);assert.equal(C.setWeight(110),100);assert.equal(C.setWeight(NaN),75);
    delete global.ShadowRouter;
});
test('clipped corridor recovery still respects direction, access and turns',()=>{
    for(let i=0;i<12;i++)for(const blocked of [false,true]){
        const {graph,raw,light}=fixture(i,true,blocked);
        assert.equal(S.probes(graph,raw,light,{mode:'glareFree'}).length,blocked?0:1);
        assert.equal(S.probes(graph,raw,light,{mode:'glareFree',weight:0}).length,0);
    }
});
test('benchmark separates distance, signed low sun angle, shaded exposure and Q reward',()=>{
    const a=[40,-74],b=[40,-74.01],c=[40.001,-74.005];
    const leg=(p,q,h)=>[p,q,10,h,10,270,.5,0,500];
    const direct={line:[leg(a,b,270)]},other={line:[leg(a,c,280),leg(c,b,260)]};
    const g=graph([direct,other]);
    assert.equal(astar(g),direct);assert.equal(qlearn(g,1),other);
    assert.equal(beta(270,31,270),0);assert.ok(beta(90,5,270)<0);
    assert.equal(proxy(270,10,270,800,1),0);
});
