const test=require('node:test');
const assert=require('node:assert/strict');
const timing=require('../js/road-timing');
const {tracker}=require('../js/eta-progress');
const {commonApproach}=require('../js/live-alternatives');
const peak=new Date(2026,10,2,8,10),quiet=new Date(2026,10,1,8,10);
const light=(at,bearing=0)=>({kind:'signal',at,bearing,major:true,seconds:4});
function plan(controls,steps,date=peak,allow=true){
    const model=timing({RoadControls:{plan:()=>({steps,controls:controls.map(c=>({...c})),extra:0})}});
    return model.plan([],steps,steps.reduce((d,s)=>d+s.duration,0),date,allow);
}
const through=[{distance:2700,duration:200,highway:'primary'}];
test('control delay discounts shared queues, ignores duplicate heads and preserves traffic times',()=>{
    const lights=[light(250),light(350),light(1200),light(1600),light(2100)];
    const urban=plan(lights,through);
    assert.ok(urban.extra>64);
    assert.ok(urban.extra>plan(lights,through,quiet).extra);
    assert.equal(urban.extra,plan([light(250),light(270),...lights.slice(1)],through).extra);
    assert.ok(urban.extra<plan([light(250),light(350,90),...lights.slice(2)],through).extra);
    assert.equal(plan(lights,through,peak,false).extra,0);
    assert.equal(plan([],through).extra,0);
    assert.ok(urban.breakdown.queueSec>0&&urban.breakdown.queueSec<urban.breakdown.controlSec);
});
test('turn delay uses driving side, arm count and signal evidence without guessing the side',()=>{
    const cost=(driving_side,modifier,arms,signals=[])=>plan(signals,[...through,{
        distance:500,duration:50,intersections:[{bearings:Array(arms).fill(0)}],driving_side,
        maneuver:{type:'turn',modifier}}]).breakdown.turnSec;
    const left=cost('right','left',4);
    assert.ok(left>0);
    assert.equal(cost('left','right',4),left);
    assert.equal(cost('left','left',4),0);
    assert.equal(cost(undefined,'left',4),0);
    assert.equal(cost('right','left',3),0);
    assert.ok(cost('right','left',4,[light(2680)])<left);
});
test('90 road class, traffic density and time combinations keep step and route budgets consistent',()=>{
    let n=0;
    for(const highway of ['motorway','primary','residential','secondary',undefined])
    for(const count of [0,1,3,6,10,16])
    for(const hour of [3,8,17]){
        const steps=Array.from({length:4},()=>({distance:750,duration:52,highway}));
        const controls=Array.from({length:count},(_,i)=>light(90+i*2850/count));
        const {steps:result,extra,breakdown:b}=plan(controls,steps,new Date(2026,10,2,hour));
        assert.ok(extra>=0&&extra<=208*1.05+.001);
        assert.ok(Math.abs(extra-b.roadSec-b.controlSec-b.turnSec)<.001);
        assert.ok(Math.abs(result.reduce((d,s)=>d+s.duration,0)-208-extra)<.001);
        if(highway==='motorway')assert.equal(b.roadSec+b.turnSec+b.queueSec,0);
        if(highway==='residential')assert.ok(b.localSec>0);
        assert.equal(steps[0].duration,52);
        n++;
    }
    assert.equal(n,90);
});
function drive(){
    const t=tracker(),route={},controls=[500,950,1350].map(n=>light(n));
    let now=0,p=0;
    return {t,go(seconds,v,accuracy=6){
        let delay;
        for(let i=0;i<seconds;i++){
            now+=1000;p+=v/3.6;
            delay=t.observe(route,now,500-p/10,5000-p,true,false,{controls,progress:p,speed:v,accuracy});
        }
        return delay;
    }};
}
test('a single red does not trigger route probes, repeated stops do and weak GPS clears the evidence',()=>{
    const {t,go}=drive();
    assert.equal(go(110,0),0);
    go(39,36);
    assert.ok(go(100,0)>0);
    assert.equal(t.congested(),false);
    go(10,36);
    assert.ok(go(34,0)>30);
    assert.equal(t.congested(),true);
    assert.equal(go(1,0,65),0);
    assert.equal(t.congested(),false);
});
test('parking, a fast recovery and a reset cannot preserve a traffic alert',()=>{
    for(const action of ['park','clear','reset']){
        const {t,go}=drive();
        go(39,36);go(30,0);go(10,36);go(36,0);
        assert.equal(t.congested(),true);
        if(action==='park')assert.equal(go(175,0),0);
        if(action==='clear')go(130,36);
        if(action==='reset')t.reset();
        assert.equal(t.congested(),false);
    }
});
test('alternative does not get a free pass through the same queue',()=>{
    const line=(...coordinates)=>({analyzed:{coordinates}});
    const base=line([0,0],[0,.01]);
    assert.equal(commonApproach(base,base),1);
    assert.equal(commonApproach(base,{}),1);
    assert.equal(commonApproach(base,line([0,0],[.01,0])),0);
    const share=commonApproach(base,line([0,0],[0,.004],[.01,.004]));
    assert.ok(share>.35&&share<.6);
});
