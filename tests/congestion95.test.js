'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const eta=require('../js/eta-progress'),route=require('../js/route-state'),nav=require('../js/navigation-guidance');
const physics=require('../js/solar-physics'),offers=require('../js/live-alternatives'),timing=require('../js/road-timing');
const lights=Array.from({length:12},(_,i)=>({at:200+i*200,kind:'signal',seconds:18}));
const frame={base:900,meters:6500,progress:60,delay:0,reserve:0,eligible:true,route:{},accuracy:5,speed:0,controls:lights};

test('arrival gate keeps imminent turns but ignores a straight name change',()=>{
    const check=m=>route.canConfirmArrival(29,43,5,13,[m,{type:'arrive',distanceFromCar:43}]);
    assert.equal(check({type:'turn',modifier:'right',distanceFromCar:17}),false);
    assert.equal(check({type:'turn',modifier:'right',distanceFromCar:0}),true);
    assert.equal(check({type:'new name',distanceFromCar:10}),true);
    assert.equal(check({type:'continue',modifier:'uturn',distanceFromCar:13}),false);
    assert.equal(route.canConfirmArrival(5,10,5,32,[]),false);
});
test('side-street proof rejects an isolated jump, tunnel gap, uncertainty and parallel heading',()=>{
    function run(change={}){
        let a;
        for(let j=0;j<3;j++)a=route.observeDeparture(a,{lat:j*.000056,lng:0,at:j*1000,
            speed:21,heading:10,roadHeading:75,offset:13+j*6,accuracy:4,...(j===1?change:{})});
        return a?.confirmed===true;
    }
    assert.ok(run());
    for(const one of [{at:5000},{heading:72},{accuracy:18},{speed:0},{lat:.005},{hold:true},{aligned:true}])
        assert.equal(run(one),false);
});
test('weak forecast changes driving score smoothly and leaves clear-sky physics intact',()=>{
    const sun={altitude:5,azimuth:15};
    const score=(dni,model)=>physics.drivingGlare(15,sun,{dni,model},0).glareRisk;
    const forecast=dni=>score(dni,'OPEN_METEO_FORECAST');
    assert.ok(forecast(55)<score(55)&&forecast(55)>0);
    assert.ok(forecast(20)<forecast(55)&&forecast(55)<forecast(110));
    assert.equal(forecast(150),score(150));assert.equal(forecast(350),score(350));
    assert.equal(physics.beamConfidence({}),1);
});
test('ETA density is bounded and does not charge learned stops or duplicate heads twice',()=>{
    assert.ok(eta.junctionReserve(frame)>0&&eta.junctionReserve(frame)<=100);
    assert.equal(eta.junctionReserve({...frame,controls:lights.map(c=>({...c,samples:6}))}),0);
    assert.equal(eta.junctionReserve({...frame,controls:lights.map(c=>({...c,at:155}))}),0);
    assert.equal(eta.junctionReserve({...frame,meters:80}),0);
});
test('a single stopped approach cannot spread indefinitely, fast progress releases delay and GPS gaps reset',()=>{
    const q=eta.congestion(),p={...frame,controls:lights.slice(0,2),delay:180};
    let amount;
    for(let i=0;i<=100;i++)amount=q.observe({...p,at:i*1000});
    assert.ok(q.state().wait>=90&&q.state().local>0&&amount<180&&q.state().downstream===0);
    for(let i=1;i<=23;i++)amount=q.observe({...p,speed:45,at:(100+i)*1000,progress:60+i*12});
    assert.ok(q.state().release&&amount<5);
    assert.equal(q.observe({...frame,at:124000,eligible:false}),0);
    assert.deepEqual(q.state(),{});
    q.observe({...p,at:150000});q.observe({...p,at:151000});
    assert.equal(q.state().wait,1);
    q.observe({...p,at:152000,route:{}});
    assert.equal(q.state().wait,0);
});
test('only independent excess waits influence later approaches',()=>{
    const q=eta.congestion();let at=0;
    const run=(progress,speed)=>q.observe({...frame,progress,speed,at:at+=1000});
    for(const m of [200,400]){
        for(let i=0;i<45;i++)run(m-25,0);
        for(let j=1;j<=20;j++)run(m-25+10*j,36);
    }
    assert.equal(q.state().signalCount,2);assert.ok(q.state().downstream>0);
    q.observe({...frame,at:at+20000});assert.equal(q.state().signalCount,0);
});
test('a short acceleration between long queues differs from sustained flow',()=>{
    const q=eta.congestion();let at=0;
    const sample=(progress,speed)=>q.observe({...frame,progress,speed,at:at+=1000});
    for(const m of [200,400]){
        for(let i=0;i<80;i++)sample(m-25,0);
        for(let j=1;j<=20;j++)sample(m-25+10*j,36);
    }
    assert.ok(q.state().spillback>0);
    for(let i=1;i<=30;i++)sample(575+i*10,36);
    sample(875,0);
    assert.equal(q.state().spillback,0);
    assert.equal(q.state().signalCount,0);
});
test('same inbound queue remains on a diverging route with an early rejoin, opposite route does not inherit it',()=>{
    const h={kind:'signal',at:450,lat:1,lon:2,bearing:80};
    const s={delay:68,congestion:{prior:18,approach:h,queueCost:35}};
    const a={analyzed:{coordinates:[[0,0],[0,.01]]}};
    const b={analyzed:{coordinates:[[0,0],[.01,0]]},controls:[{...h}]};
    assert.equal(offers.sharedDelay(s,a,b),35);
    b.controls[0].bearing=265;assert.equal(offers.sharedDelay(s,a,b),0);
    assert.equal(offers.sharedDelay(s,a,a),50);
});
test('ETA attribution reconstructs remaining seconds without recording approach keys or GPS',()=>{
    const c=eta.contributions(500,604,34,50,20,{personal:50,corridor:42,original:35,reserve:10,
        traffic:{approach:{lat:4,lon:5,at:40,id:'private'},release:true}});
    assert.equal(Object.values(c.seconds).reduce((a,b)=>a+b,500),604);
    assert.doesNotMatch(JSON.stringify(c),/private|"lat"|"lon"/);
});
test('KO and EN preserve the first action when a slow voice would run past a second turn',()=>{
    for(const ko of [true,false]){
        const plan={basic:ko?'긴 도로 이름을 따라 우회전하세요.':'Turn right onto the long avenue.',short:ko?'우회전하세요':'Turn right'};
        plan.prepare=plan.basic;
        const next={basic:ko?'다음 큰길에서 좌회전하세요.':'Turn left onto the next road.',short:ko?'좌회전하세요':'Turn left',distanceAfter:60};
        const msg=rate=>nav.voiceMessage(plan,next,2,65,36,ko,x=>String(x),false,rate);
        assert.ok(msg(.5).length<msg(1.5).length);
        assert.match(msg(.5),ko?/우회전/:/right/);
        assert.match(msg(1.5),ko?/좌회전/:/left/);
    }
});
test('device-only waiting history includes crawl before a signal, coarsens time and survives a restart',()=>{
    const db=new Map(),store={setItem:(k,v)=>db.set(k,v),getItem:k=>db.get(k),removeItem:k=>db.delete(k)};
    const light={kind:'signal',at:200,lat:40,lon:10,bearing:30,seconds:10};
    const root={RoadControls:{plan:()=>({controls:[{...light}]})}};
    const e=timing(root),r={controls:[light]};let now;
    const base=+new Date(2026,4,4,9,15);
    e.configure(store,true,()=>now);
    for(let day=0;day<4;day++){
        now=base+day*86400000;e.start(day);
        const observe=(p,v)=>e.sample(r,{timestamp:now+=1000,progressMeters:p,speedKmh:v,accuracy:5,isSnapped:true});
        observe(35,35);observe(55,12);
        for(let i=0;i<70;i++)observe(55+i*.6,2);
        for(let j=1;j<=10;j++)observe(97+j*12,43);
    }
    const rows=JSON.parse(db.get('solarless_eta_approaches_v1'));
    assert.equal(rows.length,4);assert.ok(rows.every(v=>v.sec>=50&&new Date(v.at).getHours()===0));
    assert.doesNotMatch(JSON.stringify(rows),/lat|lon|bearing/);
    const f=timing(root);f.configure(store,true,()=>now);
    const plan=f.plan([], [{distance:1500,duration:160}],160,new Date(base));
    assert.equal(plan.controls[0].samples,4);assert.ok(plan.controls[0].seconds>20);
    f.clear();assert.equal(db.size,0);
});
