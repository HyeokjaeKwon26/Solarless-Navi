// Short-lived pace evidence. This state never leaves memory or learns across trips.
(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.EtaProgress=api;
})(globalThis,function(){
    'use strict';
    // The road clock contains expected waits. Keep an independent elapsed
    // clock for motion. Only remove an observed stop from the pace sample at
    // a mapped approach, and never turn that removal into a faster ETA.
    function interval(a,b){
        const dt=b&&a?(b.at-a.at)/1000:NaN;
        if(!Number.isFinite(dt)||dt<=0||dt>4||a.route!==b.route)return 'gap';
        if(a.interrupted||b.interrupted)return 'pause';
        if(!a.valid||!b.valid||![a.speed,b.speed,a.progress,b.progress].every(Number.isFinite)||
           a.speed<0||b.speed<0||b.progress<a.progress-5||b.progress-a.progress>dt*50+15)return 'gap';
        if(a.speed<=3&&b.speed<=3&&Math.abs(b.progress-a.progress)<=Math.max(3,dt*1.5))
            return b.nearControl?'junction':'stopped';
        return 'moving';
    }
    function tracker(){
        let key=null,rows=[],stationary=null,delay=0,departed=false;
        let pressure=false,seen=[],creep=0,lastMotion=0,controlIndex=0,controlList=null,expires=0;
        function reset(){
            key=null;rows=[];stationary=null;delay=0;departed=false;
            pressure=false;seen=[];creep=0;lastMotion=0;controlIndex=0;controlList=null;expires=0;
        }
        function ahead(ctx){
            if(!Number.isFinite(ctx?.progress)||!ctx.controls?.length)return null;
            if(ctx.controls!==controlList){controlIndex=0;controlList=ctx.controls;}
            while(controlIndex<controlList.length&&controlList[controlIndex].at<ctx.progress-5)controlIndex++;
            let nearest=Infinity,count=0;
            for(let i=controlIndex;i<controlList.length;i++){
                const h=controlList[i],d=h.at-ctx.progress;
                if(d>1250)break;
                if(h.kind!=='signal')continue;
                nearest=Math.min(nearest,d);count++;
            }
            return {nearest,count};
        }
        function observe(route,now,base,meters,eligible,nearControl=false,ctx=null){
            if(!eligible||!route||ctx&&(!(ctx.accuracy>0&&ctx.accuracy<=35)||!Number.isFinite(ctx.speed))||![now,base,meters].every(Number.isFinite)||base<0||meters<0){reset();return 0;}
            let last=rows.at(-1);
            if(route!==key||last&&(now<last.now||now-last.now>12000||meters>last.meters+25||
                base>last.base+20||last.meters-meters>50+(now-last.now)*.055)){reset();last=null;}
            else if(last&&now-last.now<950)return delay;
            key=route;
            if(!stationary||Math.abs(meters-stationary.meters)>8)stationary={now,meters};
            // Don't project waiting at a light onto every subsequent intersection or learn parking.
            const stopped=(now-stationary.now)/1000;
            const trusted=ctx?.accuracy>0&&ctx.accuracy<=25&&Number.isFinite(ctx.speed)&&ctx.speed>=0;
            const lights=trusted?ahead(ctx):null;
            const queued=lights?.nearest<=170&&meters>120;
            if(stopped>(queued?165:nearControl?95:55)){
                reset();return 0;
            }
            if(!trusted){pressure=false;expires=0;seen=[];creep=0;}
            rows=rows.filter(p=>now-p.now<=150000);
            const sample={now,at:now,base,meters,valid:trusted,route,speed:ctx?.speed,progress:ctx?.progress,
                nearControl:nearControl||lights?.nearest<=55,dwell:last?.dwell||0};
            if(interval(last,sample)==='junction')sample.dwell+=(now-last.now)/1000;
            rows.push(sample);
            // Ignore the departure queue until continuous progress is established.
            if(!departed){
                if(rows[0].meters-meters<35)return 0;
                departed=true;rows=[rows.at(-1)];return 0;
            }
            const start=rows[0],dt=(now-start.now)/1000,planned=start.base-base,travel=start.meters-meters;
            let target=0;
            if(dt>=32&&planned>=20&&travel>120&&meters>75){
                // Independent halves must both show faster motion before reducing the ETA.
                const mid=rows[Math.floor(rows.length/2)];
                const early=start.base-mid.base-(mid.now-start.now)/1000;
                const late=mid.base-base-(now-mid.now)/1000;
                const gain=planned-dt;
                if(gain>4&&early>1&&late>1){
                    target=-Math.min(100,base*.22,gain/planned*Math.min(base,300)*Math.min(1,dt/90));
                }else if(gain< -5&&early< -1&&late< -1){
                    // A single red is handled by the approach model. Repeated
                    // queues can still trigger pressure on independent evidence.
                    const dwell=sample.dwell-start.dwell;
                    const hold=Math.max(dwell,Math.min(stopped,nearControl?60:20));
                    target=Math.min(90,base*.25,(-gain-hold)*.65);
                    target=Math.max(0,target);
                }
            }
            if(trusted&&meters>120){
                const elapsed=last&&now>last.now?Math.min(4,(now-last.now)/1000):0;
                // Retain repeated queues after the first stop has cleared. A single
                // long wait only affects this approach, not the entire trip.
                seen=seen.filter(p=>now-p.at<240000&&p.meters-meters<1300);
                if(queued&&ctx.speed<=4&&stopped>=8){
                    if(!seen.length||seen.at(-1).meters-meters>=30)seen.push({at:now,meters});
                }
                if(ctx.speed>=4&&ctx.speed<18&&last&&last.meters>meters+.4)creep=Math.min(90,creep+elapsed);
                else if(ctx.speed>=23)creep=Math.max(0,creep-2*elapsed);
                if(ctx.speed>=18)lastMotion=now;
                const repeated=seen.length>=2&&now-seen.at(-1).at<90000;
                const slow=creep>=30&&travel>=100&&planned>12&&dt>1.65*planned;
                if((repeated||slow)&&dt>=35&&dt-planned>=24&&(!lastMotion||now-lastMotion>4000))
                    expires=now+45000;
                if(travel>=180&&dt<planned*1.04&&ctx.speed>25){expires=0;seen=[];creep=0;}
                pressure=expires>now;
                if(queued&&stopped>20)target=Math.max(target,Math.min(35,(stopped-20)*.5));
                if(pressure){
                    const horizon=Math.min(1,meters/750);
                    const factor=Math.min(1.6,.72+.22*(lights?.count||0));
                    target=Math.max(target,horizon*factor*Math.min(125,Math.max(0,dt-planned)*.8+creep*.4));
                }
            }else pressure=false;
            const ceiling=pressure?Math.min(180,base*.65):Math.max(0,base*.25);
            target=Math.min(ceiling,target);
            delay=Math.max(-base*.22,Math.min(base*.65,delay+Math.max(-2,Math.min(2,target-delay))));
            if(meters<=50)delay=0;
            return delay;
        }
        return {observe,reset,congested:()=>pressure};
    }
    // Leg-scoped residuals. Compare the elapsed clock to the *already adjusted*
    // route clock (which includes the normal signal wait). Never take a clock
    // difference across a route change or a gap in reliable fixes.
    function corridor(){
        let prev,history=[],distance=0,output=0,groupSteps,stepIndex,stepStart,lightIndex,lights;
        let limited=false,clearing=false,freeSeconds=0,changeAt=null,changeDistance=0;
        const state=()=>({limited,clearing});
        function reset(){
            prev=null;history=[];distance=output=freeSeconds=0;groupSteps=lights=null;
            limited=clearing=false;changeAt=null;changeDistance=0;
        }
        function observe(p){
            const {at,base,progress,speed,accuracy,meters,route,steps,controls,pace}=p;
            if(!p.eligible||!route||![at,base,progress,speed,accuracy,meters,pace].every(Number.isFinite)||
                accuracy<=0||accuracy>25||base<0||meters<0||speed<0){
                reset();return pace;
            }
            if(history.length&&(at-history.at(-1).at>30000||at<history.at(-1).at))reset();
            const last=prev;
            if(last&&at>=last.at&&at-last.at<950&&route===last.route)return output;
            if(!last||last.route!==route||progress<last.progress-5||steps!==groupSteps){
                stepIndex=stepStart=0;groupSteps=steps;lightIndex=0;
            }
            while(steps&&stepIndex<steps.length-1&&stepStart+(steps[stepIndex].distance??steps[stepIndex].meters)<=progress){
                stepStart+=steps[stepIndex].distance??steps[stepIndex].meters;stepIndex++;
            }
            const step=steps?.[stepIndex],road=step?.timingGroup||step?.group||'other';
            if(lights!==controls){lightIndex=0;lights=controls;}
            let near=false,upcoming=0;
            if(lights?.length){
                while(lightIndex<lights.length&&lights[lightIndex].at<progress-12)lightIndex++;
                for(let i=lightIndex;i<lights.length&&lights[i].at<=progress+1500;i++){
                    if(lights[i].kind!=='signal')continue;
                    if(lights[i].at<=progress+120)near=true;
                    if(lights[i].at>progress+25)upcoming++;
                }
            }
            prev={at,base,progress,route};
            const dt=last?(at-last.at)/1000:0,move=last?progress-last.progress:0;
            const planned=last?last.base-base:0;
            if(last&&route!==last.route){changeAt=at;changeDistance=distance;}
            if(last&&last.route===route&&dt>0&&dt<=4&&move>=-2&&move<=dt*55+8&&planned>=-1&&planned<=15){
                distance+=Math.max(0,move);
                history.push({at,road,dt,planned:Math.max(0,planned),distance,wait:near&&speed<5,slow:speed>=5&&speed<20});
            }
            const flowing=last&&dt>0&&dt<=4&&route===last.route&&move>=dt*3&&move<=dt*55+8&&speed>=20;
            freeSeconds=flowing?freeSeconds+dt:0;
            // After a reroute, don't let old stop-and-go samples regenerate a
            // premium after sustained progress beyond the original approach.
            if(changeAt!=null&&freeSeconds>=6&&distance-changeDistance>=60&&!near&&!upcoming){
                history=history.filter(h=>h.at>=changeAt);
                changeAt=null;
            }
            while(history.length&&(at-history[0].at>300000||distance-history[0].distance>2300))history.shift();
            // One light, a parking manoeuvre or one stalled fix cannot propagate
            // an entire queue down the road. Require separated approaches.
            let elapsed=0,expected=0,slow=0,wait=0,first=null,lastWait=null,fast=0;
            let earlier=0,later=0,firstHalf=0,secondHalf=0,pointWait=0;
            for(const h of history){
                const weight=h.road===road||h.road==='other'||road==='other'?1:.5;
                elapsed+=h.dt*weight;expected+=h.planned*weight;
                const loss=(h.dt-h.planned)*weight;
                if(at-h.at>=120000){earlier+=loss;firstHalf+=h.dt*weight;}
                else{later+=loss;secondHalf+=h.dt*weight;}
                if(h.wait){
                    first??=h.distance;lastWait=h.distance;wait+=h.dt*weight;
                    // A queue creeping a few metres at one approach is still one wait.
                    if(at-h.at<=120000&&distance-h.distance<=45)pointWait+=h.dt;
                }
                if(h.slow)slow+=h.dt*weight;
                if(at-h.at<=55000)fast+=h.planned-h.dt;
            }
            const repeated=wait>=45&&lastWait-first>90;
            const rolling=slow>=45&&slow+wait>=elapsed*.45;
            // Average progress across the entire window, including time between
            // lights. A stop followed by freely moving traffic is not spillback.
            const travel=distance-(history[0]?.distance??distance);
            const kph=3.6*travel/Math.max(1,elapsed);
            const credible=firstHalf>=60&&secondHalf>=60&&earlier>=12&&later>=12&&
                travel>=150&&expected>=35&&(repeated||rolling);
            const fade=Math.min(1,Math.max(0,(meters-200)/1000),base/360);
            const residual=Math.max(0,elapsed-expected-20)/Math.max(90,expected);
            const spillback=Math.max(0,Math.min(1,(18-kph)/6));
            const budget=credible?Math.min(210,base*.35,
                residual*Math.min(base,360)*Math.min(1,elapsed/210)*(rolling?1:Math.min(1,upcoming/3))*
                spillback*Math.min(1,Math.max(0,(30-fast)/30))):0;
            // Both models describe the same delay. Never add the estimates.
            limited=pointWait>=60;
            // Limit only the additional corridor premium. Keep the original
            // approach estimate and the normal lower bound for a stopped car.
            const premium=limited?Math.min(budget,Math.max(0,output)):budget;
            const target=premium>0?Math.max(pace,premium):pace;
            const value=target>0?target*fade:target;
            // A speed spike alone cannot trigger a faster release.
            clearing=freeSeconds>=6&&budget===0&&output>Math.max(pace,0)&&
                (upcoming===0||fast>=10);
            output=meters<=50?0:!last?pace:Math.min(base*.65,Math.max(-base*.22,
                output+Math.min(3*dt,Math.max((clearing?-15:-5)*Math.min(dt,4),value-output))));
            return output;
        }
        return {observe,reset,state};
    }
    function passages(samples,controls){
        const out=[];let start=0,prior=null,waiting=0,queue=0;
        for(const row of samples){
            if(!row.valid||!Number.isFinite(row.progress)||!Number.isFinite(row.at)){prior=null;waiting=queue=0;continue;}
            if(!prior||row.at-prior.at>4000||row.at<=prior.at||row.progress<prior.progress-10){
                waiting=queue=0;
                while(start<controls.length&&controls[start].at<=row.progress)start++;
            }else{
                const dt=row.at-prior.at;
                while(start<controls.length&&controls[start].at<=row.progress){
                    const h=controls[start++];
                    if(prior.progress<h.at&&row.progress-prior.progress<150){
                        const at=prior.at+Math.round(dt*(h.at-prior.progress)/(row.progress-prior.progress));
                        out.push({kind:h.kind,m:Math.round(h.at),at,dwellMs:waiting,approachMs:queue});
                    }
                    waiting=queue=0;
                }
                if(controls[start]?.at-row.progress<=75&&Number.isFinite(row.speed)&&row.speed<=3&&Number.isFinite(prior.speed)&&prior.speed<=3){
                    queue+=dt;
                    if(controls[start].at-row.progress<=45)waiting+=dt;
                }
            }
            prior=row;
        }
        return out;
    }
    // A scenario envelope, not calibrated percentiles. Keep it separate from
    // personal history and from the limits used to accept a route offer.
    function fullyPriced(route){
        // Unknown coverage extents and stored, pre-priced clocks stay conservative.
        if(route.remainingForecast?.traffic?.coverage>0)return true;
        if(route.offline&&!route.staticTiming)return true;
        const t=route.traffic;
        return t?.coverage>0&&!(t.coverage<1&&t.observedRanges?.length);
    }
    function scenario(route,seconds,base=seconds){
        const b=route?.timeBreakdown;
        if(!b||fullyPriced(route)||
           ![seconds,base,route.durationSec,b.uncertaintySec].every(Number.isFinite)||
           seconds<240||base<=0||route.durationSec<=0||!(b.signals>=2||b.priorSec>0||b.typicalCoverage>0))return null;
        const spread=Math.min(seconds*.30,b.uncertaintySec*Math.min(1,base/route.durationSec));
        if(spread<60)return null;
        const share=Math.min(1,base/route.durationSec);
        const peak=peakPlan(route);
        // Keep the unadjusted case inside the lower envelope. The 30-second
        // stress case and the existing queue tail describe overlapping delays.
        const tail=Math.max(Math.max(0,Number(b.queueTailSec)||0),peak?peak.upper-peak.extra:0);
        return {low:Math.max(60,Math.round(seconds-Math.max(spread,(peak?.extra||0)*share))),
            high:Math.round(seconds+spread+Math.min(seconds*.1,tail*share))};
    }
    // Keep a statistical allowance separate from the routing clock: observed
    // delays must not be learned twice or added on top of a personal estimate.
    const clip92=(x,a,b)=>Math.min(b,Math.max(a,x));
    const cycles=new WeakMap();
    function remainingCycles(steps,progress=0){
        if(!Array.isArray(steps)||!Number.isFinite(progress))return 0;
        if(!cycles.has(steps)){
            const list=[];let offset=0;
            for(const s of steps){
                for(const h of s.priorWaits||[]){
                    if(Number.isFinite(h.at)&&h.seconds>0&&Number.isFinite(h.seconds))list.push([offset+h.at,h.seconds]);
                }
                offset+=Number(s.distance??s.meters)||0;
            }
            cycles.set(steps,list);
        }
        return cycles.get(steps).reduce((n,[m,sec])=>n+(progress<m?sec:0),0);
    }
    function allowance(base,cycle){
        if(!Number.isFinite(base)||!Number.isFinite(cycle)||cycle<5)return 0;
        return Math.min(90,cycle,base*.15)*clip92((base-360)/300,0,1);
    }
    function ahead(p){
        return (p.controls||[]).filter(c=>c.kind==='signal'&&c.at>p.progress).length;
    }
    // Fast segments do not imply green lights downstream. Preserve more of
    // the measured gain when the remaining road has few interruptions.
    function paceAdjustment(p){
        if(!p.eligible||!(p.delay<0)||!Number.isFinite(p.progress))return p.delay;
        const signals=ahead(p);
        const cap=signals>=3?Math.min(10,p.base*.025):signals?Math.min(18,p.base*.05):Math.min(60,p.base*.12);
        return Math.max(-cap,p.delay);
    }
    function signalPressure(){
        let last,history=[],stops=[],dist=0,flow=0,extra=0,blocked=false;
        function reset(){last=null;history=[];stops=[];dist=flow=extra=0;blocked=false;}
        function observe(p){
            if(!p.eligible||!Number.isFinite(p.at)||!Number.isFinite(p.base)||!Number.isFinite(p.progress)||
                !Number.isFinite(p.speed)||!(p.accuracy>0&&p.accuracy<=25)||!p.route){
                reset();return 0;
            }
            if(last&&(p.at-last.at>15000||p.at<last.at||p.route!==last.route))reset();
            const dt=last?(p.at-last.at)/1000:0,advance=last?p.progress-last.progress:0;
            if(last&&dt<.8&&p.route===last.route)return amount(p);
            if(last&&p.route===last.route&&dt>0&&dt<=4&&advance>=-5&&advance<=dt*40+25&&
               p.accuracy<=20&&last.accuracy<=20){
                dist+=Math.max(0,advance);
                history.push({at:p.at,dt,used:clip92(last.base-p.base,-3,65),m:Math.max(0,advance)});
                if(p.speed<4&&last.speed<4){
                    let g=stops.at(-1);
                    if(!g||dist>g.dist+55||p.at-g.at>50000){
                        const light=(p.controls||[]).find(c=>c.kind==='signal'&&c.at>=p.progress-12&&c.at<=p.progress+110);
                        g={at:p.at,dt:0,dist,light};stops.push(g);
                    }
                    g.dt+=dt;g.at=p.at;
                }
                flow=p.speed>=24&&advance>=dt*4?flow+dt:0;
            }else flow=0;
            last=p;
            while(history.length&&p.at-history[0].at>480000)history.shift();
            while(stops.length&&p.at-stops[0].at>480000)stops.shift();
            blocked=stops.some(g=>g.dt>=60&&p.at-g.at<75000);
            const clusters=stops.filter(g=>g.dt>=15);
            let target=0;
            if(!blocked&&clusters.length>=2&&p.base>360){
                let elapsed=0,used=0,m=0;
                for(const h of history){elapsed+=h.dt;used+=h.used;m+=h.m;}
                if(elapsed>=90&&used>=25&&m>=250){
                    const signals=ahead(p);
                    const loss=Math.max(0,(elapsed-used)/used);
                    const fade=clip92((p.base-360)/300,0,1)*clip92((120-(p.at-clusters.at(-1).at)/1000)/90,0,1)*
                        clip92((40-flow)/30,0,1);
                    target=fade*Math.min(120,signals*8,loss*.5*Math.min(360,p.base),p.base*.22);
                }
            }
            // Fast road segments can cancel out real queues in the total clock.
            // Count each mapped junction once and deduct its normal wait.
            if(!blocked&&p.base>150){
                const seen=new Map();
                for(const g of stops)if(g.light&&g.dt>=8&&g.dt<60)seen.set(g.light.at,g);
                if(seen.size>=2){
                    let remaining=0,lastAt=-Infinity,loss=0;
                    for(const g of seen.values()){
                        lastAt=Math.max(lastAt,g.at);
                        loss+=Math.max(0,g.dt-(g.light.seconds||15));
                    }
                    for(const c of p.controls||[])if(c.kind==='signal'&&c.at>p.progress+25&&!seen.has(c.at))remaining++;
                    const weight=clip92((p.base-150)/180,0,1)*clip92((180-(p.at-lastAt)/1000)/90,0,1)*
                        clip92((45-flow)/30,0,1);
                    // Shrink next-junction loss with two zero-loss observations.
                    const residual=loss/(seen.size+2);
                    target=Math.max(target,weight*Math.min(60,p.base*.15,remaining*Math.min(8,residual)));
                }
            }
            if(blocked||p.base<=150)extra=0;
            extra+=clip92(target-extra,-10*dt,2*dt);
            return amount(p);
        }
        function amount(p){
            if(blocked||!Number.isFinite(p.delay))return 0;
            const cycle=remainingCycles(p.steps,p.progress);
            // Repeated queues plus mapped signals are independent evidence
            // when priorWaits is absent. Use the larger reserve, never their sum.
            const measured=extra>0?Math.min(extra,ahead(p)*8):0;
            const prior=p.delay>=0?allowance(p.base,cycle):0;
            const target=Math.max(prior,measured);
            return target>0?Math.max(0,target-p.delay):0;
        }
        return {observe,reset,state:()=>({signalBlocked:blocked,signalClusters:stops.filter(g=>g.dt>=15).length})};
    }
    // A corridor may begin several km after a quiet origin. Look ahead for
    // connected groups of mapped approaches, not a count from the origin alone.
    // Keep the larger allowance, never add two reserves for the same signals.
    function junctionReserve(p,visit){
        const {controls,progress=0,base,meters}=p;
        if(!controls?.length||!(meters>800&&base>360)||!Number.isFinite(progress))return 0;
        let last=-Infinity,weight=0,near=0,cluster=0,first=0,downstream=0,previousLoad=0;
        // A string of heavily loaded junctions can span more than 450 m
        // per block. Use only their unlearned, pre-cycle queue component.
        // priorWaits are local distances within each step. Convert them once
        // via the same weak cache that the passage clock uses.
        const steps=p.steps;
        if(Array.isArray(steps)&&!cycles.has(steps))remainingCycles(steps);
        const priced=cycles.get(steps)||[];
        let idx=0,previousExtra=0;
        for(const h of controls){
            if(h.kind!=='signal'||!(h.at>progress)||!Number.isFinite(h.at)||h.at-last<48)continue;
            if(!(h.seconds>0)||!Number.isFinite(h.seconds)||h.samples>0||h.typical||h.measured){previousLoad=0;continue;}
            while(idx<priced.length&&priced[idx][0]<h.at-2)idx++;
            const extra=idx<priced.length&&Math.abs(priced[idx][0]-h.at)<=2?priced[idx][1]:0;
            // A typical uncongested red-light allowance is about 15 s.
            // Both adjacent approaches must carry excess. Fade the linkage
            // over roughly one minute of travel at 30–45 km/h. Keep just
            // the stronger spacing estimate and the existing 100 s cap.
            const load=clip92((h.seconds-extra-15)/10,0,1);
            const gap=h.at-last;
            // Subtract the larger existing missed-cycle cost from the
            // possible new (at most 10 s) pair allowance. Once moving,
            // require new evidence before extrapolating longer queues.
            const linked=p.suspendLink?0:Math.max(0,Math.sqrt(load*previousLoad)*clip92((750-gap)/500,0,1)
                -Math.max(extra,previousExtra)/10);
            previousLoad=load;previousExtra=extra;
            const proximity=Math.max(clip92((450-gap)/300,0,1),linked);
            const contribution=proximity*clip92(h.seconds/18,.25,1);
            weight+=contribution;
            if(contribution>0)visit?.(h.at,contribution);
            near+=clip92((2400-h.at+progress)/900,0,1);
            if(!proximity){first=h.at;cluster=0;}
            // Require several interconnected approaches. Decrease confidence
            // with distance to avoid projecting the first queue across town.
            cluster+=contribution;
            downstream=Math.max(downstream,clip92((cluster-1)/3,0,1)/(1+(first-progress)/6000));
            last=h.at;
        }
        const dense=Math.max(clip92((near-3)/3,0,1),downstream);
        return Math.min(100,base*.12,weight*10)*dense*clip92((base-360)/300,0,1);
    }
    // Capacity delay on signalised urban corridors. RoadTiming has already
    // priced a random red and a short queue. Only spend reserve on distinct
    // busy approaches with arterial running time and another signal nearby.
    // These are bounded scenario assumptions, not measured signal phases.
    function arterialPlan(route){
        const b=route?.timeBreakdown,steps=route?.routeSteps,controls=route?.controls;
        if(!b||!Array.isArray(steps)||!Array.isArray(controls)||b.learnedStops>0||
           b.typicalCoverage>0||fullyPriced(route)||
           !(route.durationSec>=480&&route.distanceMeters>=2000&&b.signals>=6&&b.controlSec>0)||
           ![route.durationSec,route.distanceMeters,b.queueSec,b.signals,b.controlSec].every(Number.isFinite))return null;
        if(!Number.isInteger(b.signals)||steps.some(s=>!Number.isFinite(s?.distance)||s.distance<0||
            !Number.isFinite(s.duration)||s.duration<0))return null;
        const cycle=b.cycleSec??0,prior=b.priorSec??0;
        if(![cycle,prior].every(Number.isFinite)||cycle<0||prior<0||b.queueSec>b.controlSec)return null;
        // 3 s is the off-peak component of the urban queue prior. Reach
        // saturation only after 5 additional seconds per distinct signal.
        const load=clip92(((b.queueSec-cycle)/b.signals-3)/5,0,1);
        if(!load)return null;
        let idx=0,from=0,arterial=0,last=-Infinity,previous=-Infinity;
        const signals=[];
        for(const h of controls){
            if(h?.kind!=='signal')continue;
            if(!Number.isFinite(h.at)||h.at<previous||h.at>route.distanceMeters+2)return null;
            previous=h.at;
            if(h.at<=0||h.at-last<48)continue;
            last=h.at;
            while(idx<steps.length&&from+steps[idx].distance<h.at){
                from+=steps[idx++].distance;
            }
            const s=steps[idx];
            if(!s||s.timingGroup!=='arterial'||!(s.distance>0&&s.duration>0)||
                !(h.seconds>0)||!Number.isFinite(h.seconds)||h.typical||h.measured||h.samples>0)continue;
            signals.push(h);
        }
        if(signals.length<6||signals.length>b.signals||signals.length>Math.ceil(route.distanceMeters/80))return null;
        for(const s of steps)if(s.timingGroup==='arterial'&&s.distance>0)arterial+=s.distance;
        if(arterial<route.distanceMeters*.5)return null;
        const charges=[];
        let weight=0,capacity=0;
        for(const [i,h] of signals.entries()){
            const gap=Math.min(h.at-(signals[i-1]?.at??-Infinity),(signals[i+1]?.at??Infinity)-h.at);
            // A closely spaced chain can block back into the next junction.
            // Require a sustained sequence, not several heads on one crossing.
            let chain=1;
            for(let j=i-1;j>=0&&signals[j].at>=h.at-300;j--)chain++;
            for(let j=i+1;j<signals.length&&signals[j].at<=h.at+300;j++)chain++;
            const linked=chain>=4?1+clip92((300-gap)/150,0,1):1;
            const w=linked*clip92((850-gap)/400,0,1)*clip92((h.seconds-9)/9,0,1);
            // Cluster density changes total exposure to delay. We cannot
            // locate which downstream approach will actually block back.
            if(w>0){capacity+=w;charges.push({at:h.at,w:w/linked});weight+=w/linked;}
        }
        if(weight<4)return null;
        // Up to one missed cycle per four loaded approaches. Aggregate-only
        // clocks have no evidence to separate slow links from signal waits.
        const unpriced=clip92(1-2*Math.max(prior,cycle)/(b.queueSec-cycle),0,1);
        const potential=22.5*capacity*load;
        let residual=potential*unpriced;
        if(unpriced>0&&cycle>0&&prior>=cycle&&b.demandCoverage>0&&b.demandCoverage<=1){
            // RoadTiming prices rolling time separately. Deduct the mapped
            // missed-cycle seconds, not moving time, from the signal budget.
            // As public demand covers a quarter to half of normal queue time,
            // fade out the speculative part. Taper its 20% trip cap to zero
            // when controls alone already consume 30–40% of the base clock.
            const headroom=route.durationSec*.20*clip92((.40-b.controlSec/route.durationSec)/.10,0,1);
            const mapped=Math.min(headroom,Math.max(0,potential-cycle)*Math.min(1,unpriced*2));
            // Interpolate with sparse evidence rather than switch models
            // abruptly for a small change in the departure slot or endpoint.
            const confidence=Math.min(1,b.demandCoverage*2,remainingCycles(steps)/Math.max(5,cycle));
            residual+=(mapped-residual)*confidence;
        }
        const seconds=Math.min(270,route.durationSec*.20,residual);
        return seconds>0?{seconds,weight,charges}:null;
    }
    function ordinaryReserve(route,progress=0){
        if(!route||fullyPriced(route)||
            !(route.durationSec>0)||!Number.isFinite(route.durationSec))return 0;
        const base=route.durationSec;
        return Math.max(allowance(base,remainingCycles(route.routeSteps,progress)),
            progress===0?arterialPlan(route)?.seconds||0:0,
            progress===0?junctionReserve({base,meters:route.distanceMeters,controls:route.controls,steps:route.routeSteps}):0);
    }
    // Treat peak delay as a bounded shortfall in a whole-leg budget. It is
    // neither a red light prediction nor a wait to add at every intersection.
    const peakPlans=new WeakMap();
    function peakPlan(route){
        const b=route?.timeBreakdown,h=b?.departureHour,meters=route?.distanceMeters;
        if(!Number.isInteger(h)||!(h>=7&&h<10||h>=14&&h<19)||
           !Number.isFinite(meters)||meters<2000||!Number.isFinite(route.durationSec)||route.durationSec<480||
           b.learnedStops||b.typicalCoverage>0||route.traffic?.coverage>0||fullyPriced(route)||
           !Number.isFinite(b.controlSec)||b.controlSec<=0||!Number.isFinite(b.queueSec)||b.queueSec<0||
           b.queueSec>b.controlSec||!Array.isArray(route.controls)||!Array.isArray(route.routeSteps))return null;
        // The planner replaces timing arrays on refresh. Check mutable
        // traffic coverage before consulting the immutable geometry cache.
        const cached=peakPlans.get(route);
        if(cached&&cached.b===b&&cached.controls===route.controls&&cached.steps===route.routeSteps&&
           cached.duration===route.durationSec&&cached.meters===meters)return cached.plan;
        let n=0,last=-Infinity;
        for(const light of route.controls){
            if(light.kind!=='signal')continue;
            if(!Number.isFinite(light.at)||light.at<last||light.at>meters+2||light.measured||light.typical||light.samples>0)return null;
            if(light.at<=0||light.at-last<48)continue;
            if(!Number.isFinite(light.seconds)||light.seconds<=0)return null;
            last=light.at;n++;
        }
        let plan=null;
        if(n>=6&&n>=meters/1000&&b.signals===n){
            const ordinary=ordinaryReserve(route),quoted=Math.round(route.durationSec+ordinary);
            const paid=b.controlSec+quoted-route.durationSec;
            const gap=k=>Math.floor(clip92(n*k-paid,0,Math.min(180,quoted*.10)));
            // The urban queue prior already saturates at 8 s per signal.
            // Taper the extra allowance as that prior fills up.
            const lower=gap(27),upper=gap(30);
            const extra=gap(27+clip92(8-b.queueSec/n,0,3));
            plan={ordinary,lower,upper,extra};
        }
        peakPlans.set(route,{plan,b,controls:route.controls,steps:route.routeSteps,duration:route.durationSec,meters});
        return plan;
    }
    function departureReserve(route,progress=0){
        const plan=progress===0&&peakPlan(route);
        return plan?plan.ordinary+plan.extra:ordinaryReserve(route,progress);
    }
    // The display reserve belongs to particular crossings. Apply it once to a
    // separate solar clock. The unmodified step durations still drive learning,
    // arrival countdown, and road matching. No user history enters route files.
    // Move a confirmed excess to the signal approaches that will be traversed.
    // A separate solar clock keeps duration and waits in the same units. Do
    // not mutate routing steps or infer a queue on unobserved streets.
    function queueClock(steps,controls,progress,seconds,excess){
        if(!Array.isArray(steps)||!steps.length||!Number.isFinite(seconds)||seconds<=0)return steps;
        const length=steps.reduce((n,s)=>n+s.distance,0);
        const sum=steps.reduce((n,s)=>n+s.duration,0);
        if(!Number.isFinite(sum)||!Number.isFinite(length)||!(sum>0&&length>0))return steps;
        const signals=[];
        if(Number.isFinite(excess)&&excess>0){
            for(const h of controls||[]){
                const d=h.at-progress;
                if(h.kind!=='signal'||h.measured||!(d>0&&d<=Math.min(length,1400))||d-(signals.at(-1)??-Infinity)<48)continue;
                signals.push(d);
            }
        }
        const extra=signals.length?Math.min(excess,seconds*.32):0;
        const scale=(seconds-extra)/sum;
        let from=0,k=0;
        return steps.map(s=>{
            const start=from;from+=s.distance;
            const waits=(s.waits||[]).map(w=>({...w,seconds:w.seconds*scale}));
            let duration=s.duration*scale;
            while(k<signals.length&&signals[k]<=from){
                const added=extra/signals.length;
                waits.push({at:signals[k++]-start,seconds:added});duration+=added;
            }
            return {...s,duration,...(waits.length?{waits:waits.sort((a,b)=>a.at-b.at)}:{})};
        });
    }
    function passage(route,quote){
        const original=route?.routeSteps,base=route?.durationSec;
        if(!(base>0)||!Number.isFinite(base))return null;
        const observed=fullyPriced(route);
        const reserve=observed||quote?.personal?0:
            Number.isFinite(quote?.signalSec)?Math.max(0,quote.signalSec):departureReserve(route);
        const durationSec=observed?base:quote?.seconds>0&&Number.isFinite(quote.seconds)?quote.seconds:Math.round(base+reserve);
        const band=observed?null:quote?.scenario||(!quote?.personal?scenario(route,durationSec):null);
        const lower=band?.low??quote?.low,upper=band?.high??quote?.high;
        const spreadSec=lower>0&&Number.isFinite(lower)?clip92(durationSec-lower,0,durationSec*.5):0;
        const lateSec=Number.isFinite(upper)?clip92(upper-durationSec,0,durationSec*.5):0;
        const result={durationSec,steps:original,spreadSec,lateSec};
        if(observed||!Array.isArray(original)||!original.length)return result;
        if(quote?.queueSec>0&&!quote.personal&&Number.isFinite(quote.queueSec)){
            const earlier=passage(route,{...quote,seconds:durationSec-quote.queueSec,queueSec:0});
            result.steps=queueClock(earlier.steps,route.controls,0,durationSec,quote.queueSec);
            result.queueSec=quote.queueSec;
            return result;
        }
        if(Array.isArray(quote?.stepDurations)&&quote.stepDurations.length===original.length){
            // A learned segment can be on the far side of the next junction.
            // Do not spread its entire delta over the approach to that junction.
            result.steps=original.map((step,i)=>{
                const t=quote.stepDurations[i];
                if(!(t>0&&Number.isFinite(t))||!(step.duration>0)||t===step.duration)return step;
                const waits=step.waits?.map(w=>({...w,seconds:w.seconds*t/step.duration}));
                return {...step,duration:t,...(waits?{waits}:{})};
            });
            return result;
        }
        if(reserve<=0||durationSec<=base)return result;
        const charges=[];
        let weight=0;
        const add=(at,w)=>{charges.push({at,w});weight+=w;};
        const density=junctionReserve({base,meters:route.distanceMeters,controls:route.controls,steps:original},add);
        const allowanceSec=allowance(base,remainingCycles(original));
        const plan=arterialPlan(route);
        if(plan&&plan.seconds>Math.max(density,allowanceSec)&&reserve>=plan.seconds){
            charges.length=0;weight=0;
            for(const h of plan.charges)add(h.at,h.w);
        }else if(allowanceSec>density){
            charges.length=0;weight=0;
            for(const [at,w] of cycles.get(original)||[])if(at>0)add(at,w);
        }
        if(!charges.length||!(weight>0))return result;
        const sum=original.reduce((total,step)=>total+Math.max(0,Number(step.duration)||0),0);
        // buildStepTimeLookup normalizes the sum of steps to durationSec.
        const unit=(durationSec-base)*sum/(base*weight);
        let from=0,k=0;
        result.steps=original.map(step=>{
            const start=from;
            from+=Math.max(0,Number(step.distance)||0);
            if(!(step.duration>0)||!(from>start)||!(charges[k]?.at<=from))return step;
            const waits=[...(step.waits||[])];
            let delta=0;
            while(k<charges.length&&charges[k].at<=from){
                const h=charges[k++],seconds=h.w*unit;
                waits.push({at:Math.max(0,h.at-start),seconds});delta+=seconds;
            }
            return {...step,waits:waits.sort((a,b)=>a.at-b.at),duration:step.duration+delta};
        });
        return result;
    }

    // A refreshed light estimate starts from segments already priced with
    // the departure quote. Scale only the untravelled portion to the live
    // clock, never by the full base-to-HUD correction a second time.
    const suffixes=new WeakMap();
    function passageScale(segments,index,fraction,remainingSec){
        if(!Array.isArray(segments)||!Number.isInteger(index)||index<0||index>=segments.length||
            !Number.isFinite(remainingSec)||remainingSec<30)return 1;
        let suffix=suffixes.get(segments);
        if(!suffix){
            suffix=new Float64Array(segments.length+1);
            for(let i=segments.length-1;i>=0;i--){
                const sec=segments[i]?.segmentDurationSec;
                suffix[i]=suffix[i+1]+(sec>0&&Number.isFinite(sec)?sec:0);
            }
            suffixes.set(segments,suffix);
        }
        const t=Number.isFinite(fraction)?clip92(fraction,0,1):0;
        const forecast=suffix[index]*(1-t)+suffix[index+1]*t;
        // Ignore a stale display or the HUD's near-arrival minimum.
        return forecast>=30?clip92(remainingSec/forecast,.5,2):1;
    }

    // Keep actual slow time, the remaining queue and future exposure separate.
    // Never add elapsed delay to a clock already measured from the current fix.
    // Shared by navigation and the local audit. The saved wall clock and fix clock
    // stay distinct (UI refreshes must not count as another trip observation).
    // The live control list is replaced when a static tile arrives. The initial
    // clock stays immutable, so repeated refreshes cannot charge the same red twice.
    const approachPlans=new WeakMap();
    function approachPlan(route,controls){
        const steps=route.routeSteps, quoted=route.controls;
        if(!Array.isArray(steps)||!steps.length||!Array.isArray(quoted)||!Array.isArray(controls))return null;
        const hit=approachPlans.get(route);
        if(hit&&hit.steps===steps&&hit.controls===controls&&hit.quoted===quoted)return hit.plan;
        const lights=controls.filter(h=>h.kind==='signal'&&Number.isFinite(h.at)&&h.at>0).sort((a,b)=>a.at-b.at);
        const priced=quoted.filter(h=>h.kind==='signal'&&Number.isFinite(h.at)).sort((a,b)=>a.at-b.at);
        let end=0,fastEnd=-Infinity;
        const spans=steps.map(s=>{
            end+=s.distance;
            const speed=s.duration>0?s.distance/s.duration*3.6:0;
            if(s.distance>=1200&&speed>=68)fastEnd=end;
            return {end,speed,fastEnd};
        });
        const charges=[];
        let last=-Infinity,i=0,j=0;
        for(const h of lights){
            while(i<spans.length&&h.at>spans[i].end+2)i++;
            if(!spans[i])break;
            while(j<priced.length&&priced[j].at<h.at-48)j++;
            if(h.at-last<95)continue;
            if(h.samples||h.typical||h.measured||h.seconds>0||priced[j]?.at<=h.at+48){
                last=h.at;
                continue;
            }
            const {speed,fastEnd}=spans[i];
            if(!(speed>16&&speed<85))continue;
            // Residual for a mapped approach with no wait in the departure clock.
            // Ramp up before an expressway exit, taper on slow, already costly links.
            const exit=h.at>=fastEnd&&h.at-fastEnd<10000;
            const seconds=(h.major?13:10)*clip92((speed-16)/19,0,1);
            charges.push({at:h.at,seconds,exit:exit?fastEnd:null});
            last=h.at;
        }
        const plan={charges,initial:priced.length,available:lights.length};
        approachPlans.set(route,{steps,controls,quoted,plan});
        return plan;
    }
    function lateSignals(route,controls,progress,base,observed){
        if(!route||fullyPriced(route)||route.traffic?.coverage>0||route.staticTiming===false||
           !Number.isFinite(progress)||progress<0||!(base>30)||!Number.isFinite(base)||!Number.isFinite(observed))return 0;
        const plan=approachPlan(route,controls);
        if(!plan?.charges.length)return 0;
        let seconds=0;
        for(const h of plan.charges){
            const d=h.at-progress;
            if(d<=0)continue;
            const horizon=h.exit===null?clip92((6000-d)/3000,0,1):clip92((progress-h.exit+11000)/10000,0,1);
            seconds+=h.seconds*horizon*clip92(d/100,0,1);
        }
        // Reconcile with the existing positive queue reserve, preserve the
        // original quote at departure and never increase the last few seconds.
        return Math.max(0,Math.min(210,base*.26,seconds)*clip92(progress/1200,0,1)*
            clip92((base-30)/90,0,1)-Math.max(0,observed));
    }
    function estimateFix(state,p){
        const {recent,queue,pressure,traffic}=state;
        const {route,sourceRoute,wall,base,meters,eligible,nearControl,progress,accuracy,speed,at,controls,steps}=p;
        const valid=eligible&&!p.interrupted&&!(p.snap>15);
        const context={progress,accuracy,speed,controls};
        const pace=recent.observe(route,wall,base,meters,valid,nearControl,context);
        const data={...context,route,at,base,meters,pace,eligible:valid,steps};
        const corridor=queue.observe({...data,at:wall});
        const original=paceAdjustment({...data,delay:corridor});
        const evidence={...data,eligible:valid&&!sourceRoute?.offline,delay:original};
        const reserve=pressure.observe(evidence);
        const observed=traffic.observe({...evidence,reserve,sourceRoute});
        const plan=valid&&Number.isFinite(meters)&&meters>50&&Number.isFinite(progress)&&progress>=0&&
            accuracy>0&&accuracy<=25&&Number.isFinite(base)&&base>0?peakPlan(sourceRoute):null;
        const share=plan?clip92(meters/sourceRoute.distanceMeters,0,1)*clip92((meters-50)/200,0,1):0;
        // Use only the unpaid part. Never turn a measured recovery into
        // a new slowdown or feed the departure allowance into pace learning.
        // The first matched fix must agree with the quote for the *new*
        // geometry. Hand its ordinary allowance to the rolling model over
        // the first 150 m, never copying a previous leg's queue.
        const start=plan?clip92(1-progress/150,0,1):0;
        const target=plan?Math.min((base+plan.ordinary*start)*.1,plan.extra*share)+plan.ordinary*start:0;
        const prior=plan&&observed>=0&&!traffic.state?.()?.release?Math.max(0,target-observed):0;
        const late=valid&&accuracy>0&&accuracy<=25?lateSignals(sourceRoute,controls,progress,base,observed+prior):0;
        const delay=observed+prior+late;
        return {pace,corridor,original,reserve,observed,prior,late,delay,seconds:Math.max(30,base+delay)};
    }
    // Project only the excess of repeated *distinct* approaches onto the
    // near part of this corridor. Expire by both distance and clock time.
    function linkQueue(p,events,approach,slow,steady){
        if(!p.eligible||!p.controls?.length||steady>=20||p.base<180||p.meters<400)return 0;
        const near=events.filter(e=>p.progress-e.at<900&&p.at-e.end<=180000&&e.wait>=10);
        if(approach?.wait>=10)near.push({...approach,end:p.at});
        if(near.length<2||near.at(-1).at-near[0].at<48)return 0;
        const stalled=near.filter(e=>e.wait>=Math.max(75,e.expected*3)).at(-1);
        if(!stalled)return 0;
        let count=0,last=-Infinity;
        for(const h of p.controls){
            if(h.kind!=='signal'||h.at<=p.progress+8||h.at-last<48||h.measured||h.samples>0||h.typical)continue;
            if(h.at>p.progress+1400)break;
            count++;last=h.at;
        }
        const age=clip92((180-(p.at-stalled.end)/1000)/90,0,1);
        const distance=clip92((900-p.progress+stalled.at)/500,0,1);
        const support=clip92((slow+10)/30,0,1)*clip92((20-steady)/12,0,1);
        return Math.min(180,count*45,p.base*.32,(stalled.wait-stalled.expected)*2)*Math.min(age,distance)*support;
    }
    function congestion(){
        let last,approach,events,flow,steady,release,slow,cache,output,clearStart,discharged,plan,planFor,confidence;
        function reset(){
            last=approach=clearStart=plan=planFor=null;confidence=1;events=[];flow=steady=slow=0;release=discharged=false;cache={};output=0;
        }
        reset();
        function observe(p){
            const original=p.delay+p.reserve;
            if(!p.eligible||!p.route||!(p.accuracy>0&&p.accuracy<=25)||
                ![p.progress,p.base,p.speed,p.at,p.meters,original].every(Number.isFinite)){
                reset();return original;
            }
            if(last&&(p.route!==last.route||p.at<last.at||p.at-last.at>12000||
               p.progress<last.progress-10||p.progress-last.progress>(p.at-last.at)*.045+25))reset();
            const dt=last?(p.at-last.at)/1000:0,move=last?p.progress-last.progress:0;
            if(last&&dt<.45)return output;
            const continuous=dt>0&&dt<=4&&move>=-5&&p.accuracy<=20&&last.accuracy<=20;
            let next=null;
            for(const c of p.controls||[])if(c.kind==='signal'&&c.at>=p.progress-8){next=c;break;}
            if(!continuous){flow=steady=slow=0;approach=clearStart=null;release=discharged=false;}
            else{
                flow=p.speed>=24&&move>=dt*4?flow+dt:0;
                steady=p.speed>=18&&move>=dt*4?steady+dt:0;
                slow=p.speed<15?Math.min(180,slow+dt):Math.max(0,slow-2*dt);
                if(flow>=9){release=true;slow=0;}
                // One reliably crossed light plus sustained urban motion is
                // enough to clear residual queues on a long block. A gap,
                // idle fix or mere GPS speed spike cannot qualify.
                if(steady>=45){release=true;if(clearStart)discharged=true;events.length=0;}
                if(flow>=35)events.length=0;
                if(slow>=10){release=discharged=false;clearStart=null;}
                if(approach&&approach.at!==next?.at){
                    if(p.progress>=approach.at&&approach.wait>0&&flow<35)
                        events.push({...approach,end:p.at});
                    // Moderate urban motion may never sustain 24 km/h. Two
                    // distinct, continuously tracked no-wait crossings can
                    // retire a stale queue without waiting for highway speed.
                    // No inference about the real signal phase is needed.
                    if(p.progress>=approach.at&&approach.at-approach.start>=45&&
                        approach.wait<3&&p.speed>=15&&move>=dt*3){
                        clearStart??={m:approach.at,t:p.at};
                        const span=approach.at-clearStart.m;
                        if(span>=150&&p.at>clearStart.t&&span*3600/(p.at-clearStart.t)>=18){
                            events.length=0;release=discharged=true;slow=0;
                        }
                    }else{clearStart=null;discharged=false;}
                    approach=null;
                }
                if(next&&next.at-p.progress<=220&&p.progress>=50){
                    approach??={at:next.at,start:p.progress,wait:0,expected:next.seconds||15};
                    // Count only time in excess of rolling through at 15 km/h.
                    if(last.speed<15&&p.speed<15)
                        approach.wait+=dt*clip92(1-Math.max(0,move)/dt*3.6/15,0,1);
                }
            }
            while(events.length&&p.at-events[0].end>360000)events.shift();
            const stops=events.filter(e=>e.wait>=10);
            const queued=approach?.wait||0;
            const local=queued>12&&slow>8?Math.min(45,Math.max(0,queued-approach.expected)*.5):0;
            const density=junctionReserve({...p,suspendLink:release||stops.length<2||slow<10});
            const loss=stops.reduce((sum,e)=>sum+clip92(e.wait-e.expected,0,60),0);
            const fade=clip92((p.base-90)/300,0,1);
            // A short burst of speed between two lights is not the end of a
            // corridor queue. Carry only excess waits supported by separate
            // approaches, and expire them by age, progress or sustained flow.
            const tail=stops.at(-1);
            const repeated=stops.length>=2&&stops.some(e=>e.wait>=60)&&loss>=45;
            // Steady urban progress can retire a queue without ever reaching
            // 24 km/h. Don't revive an old approach on the next stop.
            const memory=repeated?Math.min(1,clip92((240-(p.at-tail.end)/1000)/120,0,1),
                clip92((1200-p.progress+tail.at)/600,0,1),clip92((35-flow)/15,0,1),
                clip92((45-steady)/25,0,1)):0;
            const nearby=(p.controls||[]).filter(h=>h.kind==='signal'&&h.at>p.progress&&h.at-p.progress<1800).length;
            const downstream=stops.length>=2?Math.min(110,p.base*.20,nearby*Math.min(18,loss/(stops.length+1)))*
                clip92((300-(p.at-stops.at(-1).end)/1000)/180,0,1)*fade:0;
            // A local stop must not scale up the entire remaining trip. Hold
            // the excess down until independent slow fixes establish a new queue.
            const cap=Math.min(p.base*.18,Math.max(0,p.meters-60)*.035,Math.max(15,slow*1.4));
            const free=discharged?1:Math.max(release?clip92((flow-5)/10,.65,1):0,clip92((steady-20)/25,0,1));
            const corridor=Math.max(0,Math.min(next||slow>0?cap:Infinity,original))*(1-free);
            // Clearing an observed queue does not guarantee green lights
            // downstream. Keep the ordinary spacing prior in place.
            // Reuse the departure clock only on this same eligible leg.
            // Remove already passed queues and retire the unobserved part
            // with confirmed progress. Never reinstate it after a new stop.
            const source=p.sourceRoute??p.route;
            if(planFor!==source){
                planFor=source;plan=arterialPlan(source);
                // A restored late fix must not restart a departure reserve.
                confidence=clip92(1-p.progress/2400,0,1);
            }
            let arterial=0;
            if(plan){
                if(discharged)confidence=0;
                else if(continuous&&move>0)confidence=Math.max(0,confidence-move/(flow>=9?500:2400));
                const left=plan.charges.reduce((s,h)=>s+(h.at>p.progress?h.w:0),0);
                arterial=Math.min(p.base*.20,plan.seconds*confidence*left/plan.weight);
            }
            const allowanceSec=allowance(p.base,remainingCycles(p.steps,p.progress));
            const prior=Math.max(density,arterial,Math.min(p.reserve,allowanceSec)*(1-free));
            const spillback=nearby?Math.min(p.base*.22,120,loss*1.5)*memory*fade:0;
            const junction=Math.max(local*(1-free),downstream*(1-free),spillback);
            const link=discharged?0:linkQueue(p,events,approach,slow,steady);
            // Spend a portion of the cycle reserve while stopped on the final
            // approach. Never subtract it from the road clock or stack it with
            // a loaded arterial plan. After discharge retain half the ordinary
            // reserve because crossing one queue says little about later lights.
            const paid=next&&next.at-p.progress<=45&&p.speed<15&&!plan?Math.min(queued,next.seconds||0,allowanceSec):0;
            const target=Math.max((discharged&&!plan?prior*.5:prior)-paid,junction,corridor,link,0);
            const gain=original<0&&slow<8&&!target?original:0;
            const goal=Math.max(0,Math.min(target,Math.max(link,p.base*.25)))*clip92((p.meters-50)/200,0,1)+gain;
            output=!last||p.meters<=50?goal:output+clip92(goal-output,-(release?14:5)*dt,3*dt);
            cache={link,approach:next,wait:queued,local,downstream,spillback,density,arterial,flow,slow,release,discharged,
                signalCount:stops.length,prior,junction,corridor,gain,smoothing:output-goal,
                applied:output,queueCost:Math.min(Math.max(0,output-prior),Math.max(link,local*(1-free)))};
            last=p;
            return output;
        }
        return {observe,reset,state:()=>cache};
    }
    // Signed seconds, mutually exclusive; add to baseSec to reconstruct HUD.
    // Context is explanatory only. No approach coordinates or history keys.
    function contributions(base,hud,delta,pace,extra,p){
        if(!p?.traffic||![base,hud,delta,pace,extra,p.personal,p.corridor,p.original,p.reserve].every(Number.isFinite))return;
        const q=p.traffic,round=n=>Math.round(n*10)/10;
        const parts={personal:p.personal,pace,corridor:p.corridor-pace,paceLimit:p.original-p.corridor,
            signals:p.reserve,queuePolicy:delta-p.original-p.reserve-(p.prior||0)-(p.late||0),...(p.late>0?{lateSignals:p.late}:{}),otherLegs:extra,
            ...(p.prior>0?{peak:p.prior}:{}),
            minimum:hud-base-p.personal-delta-extra};
        return {seconds:Object.fromEntries(Object.entries(parts).map(([k,v])=>[k,round(v)])),
            observedWaitSec:round(q.wait||0),rollingSec:round(q.slow||0),flowSec:round(q.flow||0),
            release:!!q.release,approachM:Number.isFinite(q.approach?.at)?round(q.approach.at):null,
            linkSec:round(q.link||0),currentSec:round(q.local||0),downstreamSec:round(q.downstream||0),spillbackSec:round(q.spillback||0),densitySec:round(q.density||0)};
    }
    return {lateSignals,approachPlan,interval,queueClock,linkQueue,estimateFix,arterialPlan,tracker,passages,corridor,scenario,remainingCycles,allowance,paceAdjustment,signalPressure,junctionReserve,departureReserve,peakPlan,passage,passageScale,congestion,contributions};
});
