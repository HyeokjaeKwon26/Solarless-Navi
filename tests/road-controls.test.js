const test=require('node:test'),assert=require('node:assert/strict');
const Controls=require('../js/road-controls'),Pace=require('../js/eta-progress');
const line=[[1,1.001],[1,1.002],[1,1.003],[1,1.004],[1,1.005]];
function load(){
    Controls.register('2_2',[
        [1000000,1002000,0,360],[1000000,1002150,0,360], // same crossroad
        [1000000,1003000,1,180],[1000140,1003000,1,0], // opposite and side road
        [1000000,1004000,2,0]
    ]);
}
test('approach direction, adjacent roads, duplicate nodes and passed signs',()=>{
    load();
    const h=Controls.match(line);
    assert.deepEqual(h.map(v=>v.kind),['signal','yield']);
    assert.deepEqual(Controls.match([...line].reverse()).map(v=>v.kind),['stop']);
    assert.equal(Controls.ahead(h,70,35).kind,'signal');
    assert.equal(Controls.ahead(h,115,35),null);
    assert.equal(Controls.ahead(h,245,35).kind,'yield');
    assert.equal(Controls.ahead(h,340,35),null);
});
test('bounded travel time residual respects peak, slow traffic, supplied times and turn costs',()=>{
    load();
    const when=new Date(2026,8,8,8),steps=[{distance:140,duration:10},{distance:305,duration:23}];
    const over=(s=steps,date=when,allow=true)=>Controls.plan(line,s,33,date,allow);
    assert.equal(over(steps,when,false).extra,0);
    const timed=over();
    assert.ok(timed.extra>0&&timed.extra<=33*.12);
    assert.equal(steps[0].duration,10);
    assert.ok(Math.abs(timed.steps[0].duration+timed.steps[1].duration-33-timed.extra)<1e-6);
    assert.equal(over(steps.map(s=>({...s,duration:200}))).extra,0);
    const turn=[steps[0],{...steps[1],maneuver:{type:'turn'}}];
    assert.ok(over(turn).extra<timed.extra);
    assert.ok(over(turn,new Date(2026,8,8,12)).extra<over(turn).extra);
    assert.equal(Controls.plan([],steps,33,when).extra,0);
});
test('country labels never claim a signal phase',()=>{
    assert.equal(Controls.label('yield',false,'GB'),'Give way');
    assert.equal(Controls.label('yield',false,'US'),'Yield');
    assert.match(Controls.label('stop',true,'JP'),/止まれ/);
    for(const k of Controls.kinds)for(const ko of [true,false])assert.ok(Controls.label(k,ko,'KR'));
});
test('bidirectional pace needs reliable motion and resets after delay, reroute or coverage',()=>{
    const t=Pace.tracker(),route={};
    function simulate(ratio){
        t.reset();let v;
        for(let i=0;i<120;i++)v=t.observe(route,1000*i,600-i*ratio,5000-i*10,true);
        return v;
    }
    assert.ok(simulate(1.4)<-10);
    assert.ok(simulate(.7)>10);
    assert.equal(t.observe(route,140000,510,3710,true),0);
    assert.equal(t.observe({},141000,505,3500,true),0);
    assert.equal(t.observe(route,142000,505,3500,false),0);
    for(let i=0;i<200;i++)assert.equal(t.observe(route,200000+i*1000,500,3500,true,true),0);
});
test('developer evidence separates queue approach, close dwell, passage and GPS loss',()=>{
    const samples=[0,20,20,20,40,40,40,70,90].map((progress,i)=>({at:i*1000,progress,speed:0,valid:true}));
    const controls=[{at:80,kind:'signal'}];
    const [h]=Pace.passages(samples,controls);
    assert.equal(h.at,7500);assert.ok(h.approachMs>h.dwellMs);
    samples[7].valid=false;
    assert.deepEqual(Pace.passages(samples,controls),[]);
});
test('validation archive retains timing on export with coordinates excluded',()=>{
    const E=require('../js/field-evidence'),zip=require('fflate');
    const trip={routes:[{coordinates:[[1,2]],initialSec:40,controls:[{at:11,kind:'stop'}]}]};
    const samples=[0,10,12].map((progress,i)=>({lat:1,lng:2,route:0,at:1000*i,progress,valid:true,eta:{hudSec:45-i},sensor:{}}));
    const out=zip.unzipSync(E.archive(trip,samples,false));
    const read=k=>JSON.parse(zip.strFromU8(out[k+'.json']));
    assert.equal(read('samples')[1].eta.hudSec,44);
    assert.equal(read('routes')[0].passages[0].at,1500);
    assert.equal(read('samples')[1].lat,undefined);
    assert.equal(read('routes')[0].coordinates,undefined);
});
