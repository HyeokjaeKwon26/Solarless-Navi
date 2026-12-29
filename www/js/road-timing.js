/* Residual travel time above the routing profile, outside observed links.
 * Approach observations stay local and require the existing ETA history opt-in. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory;
    else root.RoadTiming=factory(root);
})(globalThis,function(root){
    'use strict';
    const KEY='solarless_eta_approaches_v1',TTL=90*86400000;
    const clip=(x,a,b)=>Math.max(a,Math.min(b,x));
    let storage,enabled=false,clock=Date.now,history=[],trip=null,seen=new Set(),state=null;
    const SALT=KEY+'_salt';
    let salt='';
    function localId(id){
        // Device-scoped pseudonym, not encryption. Never export this key.
        let n=0x811c9dc5;
        for(const c of salt+'|'+id)n=Math.imul(n^c.charCodeAt(0),16777619);
        return 'v2.'+(n>>>0).toString(36);
    }
    const day=t=>new Date(t).setHours(0,0,0,0);
    function key(h,date){
        if(![h.lat,h.lon,h.bearing].every(Number.isFinite))return null;
        const value=[h.lat.toFixed(5),h.lon.toFixed(5),Math.round(h.bearing/45)%8,h.kind,
            date.getDay()%6===0?'we':'wd',Math.floor(date.getHours()/2)].join('|');
        let hash=2166136261;
        for(const c of value)hash=Math.imul(hash^c.charCodeAt(0),16777619);
        return localId((hash>>>0).toString(36));
    }
    const valid=r=>r&&typeof r.id==='string'&&r.at<=clock()&&r.at>clock()-TTL&&Number.isFinite(r.sec)&&r.sec>=0&&r.sec<=120;
    function configure(store,on,now=Date.now){
        storage=store;clock=now;enabled=!!on;history=[];state=null;trip=null;seen.clear();
        root.TurnEffort?.configure(store,on,now,id=>{ensureSalt();return localId(id);});
        if(!enabled)return;
        try{
            const rows=JSON.parse(storage.getItem(KEY)||'[]');
            salt=storage.getItem(SALT)||'';
            if(!salt&&rows.length)ensureSalt();
            history=rows.filter(valid).slice(-600).map(r=>({id:r.id.startsWith('v2.')?r.id:localId(r.id),
                at:day(r.at),sec:r.sec}));
            if(rows.length!==history.length||rows.some(r=>!r.id.startsWith('v2.')||r.at!==day(r.at)))
                storage.setItem(KEY,JSON.stringify(history));
        }catch{}
    }
    function ensureSalt(){
        if(salt)return;
        const values=new Uint32Array(3);
        globalThis.crypto.getRandomValues(values);
        const value=values.join('.');
        storage.setItem(SALT,value);
        salt=value;
    }
    function clear(){root.TurnEffort?.clear();history=[];state=null;seen.clear();salt='';storage?.removeItem(KEY);storage?.removeItem(SALT);}
    function observed(h,date){
        if(!enabled)return;
        const id=key(h,date);
        if(!id)return;
        const matches=history.filter(r=>r.id===id&&valid(r)).slice(-16);
        const days=new Map();
        for(const r of matches){
            const bucket=days.get(r.at)||[];
            bucket.push(r.sec);days.set(r.at,bucket);
        }
        if(days.size<4)return;
        // Equal weight per day including green crossings. A single exceptional
        // delay cannot increase the tail without another day of queue evidence.
        const waits=Array.from(days.values(),a=>a.reduce((s,v)=>s+v,0)/a.length).sort((a,b)=>a-b);
        const ceiling=Math.min(100,Math.max(30,waits.at(-2)+15));
        const mean=waits.reduce((s,v)=>s+Math.min(v,ceiling),0)/days.size;
        return {mean,n:days.size,spread:Math.min(45,waits[Math.floor(.8*(waits.length-1))]-waits[Math.floor(.2*(waits.length-1))]),recurrent:waits.filter(v=>v>=40).length>=days.size/2};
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
        return peakWeight(date.getHours()+date.getMinutes()/60,date.getDay()%6===0);
    }
    function peakWeight(hour,weekend){
        const band=(center,width)=>clip(1-Math.abs(hour-center)/width,0,1);
        return weekend?.35*band(14,5):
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
    // AADT is two-way daily demand. A relative position within a road class is
    // evidence of exposure to congestion, not a measurement of travel speed.
    function exposure(d){
        if(!d||!Number.isFinite(d.coverage)||d.coverage<.5||d.coverage>1||
            ![3,4,5,6].includes(d.roadClass)||!Number.isFinite(d.lanes)||d.lanes<1||d.lanes>16)return;
        const group=root.RoadDemand?.groups?.[d.roadClass];
        const pooled=group?.n>=15&&group.p50>0&&group.p75>=group.p50&&group.p75<=60000;
        const direct=Number.isFinite(d.aadt)&&d.aadt>=100&&d.aadt<=300000;
        if(!direct&&!pooled)return;
        const count=direct?d.aadt/d.lanes:group.p50;
        if(count<100||count>60000)return;
        // Design-hour K, when published, is weighted more than relative
        // standing alone. Neither represents current directional flow.
        const fraction=direct&&Number.isFinite(d.kFactor)&&d.kFactor>=.04&&d.kFactor<=.2?d.kFactor:null;
        const reference=fraction?clip((count*fraction-320)/480,0,1):clip((count-3500)/5000,0,1);
        const relative=pooled?clip(.5+.25*(count-group.p50)/Math.max(group.p50*.22,group.p75-group.p50),0,1):reference;
        const volume=direct?clip(Number.isFinite(d.volumeCoverage)?d.volumeCoverage:d.coverage,0,d.coverage):0;
        return {load:clip(.7*reference+.3*relative,0,1),
            weight:direct?volume:d.coverage*.33,pooled:!direct,volume};
    }
    // Elsewhere use explicit lane evidence only. A constrained movement at
    // a multi-arm intersection is a weak prior, never a claimed traffic count.
    function constrained(step,next,c){
        const pinch=i=>i?.bearings?.length>=4&&Array.isArray(i.lanes)&&i.lanes.length>=3&&
            i.lanes.filter(l=>l?.valid===true).length===1&&i.lanes.some(l=>l?.valid===false)&&
            i.location&&Math.hypot((i.location[0]-c.lon)*Math.cos(c.lat*Math.PI/180),
                i.location[1]-c.lat)*111195<45;
        return step.intersections?.some(pinch)||pinch(next?.intersections?.[0]);
    }
    function describe(source,line,steps,date){
        try{const result=source?.describe?.(line,steps,date);return Array.isArray(result)?result:[];}
        catch{return [];} // Optional cells cannot prevent routing.
    }
    let easternClock;
    function activityAt(at,eastern){
        if(!eastern)return demand(new Date(at));
        // MassDOT data is interpreted in the road's timezone, including DST.
        easternClock??=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hourCycle:'h23',
            weekday:'short',hour:'2-digit',minute:'2-digit'});
        const p=Object.fromEntries(easternClock.formatToParts(at).map(x=>[x.type,x.value]));
        return peakWeight(+p.hour+(+p.minute)/60,['Sat','Sun'].includes(p.weekday));
    }
    function addPrior(line,steps,controls,date,out){
        Object.assign(out,{priorSec:0,cycleSec:0,typicalSec:0,demandCoverage:0,typicalCoverage:0,
            pooledCoverage:0,volumeCoverage:0,uncertaintySec:0});
        if(!Number.isFinite(+date))return 0;
        const demandRows=describe(root.RoadDemand,line,steps,date);
        const hours=describe(root.TypicalTraffic,line,steps,date);
        let length=0,elapsed=0,index=0,previous=-Infinity,variance=0,tail=0;
        for(let j=0;j<steps.length;j++){
            const step=steps[j],meters=Number(step.distance),seconds=Number(step.duration);
            if(!(meters>0&&seconds>0))continue;
            const start=length;length+=meters;
            const h=hours[j],d=demandRows[j],ex=exposure(d);
            const activity=activityAt(+date+1000*(elapsed+seconds/2),!!ex);
            const signals=[];
            let learned=false;
            while(index<controls.length&&controls[index].at<=length){
                const c=controls[index++];
                if(c.samples>0)learned=true;
                if(c.kind!=='signal'||!(c.seconds>0)||c.at-previous<48)continue;
                signals.push({c,spacing:clip((c.at-previous)/180,.25,1)});
                previous=c.at;
            }
            const typical=h&&Number.isFinite(h.coverage)&&h.coverage>=.6&&h.coverage<=1&&
                Number.isFinite(h.seconds)&&h.seconds>0&&h.seconds<=seconds*h.coverage*4;
            const tag=step.highway||step.tags?.highway||step.class||'';
            const local=step.timingGroup==='local'||/motorway|trunk|_link|service|living_street/.test(tag)||
                step.intersections?.some(i=>i.classes?.some(c=>['motorway','ferry','tunnel'].includes(c)));
            const moving=seconds-(step.controlDelta||0)-(step.turnDelta||0);
            const speed=3.6*meters/Math.max(1,moving);
            let typicalDelta=0,rolling=0,cycleDelta=0;
            const priorWaits=[];
            // Direct travel times already include waits. Top up the covered
            // share only and never add a demand prior on the same step.
            if(typical&&!learned){
                out.typicalCoverage+=meters*h.coverage;
                typicalDelta=clip(h.seconds-seconds*h.coverage,0,seconds*h.coverage*.55);
                // This measured duration already includes time at the signals.
                // Don't mark these approaches as candidates for a second
                // unmeasured density reserve in the departure or solar clocks.
                for(const {c} of signals)c.typical=true;
            }else if(!learned&&!local&&speed<80&&speed>10){
                if(ex){
                    out.demandCoverage+=meters*d.coverage;
                    out.volumeCoverage+=meters*ex.volume;
                    if(ex.pooled)out.pooledCoverage+=meters*d.coverage;
                }
                if((ex||signals.length)&&activity>0&&moving>0){
                    const weight=ex?.weight??.35;
                    // Charge running time separately from time at a light.
                    // A slow profile or an existing road speed cap reduces it.
                    const limit=d?.limitKmh>=15&&d.limitKmh<=120?d.limitKmh:45;
                    const brisk=clip((speed/limit-.28)/.5,0,1);
                    rolling=ex?weight*Math.max(0,moving*.20*activity**2*ex.load*brisk-(step.roadDelta||0)):0;
                    for(const {c,spacing} of signals){
                        // Additional cycle loss beyond the original red and
                        // queue allowance. Saturate and discount close heads.
                        const bottleneck=constrained(step,steps[j+1],c);
                        if(!ex&&!bottleneck)continue;
                        const load=clip((ex?.load??.36)+(bottleneck?.16:0),0,1);
                        const weekday=new Date(+date+elapsed*1000).getDay()%6!==0;
                        const pressure=weekday&&signals.length>=2&&ex?.load>.45&&speed>22?
                            activity*Math.min(1,signals.length*250/meters):0;
                        const miss=(activity*load)**2*(.30+.08*pressure);
                        const cycle=clip(78+activity*14+(c.seconds>=20?16:0),78,108);
                        const increment=weight*spacing*clip(cycle*miss-Math.max(0,c.seconds-16)*.5,0,Math.min(24,c.seconds*.85));
                        if(increment>0){
                            priorWaits.push({at:clip(c.at-start,0,meters),seconds:increment});
                            c.seconds+=increment;
                            cycleDelta+=increment;
                        }
                    }
                }
            }
            const priorDelta=rolling+cycleDelta;
            const change=priorDelta+typicalDelta;
            if(change){
                step.priorDelta=priorDelta;step.typicalDelta=typicalDelta;
                step.cycleDelta=cycleDelta;step.priorWaits=priorWaits;
                step.roadDelta=(step.roadDelta||0)+rolling+typicalDelta;
                step.controlDelta=(step.controlDelta||0)+cycleDelta;
                step.duration=seconds+change;
                if(cycleDelta)step.waits=[...(step.waits||[]),...priorWaits].sort((a,b)=>a.at-b.at);
                out.priorSec+=priorDelta;out.typicalSec+=typicalDelta;out.cycleSec+=cycleDelta;
                out.roadSec+=rolling+typicalDelta;
                if(step.timingGroup==='arterial')out.arterialSec+=rolling+typicalDelta;
                out.controlSec+=cycleDelta;out.queueSec+=cycleDelta;
            }
            // Scenario spread only; do not call this a measured percentile.
            for(const {c,spacing} of signals){
                const learnedSpread=Number.isFinite(c.waitSpread)?c.waitSpread:0;
                variance+=Math.max(12+activity*12,learnedSpread*.7)**2;
                if(!typical&&activity>.25)tail+=spacing*activity*(learnedSpread?learnedSpread*.25:constrained(step,steps[j+1],c)?9:4);
            }
            elapsed+=seconds+change;
        }
        if(length>0){
            out.demandCoverage/=length;out.pooledCoverage/=length;out.typicalCoverage/=length;
            out.volumeCoverage/=length;
            const margin=Math.sqrt(variance)+out.priorSec*.5+elapsed*(.12-.06*out.typicalCoverage);
            out.uncertaintySec=Math.round(Math.min(elapsed*.3,margin));
            if(tail>0)out.queueTailSec=Math.round(Math.min(elapsed*.1,tail));
        }
        return out.priorSec+out.typicalSec;
    }
    // Replay old ZIP clocks. No device history and no mutation of the source.
    function reprice(line,timing,controls,date){
        const steps=(timing||[]).map(s=>({distance:s.meters,duration:s.sec,timingGroup:s.group,
            roadDelta:s.roadSec||0,controlDelta:s.controlSec||0,turnDelta:s.turnSec||0}));
        const stops=(controls||[]).map(c=>({...c}));
        const breakdown={roadSec:0,controlSec:0,turnSec:0,arterialSec:0,queueSec:0};
        const extra=addPrior(line,steps,stops,date,breakdown);
        return {steps,controls:stops,breakdown,extra};
    }
    // Speeds include queueing on measured links. Keep waits, signals and road
    // priors only on the unobserved part, in original step-distance units.
    function overlay(timing,traffic){
        if(!timing||!Array.isArray(traffic?.observedRanges)||!traffic.observedRanges.length||
           traffic.steps?.length!==timing.steps?.length)return timing;
        const ranges=[];
        for(const span of traffic.observedRanges.filter(pair=>Array.isArray(pair)&&Number.isFinite(pair[0])&&
            Number.isFinite(pair[1])&&pair[0]>=0&&pair[1]>pair[0]).sort((a,b)=>a[0]-b[0])){
            const end=ranges[ranges.length-1];
            if(end&&span[0]<=end[1])end[1]=Math.max(end[1],span[1]);
            else ranges.push(span.slice());
        }
        if(!ranges.length||!Number.isFinite(traffic.coverage)||traffic.coverage<=0)return timing;
        const measured=at=>ranges.some(([a,b])=>at>=a&&at<=b);
        const controls=timing.controls.map(c=>measured(c.at)?{...c,seconds:0,measured:true}:c);
        let offset=0,controlSec=0,turnSec=0,roadSec=0,cycleSec=0;
        const steps=timing.steps.map((s,i)=>{
            const meters=Number(s.distance)||0, start=offset;offset+=meters;
            const seen=ranges.reduce((n,[a,b])=>n+Math.max(0,Math.min(b,offset)-Math.max(a,start)),0);
            const share=meters?clip(1-seen/meters,0,1):0;
            const keep=w=>!measured(start+w.at);
            const waits=(s.waits||[]).filter(keep),priorWaits=(s.priorWaits||[]).filter(keep);
            const roadDelta=(s.roadDelta||0)*share;
            const turnDelta=measured(offset)?0:(s.turnDelta||0);
            const total=waits.reduce((n,w)=>n+w.seconds,0);
            const controlDelta=Math.max(0,total-turnDelta);
            const cycleDelta=priorWaits.reduce((n,w)=>n+w.seconds,0);
            controlSec+=controlDelta;turnSec+=turnDelta;roadSec+=roadDelta;cycleSec+=cycleDelta;
            return {...s,waits,priorWaits,cycleDelta,controlDelta,roadDelta,turnDelta,
                duration:traffic.steps[i].duration+roadDelta+total};
        });
        const prev=timing.breakdown||{},fraction=clip(1-traffic.coverage,0,1);
        const weight=rows=>rows.reduce((n,c)=>c.kind==='signal'?n+Math.max(0,c.seconds||0):n,0);
        const totalWeight=weight(timing.controls);
        const unobserved=totalWeight>0?clip(weight(controls)/totalWeight,0,1):fraction;
        const breakdown={...prev,controlSec,turnSec,roadSec,cycleSec,
            signals:controls.filter(c=>c.kind==='signal'&&!c.measured).length,
            queueSec:Math.min(controlSec,(prev.queueSec||0)*unobserved),
            priorSec:Math.max(0,(prev.priorSec||0)-(prev.cycleSec||0))*fraction+cycleSec,
            uncertaintySec:(prev.uncertaintySec||0)*Math.sqrt((fraction+unobserved)/2)};
        return {steps,controls,breakdown,extra:roadSec+turnSec+controlSec};
    }
    function plan(line,steps,duration,date,allow=true,traffic=null){
        const timing=staticPlan(line,steps,duration,date,allow);
        return allow&&traffic?.coverage>0?overlay(timing,traffic):timing;
    }
    function staticPlan(line,steps,duration,date,allow=true){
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
        // Freeze the same local time as the road model, including simulated
        // departures. Repainting the HUD must never move a trip into rush hour.
        if(date!=null&&Number.isFinite(+date))out.departureHour=new Date(+date).getHours();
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
            // Through residential streets price the approach to repeated stops;
            // a motorway or a solitary stop does not inherit an urban slowdown.
            const stopDensity=group==='local'&&!motorway?clip((hits.filter(h=>h.kind==='all'||h.kind==='stop').length-1)*250/Math.max(meters,1),0,1):0;
            const cap=group==='local'?30-urban*(3+activity*3)-stopDensity*(2+3*activity):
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
                    const blend=prior.n/(prior.n+(prior.recurrent?4:6));
                    estimate+=(Math.max(0,prior.mean-2)-estimate)*blend;
                    increment*=1-blend;
                    h.samples=prior.n;out.learnedStops++;
                    if(h.kind==='signal')h.waitSpread=prior.spread;
                }
                if(h.kind==='bump'){
                    out.humps++;
                    // Apply the same per-event residual used by the fallback engine, once.
                    if(motorway)estimate=0;
                    out.humpSec+=estimate;
                }
                h.seconds=clip(estimate,0,h.kind==='signal'?(prior?.recurrent?75:45):12);
                queue+=Math.min(increment,h.seconds);delay+=h.seconds;
            }
            const controlled=hits.some(h=>['stop','all','signal'].includes(h.kind)&&cursor-h.at<45);
            const effort=!motorway&&root.TurnEffort?.assess(step,steps[j+1]);
            const transfer=effort?root.TurnEffort.delay(effort,activity,controlled,hits.some(h=>h.samples>0)):0;
            const turn=((!motorway&&speed>=15&&speed<80)?turnCost(steps[j+1],controlled,activity):0)+transfer;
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
        const extra=total*scale+addPrior(line,timed,base.controls,date,out);
        return {controls:base.controls,steps:extra?timed:steps,extra,breakdown:out};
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
            state={controls,i,p,t,v,wait:0,origin:p};return;
        }
        const h=controls[prev.i];
        if(!h)return;
        const dt=(t-prev.t)/1000;
        if(prev.p>=h.at-42&&prev.p<=h.at+4&&prev.v<=3&&v<=5)prev.wait+=dt;
        else if(h.kind==='signal'&&prev.p>=h.at-180&&prev.p<=h.at+4&&prev.p-prev.origin>=15&&
                prev.v<15&&v<15&&fix.accuracy<=12){
            prev.wait+=dt*clip(1-Math.max(0,p-prev.p)*3.6/(dt*15),0,1);
        }
        if(p>=h.at+6){
            if(/^(signal|all|stop)$/.test(h.kind)){
                try{ensureSalt();}catch{state=null;return;}
            }
            const id=key(h,new Date(t));
            if(id&&!seen.has(id)&&prev.wait<=120&&/^(signal|all|stop)$/.test(h.kind)){
                seen.add(id);
                history=[...history.filter(valid),{id,at:day(t),sec:Math.round(prev.wait)}].slice(-600);
                try{storage.setItem(KEY,JSON.stringify(history));}catch{}
            }
            prev.wait=0;
            do{prev.i++;}while(controls[prev.i]?.at<p+12);
        }
        Object.assign(prev,{p,t,v});
    }
    return {plan,overlay,reprice,configure,start,sample,clear,cancel(){state=null;},get count(){return history.length;}};
});
