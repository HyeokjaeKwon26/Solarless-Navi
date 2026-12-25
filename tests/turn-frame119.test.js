'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {followFrame}=require('../js/driving-view');
const NavigationMap=require('../js/navigation-map');
globalThis.NavigationMap=NavigationMap;
test.after(()=>{delete globalThis.NavigationMap;});

function approach(side=-1){
    const position=[-71,42],turn=NavigationMap.offset(position,0,38);
    return {live:true,autoZoom:true,reliable:true,headingUp:true,landscape:true,
        width:844,top:62,bottom:91,left:391,turnBottom:125,speed:32,position,
        maneuver:{type:'turn',distanceFromCar:38,progressMeters:38,location:turn},
        model:{coordinates:[position,turn,NavigationMap.offset(turn,side*95,0)],cumulative:[0,38,133]},
        flatZoom:18,bearing:0};
}

test('shift follows the actual exit, preserves the first 35 m and stays bounded',()=>{
    const s=approach();
    const result=followFrame(s,346,null,0);
    const pixelsPerMeter=256*2**18/360/111195/Math.cos(42*Math.PI/180);
    assert(s.width/2+result.shift-35*pixelsPerMeter>s.left);
    assert(result.shift<=Math.round(s.width*.16));
    assert.equal(followFrame(approach(1),346,null,0).shift,0);
    // A right exit already clear on a wide screen can run into the tool rail on a narrow one.
    const narrow={...approach(1),width:470,left:206,flatZoom:19};
    assert(followFrame(narrow,346,null,0).shift<0);
    for(const change of [{autoZoom:false},{headingUp:false},{pip:true},{reliable:false},
        {landscape:false},{model:null},{turnBottom:30},{maneuver:{...s.maneuver,type:'arrive'}}]){
        assert.equal(followFrame({...s,...change},346,null,0).shift,0);
    }
});

test('3D offsets use relative screen positions and settle without drift or GPS-loss jumps',()=>{
    const s=approach();
    let bias=0;
    s.project=p=>({x:422+bias+(p[0]+71)*180000,y:190-(p[1]-42)*220000});
    let f=followFrame(s,346,null,0);
    assert(f.shift>0);
    bias=f.shift;
    f=followFrame(s,346,f,80);
    assert.equal(f.shift,bias);
    assert.equal(followFrame({...s,referencePoint:s.position,reliable:false},346,f,90).shift,bias);
    assert.equal(followFrame({...s,panning:true},346,f,110),f);
    const past={...s,maneuver:null};
    const returning=followFrame(past,346,f,200);
    assert(returning.shift>0&&returning.shift<f.shift);
    assert.equal(followFrame(past,346,returning,1900).shift,0);
    assert.equal(followFrame({...past,reducedMotion:true},346,f,100).shift,0);
});
