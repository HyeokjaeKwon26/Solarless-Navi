const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const guidance = require('../js/navigation-guidance');
const plain = value => JSON.parse(JSON.stringify(value));

test('road pronunciation expands suffixes without rewriting Saint or Doctor prefixes', () => {
    assert.equal(guidance.spokenRoad('Lee St.'), 'Lee Street');
    assert.equal(guidance.spokenRoad('St. Louis Ave.'), 'St. Louis Avenue');
    assert.equal(guidance.spokenRoad('Dr. Martin Luther King Jr. Blvd.'), 'Dr. Martin Luther King Jr. Boulevard');
    assert.equal(guidance.spokenRoad('I-95 / US-1'), 'Interstate 95 / U S Route 1');
});
test('only named road fragments switch to English; Korean distance and exit stay Korean', () => {
    const plan = guidance.speechSegments('300미터 앞에서 Lee St. · 7번 출구 방면 우회전입니다.', 'ko-KR', ['Lee St.']);
    assert.deepEqual(plan, [{text:'300미터 앞에서 ',lang:'ko-KR'}, {text:'Lee Street',lang:'en-US'}, {text:' · 7번 출구 방면 우회전입니다.',lang:'ko-KR'}]);
    assert.deepEqual(guidance.speechSegments('Turn onto Lee St.', 'en-US', ['Lee St.']), [{text:'Turn onto Lee Street',lang:'en-US'}]);
});
test('native background snapshots carry mixed languages and a following turn', async () => {
    let payload;
    const root = { Date, NavigationGuidance: guidance, NavigationUnits:{system:()=> 'imperial'},
        TTSVoice:{getLanguage:()=> 'ko-KR',isMuted:()=>false,getManeuverText:()=> '우회전'},
        Capacitor:{Plugins:{Pip:{setGuidanceRoute:async value => {payload=value;}}}} };
    root.window=root; vm.createContext(root); vm.runInContext(fs.readFileSync('js/native-navigation.js','utf8'),root);
    root.NativeNavigation.sync({distanceMeters:220,analyzed:{coordinates:[[0,0],[0.001,0],[0.002,0]]},maneuvers:[
        {type:'turn',name:'Lee St.',location:[0.001,0],cumulativeDistance:110},
        {type:'turn',name:'Harvard Ave.',location:[0.002,0],cumulativeDistance:220}]});
    assert.ok(payload.route.turns[0].following.distanceAfter < 180);
    assert.ok(payload.route.turns[0].segments.some(part => part.lang==='en-US' && part.text==='Lee Street'));
    assert.ok(payload.route.turns[0].following.segments.some(part => part.lang==='en-US' && part.text==='Harvard Avenue'));
    assert.equal(payload.route.turns[0].complex,true);
    assert.equal(payload.route.unitSystem,'imperial');
});
test('street hints follow the confirmed pass through a crossing, including the origin and leg boundary',()=>{
    const pts=[[-71.01,42],[-70.99,42],[-70.99,42.01],[-71,42.01],[-71,41.99]];
    const step=(start,end,name,ref)=>({name,ref,geometry:{coordinates:pts.slice(start,end+1)}});
    const legs=[{steps:[step(0,1,'East St','A'),step(1,2,'Connector')]},{steps:[step(2,3,'Connector'),step(3,4,'South St','B')]}];
    const route={analyzed:{coordinates:pts},maneuvers:[],raw:{legs}};
    const fix={lat:42,lng:-71,accuracy:4,timestamp:10000,speedKmh:35};
    for (const [heading,index,name] of [[90,0,'East St'],[180,3,'South St']]) {
        const snap=guidance.match(route,{...fix,heading});
        assert.equal(snap.segmentIndex,index);
        assert.equal(guidance.roadAt(route,snap).name,name);
    }
    assert.equal(guidance.roadAt(route,{isSnapped:false,segmentIndex:0}),null);
    route.analyzed={coordinates:pts.slice(1)};
    assert.equal(guidance.roadAt(route,{isSnapped:true,segmentIndex:0}),null);
});
function router() {
    const context={console,Date,Math,setTimeout,clearTimeout};context.window=context;
    vm.createContext(context);vm.runInContext(fs.readFileSync('js/shadow-router.js','utf8'),context);
    return context.ShadowRouter;
}
test('live glare cache expires at the shadow boundary, after a progress jump, or when the weather expires',()=>{
    const api=router(),profile={},source={passTime:10000,occlusionAt:10000,occlusionRatio:0};
    const route={analyzed:{segments:[source,source]}};
    const old={at:110000,segments:[{passTime:110000,occlusionRatio:0},{passTime:240000,occlusionRatio:0}],startIndex:0,analyzed:route.analyzed,profile};
    assert.equal(api.canReuseGlareSnapshot(old,route,0,130000,profile),true);
    assert.equal(api.canReuseGlareSnapshot(old,route,0,130001,profile),false);
    assert.equal(api.canReuseGlareSnapshot(old,route,1,110001,profile),false);
    assert.equal(api.canReuseGlareSnapshot(old,route,0,110001,null),false);
    assert.equal(api.canReuseGlareSnapshot({...old,startIndex:1},route,0,110001,profile),false);
});
const candidate = (duration, distance, modifier = 'straight') => ({duration,distance,legs:[{steps:[{name:'Main Street',distance:distance,maneuver:{modifier}}]}]});
test('dominated U-turn alternative is removed but the only U-turn route is retained', () => {
    const api=router(), direct=candidate(100,1000), uturn=candidate(130,1200,'uturn');
    assert.deepEqual(plain(api.filterDrivingCandidates([uturn,direct])),[direct]);
    assert.deepEqual(plain(api.filterDrivingCandidates([uturn])),[uturn]);
});
test('faster or shorter U-turn alternative remains a real tradeoff, with a visible quality signal', () => {
    const api=router(), direct=candidate(100,1000), faster=candidate(90,1200,'uturn'), shorter=candidate(130,800,'uturn');
    assert.equal(api.filterDrivingCandidates([direct,faster,shorter]).length,3);
    assert.equal(api.routeDrivingQuality(shorter).uturns,1);
});
test('live traffic duration takes precedence when filtering awkward alternatives', () => {
    const api=router(), direct={...candidate(100,1000),traffic:{duration:200}}, uturn=candidate(150,1200,'uturn');
    assert.equal(api.filterDrivingCandidates([direct,uturn]).length,2);
});
test('short interior unnamed detour is filtered only if a simpler route dominates it', () => {
    const api=router(), direct=candidate(100,1000), awkward=candidate(130,1200);
    awkward.legs[0].steps=[{name:'Main',distance:500},{name:'',distance:30},{name:'Main',distance:670},{maneuver:{type:'arrive'},distance:0}];
    assert.equal(api.routeDrivingQuality(awkward).shortAccess,1);
    assert.equal(api.filterDrivingCandidates([awkward,direct]).length,1);
    assert.equal(api.filterDrivingCandidates([awkward]).length,1);
});
