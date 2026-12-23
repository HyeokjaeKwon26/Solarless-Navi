const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const guidance = require('../js/navigation-guidance.js');
const routeState = require('../js/route-state.js');
const route = (coordinates, maneuvers = []) => ({ analyzed: { coordinates }, maneuvers });
const fix = (lng, lat, extra = {}) => ({ lng, lat, heading: 90, accuracy: 5, speedKmh: 36, timestamp: 10000, ...extra });

test('a plausible forward road across a hairpin prevents a false reverse signal, without snapping to it',()=>{
    const hairpin=route([[0,0],[.01,0],[.01,.00022],[0,.00022]]);
    const beside=guidance.match(hairpin,fix(.005,.00018,{accuracy:10}));
    assert.equal(beside.isSnapped,false);
    assert.equal(beside.reason,'unmatched');
    assert.equal(beside.followsRouteCourse,true);
    assert.equal(guidance.match(hairpin,fix(.005,.00022,{accuracy:4})).reason,'opposite-direction');
    const corner=route([[0,0],[.01,0],[.01,.01]]);
    assert.equal(guidance.match(corner,fix(.01016,0,{accuracy:10})).followsRouteCourse,false);
});

test('road match treats north as a real heading and rejects travel against the route', () => {
    const r = route([[0, 0], [0, 0.01]]);
    assert.equal(guidance.match(r, fix(0, 0.001, { heading: 0 })).isSnapped, true);
    assert.equal(guidance.match(r, fix(0, 0.001, { heading: 180 })).isSnapped, false);
    assert.equal(guidance.match(r, fix(0, 0.001, { heading: null })).isSnapped, true);
});
test('history rejects an impossible jump even when the distant route section is nearby', () => {
    const r = route([[0, 0], [0.01, 0], [0.01, 0.001], [0, 0.001]]);
    const previous = guidance.match(r, fix(0.001, 0));
    assert.equal(previous.isSnapped, true);
    const next = guidance.match(r, fix(0.001, 0.001, { heading: 270, timestamp: 11000 }), previous);
    assert.equal(next.isSnapped, false);
    assert.equal(next.remainingMeters, Infinity);
});
test('parallel repeated route sections stay ambiguous without history', () => {
    const r = route([[0, 0], [0.01, 0], [0.01, 0.001], [0, 0.001], [0, 0.0001], [0.01, 0.0001]]);
    const raw = fix(0.005, 0.00005);
    assert.equal(guidance.match(r, raw).reason, 'ambiguous');
    const tracked = guidance.match(r, raw, { progressMeters: 550, timestamp: 9000 });
    assert.equal(tracked.isSnapped, true);
    assert.equal(tracked.segmentIndex, 0);
});
test('fresh history progresses normally and long GPS gaps allow reacquisition', () => {
    const r = route([[0, 0], [0.01, 0]]);
    const first = guidance.match(r, fix(0.001, 0));
    assert.ok(guidance.match(r, fix(0.0011, 0, { timestamp: 11000 }), first).progressMeters > first.progressMeters);
    assert.equal(guidance.match(r, fix(0.009, 0, { timestamp: 11000 }), first).isSnapped, false);
    assert.equal(guidance.match(r, fix(0.009, 0, { timestamp: 30000 }), first).isSnapped, true);
});
test('opposite travel needs sustained evidence; one bad heading or inaccurate fix cannot reroute', () => {
    const r = route([[0, 0], [0, 0.01]]);
    let evidence = {};
    for (let i = 0; i < 3; i++) {
        const snap = guidance.match(r, fix(0, 0.005 - i * 0.0001, { heading: 180, timestamp: 10000 + i * 1000 }));
        assert.equal(snap.reason, 'opposite-direction');
        evidence = routeState.evaluateOffRoute(evidence, { timestamp: 10000 + i * 1000,
            distanceMeters: 0, accuracy: 5, oppositeDirection: snap.reason === 'opposite-direction' });
        assert.equal(evidence.shouldReroute, i === 2);
    }
    const reset = routeState.evaluateOffRoute(evidence, { timestamp: 13000, distanceMeters: 0, accuracy: 5, oppositeDirection: false });
    assert.equal(reset.confirmed, false);
    const inaccurate = routeState.evaluateOffRoute(evidence, { timestamp: 13000, distanceMeters: 0, accuracy: 30, oppositeDirection: true });
    assert.equal(inaccurate.confirmed, false);
});
test('hairpin turn distance follows the road instead of its geographic chord', () => {
    const r = route([[0, 0], [0.005, 0], [0.005, 0.001], [0, 0.001]], [
        { type: 'turn', modifier: 'right', location: [0, 0.001] }
    ]);
    const next = guidance.next(r, guidance.match(r, fix(0.001, 0)));
    assert.ok(next.distanceFromCar > 1000 && next.distanceFromCar < 1200);
    assert.equal(guidance.next(r, { isSnapped: false }), null);
});
test('repeat visits to one junction retain maneuver order and chain distance', () => {
    const r = route([[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0], [0.001, 0]], [
        { type: 'turn', location: [0.001, 0], cumulativeDistance: 100 },
        { type: 'turn', location: [0, 0], cumulativeDistance: 400 },
        { type: 'turn', location: [0.001, 0], cumulativeDistance: 500 }
    ]);
    r.distanceMeters = 500;
    const m = guidance.model(r).maneuvers;
    assert.ok(m[2].progressMeters - m[0].progressMeters > 400);
    const next = guidance.next(r, { isSnapped: true, progressMeters: m[1].progressMeters - 10 });
    assert.equal(next.sequence, 1);
    assert.ok(next.following.distanceAfter > 100 && next.following.distanceAfter < 120);
    assert.equal(guidance.model(r), guidance.model(r));
});
test('verified step boundaries resolve the second visit even without provider distances', () => {
    const a = [0,0], b = [.001,0], c = [.001,.001], d = [.002,0];
    const step = (type, coordinates) => ({geometry:{coordinates}, maneuver:{type, location:coordinates[0]}});
    const r = route([a,b,b,c,b,d], [{type:'turn', location:b}, {type:'arrive', location:d}]);
    r.raw = {legs:[
        {steps:[step('depart',[a,b,c]), step('arrive',[c,c])]},
        {steps:[step('depart',[c,b]), step('turn',[b,d]), step('arrive',[d,d])]}
    ]};
    const model = guidance.model(r);
    assert.equal(model.maneuvers[0].progressMeters, model.cumulative[4]);
    assert.equal(guidance.next(r, {isSnapped:true, progressMeters:model.cumulative[4]+8}).type, 'turn');
    assert.equal(guidance.next(r, {isSnapped:true, progressMeters:model.cumulative[4]+8.01}).type, 'arrive');
    // A changed or simplified provider shape invalidates the entire shortcut.
    r.raw.legs = [{steps:[step('depart',[a,b]), step('turn',[b,d]), step('arrive',[d,d])]}];
    assert.equal(guidance.model(r).maneuvers[0].progressMeters, model.cumulative[1]);
    assert.equal(guidance.roadAt(r, {isSnapped:true,segmentIndex:3}), null);
});
test('next turn lookup retains the first eligible turn through tiny backwards projections and skipped departures', () => {
    const r = route([[0,0],[.01,0]], [
        {type:'depart',location:[0,0]}, {type:'turn',location:[.002,0]},
        {type:'turn',location:[.001994,0]}, {type:'arrive',location:[.01,0]}
    ]);
    const turns = guidance.model(r).maneuvers;
    assert.ok(turns[2].progressMeters < turns[1].progressMeters);
    for (const turn of turns) for (const delta of [-1,0,7.99,8,8.01]) {
        const progressMeters = turn.progressMeters + delta;
        const expected = turns.find(m=>m.type !== 'depart' && m.progressMeters >= progressMeters - 8);
        assert.equal(guidance.next(r, {isSnapped:true,progressMeters})?.sequence, expected?.sequence);
    }
});
test('session restore rejects future, expired, coerced and out-of-range coordinates', () => {
    const saved = { end: { lat: 42, lng: -71 }, savedAt: 1000 };
    assert.equal(guidance.validSession(saved, 1500, 1000), true);
    for (const invalid of [{ ...saved, savedAt: 1600 }, { ...saved, savedAt: 0 },
        { ...saved, end: { lat: 91, lng: 0 } }, { ...saved, end: { lat: null, lng: -71 } }]) {
        assert.equal(guidance.validSession(invalid, 1500, 1000), false);
    }
});
test('automatic saver uses thermal state and battery hysteresis without treating missing data as zero', () => {
    assert.equal(guidance.shouldConserve({}), false);
    assert.equal(guidance.shouldConserve({ batteryPercent: null }), false);
    assert.equal(guidance.shouldConserve({ thermalStatus: 2 }), false);
    assert.equal(guidance.powerProfile({thermalStatus:2}).mode,'reduced');
    assert.equal(guidance.shouldConserve({ powerSaveMode: true }), true);
    assert.equal(guidance.shouldConserve({ batteryPercent: 14, charging: false }), true);
    assert.equal(guidance.shouldConserve({ batteryPercent: 14, charging: true }), false);
    assert.equal(guidance.shouldConserve({ batteryPercent: 14, charging: false, externalPowerConnected: true }), false);
    assert.equal(guidance.shouldConserve({ batteryPercent: 14, externalPowerConnected: true, thermalStatus: 2 }), false);
    assert.equal(guidance.shouldConserve({ batteryPercent: 14, externalPowerConnected: true, thermalStatus: 3 }), true);
    assert.equal(guidance.shouldConserve({ batteryPercent: 18 }, true), true);
    assert.equal(guidance.shouldConserve({ batteryPercent: 18 }, false), false);
    assert.equal(guidance.shouldConserve({ batteryPercent: 21 }, true), false);
});
function voice(native = null) {
    let now = 100000;
    const spoken = [];
    const context = { navigator: { language: 'en-US' }, console, NavigationGuidance: guidance,
        VoiceSettings:{get:()=>({rate:1,pitch:1,koVoice:'',enVoice:'',unifiedVoice:false})},
        Date: { now: () => now }, SpeechSynthesisUtterance: function (text) { this.text = text; },
        speechSynthesis: { cancel() {}, resume() {}, getVoices: () => [{voiceURI:"ko",lang:"ko-KR",localService:true},{voiceURI:"en",lang:"en-US",localService:true}], speak: u => spoken.push(u.text) } };
    context.window = context;
    if (native) context.Capacitor = { Plugins: { TextToSpeech: {getSupportedVoices:async()=>({voices:[{voiceURI:"ko",lang:"ko-KR",localService:true},{voiceURI:"en",lang:"en-US",localService:true}]}),...native} } };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(require.resolve('../js/navigation-units.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(require.resolve('../js/alert-settings.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(require.resolve('../js/tts-voice.js'), 'utf8'), context);
    return { api: context.TTSVoice, units: context.NavigationUnits, context, spoken, advance: ms => { now += ms; } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const turn = { sequence: 1, type: 'turn', modifier: 'right', location: [1, 2], name: 'Main', exits: '7' };

test('a turn superseded during an asynchronous stop is never enqueued',async()=>{
    const v=voice(),calls=[],keys=[];let release;const pending=new Promise(resolve=>{release=resolve;});
    v.context.Capacitor={Plugins:{Pip:{stopFocusedSpeech:()=>pending,
        updateSpeechTurn:async({turnKey})=>keys.push(turnKey),speakFocused:async r=>{calls.push(r);return {accepted:true};}}}};
    v.api.announceTurnManeuver(turn,20,40);await flush();
    v.api.announceTurnManeuver(null,undefined,40);await flush();release();await flush();
    assert.equal(calls.length,0);assert.equal(keys.at(-1),'');
});

test('new execute-phase turn supersedes earlier turn even during cooldown',async()=>{
    const v=voice(),calls=[],keys=[];
    v.context.Capacitor={Plugins:{Pip:{stopFocusedSpeech:async()=>{},updateSpeechTurn:async r=>keys.push(r.turnKey),
        speakFocused:async r=>{calls.push(r);return {accepted:true};}}}};
    v.api.announceTurnManeuver(turn,20,40);await flush();
    v.api.announceTurnManeuver({...turn,sequence:2,modifier:'left'},20,40);await flush();
    assert.equal(calls.length,2);assert.notEqual(calls[0].turnKey,calls[1].turnKey);assert.equal(calls[1].turnKey,keys.at(-1));
    v.api.handleInterruptionStart();v.api.handleInterruptionEnd();
    v.api.announceTurnManeuver({...turn,sequence:2,modifier:'left'},20,40);await flush();
    assert.equal(calls.length,3);assert.equal(keys.length,3);assert.equal(calls[2].turnKey,keys.at(-1));
});

test('interruption during mixed guidance does not enqueue a second speaker', async () => {
    const calls=[];let finishSpeech;
    const v=voice({stop:async()=>{},speak:args=>{
        calls.push(args);
        return new Promise(resolve=>{finishSpeech=resolve;});
    }});
    v.api.setLanguage('ko-KR');
    const task=v.api.preview();await flush();
    assert.deepEqual(calls.map(call=>call.lang),['ko-KR']);
    assert.match(calls[0].text,/Lee Street/);
    v.api.handleInterruptionStart();finishSpeech();await task;
    assert.equal(calls.length,1);
});
test('live Korean turns pin both street names to the Korean voice and respect an English guidance switch',async()=>{
    const calls=[];
    const v=voice({stop:async()=>{},speak:async args=>{calls.push(args);}});
    const maneuver={...turn,name:'Harvard Ave.',following:{...turn,name:'Lee St.',distanceAfter:60}};
    v.api.setLanguage('ko-KR');v.api.announceTurnManeuver(maneuver,90,45);await flush();
    assert.equal(calls.length,1);assert.equal(calls[0].voice,0);assert.equal(calls[0].lang,'ko-KR');
    assert.match(calls[0].text,/Harvard Avenue/);assert.match(calls[0].text,/Lee Street/);
    v.api.setLanguage('en-US');v.advance(10000);v.api.announceTurnManeuver({...maneuver,sequence:2},90,45);await flush();
    assert.equal(calls.length,2);assert.equal(calls[1].voice,1);assert.equal(calls[1].lang,'en-US');
});
test('Korean guidance works without a usable English engine voice', async () => {
    const v=voice({stop:async()=>{},speak:args=>args.lang==='en-US'?Promise.reject(new Error('missing voice')):Promise.resolve()});
    v.api.setLanguage('ko-KR');await v.api.preview();
    assert.deepEqual(v.spoken,[]);
});

test('turn speech respects selected units and glare speech does not invent distance or direction', async () => {
    const v = voice();
    v.units.setCountry('US');
    v.api.announceTurnManeuver(turn, 295, 60); await flush();
    assert.match(v.spoken.at(-1), /zero point two miles/);
    v.api.setLanguage('ko-KR'); v.advance(7000);
    v.api.announceTurnManeuver({...turn,sequence:2},295,60); await flush();
    assert.match(v.spoken.join(''), /영 점 이 마일/);
    v.api.setLanguage('en-US'); v.advance(7000);
    v.api.announceTurnManeuver({...turn,sequence:3,following:{type:'turn',modifier:'left',distanceAfter:90}},40,40); await flush();
    assert.match(v.spoken.at(-1), /Then in 300 feet/);
    v.advance(7000); v.api.announceNavHazard(100,90,0.8,'New Road'); await flush();
    assert.match(v.spoken.at(-1), /predicted on this section/);
    assert.doesNotMatch(v.spoken.at(-1), /feet|meters|west|avoidance/);
    v.units.setPreference('metric'); v.advance(7000);
    v.api.announceTurnManeuver({...turn,sequence:4},295,60); await flush();
    assert.match(v.spoken.at(-1), /300 meters/);
});

test('manual repeat uses the active speech language and spells 0.6 miles even outside the automatic preview', async () => {
    const v=voice();
    v.units.setCountry('US');
    v.api.setLanguage('ko-KR');
    v.api.announceTurnManeuver(turn,965.6064,35);
    await flush();
    assert.equal(v.spoken.length,0);
    for(const language of ['ko-KR','en-US']){
        v.api.setLanguage(language);
        v.api.announceTurnManeuver(turn,965.6064,35,true);
        await flush();
        assert.match(v.spoken.at(-1),language==='ko-KR'?/영 점 육 마일/:/zero point six miles/);
    }
});

test('highway turn preview starts earlier than city guidance', async () => {
    const v = voice();
    v.api.announceTurnManeuver(turn, 650, 30);
    await flush();
    assert.equal(v.spoken.length, 0);
    v.api.announceTurnManeuver(turn, 650, 110);
    await flush();
    assert.equal(v.spoken.length, 1);
    assert.match(v.spoken[0], /Exit 7/);
    assert.ok(guidance.thresholds(200).execute <= 60);
});
test('speed or distance oscillation cannot replay a completed turn phase', async () => {
    const v = voice();
    for (const distance of [120, 270, 110, 10, 100]) {
        v.api.announceTurnManeuver(turn, distance, 60);
        await flush(); v.advance(3000);
    }
    assert.equal(v.spoken.length, 2);
});
test('critical turn suppresses a same-tick glare utterance and describes the following turn', async () => {
    const v = voice();
    v.api.announceTurnManeuver({ ...turn, following: { type: 'turn', modifier: 'left', distanceAfter: 90 } }, 40, 40);
    v.api.speak('Glare warning', true);
    await flush();
    assert.equal(v.spoken.length, 1);
    assert.match(v.spoken[0], /Then in 90 meters/);
    v.advance(6100); await v.api.speak('Glare warning', true);
    assert.equal(v.spoken.length, 2);
});
test('interruption does not consume a turn phase, and recovery can repeat interrupted guidance', async () => {
    const v = voice();
    v.api.handleInterruptionStart();
    v.api.announceTurnManeuver(turn, 30, 40);
    v.api.handleInterruptionEnd();
    v.api.announceTurnManeuver(turn, 30, 40);
    await flush();
    assert.equal(v.spoken.length, 1);
    v.api.handleInterruptionStart(); v.api.handleInterruptionEnd();
    v.api.announceTurnManeuver(turn, 30, 40); await flush();
    assert.equal(v.spoken.length, 2);
});
test('delayed native failures cannot revive cancelled speech through web fallback', async () => {
    let rejectOld;
    const calls = [];
    const v = voice({ stop: async () => {}, speak: args => {
        calls.push(args.text);
        return args.text === 'old' ? new Promise((_, reject) => { rejectOld = reject; }) : Promise.resolve();
    } });
    const old = v.api.speak('old'); await flush();
    await v.api.speak('new'); rejectOld(new Error('cancelled')); await old;
    assert.deepEqual(calls, ['old', 'new']);
    assert.deepEqual(v.spoken, []);
});
test('serialized native stops launch only the latest queued utterance', async () => {
    let resolveStop;
    const calls = [];
    let first = true;
    const v = voice({ stop: () => first ? (first = false, new Promise(resolve => { resolveStop = resolve; })) : Promise.resolve(),
        speak: async args => calls.push(args.text) });
    const a = v.api.speak('old'); await flush();
    const b = v.api.speak('new'); resolveStop(); await Promise.all([a, b]);
    assert.deepEqual(calls, ['new']);
});

test('one denied native turn per retry period, one current instruction on resume',async()=>{
    const v=voice(),calls=[];let accepted=false;
    v.context.Capacitor={Plugins:{Pip:{stopFocusedSpeech:async()=>{},updateSpeechTurn:async()=>{},
        speakFocused:async r=>{calls.push(r);return {accepted,reason:'call',retryMs:2000};}}}};
    for(let i=0;i<8;i++){v.api.announceTurnManeuver(turn,20,40);await flush();v.advance(250);}
    assert.equal(calls.length,1);
    v.api.announceTurnManeuver(turn,18,40);await flush();
    assert.equal(calls.length,2);
    accepted=true;v.api.handleInterruptionEnd();
    for(let i=0;i<4;i++){v.api.announceTurnManeuver(turn,15,40);await flush();v.advance(250);}
    assert.equal(calls.length,3);
});
test('road lexicon preserves names and keeps a single speaker for road shields',()=>{
    assert.equal(guidance.spokenRoad('St. Louis Sq. NW'),'St. Louis Square Northwest');
    assert.equal(guidance.spokenRoad('Dr. King Blvd.'),'Dr. King Boulevard');
    const parts=guidance.speechSegments('잠시 후 MA-9 E 방면으로 좌회전하세요.','ko-KR',['MA-9 E']);
    assert.deepEqual(guidance.voicePlan(parts,'ko-KR'),[{lang:'ko-KR',text:'잠시 후 Massachusetts Route 9 East 방면으로 좌회전하세요.'}]);
});

test('a transient focus denial waits for the native gain event, not a two-second poll',async()=>{
    const v=voice();let calls=0;
    v.context.Capacitor={Plugins:{Pip:{stopFocusedSpeech:async()=>{},updateSpeechTurn:async()=>{},
        speakFocused:async()=>({accepted:++calls>1,reason:'focus-transient',retryMs:2000})}}};
    for(let i=0;i<120;i++){v.api.announceTurnManeuver(turn,20,40);await flush();v.advance(250);}
    assert.equal(calls,1);
    v.api.handleInterruptionEnd();
    for(let i=0;i<8;i++){v.api.announceTurnManeuver(turn,20,40);await flush();v.advance(250);}
    assert.equal(calls,2);
});
