const test=require('node:test'),assert=require('node:assert/strict');
const G=require('../js/road-network'),S=require('../js/sun-paths'),D=require('../js/detour-policy');
const vm=require('node:vm'),fs=require('node:fs');
const source=name=>fs.readFileSync(require.resolve('../js/'+name),'utf8');

function makeGraph(i=0,kind='open'){
    const lat=24+(i%41)*.7,lng=-120+(i%67)*.53;
    const east=.001+i%7*.00002,offset=.00055+(i%13)*.00001;
    const points=[[0,0],[east,0],[east*6,0],[east*7,0],[east,offset],[east*6,offset]];
    const nodes=points.map(([x,y],id)=>({type:'node',id,lat:lat+y,lon:lng+x}));
    const side={highway:'residential',maxspeed:'35',oneway:'yes'};
    if(kind==='reverse')side.oneway='-1';
    if(kind==='conditional')side['access:conditional']='no @ (Mo-Fr)';
    if(kind==='private')side.access='private';
    if(kind==='toll')side.toll='yes';
    if(kind==='driveway')Object.assign(side,{highway:'service',service:'driveway'});
    if(kind==='gate')nodes[4].tags={barrier:'gate'};
    const elements=[...nodes,{type:'way',id:100,nodes:[0,1,2,3],tags:{highway:'primary',maxspeed:'40',oneway:'yes'}},
        {type:'way',id:200,nodes:[1,4,5,2],tags:side}];
    if(kind==='turn')elements.push({type:'relation',id:300,tags:{type:'restriction',restriction:'no_left_turn'},
        members:[{role:'from',type:'way',ref:100},{role:'via',type:'node',ref:1},{role:'to',type:'way',ref:200}]});
    const graph=G.build({elements,savedAt:Date.now(),version:1});
    const line=[0,1,2,3].map(i=>graph.nodes.get(i));
    const raw={geometry:{coordinates:line},duration:100};
    return {graph,line,raw};
}
test('packed reverse time never removes a legal path at the budget boundary',()=>{
    for(const kind of ['open','reverse','turn','toll','conditional','private','gate']){
        const {graph:g,line}=makeGraph(29,kind);
        const a=line[0],b=line.at(-1),end=g.snap(b,undefined,true);
        const opts={mode:'shade',includeEdgeIds:true,tollFree:true};
        const routes=S.search(g,a,b,light,opts);
        for(const {time} of routes){
            const limit=time+.0001;
            const bounds=S.turnBounds(g,end,limit,Date.now()+1000);
            assert(bounds instanceof Float64Array);
            const expected=S.search(g,a,b,light,{...opts,maxSeconds:limit});
            assert.deepEqual(S.search(g,a,b,light,{...opts,maxSeconds:limit,roadBounds:bounds}),expected);
        }
        assert.equal(S.turnBounds(g,end,120,Date.now()-1),null);
    }
});
test('partial last edge is reachable even when its far endpoint is not',()=>{
    const {graph:g}=makeGraph();
    const last=g.edges[2],prev=g.edges[1];
    const t=last.seconds*.25;
    const b=S.turnBounds(g,[{edge:last,t:.25}],t+.01,Date.now()+1000);
    assert.equal(b[prev.id],t);
    assert.equal(b[last.id],Infinity);
    const repeat=S.turnBounds(g,[{edge:last,t:.75}],t+.01,Date.now()+1000);
    assert.equal(repeat[prev.id],Infinity);
    assert.equal(b[prev.id],t);
});
const light=e=>e.way===100?{direct:1,glare:.92}:{direct:.05,glare:0};
test('1200 directed networks: 600 open and 600 restricted side streets, glare and shade',()=>{
    const locks=['reverse','turn','private','conditional','driveway','gate','toll'];
    for(let i=0;i<1200;i++){
        const blocked=i%2===1;
        const {graph,raw,line}=makeGraph(i,blocked?locks[i%locks.length]:'open');
        const mode=i%4<2?'shade':'glareFree';
        const opts={mode,tollFree:true};
        const p=S.probes(graph,raw,light,opts);
        assert.equal(p.length,blocked?0:1,'network '+i);
        const paths=S.search(graph,line[0],line.at(-1),light,opts);
        assert.equal(paths.length,blocked?1:2);
        if(!blocked){
            assert.ok(paths[0].time>paths[1].time);
            assert.ok(paths[0].direct<paths[1].direct&&paths[0].longest<paths[1].longest);
            const onRoute=[0,1,4,5,2,3].map(i=>graph.nodes.get(i));
            const legs=Array.from({length:p[0].rejoin?3:2},()=>({steps:[{maneuver:{}}]}));
            const marks=Array.from({length:legs.length+1},()=>({distance:0}));
            marks[1].location=[p[0].lng,p[0].lat];if(p[0].rejoin)marks[2].location=p[0].rejoin.point;
            assert.ok(S.verify({geometry:{coordinates:onRoute},legs},p[0],marks));
            assert.ok(!S.verify({...raw,legs},p[0],marks));
            marks[1].distance=50;
            assert.ok(!S.verify({geometry:{coordinates:onRoute},legs},p[0],marks));
        }
    }
});
test('dwell belongs to the junction and does not change the pace clock or route total',()=>{
    const window={};vm.runInNewContext(source('shadow-router'),{window});
    const line=[0,1,2,3,4].map(i=>[0,i*.001]);
    const params=[line,[{distance:400,duration:60,waits:[{at:200,seconds:20}]}],60];
    const get=(flag)=>Array.from(window.ShadowRouter.buildStepTimeLookup(...params,flag),v=>Math.round(v));
    assert.deepEqual(get(true),[0,10,40,50,60]);
    assert.deepEqual(get(false),[0,15,30,45,60]);
});
test('auto, fixed and ratio limits share one allowance across stops, with undo',()=>{
    assert.equal(D.parse(null),'auto');assert.equal(D.parse('0'),0);
    assert.deepEqual([300,1200,3600,10800].map(s=>D.limit('auto',s)),[105,420,1260,1500]);
    assert.equal(D.limit('5',3600),300);assert.equal(D.limit('pct20',3600),720);
    assert.equal(D.limit('pct20',36000),1500);
    const l=D.ledger();l.start(420,150,2);
    const undo=l.remember();l.next();assert.equal(l.available('auto',1800),270);
    undo();assert.equal(l.available('auto',1800),420);
    l.next();l.start(360,130,1);l.next();assert.equal(l.available('auto',1800),140);
    l.reset();assert.equal(l.available('auto',1800),630);
});
test('multiple exposed intervals, timing reversals and low direct radiation',()=>{
    const row={distance:200,segmentDurationSec:40,heading:0,p1:[42,-71],passTime:new Date(),weather:{},irradiance:{dni:400}};
    const segments=[.9,0,.7,0,.85].map(glareRisk=>({...row,glareRisk}));
    assert.equal(S.windows(segments,'glareFree').length,3);
    const dark=segments.map(s=>({...s,irradiance:{dni:10}}));
    assert.equal(S.windows(dark,'glareFree').length,0);
    const at=r=>S.sensitivity({segments:dark},()=>({glare:r,direct:r}));
    const check=S.compare(at(.2),at(.6),'shade');
    assert.ok(check.reversed&&check.overcast&&!check.stable);
    assert.ok(!S.compare(at(.3),{early:[0,0],late:[80,80]},'shade').stable);
});
test('a nearby building screens the sun only when it intersects the forward ray',()=>{
    const g=makeGraph().graph,[x,y]=g.nodes.get(0);
    const pts=[[-1,1],[1,1],[1,2],[-1,2],[-1,1]];
    pts.forEach(([a,b],i)=>g.nodes.set(i+10,[x+a*.0001,y+b*.0001]));
    g.pack.elements.push({type:'way',id:900,nodes:[10,11,12,13,14],tags:{building:'yes',height:'12'}});
    const ray=S.obstacles(g,new Date());
    assert.ok(ray([x,y],{azimuth:0,altitude:15})>.7);
    assert.equal(ray([x,y],{azimuth:180,altitude:15}),0);
    assert.equal(ray([x,y],{azimuth:0,altitude:75}),0);
});

test('corridor lookup is explicit, size-limited and ephemeral, and never replaces the road pack',async()=>{
    const window={RoadGraph:G,navigator:{connection:{saveData:true}}};
    const {graph,line}=makeGraph();
    let requests=0;
    const fetch=async(url,args)=>{
        requests++;
        const q=args.body.get('data');
        assert.match(q,/restriction/);assert.match(q,/building/);assert.match(q,/natural=tree/);
        return new Response(JSON.stringify({elements:graph.pack.elements}));
    };
    vm.runInNewContext(source('road-pack'),{window,fetch,AbortSignal,URLSearchParams,TextDecoder,TextEncoder});
    const {corridor}=window.RoadPack,p=line[1];
    assert.equal(await corridor(p,true),null);
    window.navigator.connection.saveData=false;
    assert.equal(await corridor(p),null);
    assert.equal(await corridor(p,true,AbortSignal.abort()),null);
    assert.equal(requests,0);
    const got=await corridor(p,true);assert.ok(got?.edges.length);
    assert.equal(await corridor(p),got);
    assert.equal(await corridor([p[0]+1,p[1]],true),null);
    assert.equal(window.RoadPack.graph,null);
    assert.equal(requests,1);
    const next={RoadGraph:G};
    vm.runInNewContext(source('road-pack'),{window:next,fetch:async()=>new Response('{}',{headers:{'content-length':2097153}}),AbortSignal,URLSearchParams,TextDecoder,TextEncoder});
    assert.equal(await next.RoadPack.corridor(p,true),null);
});

test('the local graph cannot turn into a route if OSRM adds a U-turn or access restriction',()=>{
    const {graph,raw}=makeGraph();
    const [probe]=S.probes(graph,raw,light);
    const steps=[{maneuver:{modifier:'uturn'}}];
    const legs=Array.from({length:probe.rejoin?3:2},()=>({steps}));
    const marks=Array.from({length:legs.length+1},()=>({distance:2}));
    marks[1].location=[probe.lng,probe.lat];if(probe.rejoin)marks[2].location=probe.rejoin.point;
    const route={geometry:{coordinates:[0,1,4,5,2,3].map(i=>graph.nodes.get(i))},legs};
    assert.equal(S.verify(route,probe,marks),false);
    steps[0]={intersections:[{classes:['restricted']}]};
    assert.equal(S.verify(route,probe,marks),false);
    steps[0]={maneuver:{modifier:'right'}};
    assert.equal(S.verify(route,probe,marks),true);
    assert.equal(S.verify(route,probe,[]),false);
});
