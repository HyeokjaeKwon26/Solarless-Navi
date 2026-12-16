'use strict';
// Offline comparison only. No inferred turn between paths that happened
// to cross. State is the observed route prefix; a branch is a recorded
// sequence ending at the next decision. No unpublished Q table is assumed.
const rad=Math.PI/180;
const beta=(heading,alt,az)=>alt>=0&&alt<=30?Math.cos((heading-az)*rad)*Math.cos(alt*rad):0;
const point=p=>p[0]+','+p[1];
const east=(a,b)=>111195*(b[1]-a[1])*Math.cos(rad*(a[0]+b[0])/2);
const north=(a,b)=>111195*(b[0]-a[0]);
const distance=(a,b)=>Math.hypot(east(a,b),north(a,b));

// The 2022 disclosure gives no calibrated combination. Treat a unit
// obstruction as opaque, model no unobserved reflection, use supplied DNI.
function proxy(heading,alt,az,dni,shade,pitch=0){
    if(alt<=0)return 0;
    const cos=Math.cos((heading-az)*rad)*Math.cos(alt*rad)*Math.cos(pitch*rad)+Math.sin(alt*rad)*Math.sin(pitch*rad);
    return Math.max(0,cos)*(1-(shade??0))*Math.max(0,Math.min(1,dni/800));
}
function graph(paths){
    const source=paths[0].line[0][0],dest=paths[0].line.at(-1)[1];
    const angle=Math.atan2(east(source,dest),north(source,dest));
    const root={actions:new Map(),p:source};
    for(const r of paths){
        let node=root;
        r.proxy=0;
        for(const [a,b,t,h,alt,az,,occ,dni] of r.line){
            const k=point(a)+'/'+point(b);
            r.proxy+=t*proxy(h,alt,az,dni,occ);
            if(!node.actions.has(k)){
                const along=east(a,b)*Math.sin(angle)+north(a,b)*Math.cos(angle);
                node.actions.set(k,{length:distance(a,b),along,penalty:along*beta(h,alt,az),
                    next:{actions:new Map(),p:b}});
            }
            node=node.actions.get(k).next;
        }
        node.route=r;
    }
    // Contract deterministic edges to make a discount apply per decision,
    // independently of the number of points digitizing a curve.
    const pending=[root];
    for(const n of pending){
        n.actions=[...n.actions.values()];
        if(n.route&&n.actions.length)n.actions.push({length:0,along:0,penalty:0,next:{p:n.p,route:n.route,actions:new Map()}});
        for(const a of n.actions){
            while(!a.next.route&&a.next.actions.size===1){
                const b=a.next.actions.values().next().value;
                for(const k of ['length','along','penalty'])a[k]+=b[k];
                a.next=b.next;
            }
            pending.push(a.next);
        }
    }
    return {root,dest};
}
function astar({root,dest}){
    const open=[{node:root,d:0,f:0}];
    while(open.length){
        open.sort((a,b)=>b.f-a.f);
        const {node,d}=open.pop();
        if(!node.actions.length)return node.route;
        for(const a of node.actions)open.push({node:a.next,d:d+a.length,f:d+a.length+distance(a.next.p,dest)});
    }
}
function qlearn({root},mu=.75,seed=96){
    // Eq. 2. Both goals and progress are measured in metres. Every leaf
    // in the recorded graph is reachable. The terminal bonus is explicit.
    const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
    const Q=new Map(),value=a=>Q.get(a)||0;
    const best=n=>n.actions.reduce((a,b)=>value(a)>=value(b)?a:b);
    for(let episode=0;episode<1024;episode++){
        let n=root;
        while(n.actions.length){
            const a=random()<.35?n.actions[Math.floor(random()*n.actions.length)]:best(n);
            const next=a.next,terminal=!next.actions.length;
            const reward=a.along-mu*a.penalty+(terminal?(next.route?100:-100):0);
            const target=reward+(terminal?0:.98*value(best(next)));
            Q.set(a,value(a)+.25*(target-value(a)));
            n=next;
        }
    }
    let n=root;
    while(n.actions.length)n=best(n).next;
    return n.route;
}
module.exports={graph,astar,qlearn,beta,proxy};
