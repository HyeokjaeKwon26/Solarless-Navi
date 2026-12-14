const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('../js/road-controls');
const G=require('../js/navigation-guidance');
const V=require('../js/driving-view');

test('rotary direction follows the approach side, then path curvature, never the exit modifier',()=>{
    const circleShape=[[0,-.0001],[.0001,0],[0,.0001],[-.0001,0]];
    for(const modifier of ['left','right','straight']){
        assert.equal(G.clockwise({modifier,drivingSide:'right'},'GB'),false);
        assert.equal(G.clockwise({modifier,drivingSide:'left'},'US'),true);
        assert.equal(G.clockwise({modifier,circleShape},'GB'),false);
        assert.equal(G.clockwise({modifier,circleShape:[...circleShape].reverse()},'US'),true);
        assert.equal(G.clockwise({modifier},'US'),false);
        assert.equal(G.clockwise({modifier},'JP'),true);
    }
    assert.match(G.voiceCue({type:'exit roundabout'},'en',()=>{}).basic,/^Exit/);
});
test('late cells refresh route signs beyond audio range while leaving the timed plan unchanged',()=>{
    const line=[[12,44],[12,44.009]],route={analyzed:{coordinates:line},controls:[]};
    assert.deepEqual(C.onRoute(route),[]);
    C.register('24_88',[[12000000,44000100,0,0],[12000000,44004000,1,0],[12000000,44006000,0,180],
        [12000000,44007000,3,0],[12000000,44008000,0,0],[12000000,44008500,4,0]]);
    const list=C.onRoute(route);
    assert.equal(list,C.onRoute(route));
    assert.deepEqual(C.pins(list,20,null).map(h=>h.kind),['stop','all','signal']);
    assert.equal(C.ahead(list,20,45),null);
    assert.deepEqual(route.controls,[]);
    const rendered=new Map();let made=0,removed=0;
    const sync=(progress,max)=>C.sync(rendered,C.pins(list,progress,null),h=>h.at<max,()=>{made++;return {remove(){removed++;}};});
    sync(0,500);sync(20,900);sync(20,900);
    assert.deepEqual([rendered.size,made,removed],[3,4,1]);
    sync(900,1000);
    assert.deepEqual([rendered.size,removed],[0,4]);
});
test('camera follows last turn then progressively tightens even without a next maneuver',()=>{
    const state={end:[1,2],reliable:true,autoZoom:true,remaining:172,speed:28};
    const close={...state,remaining:55,maneuver:{type:'arrive'}};
    assert.ok(V.policy(close).zoom>V.policy(state).zoom);
    assert.ok(V.policy(close).pitch<V.policy(state).pitch);
    assert.equal(V.policy({...close,maneuver:null}).zoom,V.policy(close).zoom);
    const turn={type:'turn',location:[1,1.999],distanceFromCar:35};
    assert.deepEqual(V.policy({...state,maneuver:turn}).points,[turn.location]);
    for(const change of [{speed:81},{autoZoom:false},{reliable:false},{end:null},{remaining:Infinity},{remaining:null},{remaining:230}]){
        assert.equal(V.finalApproach({...close,...change}),false);
    }
});
