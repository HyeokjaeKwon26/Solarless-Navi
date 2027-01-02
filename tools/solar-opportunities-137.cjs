// Diagnostic only. Enumerate budgeted loop-free paths independent of the app candidate list.
// Compare roof visibility during search vs after screening under identical scoring.
// Stress the fixed winner at +/-60 s, low/high heights and five samples instead of three.
// No observed driver outcomes, lane access certification or live timing.
// OSM © OpenStreetMap contributors, ODbL. Snapshot 2026-12-16T23:40:05Z.
// Offline regression fixture, not a routable download. No trip or device identifiers.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const G=require('../js/road-network.js'),D=require('../js/detour-policy.js');
const raw=require('node:zlib').gunzipSync(fs.readFileSync(__dirname+'/../tests/fixtures/dc-20261216.osm.json.gz'));
assert.equal(require('node:crypto').createHash('sha256').update(raw).digest('hex'),'946ecef7ee8a3d587ad6822d47b63ff7cf8c8b55b6d17e72ffaf592fdd740453');
const c={};c.window=c.self=c;vm.createContext(c);
for(const name of ['nrel-spa','solar-physics'])vm.runInContext(fs.readFileSync(__dirname+'/../js/'+name+'.js','utf8'),c);
const S=require('../js/sun-paths.js');
const review=process.argv.includes('--detours')?require('./detour-review-138.cjs'):null;

const g=G.build({version:1,savedAt:Date.now(),elements:JSON.parse(raw).elements});
const valid=([x,y])=>x>=-77.0516&&x<=-77.0123&&y>=38.89&&y<=38.9057;
const edges=g.edges.filter(e=>valid(e.a)&&valid(e.b)&&!e.service);
const set=new Set(edges),turn=(a,b)=>Math.abs((a.heading-b.heading+540)%360-180)>40?3:0;
for(const e of edges){e.next=g.outgoing(e.to).filter(k=>set.has(k)&&g.permitted(e,k));e.prev=[];}
for(const e of edges)for(const n of e.next)n.prev.push(e);
// Independent fastest-time oracle includes turns and half-edge endpoints.
function bounds(goal){
    const t=new Map(),q=new G.Heap();
    function visit(e,cost){
        if(cost>=(t.get(e)??Infinity))return;
        t.set(e,cost);q.push({e,cost});
    }
    visit(goal,0);
    while(q.items.length){
        const {e,cost}=q.pop();if(cost>t.get(e))continue;
        for(const p of e.prev)visit(p,cost+turn(p,e)+e.seconds*(e===goal?.5:1));
    }
    return t;
}
const mid=e=>e.a.map((k,i)=>(k+e.b[i])/2);
let seed=1138;
const pick=()=>edges[(seed=Math.imul(seed,1664525)+1013904223>>>0)%edges.length];

const buildings=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync(__dirname+'/../tests/fixtures/dc-scene-20261214.json.gz'))).buildings;
const Y=111195,X=Y*Math.cos(38.898*Math.PI/180),grid=new Map(),samples=new Map(),cache=new Map();
for (const z of buildings){
    const p=z.polygon.map(([lat,lon])=>[(lon+77.032)*X,(lat-38.898)*Y]);
    for(let i=1;i<p.length;i++){
        const [x,y]=p[i-1],[a,b]=p[i];
        const wall={x,y,u:a-x,v:b-y,base:z.minHeight||0,top:z.height,low:z.heightLower,high:z.heightUpper};
        for(let h=Math.floor(Math.min(x,a)/40);h<=Math.floor(Math.max(x,a)/40);h++)
        for(let k=Math.floor(Math.min(y,b)/40);k<=Math.floor(Math.max(y,b)/40);k++){
            const key=h*10000+k;if(!grid.has(key))grid.set(key,[]);
            grid.get(key).push(wall);
        }
    }
}
function visible(x,y,sun,s=0){
    const phi=sun.azimuth*Math.PI/180,dx=Math.sin(phi),dy=Math.cos(phi),z=Math.tan(sun.altitude*Math.PI/180);
    const a=x+180*dx,b=y+180*dy;
    for(let h=Math.floor(Math.min(x,a)/40);h<=Math.floor(Math.max(x,a)/40);h++)
    for(let k=Math.floor(Math.min(y,b)/40);k<=Math.floor(Math.max(y,b)/40);k++)
    for(const w of grid.get(h*10000+k)||[]){
        const den=dx*w.v-dy*w.u;
        if(Math.abs(den)<1e-7)continue;
        const q=w.x-x,r=w.y-y, m=(q*dy-r*dx)/den;
        if(m<0||m>1)continue;
        const d=(q*w.v-r*w.u)/den;
        if(d>0&&d<=180&&(s<0?1.8:s>0?1.2:1.5)+d*z<(s<0?w.low:s>0?w.high:w.top)&&(s<0?1.8:s>0?1.2:1.5)+d*z>w.base)return 0;
    }
    return 1;
}
function model(e,t,dt,section,sky,s=0){
    const key=dt/10000+Math.round(t/10),id=e.id*3+section+1000000*s;
    if(!cache.has(key))cache.set(key,new Map());
    const sc=cache.get(key);
    if(sc.has(id))return sc.get(id);
    const {sun,beam}=sky;assert(Number.isFinite(sun?.altitude)&&Number.isFinite(beam?.dni));
    if(!samples.has(id))samples.set(id,(s?[.1,.3,.5,.7,.9]:[1/6,.5,5/6]).map(v=>{
        const t=section===1?(1+v)/2:section===2?v/2:v;
        return [(e.a[0]+(e.b[0]-e.a[0])*t+77.032)*X,(e.a[1]+(e.b[1]-e.a[1])*t-38.898)*Y];
    }));
    const fraction=e.tunnel||sun.altitude<=0||beam.dni<80?0:samples.get(id).reduce((sum,[x,y])=>sum+visible(x,y,sun,s),0)/(s?5:3);
    sc.set(id,fraction);return fraction;
}
const pairs=new Set(),skies=new Map();
const A=require('../js/auto-roads'),N={pairs:0,over:0,missing:0,paths:0,max:0,usable:0,rows:[],kept:[],edgeCount:edges.length},target=100;
for(let attempt=0;pairs.size<target&&attempt<2000;attempt++){
    const start=pick(),end=pick(),a=mid(start),b=mid(end),d=G.distance(a,b);
    const key=start.id+'-'+end.id;
    if(d<400||d>1300||pairs.has(key))continue;
    const fastest=start.seconds/2+bounds(end).get(start);
    if(!(fastest>0&&fastest<=260))continue;
    pairs.add(key);
    const limit=fastest+D.limit('auto',fastest);
    const scope={...g,edges,outgoing:n=>g.outgoing(n).filter(e=>set.has(e)),
        snap:p=>[{edge:p===a?start:end,t:.5}]};

    const lb=bounds(end),paths=[],here=[start],seen=new Set([start.from,start.to]);let step=0;
    const max=300000;
    function go(e,time,restriction){
        if(++step>max)return;
        for(const n of e.next){
            let nt=time+turn(e,n)+n.seconds*(n===end?.5:1);
            if(nt+(lb.get(n)??Infinity)>limit+.001)continue;
            const r=g.advance?.(restriction,e,n); if(r===false)continue;
            if(n===end){paths.push({p:[...here,n],time:nt});continue}
            if(seen.has(n.to)&&!exception)continue;if(exception&&here.includes(n))continue;
            seen.add(n.to);here.push(n);go(n,nt,r);here.pop();seen.delete(n.to);
            if(step>max)return;
        }
    }
    let exception=false;go(start,start.seconds/2,g.advance?.(undefined,undefined,start));
    if(step<=max&&(!paths.length||paths.reduce((best,x)=>Math.min(best,x.time),Infinity)>fastest+.001)){N.exception=(N.exception||0)+1;exception=true;paths.length=0;go(start,start.seconds/2,g.advance?.(undefined,undefined,start));} N.pairs++;if(step>max||paths.length>3000){N.over++;continue}
    paths.sort((x,y)=>x.time-y.time);
    if(!paths.length||Math.abs(paths[0].time-fastest)>.001){N.missing++;continue}
    N.paths+=paths.length;N.max=Math.max(N.max,paths.length);N.usable++;

    if(exception){N.extra=N.extra||[]; N.extra.push(N.pairs);continue;}
    N.simplePaths=(N.simplePaths||0)+paths.length;
    const fwd=new Map(),heap=new G.Heap();
    fwd.set(start,start.seconds/2);heap.push({e:start,cost:start.seconds/2});
    while(heap.items.length){
        const {e,cost}=heap.pop();if(fwd.get(e)!==cost||e===end)continue;
        for(const n of e.next){
            const travel=cost+turn(e,n)+n.seconds*(n===end?.5:1);
            if(travel>limit+.001||travel>=(fwd.get(n)??Infinity))continue;
            fwd.set(n,travel);heap.push({e:n,cost:travel});
        }
    }
    const timely=new Set(edges.filter(e=>fwd.get(e)+lb.get(e)<=limit+.001));
    for(const {p} of paths)assert(p.every(e=>timely.has(e)));
    const line=[a,...paths[0].p.slice(0,-1).map(e=>e.b),b];
    function mask(compact){
        const {boxes}=A.windowAt(line,0,compact);
        const inside=([x,y])=>boxes.some(([s,w,n,e])=>s<=y&&w<=x&&y<=n&&x<=e);
        const kept=new Set(edges.filter(e=>inside(e.a)&&inside(e.b)));
        for(const e of paths[0].p)kept.add(e);
        return kept;
    }
    const keep=mask(false),narrow=mask(true);
    N.kept.push([keep.size,narrow.size,new Set(paths.flatMap(x=>x.p)).size,timely.size,[...timely].filter(e=>!keep.has(e)).length]);
    for(const o of paths){
        o.ok=o.p.every(e=>keep.has(e));o.small=o.p.every(e=>narrow.has(e));
        let t=0;o.t=o.p.map((e,i)=>{const travel=e.seconds*(i===0||i===o.p.length-1?.5:1);t+=travel+(i===0?0:turn(o.p[i-1],e));return [e,t-travel*.5,travel]});
        assert(Math.abs(t-o.time)<.001)
    }
    const baseline=new Set(paths[0].p);
    const challenger=paths.slice().sort((x,y)=>value(x)-value(y))[0];
    function value(o){return o.time+o.t.reduce((s,[e,t,len])=>s+(baseline.has(e)?len*.75:0),0);}
    const second=new Set(challenger.p);
    const third=paths.slice().sort((x,y)=>value2(x)-value2(y))[0];
    function value2(o){return value(o)+o.t.reduce((s,[e,t,len])=>s+(second.has(e)?len*.75:0),0);}
    const diverse=new Set([paths[0],challenger,third]);
    for(let month=0;month<12;month++)for(const hour of [13,20]){
        const dt=Date.UTC(2026,month,16,hour,30);
        function light(e,t){
            const time=dt+Math.round(t/10)*10000;
            if(!skies.has(time)){
                const date=new Date(time),sun=c.SolarPhysics.spaPosition(date,38.898,-77.032);
                skies.set(time,{sun,beam:c.SolarPhysics.birdClearSky(sun,date,{})});
            }
            const {sun,beam}=skies.get(time);
            return {glare:c.SolarPhysics.drivingGlare(e.heading,sun,beam,0).glareRisk,sun,beam};
        }

        const mem=new Map();
        function score(o){
            let flat=0, glare=0, direct=0;
            for(const [e,t,len] of o.t){
                const k=e.id*1000+Math.round(t/10);
                if(!mem.has(k)){
                    const sky=light(e,t),r=e.tunnel?0:sky.glare,v=model(e,t,dt,e===start?1:e===end?2:0,sky);
                    mem.set(k,[r,v]);
                }
                const [r,v]=mem.get(k);flat+=r*len;glare+=r*v*len;direct+=v*len;
            }
            return {flat,glare,direct};
        }
        const all=paths.map(o=>({...score(o),o})),base=all[0];
        if(review){
            review.observe(all,fastest,(o,shift)=>{
                let glare=0,direct=0;
                for(const [e,t,len] of o.t){
                    const when=t+shift*60,sky=light(e,when),v=model(e,when,dt,e===start?1:e===end?2:0,sky,shift);
                    direct+=v*len;glare+=v*len*(e.tunnel?0:sky.glare);
                }
                return {glare,direct};
            });
        }
        const best=(list,key)=>list.reduce((a,b)=>a[key]<=b[key]?a:b);
        const skyWinner=best(all,'flat'),shadeWinner=best(all,'direct'),glareWinner=best(all,'glare');
        const sec=base.flat-skyWinner.flat;

        let lookup;
        function pick(key){
            const shade=key==='direct',minimum=shade?10:5;
            const normal=[all,all.slice(0,3),all.filter(j=>j.o.ok),all.filter(j=>j.o.small),all.filter(j=>diverse.has(j.o))].map(l=>best(l,key)[key]);
            if(base[key]-normal[0]<Math.max(minimum,base[key]*.2))return normal;
            if(!lookup)lookup=new Map(all.map(x=>[x.o.p.map(e=>e.id).join(','),x]));
            function get(mask,useRoofs){
                const use={...scope,edges:[...mask],outgoing:n=>scope.outgoing(n).filter(e=>mask.has(e))};
                const fn=(e,t)=>{
                    const sky=light(e,t),r=e.tunnel?0:sky.glare;
                    const v=useRoofs?model(e,t,dt,e===start?1:e===end?2:0,sky):Number(!e.tunnel&&sky.beam.dni>=80&&sky.sun.altitude>0);
                    return {glare:r*v,direct:v};
                };
                const labels=S.search(use,a,b,fn,{mode:shade?'shade':'glareFree',weight:75,maxSeconds:limit+.001,includeEdgeIds:true});
                const selected=[base];
                for(const label of labels){
                    const x=lookup.get(label.edgeIds.join(','));
                    if(!x){N.unmatched=(N.unmatched||0)+1;continue}
                    if(useRoofs)assert(Math.abs(x[key]-label[key])<.0001);
                    selected.push(x);
                }
                const winner=best(selected,key);
                if(base[key]-winner[key]>=Math.max(minimum,base[key]*.2)){
                    const arm=key+(mask===keep?' usual':' time')+(useRoofs?' early':' late');
                    N.stress??={};const hist=N.stress[arm]??={met:0,held:0,reversed:0};hist.met++;
                    let holds=true,reverse=false;
                    for(const shift of [-1,1]){
                        function fresh(o){
                            let cost=0;
                            for(const [e,t,len] of o.t){
                                const when=t+shift*60,sky=light(e,when);
                                const v=model(e,when,dt,e===start?1:e===end?2:0,sky,shift);
                                cost+=v*len*(shade?1:sky.glare);
                            }return cost;
                        }
                        const old=fresh(base.o),current=fresh(winner.o);
                        if(old-current<Math.max(minimum,.2*old))holds=false;
                        if(current>old+.0001)reverse=true;
                    }
                    if(holds)hist.held++;

                    if(reverse)hist.reversed++;
                }
                return winner[key];
            }
            return [...normal,get(keep,false),get(keep,true),get(timely,false),get(timely,true)];
        }
        const row={pair:N.pairs,flatOK:sec>=Math.max(5,.2*base.flat),same:base.glare-skyWinner.glare>=Math.max(5,.2*base.glare),reversed:skyWinner.glare>base.glare+.001,
          g:pick('glare'),s:pick('direct'),bg:base.glare,bs:base.direct,shadeHurts:shadeWinner.glare>base.glare+1,glareHurts:glareWinner.direct>base.direct+5};N.rows.push(row);

    }
}
const {rows,kept}=N;
if(review)review.report();
{

    assert.equal(rows.length,2184);assert.equal(rows.filter(r=>r.bg-r.g[0]>=Math.max(5,.2*r.bg)).length,164);
    assert.equal(rows.filter(r=>r.bs-r.s[0]>=Math.max(10,.2*r.bs)).length,317);
    assert.equal(N.unmatched||0,0);
    assert.equal(N.stress['glare time early'].met,164);
    assert.equal(N.stress['direct time early'].met,312);

}
console.log({pairs:N.pairs,excluded:N.pairs-kept.length,overBudget:N.over,branches:N.paths});
console.log(N.stress);console.log('unmatched',N.unmatched||0);console.log('ODs',kept.length,'cases',rows.length,'buildings',buildings.length);
const clear=rows.filter(r=>r.flatOK);
console.log({clear:clear.length,held:clear.filter(r=>r.same).length,reversed:clear.filter(r=>r.reversed).length});
for(const [k,abs,rel] of [['g',5,.2],['s',10,.2],['s',20,.2]]){
 const win=(r,i)=>r['b'+k]-r[k][i]>=Math.max(abs,rel*r['b'+k]);
 const good=rows.filter(r=>win(r,0));
 console.log(k,abs,rel,'pairs',new Set(good.map(r=>r.pair)).size,'enum/full,top3,standard,compact,diverse,standard-late,standard-early,timely-late,timely-early',Array.from({length:9},(_,i)=>good.filter(r=>win(r,i)).length),'tradeoffs',good.filter(r=>k==='s'?r.shadeHurts:r.glareHurts).length,'overlap',good.filter(r=>r.flatOK).length);
}
