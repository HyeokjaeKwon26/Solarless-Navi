'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const G=require('../js/road-network'), D=require('../js/device-routing'), A=require('../js/auto-roads');

// Synthetic intersections. Exercise the same merge and motorcar profile as a
// downloaded corridor, without network requests, GPS traces or real addresses.
function area(lon,lat,street){
    const point=(x,y=0)=>[lon+x/(111195*Math.cos(lat*Math.PI/180)),lat+y/111195];
    const node=(id,x,y=0,tags)=>({type:'node',id,lon:point(x)[0],lat:point(x,y)[1],tags});
    const way=(id,nodes,tags)=>({type:'way',id,nodes,tags:{highway:'residential',name:street,...tags}});
    const graph=elements=>{
        const now=Date.now();
        const pack=A.merge(null,{elements},[[lat-.01,lon-.01,lat+.01,lon+.01]],now);
        return G.build(pack,now,{device:true});
    };
    const line=(middle,at)=>graph([node(1,-150),node(2,0,0,at),node(3,150),node(4,300),
        way(10,[1,2]),way(20,[2,3],middle),way(30,[3,4])]);
    const junction=(tags,via='node')=>graph([node(1,-150),node(2,0),node(3,150),node(4,0,120),node(5,0,via==='way'?20:-20),
        way(10,[1,2]),way(20,via==='node'?[2,4]:[5,4],{name:'Cross Road'}),way(30,[2,3]),
        ...(via==='way'?[way(40,[2,5])]:[]),
        {type:'relation',id:50,tags:{type:'restriction',...tags},members:[
            {type:'way',role:'from',ref:10},{type:via,role:'via',ref:via==='node'?2:40},{type:'way',role:'to',ref:20}
        ]}]);
    return {point,node,way,graph,line,junction};
}
const us=area(-71.07,42.35,'Beacon Street'),kr=area(127.03,37.5,'테헤란로');
const plan=(g,start,end,options)=>D.plan(g,start,end,{mode:'fastest',expandedSearch:true,...options});

test('US and KR motorcar routes obey vehicle-level directions, including reverse ways and narrower exceptions',()=>{
    for(const {line,point} of [kr,us]){
        const a=point(-100),b=point(250);
        for(const key of ['oneway:vehicle','oneway:motor_vehicle','oneway:motorcar']){
            const forward=line({[key]:'yes','oneway:bicycle':'no'}),back=line({[key]:'-1'});
            assert.ok(plan(forward,a,b));
            assert.equal(plan(forward,b,a),null,key);
            assert.ok(plan(back,b,a));
            assert.equal(plan(back,a,b),null,key);
        }
        assert.ok(plan(line({oneway:'1','oneway:vehicle':'true'}),a,b));
        for(const t of [{'oneway:vehicle':'alternating'},{'oneway:vehicle':'yes','oneway:motorcar':'no'},
            {oneway:'yes','oneway:vehicle':'-1'},{'oneway:motorcar':''},{'oneway:vehicle:conditional':'yes @ (Sa)'},
            {'oneway:motor_vehicle:lanes':'yes|no'}]){
            const g=line(t);
            assert.equal(plan(g,a,b),null,JSON.stringify(t));
            assert.equal(plan(g,b,a),null,JSON.stringify(t));
        }
    }
});

test('a conflicting direction cannot move either endpoint to a different parallel street',()=>{
    const {graph,node,point,way}=us;
    const g=graph([node(1,-150),node(2,150),node(3,-150,7),node(4,150,7),
        way(10,[1,2]),way(20,[3,4],{oneway:'yes','oneway:motor_vehicle':'no'})]);
    assert.equal(plan(g,point(-100,7),point(120)),null);
    assert.equal(plan(g,point(-100),point(120,7)),null);
    assert.ok(plan(g,point(-100),point(120)));
});

test('US and KR through roads reject blank, private, directional or conditional motor access on ways and nodes',()=>{
    for(const {line,point} of [us,kr]){
        for(const tags of [{motorcar:''},{vehicle:'private',motorcar:'yes'},{motor_vehicle:'permit'},
            {'motorcar:forward':'no'},{'vehicle:conditional':'no @ (Mo-Fr 07:00-09:00)'}]){
            for(const g of [line(tags),line({},tags)])
                assert.equal(plan(g,point(-100),point(250)),null,JSON.stringify(tags));
        }
    }
});

test('a single timed motorcar ban always blocks the turn and preserves independent through travel',()=>{
    for(const {junction,point} of [us,kr])for(const via of ['node','way']){
        for(const mode of ['vehicle','motor_vehicle','motorcar']){
            const g=junction({['restriction:'+mode+':conditional']:'no_left_turn @ (Mo-Fr 07:00-09:00; PH off)',except:'bus;taxi'},via);
            assert.ok(plan(g,point(-100),point(110)),mode+' '+via);
            assert.equal(plan(g,point(-100),point(0,90)),null);
        }
    }
});

test('vehicle-only turns require one unambiguous exit and fail closed on conflicting or compound restrictions',()=>{
    const a=kr.point(-100),left=kr.point(0,90),ahead=kr.point(110);
    const only=kr.junction({'restriction:vehicle':'only_left_turn'});
    assert.ok(plan(only,a,left));
    assert.equal(plan(only,a,ahead),null);
    assert.ok(!G.build(only.pack).edges.some(e=>e.way===10||e.way===20));
    const ambiguous=G.build({...only.pack,elements:only.pack.elements.map(x=>x.type==='way'&&x.id===20?
        {...x,nodes:[5,2,4]}:x)},Date.now(),{device:true});
    assert.equal(plan(ambiguous,a,left),null);
    for(const t of [{restriction:'no_left_turn','restriction:motorcar':'only_left_turn'},
        {'restriction:vehicle':'only_left_turn','restriction:motor_vehicle':'no_left_turn'},
        {restriction:'no_left_turn','restriction:motor_vehicle:unknown':'only_left_turn'},
        {'restriction:motorcar:conditional':'only_left_turn @ (Su)'},
        {'restriction:conditional':'no_left_turn @ (Mo)','restriction:vehicle':'only_left_turn'},
        {'restriction:motor_vehicle:conditional':'no_left_turn @ (Sa); only_left_turn @ (Su)'},
        {'restriction:motorcar:conditional':'unknown @ (Su)'}]){
        const g=kr.junction(t);
        assert.equal(plan(g,a,left),null,JSON.stringify(t));
        assert.equal(plan(g,a,ahead),null,JSON.stringify(t));
    }
});

test('an excluded conditional parking aisle cannot move a Korean departure onto the adjacent public street',()=>{
    const {graph,node,point,way}=kr;
    for(const key of ['access','vehicle','motor_vehicle','motorcar']){
        const g=graph([node(1,-130),node(2,0),node(3,200),node(4,0,50),
            way(10,[1,2,3]),way(20,[2,4],{highway:'service',service:'parking_aisle',[key+':conditional']:'private @ (Mo-Fr 07:00-19:00)'})]);
        const decisions=[];
        assert.equal(plan(g,point(0,7),point(160),{heading:90,onDecision:r=>decisions.push(r)}),null,key);
        assert.deepEqual(decisions,['await-public-exit']);
        assert.ok(plan(g,point(16),point(160),{heading:90}));
    }
});
