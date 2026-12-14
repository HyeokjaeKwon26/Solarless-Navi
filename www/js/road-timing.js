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
    function plan(line,steps,duration,date,allow=true){
        const base=root.RoadControls?.plan(line,steps,duration,date,allow);
        if(!base||!allow||!(duration>0)||!steps?.length)return base;
        const groups=steps.map(()=>[]);
        let i=0,m=0;
        for(const h of base.controls){
            while(i<steps.length&&m+Number(steps[i].distance)<h.at)m+=Number(steps[i++].distance);
            if(i<steps.length)groups[i].push(h);
        }
        const out={roadSec:0,controlSec:0,learnedStops:0,arterialSec:0,localSec:0};
        const timed=steps.map((step,j)=>{
            const seconds=Number(step.duration),meters=Number(step.distance),hits=groups[j];
            if(!(seconds>0&&meters>0))return step;
            const group=road(step,hits),speed=meters/seconds*3.6;
            // Only correct brisk urban travel. Preserve slow profiles, ramps and highways.
            const cap=group==='local'?30:group==='arterial'&&hits.length?47:0;
            const roadSec=cap&&speed<80?clip(meters*3.6/cap-seconds,0,seconds*(group==='local'?.16:.08)):0;
            out.roadSec+=roadSec;
            if(roadSec)out[group+'Sec']+=roadSec;
            let delay=0;
            for(const h of hits){
                const residual=h.seconds||0;
                const weight=clip((speed-12)/24,0,1);
                let estimate=Math.max(residual,weight*({signal:h.major?8:6,all:2.5,stop:2}[h.kind]||0));
                const prior=/^(signal|all|stop)$/.test(h.kind)&&observed(h,date);
                if(prior){
                    const blend=prior.n/(prior.n+6);
                    estimate+=(Math.max(0,prior.mean-2)-estimate)*blend;
                    h.samples=prior.n;out.learnedStops++;
                }
                h.seconds=clip(estimate,0,Math.min(25,Math.max(0,seconds*.7-delay)));
                delay+=h.seconds;
            }
            out.controlSec+=delay;
            return {...step,duration:seconds+delay+roadSec,timingGroup:group,roadDelta:roadSec,controlDelta:delay};
        });
        const total=out.roadSec+out.controlSec,scale=total?Math.min(1,duration*.32/total):1;
        if(scale<1){
            for(const k of ['roadSec','controlSec','arterialSec','localSec'])out[k]*=scale;
            timed.forEach((s,i)=>{
                if(s===steps[i])return;
                s.roadDelta*=scale;s.controlDelta*=scale;
                s.duration=Number(steps[i].duration)+s.roadDelta+s.controlDelta;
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
