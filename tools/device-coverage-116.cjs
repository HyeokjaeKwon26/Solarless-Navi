#!/usr/bin/env node
/* Offline gate for 1.3.116. No GPS data, network requests or timer-based pass criteria.
 * OD selection is frozen on the 1.3.115 graph before any coverage expansion.
 * OSM © OpenStreetMap contributors, ODbL. See tests/fixtures/device-coverage-116.md.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {gunzipSync} = require('node:zlib');
const root = path.join(__dirname, '..');
const baseline = 'a04911845fa879e25c2fa3d155ac61ceee621e74'; // app-v1.3.115
const time = Date.UTC(2026, 1, 16, 5);
const delta = (a, b) => Math.abs((a - b + 540) % 360 - 180);
const turn = (a, b) => delta(a.heading, b.heading) > 40 ? 3 : 0;
const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-8;
const digest = data => createHash('sha256').update(data).digest('hex');
const round = n => Math.round(n * 100) / 100;
const count = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };
const timings = process.argv.includes('--timings');

function modules(dir) {
    return {
        graph: require(path.join(dir, 'road-network.js')),
        device: require(path.join(dir, 'device-routing.js')),
        policy: require(path.join(dir, 'detour-policy.js'))
    };
}

// Load the historical CommonJS files unchanged. Never check out or patch working files.
function previous(ref = baseline, extra = []) {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'solarless-coverage-'));
    const files = [];
    try {
        for (const name of ['road-network', 'device-routing', 'detour-policy', 'sun-paths', 'solar-physics', ...extra]) {
            const file = path.join(dir, name + '.js');
            const bytes = execFileSync('git', ['show', ref + ':js/' + name + '.js'], {cwd: root});
            fs.writeFileSync(file, bytes);
            files.push(file);
        }
        return modules(dir);
    } finally {
        for (const file of files) fs.unlinkSync(file);
        fs.rmdirSync(dir);
    }
}

function fixture(name, sha) {
    const raw = gunzipSync(fs.readFileSync(path.join(root, 'tests', 'fixtures', name + '.osm.json.gz')));
    assert.equal(digest(raw), sha, name);
    return JSON.parse(raw);
}
const inside = ([s,w,n,e], [x,y]) => x >= w && x <= e && y >= s && y <= n;

// Reproduce the benchmark road class filter. Retain complete ways and all members
// of restrictions touching them, even outside the bounding rectangle.
function clip(elements, bounds) {
    const local = new Set(elements.filter(o => o.type === 'node' && inside(bounds,[o.lon,o.lat])).map(o => o.id));
    const street = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street)(_link)?$/;
    const ways = new Set(elements.filter(o => o.type === 'way' && street.test(o.tags.highway) &&
        o.nodes.some(id => local.has(id))).map(o => o.id));
    const relations = new Set(elements.filter(o => o.type === 'relation' &&
        o.members.some(m => m.type === 'way' && ways.has(m.ref))));
    const nodes = new Set();
    for (const r of relations) for (const m of r.members) {
        if (m.type === 'node') nodes.add(m.ref);
        if (m.type === 'way') ways.add(m.ref);
    }
    for (const w of elements) if (w.type === 'way' && ways.has(w.id)) for (const id of w.nodes) nodes.add(id);
    return elements.filter(o => o.type === 'node' ? nodes.has(o.id) :
        o.type === 'way' ? ways.has(o.id) : relations.has(o));
}

function samples() {
    const dc = fixture('dc-20261216', '946ecef7ee8a3d587ad6822d47b63ff7cf8c8b55b6d17e72ffaf592fdd740453');
    const dcPad = fixture('dc-20261216-pad120', 'e29651c46b6cb7691d5ba9a150dc14ab6b5a0065166603a4202ec2b479434a6e');
    const bosPad = fixture('boston-20261216-roads120', 'f6a0bc665906ee69d4f795d8b9a6e15f498e89052a5a4b791d9af48ea5cb9eb0');
    const order = {node: 0, way: 1, relation: 2};
    dc.bounds = [38.89,-77.0516,38.9057,-77.0123];
    dcPad.elements = dc.elements.concat(dcPad.elements).sort((a,b) => order[a.type]-order[b.type] || a.id-b.id);
    assert.deepEqual(clip(dcPad.elements, dc.bounds), dc.elements);
    const bounds = [42.344,-71.087,42.358,-71.061];
    const bos = {bounds, elements: clip(bosPad.elements, bounds)};
    assert.equal(digest(JSON.stringify(bos.elements)), 'c65cd53a6dc30ef6d19fe72fd27ba9e4e2ba1f1fda9ba35c32b29f378e0c88a4');
    return {dc, dcPad, bos, bosPad};
}
const pack = ({elements,bounds}) => ({version: 1, elements, bounds, savedAt: time});

function pairs(old, area, n, seed, used) {
    const edges = old.graph.build(pack(area), time).edges.filter(e =>
        !e.service && inside(area.bounds,e.a) && inside(area.bounds,e.b));
    const pick = () => edges[(seed = Math.imul(seed,1664525) + 1013904223 >>> 0) % edges.length];
    const mid = e => e.a.map((x,i) => (x + e.b[i]) / 2);
    const result = [];
    for (let tries = 0; tries < 200000 && result.length < n; tries++) {
        const s = pick(), t = pick(), a = mid(s), b = mid(t), key = s.id + '-' + t.id;
        const distance = old.graph.distance(a,b);
        if (distance < 400 || distance > 1300 || used.has(key)) continue;
        used.add(key);
        result.push({a,b,heading:s.heading,key,distance});
    }
    assert.equal(result.length,n);
    return result;
}

// Forward Dijkstra on the same graph and permitted turn states as the planner.
// A node/edge-only oracle can illegally clear via-way prohibitions. No heuristic,
// chain skipping, candidate certification, or corridor retry runs in this pass.
function reference(g, heap, {a,b,heading}, metric = false) {
    const goals = new Map(g.nearby(b).filter(p => near(p.point,b) && p.t * p.edge.length > .1)
        .map(p => [p.edge.id,p.t]));
    const queue = new heap(), best = new Map();
    let result = Infinity;
    function relax(prev, edge, start) {
        const state = metric ? null : g.advance(prev?.state,prev?.edge,edge);
        if (state === false) return;
        const entry = prev ? prev.cost + (metric ? 0 : turn(prev.edge,edge)) : 0;
        const costPerEdge = metric ? edge.length : edge.seconds;
        const to = goals.get(edge.id);
        if (to >= start) result = Math.min(result, entry + (to-start) * costPerEdge);
        const cost = entry + (1-start) * costPerEdge;
        if (cost >= result) return;
        const key = state ? edge.id + '|' + state.key : edge.id;
        if (cost >= (best.get(key) ?? Infinity)) return;
        best.set(key,cost);
        queue.push({key,cost,state,edge});
    }
    for (const h of g.nearby(a)) if (near(h.point,a) && (1-h.t)*h.edge.length > .1 &&
        delta(heading,h.edge.heading) <= 50) relax(null,h.edge,h.t);
    while (queue.items.length) {
        const item = queue.pop();
        if (item.cost >= result) break;
        if (best.get(item.key) !== item.cost) continue;
        for (const next of g.outgoing(item.edge.to)) if (metric || g.permitted(item.edge,next)) relax(item,next,0);
    }
    return result;
}

// Independent path inspection from the original way node order and relation members.
// Distinct from Dijkstra above, it does not use permitted() or advance().
function inspect(area) {
    const ways = new Map(), viaNode = new Map(), viaWay = new Map(), forbidden = new Set();
    function add(index,key,entry) {
        if (!index.has(key)) index.set(key,[]);
        index.get(key).push(entry);
    }
    for (const item of area.elements) {
        if (item.type === 'way') ways.set(item.id,item);
        if (item.type !== 'relation' || !item.tags.type.startsWith('restriction')) continue;
        const tags = item.tags;
        const kind = (tags['restriction:motorcar'] || tags['restriction:motor_vehicle'] ||
            tags.restriction || tags['restriction:conditional'] || '').split(' ')[0];
        const ids = role => item.members.filter(m => m.role === role).map(m => m.ref);
        const from = ids('from'), to = ids('to'), via = item.members.filter(m => m.role === 'via');
        if (from.length !== 1 || to.length !== 1 || !via.length) {
            // The Boston sample also contains partial turn relations. The only
            // supported partial branch is continuing straight past a missing arm.
            if (from.length === 1 && !to.length && via.length === 1 && via[0].type === 'node' &&
                /^no_(left|right)_turn$/.test(kind)) {
                add(viaNode,from[0],{node:via[0].ref,straight:true});
            } else {
                for (const m of item.members) if (m.type === 'way') forbidden.add(m.ref);
            }
        } else if (via.length === 1 && via[0].type === 'node') {
            add(viaNode,from[0],{kind,node:via[0].ref,to:to[0]});
        } else {
            assert(via.every(m => m.type === 'way'));
            add(viaWay,to[0],{kind,prior:[from[0],...ids('via')]});
        }
    }
    return (edge,prev,chain,conflicts) => {
        assert(!forbidden.has(edge.way),'incomplete restriction');
        const {tags,nodes} = ways.get(edge.way);
        const access = tags.motorcar || tags.motor_vehicle || tags.vehicle || tags.access;
        assert(!access || ['permissive','yes','designated'].includes(access),'access');
        if ([tags.access,tags.vehicle,tags.motor_vehicle,tags.motorcar].some(tag =>
            tag && !['permissive','yes','designated'].includes(tag))) conflicts.add(edge.way);
        assert(!Object.keys(tags).some(k=>k.includes('conditional')),'conditional access');
        assert.notEqual(tags.highway,'service','service road used between public endpoints');
        const one = tags['oneway:motorcar'] || tags['oneway:motor_vehicle'] || tags.oneway;
        const forward = nodes.some((n,i) => n === edge.from && nodes[i+1] === edge.to);
        const reverse = nodes.some((n,i) => n === edge.to && nodes[i+1] === edge.from);
        const both = ['no','0','false'].includes(one) || (!one && tags.junction !== 'roundabout' && tags.highway !== 'motorway');
        assert((forward && one !== '-1') || (reverse && (both || one === '-1')), 'way direction');
        if (prev) {
            assert.equal(prev.to,edge.from);
            assert.notEqual(prev.from,edge.to,'instant U-turn');
            for (const rule of viaNode.get(prev.way) || []) {
                if (rule.node !== prev.to) continue;
                if (rule.straight) {
                    assert(prev.name && prev.name === edge.name && prev.highway === edge.highway &&
                        prev.layer === edge.layer && delta(prev.heading,edge.heading) <= 25);
                } else if (rule.kind.startsWith('only_')) assert.equal(edge.way,rule.to);
                else if (rule.kind !== 'no_u_turn' || prev.way !== rule.to) assert.notEqual(edge.way,rule.to);
            }
        }
        if (chain.at(-1) !== edge.way) {
            for (const rule of viaWay.get(edge.way) || []) {
                assert(rule.kind.startsWith('no_'),'unexpected via-way restriction type');
                assert(!rule.prior.every((w,i) => w === chain[chain.length-rule.prior.length+i]),'via-way movement');
            }
            chain.push(edge.way);
        }
    };
}

function inspectRoute(context,pair,route,visit) {
    const {g,graph,inspectEdge,isOld,bounds} = context;
    const {a,b,distance,heading} = pair;
    const line = route.geometry.coordinates, steps = route.legs[0].steps;
    assert(near(line[0],a) && near(line.at(-1),b));
    assert.equal(steps[0].maneuver.type,'depart');
    assert.equal(steps.at(-1).maneuver.type,'arrive');
    assert.deepEqual(steps.flatMap(s => s.geometry.coordinates.slice(0,-1)),line);
    assert(Math.abs(steps.reduce((sum,s) => sum+s.duration,0) - route.duration) < .001);
    assert(Math.abs(steps.reduce((sum,s) => sum+s.distance,0) - route.distance) < .001);
    const chain = [], visited = new Set(), conflicts = new Set();
    let total = 0, seconds = 0, prev = null, directed = false;
    for (let i=1; i<line.length; i++) {
        const p = line[i-1], q = line[i];
        assert(inside(bounds,p) && inside(bounds,q),'outside map rectangle');
        const hits = (prev ? g.outgoing(prev.to) : g.nearby(a).map(h => h.edge)).filter(e =>
            graph.projection(p,e.a,e.b).distance < .001 && graph.projection(q,e.a,e.b).distance < .001 &&
            delta(graph.bearing(p,q),e.heading) < .1);
        assert.equal(hits.length,1,'non-unique edge');
        const edge = hits[0];
        if (!prev) assert(delta(heading,edge.heading) <= 50);
        if (i > 1) assert(near(p,edge.a));
        if (i < line.length-1) assert(near(q,edge.b));
        assert(!visited.has(edge.from),'loop');
        visited.add(edge.from);
        inspectEdge(edge,prev,chain,conflicts);
        const meters = graph.distance(p,q);
        visit?.(edge,meters);
        total += meters;
        seconds += meters / edge.length * edge.seconds + (prev ? turn(prev,edge) : 0);
        if (route.directedDetour) {
            assert(!edge.service && !edge.ramp && !['motorway','trunk'].includes(edge.highway));
            if (!g.outgoing(edge.to).some(x => x.to === edge.from)) directed = true;
        }
        prev = edge;
    }
    assert(Math.abs(seconds-route.duration) < .01);
    assert(Math.abs(total-route.distance) < .05);
    if (!isOld) assert.equal(conflicts.size,0,'conflicting motor vehicle access');
    assert.equal(!!route.directedDetour,route.distance > 2.4*distance);
    if (total > 2.4 * distance + .05) {
        assert(route.directedDetour && directed && distance >= 150 && distance <= 1500);
        assert(total <= Math.min(distance*3,4500,distance*2.4+600) + .05);
        const lower = reference(g,graph.Heap,pair,true);
        assert(lower >= Math.max(distance*2.4,total/1.1)-.05 && lower <= total + .05);
    }
    return {line,conflicts};
}

function verify(context,pair,out) {
    const {g,graph,policy,isOld} = context;
    const route=out.routes[0];
    assert.equal(out.routes.length,1,'base route test must not include comparison candidates');
    const {line,conflicts}=inspectRoute(context,pair,route);
    const ref = reference(g,graph.Heap,pair), retry = out.corridorRetry;
    assert(Math.abs((retry?.referenceSec ?? route.duration) - ref) < .001,'Dijkstra baseline');
    if (retry) {
        const budget = isOld ? Math.min(60,.1*ref) :
            retry.avoidCircle ? 60 : Math.min(120,.25*ref);
        assert(Math.abs(retry.extraSec - (route.duration-ref)) < .001);
        assert(retry.extraSec >= -.001 && retry.extraSec <= retry.limitSec+.001);
        assert(retry.limitSec <= Math.min(budget,policy.limit('auto',ref))+.001,'detour budget');
    }
    return {seconds: route.duration,meters:route.distance,extra: route.duration-ref,line: JSON.stringify(line),
        conflicts:[...conflicts],steps: line.length-2, directed: !!route.directedDetour,
        retry:!!retry, circle:!!retry?.avoidCircle};
}

function create(engine,area,isOld) {
    const g = engine.graph.build(pack(area),time,{device:true});
    return {...engine,g,bounds:area.bounds,inspectEdge:inspect(area),isOld};
}
function run(context,rows,label) {
    const {g,device} = context;
    const options = {mode:'fastest',dateMs:time,detour:'auto',
        streetSearch:false,expandedSearch:true,endpointAccess:true};
    if (timings) {
        for (let i=0;i<rows.length;i+=rows.length/20) {
            const {a,b,heading} = rows[i];
            device.plan(g,a,b,{...options,heading});
        }
    }
    return rows.map((pair,i) => {
        let reason,decision;
        const {a,b,heading} = pair;
        const start = timings && performance.now();
        const out = device.plan(g,a,b,{...options,heading,onDecision:(key,data)=>{reason=key; decision=data;}});
        const ms = timings && performance.now()-start;
        if (!out) {
            assert(reason && reason !== 'ready');
            return {reason,decision,ms};
        }
        try {
            return {ok:true,decision,ms,...verify(context,pair,out)};
        } catch (error) {
            throw Error(label+' #'+(i+1)+' ('+pair.key+'): '+error.message,{cause:error});
        }
    });
}
function summarize(results,base,ctx,rows) {
    const miss = {}, detail = {}, lost = [], rescued = {}, extra = [], accessConflicts = [];
    let transitions = 0, accepted = 0, same = 0, directed = 0, retries = 0, circle = 0;
    for (const [i,r] of results.entries()) {
        const old = base[i];
        if (!r.ok) {
            count(miss,r.reason);
            if (r.decision) count(detail,r.decision.detail);
            if (old.ok) {
                const ref = reference(ctx.g,ctx.graph.Heap,rows[i]);
                lost.push({sample:i+1,reason:r.reason,...r.decision,
                    previousMeters: round(old.meters),previousSec:round(old.seconds),
                    referenceSec:Number.isFinite(ref) ? round(ref) : null,
                    gapSec:Number.isFinite(ref) ? round(old.seconds-ref) : null});
            }
            continue;
        }
        accepted++;
        if (r.conflicts.length) accessConflicts.push({sample:i+1,ways:r.conflicts});
        transitions += r.steps;
        if (r.line === old.line) same++;
        if (r.retry) retries++;
        if (r.circle) circle++;
        if (r.directed) directed++;
        if (!old.ok) {
            count(rescued,old.reason);
            extra.push(r.extra);
        }
    }
    const ms = timings && results.map(r=>r.ms).sort((a,b)=>a-b);
    return {accepted,sameAsBaseline:same,gained:extra.length,lost,transitions,retries,circle,directed,
        ...(timings ? {warmPlannerMs:{n:ms.length,p50:round(ms[Math.floor(ms.length*.5)]),
            p95:round(ms[Math.floor(ms.length*.95)]),over215:ms.filter(t=>t>215).length}} : {}),
        miss,detail,rescued,accessConflicts,extraAboveReferenceSec:extra.length ? {
            mean:round(extra.reduce((a,b)=>a+b,0)/extra.length),max:round(Math.max(...extra))
        } : null};
}

if (require.main !== module) {
    module.exports={previous,modules,samples,pairs,create,inspectRoute,digest};
    return;
}
const old = previous(), live = modules(path.join(root,'js'));
const {dc,dcPad,bos,bosPad} = samples();
const used = new Set();
const standard = pairs(old,dc,200,1138,used);
const held = pairs(old,dc,1000,773991,used);
const boston = pairs(old,bos,200,611602,new Set());
assert.equal(new Set([...standard,...held,...boston].map(p=>JSON.stringify([p.a,p.b]))).size,1400);
const minimum = {
    dc: {live:104, liveExpanded:131},
    'dc-holdout': {live:516, liveExpanded:639},
    boston: {live:56, liveExpanded:76}
};
function cohort(label,area,padded,rows,expected,odDigest) {
    assert.equal(digest(JSON.stringify(rows.map(x=>x.key))),odDigest,'frozen directed pairs');
    const base = run(create(old,area,true),rows,label+'/baseline');
    assert.equal(base.filter(x=>x.ok).length,expected,'frozen baseline');
    const result = {pairs:rows.length,odDigest,baseline:summarize(base,base)};
    let oldPadded;
    for (const [name,ctx] of [
        ['baselineExpanded',create(old,padded,true)],
        ['live',create(live,area,false)],
        ['liveExpanded',create(live,padded,false)]
    ]) {
        const current = run(ctx,rows,label+'/'+name);
        const summary = result[name] = summarize(current,base,ctx,rows);
        if (name==='baselineExpanded') oldPadded=current;
        if (name==='liveExpanded') {
            summary.gainedVsOldPadded = current.filter((r,i)=>!oldPadded[i].ok && r.ok).length;
            summary.lostVsOldPadded = current.flatMap((r,i)=>oldPadded[i].ok && !r.ok ? [i+1] : []);
            for (const sample of summary.lostVsOldPadded) {
                // First Street NW has conflicting vehicle and access tags.
                assert(label==='dc-holdout' && [7,575].includes(sample),'same padded map regression');
                assert.deepEqual(oldPadded[sample-1].conflicts,[6052418,493044665]);
                assert.equal(current[sample-1].decision.detail,'vehicle-restriction');
            }
        }
    }
    console.log(JSON.stringify({label,...result}));
    for (const key of ['live','liveExpanded']) {
        assert(result[key].accepted>=minimum[label][key],label+'/'+key+' below 1.3.116 coverage');
    }
    assert.deepEqual(result.live.lost,[],'same base map regressions');
    for (const item of result.liveExpanded.lost) {
        // The enlarged graph finds a much quicker but ambiguous ring. Even the
        // previous certified route is outside the detour allowance.
        assert(label==='dc-holdout' && item.sample===938 && item.detail==='unclear-circle' &&
            item.gapSec>60 && !oldPadded[item.sample-1].ok,'unexpected loss after expansion');
    }
}
cohort('dc',dc,dcPad,standard,77,'f789b8d98677da133a60ef56411d34a87512cbdfd481975f5143a2fa56a6f220');
cohort('dc-holdout',dc,dcPad,held,412,'a5c39b8e8b5b7d74ace8d5315da4997602c694bf93a80fe67714d5b8b40a214f');
cohort('boston',bos,bosPad,boston,44,'8cfe5f4ba63d77cecf163ba979408efea4cc3b767c09e702446d4ca0a34e4057');
