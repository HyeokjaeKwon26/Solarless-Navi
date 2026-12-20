'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const {availability,walls}=require('../tools/compare-device-conditions.cjs');
const {sites,times,sample,roadElements}=require('../tools/device-conditions.cjs');
const G=require('../js/road-network');

test('fixed DC selection has 2,000 unique endpoint pairs and 24 departure times',()=>{
    const pack={version:1,elements:roadElements(),savedAt:Date.now()};
    const qs=sample(G,pack,2000);
    assert.equal(new Set(qs.map(q=>JSON.stringify([q.a,q.b].sort()))).size,2000);
    assert.equal(new Set(times).size,24);
    assert.equal(sites().length,1136);
});
test('one candidate must improve the fastest path at all shifted times',()=>{
    const ref=[[60],[70],[90]];
    assert.equal(availability(ref,[[[70],[10],[0]],[[0],[80],[0]],[[0],[0],[91]]],0),0);
    assert.equal(availability(ref,[[[0],[25],[60]],[[0],[80],[0]]],0),30);
    assert.equal(availability(ref,[],0),0);
});
test('ray checks driver height, intervening wall and 120 m range with oblique or axis-aligned rays',()=>{
    const square=[[-.0001,.0005],[.0001,.0005],[.0001,.0006],[-.0001,.0006],[-.0001,.0005]];
    const polygon=square.map(([y,x])=>[38.9+y,-77.03+x]);
    const lit=walls([{polygon,height:10}]);
    const beam={s:1,t:0,z:.1};
    assert.equal(lit(0,0,beam),false);
    assert.equal(lit(0,0,{...beam,t:.1}),false);
    assert.equal(lit(0,0,{...beam,z:1}),true);
    assert.equal(lit(0,0,{s:0,t:1,z:.1}),true);
    assert.equal(lit(-140,0,beam),true);
    assert.equal(walls([{polygon,height:1}])(0,0,beam),true);
});
