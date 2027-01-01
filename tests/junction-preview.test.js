const test = require('node:test');
const assert = require('node:assert/strict');
const Junction = require('../js/junction-preview');
const Guidance = require('../js/navigation-guidance');

const coord = (east, north) => [east / 111195, north / 111195];
function example(gap = 95) {
    const coordinates = [coord(0,-65), coord(0,0), coord(-gap,0), coord(-gap,85)];
    const model = Guidance.model({analyzed:{coordinates},maneuvers:[]});
    const turn = {type:'turn', modifier:'left', location:coordinates[1], progressMeters:model.cumulative[1]};
    const following = {type:'turn', modifier:'right', location:coordinates[2], progressMeters:model.cumulative[2]};
    const junction = {location:turn.location, bearings:[0,90,180,270],entry:[true,false,false,true],in:2,out:3};
    return {model,turn,following,junction};
}
test('the first and second turn share their connector and keep the approach heading up', () => {
    const {model,turn,following,junction} = example();
    const result = Junction.layout(model,{...turn,following,junction});
    assert.equal(result.kind,'chain');
    assert.equal(result.branches.length,1);
    assert.deepEqual(result.points.at(-1),result.successor[0]);
    assert.ok(result.points[0][1] > result.points[1][1]);
    assert.ok(result.points.at(-1)[0] < result.points[1][0]);
    assert.ok(result.successor.at(-1)[1] < result.successor[0][1]);
    assert.ok([...result.points,...result.successor,...result.branches.flat()].every(([x,y])=>x>=10&&x<=86&&y>=10&&y<=70));
});
test('a single fork excludes the selected arm, reverse arm and banned exits', () => {
    const {model,turn,junction} = example();
    const draw = j => Junction.layout(model,{...turn,junction:j});
    assert.equal(draw(junction).kind,'branch');
    assert.equal(draw(junction).branches.length,1);
    for(const bad of [{entry:[false,false,false,true]}, {in:0}, {out:4}, {entry:[true,1,false,true]},
        {location:coord(0,13)}, {bearings:[0,90,180,310]}, {entry:[true,false,false,false]}]) {
        assert.equal(draw({...junction,...bad}).kind,null);
    }
});
test('two instructions need two nearby verifiable turns in the instructed directions', () => {
    const {model,turn,following} = example();
    for(const invalid of [{modifier:'left'},{type:'roundabout'},{location:coord(-60,12)},{progressMeters:NaN}]){
        assert.equal(Junction.layout(model,{...turn,following:{...following,...invalid}}).kind,null);
    }
    for(const gap of [6,7.9,181]){
        const {model,turn,following} = example(gap);
        assert.equal(Junction.layout(model,{...turn,following}).kind,null);
    }
    for(const gap of [8.1,10,14.6]){
        const {model,turn,following} = example(gap);
        assert.equal(Junction.layout(model,{...turn,following}).kind,'chain');
        assert.notEqual(Junction.layout(model,{...turn,following:{...following,modifier:'left'}}).kind,'chain');
    }
    assert.equal(Junction.layout(model,turn).kind,null);
    const straight = Guidance.model({analyzed:{coordinates:[coord(0,-65), coord(0,0), coord(0,95),coord(0,145)]},maneuvers:[]});
    assert.equal(Junction.layout(straight,{...turn,following:{...following,location:coord(0,95)}}).kind,null);
});
