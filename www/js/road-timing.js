/* Residual travel time above the routing profile. Never used with live traffic.
 * Approach observations stay local and require the existing ETA history opt-in. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory;
    else root.RoadTiming=factory(root);
})(globalThis,function(root){
    'use strict';
    const KEY='solarless_eta_approaches_v1',TTL=90*86400000;
    const clip=(x,a,b)=>Math.max(a,Math.min(b,x));
    let storage,enabled=false,clock=Date.now,history=[],trip=null,seen=new Set(),state=null;
    function key(h,date){
        if(![h.lat,h.lon,h.bearing].every(Number.isFinite))return null;
        const value=[h.lat.toFixed(5),h.lon.toFixed(5),Math.round(h.bearing/45)%8,h.kind,
            date.getDay()%6===0?'we':'wd',Math.floor(date.getHours()/2)].join('|');
        let hash=2166136261;
        for(const c of value)hash=Math.imul(hash^c.charCodeAt(0),16777619);
        return (hash>>>0).toString(36);
    }
    const valid=r=>r&&typeof r.id==='string'&&r.at<=clock()&&r.at>clock()-TTL&&Number.isFinite(r.sec)&&r.sec>=0&&r.sec<=120;
    function configure(store,on,now=Date.now){
        storage=store;clock=now;enabled=!!on;history=[];state=null;trip=null;seen.clear();
        if(!enabled)return;
        try{
            const rows=JSON.parse(storage.getItem(KEY)||'[]');
            history=rows.filter(valid).slice(-600);
            if(rows.length!==history.length)storage.setItem(KEY,JSON.stringify(history));
        }catch{}
    }
    function clear(){history=[];state=null;seen.clear();storage?.removeItem(KEY);}
    function observed(h,date){
        if(!enabled)return;
        const id=key(h,date);
        if(!id)return;
        const matches=history.filter(r=>r.id===id&&valid(r)).slice(-16);
        if(new Set(matches.map(r=>new Date(r.at).toDateString())).size<4)return;
        // Include green crossings. Cap exceptional queues and shrink toward the profile.
        const mean=matches.reduce((s,r)=>s+Math.min(r.sec,60),0)/matches.length;
        return {mean,n:matches.length};
    }
    function road(step,hits){
        const tag=step.highway||step.tags?.highway||step.class;
        if(/motorway|trunk|_link/.test(tag)||step.intersections?.some(i=>i.classes?.includes('motorway')))return 'other';
        if(/^(residential|living_street|service)$/.test(tag))return 'local';
        if(/^(primary|secondary|tertiary)$/.test(tag)||hits.some(h=>h.major)||step.ref&&hits.length)return 'arterial';
        // OSRM doesn't guarantee highway tags. Require positive local-road evidence.
        if(!step.ref&&hits.some(h=>h.kind==='stop'||h.kind==='all')&&step.distance/step.duration<14)return 'local';
        return 'other';
    }
    // These are bounded priors, not observations of local signals or live traffic.
    // Use a smooth time-of-passage weight, including the shoulders of a peak.
    function demand(date){
        const hour=date.getHours()+date.getMinutes()/60;
        const band=(center,width)=>clip(1-Math.abs(hour-center)/width,0,1);
        return date.getDay()%6===0?.35*band(14,5):
            Math.max(band(8.25,2.25),.5*band(14.75,2),band(17.25,3),.25*band(12,2));
    }
    function turnCost(next,controlled,activity){
        const m=next?.maneuver;
        if(!m||!['turn','end of road','fork','roundabout','rotary'].includes(m.type))return 0;
        const side=next.driving_side;
        const across=side==='right'&&/left/.test(m.modifier)||side==='left'&&/right/.test(m.modifier);
        const arms=next.intersections?.[0]?.bearings?.length||0;
        const multi=arms>=4||next.intersections?.[0]?.lanes?.length>=3;
        // OSRM already costs turning. Only add the conflict component.
        if(!multi&&!controlled)return 0;
        const crossing=across?(multi?5:3):0;
        const approach=m.type==='roundabout'||m.type==='rotary'?2:/sharp/.test(m.modifier)?1.5:0;
        return (crossing+approach)*(1+activity*.65)*(controlled?.6:1);
    }
    function plan(line,steps,duration,date,allow=true){
        const base=root.RoadControls?.plan(line,steps,duration,date,allow);
        if(!base||!allow||!(duration>0)||!steps?.length)return base;
        const groups=steps.map(()=>[]);
        let i=0,m=0,previous=-Infinity,signals=0,duplicates=0;
        const lights=[];
        // A divided intersection can have several mapped signal heads.
        for(const h of base.controls){
            while(i<steps.length&&m+Number(steps[i].distance)<h.at)m+=Number(steps[i++].distance);
            if(i===steps.length||!(steps[i].duration>0))continue;
            if(h.kind==='signal'){
                if(h.at-previous<48){duplicates++;h.seconds=0;continue;}
                previous=h.at;signals++;lights.push(h.at);
            }
            groups[i].push(h);
        }
        const out={humps:0,humpSec:0,roadSec:0,controlSec:0,turnSec:0,queueSec:0,learnedStops:0,arterialSec:0,localSec:0,signals};
        let cursor=0,elapsed=0,first=0,last=0,priorLight=null;
        const timed=steps.map((step,j)=>{
            const seconds=Number(step.duration),meters=Number(step.distance),hits=groups[j];
            if(!(seconds>0&&meters>0))return step;
            const start=cursor;cursor+=meters;
            while(first<lights.length&&lights[first]<start-300)first++;
            while(last<lights.length&&lights[last]<=cursor+300)last++;
            const group=road(step,hits),speed=meters/seconds*3.6;
            const motorway=/motorway|trunk|_link/.test(step.highway||step.tags?.highway||step.class)||
                step.intersections?.some(t=>t.classes?.some(c=>['motorway','ferry','tunnel'].includes(c)));
            const activity=demand(new Date(+date+(elapsed+seconds/2)*1000));
            const density=clip((last-first)*1000/(meters+600)/3,0,1);
            const urban=(!motorway&&speed<80)?density:0;
            const cap=group==='local'?30-urban*(3+activity*3):
                urban?49-urban*(9+activity*8):0;
            const roadSec=cap&&speed<80&&!motorway?clip(meters*3.6/cap-seconds,0,
                seconds*((group==='local'?.16:.08)+urban*(.14+.12*activity))):0;
            out.roadSec+=roadSec;
            if(group!=='other')out[group+'Sec']+=roadSec;
            let delay=0,queue=0;
            for(const h of hits){
                const residual=h.seconds||0;
                const weight=clip((speed-9)/22,0,1);
                let estimate=residual,increment=0;
                if(h.kind==='signal'&&!motorway){
                    // Random arrivals: probability of red times half the red duration.
                    // Remove a small nominal profile allowance, and attenuate slow approaches.
                    const cycle=(h.major?94:78)+activity*14;
                    const red=(h.major?.52:.48)+activity*.04;
                    const wait=cycle*red*red/2+red*3-2;
                    increment=weight*urban*(3+9*activity);
                    estimate=Math.max(residual,weight*wait+increment);
                    // Nearby signals on the same approach can share one queue.
                    // Discount only the incremental prior, never the observed wait.
                    if(priorLight&&[priorLight.bearing,h.bearing].every(Number.isFinite)&&
                        Math.abs((h.bearing-priorLight.bearing+540)%360-180)<30){
                        const span=clip(speed/3.6*cycle*.36,140,320);
                        const shared=.70*clip(1-(h.at-priorLight.at)/span,0,1);
                        estimate=Math.max(residual,estimate*(1-shared));
                        increment*=1-shared;
                    }
                    priorLight=h;
                }else if(!motorway)estimate=Math.max(residual,weight*({all:3.5,stop:2.5,yield:1}[h.kind]||0));
                const pass=new Date(+date+1000*(elapsed+seconds*clip((h.at-start)/meters,0,1)+delay));
                const prior=/^(signal|all|stop)$/.test(h.kind)&&observed(h,pass);
                if(prior){
                    const blend=prior.n/(prior.n+6);
                    estimate+=(Math.max(0,prior.mean-2)-estimate)*blend;
                    increment*=1-blend;
                    h.samples=prior.n;out.learnedStops++;
                }
                if(h.kind==='bump'){
                    out.humps++;
                    // Apply the same per-event residual used by the fallback engine, once.
                    if(motorway)estimate=0;
                    out.humpSec+=estimate;
                }
                h.seconds=clip(estimate,0,h.kind==='signal'?45:12);
                queue+=Math.min(increment,h.seconds);delay+=h.seconds;
            }
            const controlled=hits.some(h=>['stop','all','signal'].includes(h.kind)&&cursor-h.at<45);
            const turn=(!motorway&&speed>=15&&speed<80)?turnCost(steps[j+1],controlled,activity):0;
            out.controlSec+=delay;out.turnSec+=turn;out.queueSec+=queue;
            elapsed+=seconds+delay+roadSec+turn;
            const waits=hits.filter(h=>h.seconds>0).map(h=>({at:clip(h.at-start,0,meters),seconds:h.seconds}));
            if(turn>0)waits.push({at:meters,seconds:turn});
            return {...step,...(waits.length?{waits}:{}),duration:seconds+delay+roadSec+turn,timingGroup:group,roadDelta:roadSec,controlDelta:delay,turnDelta:turn};
        });
        const total=out.roadSec+out.controlSec+out.turnSec;
        // Extra budget depends on distinct junctions. Closely duplicated heads
        // or an implausible cluster in a tiny route must not inflate the cap.
        const plausible=signals>=2&&duplicates<=signals&&signals<=Math.ceil(cursor/75)&&lights.at(-1)-lights[0]>=150;
        const allowance=plausible?Math.min(duration*1.05,duration*.32+signals*17):duration*.32;
        const scale=total?Math.min(1,allowance/total):1;
        if(scale<1){
            for(const k of ['roadSec','controlSec','turnSec','queueSec','arterialSec','localSec','humpSec'])out[k]*=scale;
            timed.forEach((s,i)=>{
                if(s===steps[i])return;
                s.waits?.forEach(w=>w.seconds*=scale);
                s.roadDelta*=scale;s.controlDelta*=scale;s.turnDelta*=scale;
                s.duration=Number(steps[i].duration)+(s.roadDelta+s.controlDelta+s.turnDelta);
            });
            for(const h of base.controls)if(h.seconds)h.seconds*=scale;
        }
        return {controls:base.controls,steps:total?timed:steps,extra:total*scale,breakdown:out};
    }
    function start(tripId){
        if(trip!==tripId){trip=tripId;seen.clear();}
        state=null;
    }
    function sample(route,fix){
        const controls=route?.controls;
        const p=fix.progressMeters,t=fix.timestamp,v=fix.speedKmh;
        if(!enabled||!controls?.length||!fix.isSnapped||!(fix.accuracy>0&&fix.accuracy<=20)||
           ![p,t,v].every(Number.isFinite)||v<0||Math.abs(clock()-t)>4000){state=null;return;}
        const prev=state;
        if(prev&&t===prev.t)return;
        if(!prev||prev.controls!==controls||t-prev.t>4000||t<=prev.t||p<prev.p-6||p-prev.p>65){
            let i=0;while(i<controls.length&&controls[i].at<p+12)i++;
            state={controls,i,p,t,v,wait:0};return;
        }
        const h=controls[prev.i];
        if(!h)return;
        if(prev.p>=h.at-42&&prev.p<=h.at+4&&prev.v<=3&&v<=5)prev.wait+=(t-prev.t)/1000;
        if(p>=h.at+6){
            const id=key(h,new Date(t));
            if(id&&!seen.has(id)&&prev.wait<=120&&/^(signal|all|stop)$/.test(h.kind)){
                seen.add(id);
                history=[...history.filter(valid),{id,at:t,sec:prev.wait}].slice(-600);
                try{storage.setItem(KEY,JSON.stringify(history));}catch{}
            }
            prev.wait=0;
            do{prev.i++;}while(controls[prev.i]?.at<p+12);
        }
        Object.assign(prev,{p,t,v});
    }
    return {plan,configure,start,sample,clear,cancel(){state=null;},get count(){return history.length;}};
});
