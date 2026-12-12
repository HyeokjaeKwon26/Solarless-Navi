const test=require('node:test'),assert=require('node:assert/strict');
const guidance=require('../js/navigation-guidance'),junction=require('../js/junction-preview'),state=require('../js/route-state');
const replay=require('./fixtures/fork-replay.cjs');
const motion=require('./fixtures/fork-motion.cjs');
const api={guidance,junction,state};

test('persistent GPS drift across a parallel ramp is not a missed fork, with or without course',()=>{
    for(const angle of [-30,-20,-15,-12,-10,-8,8,10,12,15,20,30]){
        for(const drift of [14,16,18,20])for(const useHeading of [false,true])
            assert.equal(motion(api,{angle,drift,useHeading}),null,JSON.stringify({angle,drift,useHeading}));
    }
});

test('curving exits on either side still require sustained movement off the route',()=>{
    for(const angle of [-30,-12,-8,8,12,30])for(const step of [250,1000]){
        const first=motion(api,{angle,bend:20,step});
        assert.ok(first>=2 && first<=7,JSON.stringify({angle,step,first}));
    }
});

test('tight fork keeps the mainline vertical, mirrors left and right, and never invents a prohibited road',()=>{
    function diagram(a,b,allow=true,extra=false){
        const at=angle=>[Math.sin(angle*Math.PI/180)*.001,Math.cos(angle*Math.PI/180)*.001];
        const location=[0,0],bearings=[(a+360)%360,(b+360)%360,180];
        if(extra)bearings.push(70);
        const model=guidance.model({analyzed:{coordinates:[at(180),location,at(a)]},maneuvers:[{
            type:'fork',modifier:!a?'straight':a<0?'slight left':'slight right',location,
            junction:{location,bearings,in:2,out:0,entry:bearings.map((_,i)=>i===1?allow:i!==2)}
        }]});
        return junction.layout(model,model.maneuvers[0]);
    }
    for(const side of [-1,1]){
        const exit=diagram(side*12,0),stay=diagram(0,side*12),y=diagram(side*10,-side*10);
        for(const d of [exit,stay,y]){
            assert.equal(d.fork,true);
            assert.deepEqual(d.points[1],d.branches[0][0]);
            assert.equal(d.points[0][0],48);
        }
        assert.equal(exit.branches[0][1][0],48);
        assert.ok(side*(exit.points.at(-1)[0]-48)>=20);
        assert.equal(stay.points.at(-1)[0],48);
        assert.ok(side*(stay.branches[0][1][0]-48)>=18);
        assert.ok(side*(y.points.at(-1)[0]-y.branches[0][1][0])>=32);
    }
    assert.equal(diagram(12,0,false).branches.length,0);
    assert.equal(diagram(12,0,true,true).branches.length,2);
    assert.equal(diagram(12,0,true,true).fork,undefined);
});
test('pass the first street requires the same permitted named approach on both maps',()=>{
    const at=(x,y)=>[x/111195,y/111195];
    const coords=[at(0,-70),at(0,0),at(0,35),at(80,35)];
    const prior={location:coords[1],bearings:[0,90,180],entry:[true,true,false],in:2,out:0};
    const current={location:coords[2],bearings:[0,90,180],entry:[true,true,false],in:2,out:1};
    function evidence(name,field={}){
        const route={analyzed:{coordinates:coords},maneuvers:[{type:'turn',modifier:'right',name:'Maple Road',
            location:coords[2],approachJunction:prior,junction:current,...field}]};
        const model=guidance.model(route);
        const edges=[
            {from:1,to:2,a:coords[0],b:coords[1],heading:0},
            {from:2,to:3,a:coords[1],b:coords[2],heading:0},
            {from:2,to:4,a:coords[1],b:at(40,0),heading:90,name}
        ];
        const graph={nearby:()=>edges.map(edge=>({edge})),outgoing:()=>edges.slice(1),permitted:()=>true};
        return junction.cuesFor(model,model.maneuvers[0],graph);
    }
    assert.ok(Math.abs(evidence('Elm Street').passGap-35)<.1);
    assert.equal(evidence('').passGap,undefined);
    assert.equal(evidence('Elm Street',{junction:{...current,out:0}}).passGap,undefined);
    assert.equal(evidence('Elm Street',{approachJunction:{...prior,entry:[true,false,false]}}).passGap,undefined);
});
test('passed forks use repeated raw separation and show the legal branch in a heading-up diagram',()=>{
    for(const angle of [8,12,14,15,45,90]){
        const result=replay(api,angle);
        assert.equal(result.arms,1);
        assert.ok(result.first!==null&&result.first>=result.firstGeometry+1&&result.first<=result.firstGeometry+2,JSON.stringify({angle,result}));
        assert.equal(result.requests,1);
    }
});
test('correct travel, jitter, uncertain fixes and merely starting on a parallel road do not trigger fork recovery',()=>{
    for(const angle of [8,15,45,90]){
        for(const control of [{stay:true},{stay:true,jitter:true},{uncertain:true}])assert.equal(replay(api,angle,control).requests,0);
        assert.ok(replay(api,angle,{late:true}).first>replay(api,angle).first);
        assert.ok(replay(api,angle,{closed:true}).first>replay(api,angle).first);
        const degraded=replay(api,angle,{accuracy:28}).first;
        assert.ok(degraded===null || degraded>replay(api,angle).first);
    }
});
test('voice scripts retain verified signs, legal lanes, chained turns and conditional ordinals',()=>{
    const m={type:'turn',modifier:'right',name:'Maple Road',lanes:{valid:[2,3],total:3}};
    const cue=guidance.voiceCue(m,'ko-KR',()=>'',{passGap:35});
    const say=(phase,d,allowed,next=null)=>guidance.voiceMessage(cue,next,phase,d,36,true,()=> '300피트',allowed);
    assert.match(say(2,55,true),/첫 번째 오른쪽 길은 지나고/);
    assert.doesNotMatch(say(2,35,true),/첫 번째/);
    assert.doesNotMatch(say(2,55,false),/첫 번째/);
    assert.match(say(2,85,false),/오른쪽 두 개 차로/);
    assert.match(say(3,10,true,{basic:'좌회전하세요.',distanceAfter:24}),/이어서 바로 좌회전/);
    assert.match(say(3,10,true,{basic:'좌회전하세요.',distanceAfter:90}),/300피트 더 가서/);
    assert.match(guidance.voiceCue({...m,type:'fork',destinations:'Northside'},'en-US',()=>'').prepare,/keep right toward Northside/);
});
