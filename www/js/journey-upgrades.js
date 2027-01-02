/* Bounded route preferences and itinerary/proposal validation. No data uploads. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./turn-effort'));else root.JourneyUpgrades=factory(root.TurnEffort);})(typeof window!=='undefined'?window:globalThis,function(effort){
    'use strict';
    const modes=['fastest','simple','glareFree','shade'];
    const budget=value=>value!==null&&value!==''&&Number(value)>=0&&Number(value)<=25?Number(value):5;
    // Rank on the clock the solar analysis used, including known queues and
    // learned corrections. Keep the unadjusted duration for progress/learning.
    const seconds=route=>route?.passage?.durationSec??route?.durationSec;
    const manualLimits=new WeakMap();
    function canChoose(base,road,minutes,quotedExtra=0){
        const best=seconds(base),candidate=seconds(road);
        if(!base||!road||road.traffic?.blocked||!Number.isFinite(best)||!(best>0)||
            !Number.isFinite(candidate)||candidate<best||!road.analyzed?.coordinates?.length)return false;
        // One explicitly confirmed near miss, never a new default.
        const cap=budget(minutes)*60;
        const manual=manualLimits.get(base);
        const extra=Math.max(candidate-best,quotedExtra);
        if(manual!==undefined){
            const short=best<=60;
            if(short&&extra>0&&!(road.tradeoff?.strongGlareSecondsSaved>0&&road.tradeoff?.glareCheck?.status==='stable'))return false;
            return extra<=Math.min(manual,best*.35,short?18:Infinity)+.001;
        }
        return extra<=Math.min(best*.35,Math.max(600,cap),cap+(cap?120:0))+.001;
    }
    function complexity(route){
        const steps=route?.raw?.legs?.flatMap(l=>l.steps||[])||route?.routeSteps||[];
        let turns=0,uturns=0,branches=0,rapidTurns=0,sharpTurns=0,narrowMeters=0,widthMeters=0,totalMeters=0;
        let weaves=0,maxSpan=0,exposed=0,avoided=0,burden=0,previous;
        let sinceAction=Infinity,known=steps.length>0&&steps.length<=10000,widthKnown=true;
        for(const s of steps.slice(0,10000)){
            const risk=effort?.assess(previous,s);
            if(risk){
                if(risk.weave){weaves++;maxSpan=Math.max(maxSpan,risk.span);}
                if(risk.exposed)exposed++;
                if(risk.avoided)avoided++;
                burden+=risk.score;
            }
            previous=s;
            const m=s.maneuver||{},action=['turn','end of road','roundabout','rotary','roundabout turn','fork','merge','on ramp','off ramp'].includes(m.type)||m.modifier==='uturn';
            if(!m.type)known=false;
            if(m.modifier==='uturn')uturns++;
            else if(['turn','end of road','roundabout','rotary','roundabout turn'].includes(m.type))turns++;
            if(['fork','merge','on ramp','off ramp'].includes(m.type))branches++;
            if(action){if(sinceAction<120)rapidTurns++;sinceAction=0;if(/^sharp (left|right)$/.test(m.modifier))sharpTurns++;}
            const distance=Number.isFinite(s.distance)&&s.distance>=0?s.distance:null;
            if(distance===null)widthKnown=false;
            sinceAction=distance===null?Infinity:sinceAction+distance;
            if(distance!==null){
                totalMeters+=distance;
                // Only explicit source tags: unnamed/residential is not evidence of width.
                const value=String(s.tags?.width??''),width=/^\d+(?:\.\d+)?(?: ?m)?$/.test(value)?Number.parseFloat(value):NaN;
                if(width>0&&width<=50){widthMeters+=distance;if(width<4)narrowMeters+=distance;}
            }
        }
        return {known,turns,uturns,branches,rapidTurns,sharpTurns,narrowMeters,widthCoverage:widthKnown&&totalMeters>0?widthMeters/totalMeters:0,
            weaves,maxSpan,exposed,avoided,burden,score:burden+turns+uturns*8+branches*2+rapidTurns*2+sharpTurns};
    }
    // Preference seconds for solar alternatives only. Never enter a clock
    // or use the absence of road-width metadata as evidence of a wide street.
    function friction(base,route){
        const a=complexity(base),b=complexity(route);
        if(!a.known||!b.known)return 0;
        const more=key=>Math.max(0,b[key]-a[key]);
        const width=a.widthCoverage>=.99&&b.widthCoverage>=.99?Math.min(15,more('narrowMeters')/20):0;
        return Math.min(75,30*more('uturns')+6*more('rapidTurns')+5*more('sharpTurns')+
            3*more('branches')+2*more('turns')+4*more('burden')+width);
    }
    function comfort(base,route,minutes){
        const a=complexity(base),b=complexity(route),extraSeconds=seconds(route)-seconds(base);
        const widthComparable=a.widthCoverage===1&&b.widthCoverage===1;
        const scoreSaved=a.score-b.score+(widthComparable?(a.narrowMeters-b.narrowMeters)/100:0);
        const cap=Math.min(budget(minutes)*60,120,Math.max(0,seconds(base)*.2),Math.max(0,scoreSaved)*30);
        return {eligible:a.known&&b.known&&b.uturns<=a.uturns&&scoreSaved>=1&&extraSeconds<=cap+.001,
            weavesSaved:a.weaves-b.weaves,scoreSaved,extraSeconds,turnsSaved:a.turns-b.turns,uturnsSaved:a.uturns-b.uturns,
            rapidTurnsSaved:a.rapidTurns-b.rapidTurns,sharpTurnsSaved:a.sharpTurns-b.sharpTurns,branchesSaved:a.branches-b.branches,
            narrowMetersSaved:widthComparable?a.narrowMeters-b.narrowMeters:null};
    }
    // Count only a short departure followed by a verified return to the
    // same road. Never stitch geometry or infer a traversable mainline.
    function connectorCount(route){
        const steps=route?.raw?.legs?.flatMap(l=>l.steps||[])||route?.routeSteps||[];
        let n=0;
        for(let i=1;i<steps.length;i++){
            const out=steps[i].maneuver;
            if(out?.type!=='off ramp')continue;
            let d=0;
            for(let j=i+1;j<Math.min(steps.length,i+5);j++){
                d+=steps[j-1].distance;
                if(!(d>=0&&d<=200))break;
                const back=steps[j],m=back.maneuver,prev=steps[i-1];
                if(!['merge','continue','on ramp'].includes(m?.type))continue;
                const aligned=Math.abs((m.bearing_after-out.bearing_before+540)%360-180)<=25;
                if(aligned&&((prev.ref&&prev.ref===back.ref)||(prev.name&&prev.name===back.name))){
                    n++;break;
                }
            }
        }
        return n;
    }
    function preference(routes,mode,minutes){
        const base=routes.fastest,original=routes[mode]||base;
        if(!base||original!==base||mode==='simple'||!base.isNight||base.traffic?.coverage>0||
            base.traffic?.blocked||!budget(minutes))return original;
        const cap=Math.min(60,seconds(base)*.03,budget(minutes)*60);
        const exits=connectorCount(base);
        let winner=base,best=0,effort;
        for(const r of routes.all||[]){
            if(r===base||!r?.isNight||!canChoose(base,r,minutes)||r.analyzed.coordinates.length<2||
                r.traffic?.coverage>0||!!base.offline!==!!r.offline||r.analysisMode!==base.analysisMode||
                (r.toll&&!base.toll)||r.analysisTier!==base.analysisTier||seconds(r)-seconds(base)>cap||!(r.distanceMeters>0))continue;
            const saved=base.distanceMeters-r.distanceMeters;
            const fewer=exits-connectorCount(r);
            if(fewer<0||!(saved>=Math.max(500,base.distanceMeters*.12)||fewer>0&&saved>=-100))continue;
            const other=complexity(r);
            effort??=complexity(base);
            if(!other.known||!effort.known||other.uturns>effort.uturns||other.weaves>effort.weaves)continue;
            const score=saved+fewer*500-(seconds(r)-seconds(base))*5;
            if(score>best){winner=r;best=score;}
        }
        return winner;
    }
    // Only consider routes already cleared by the weather, sensitivity, effort
    // and user-weight filters. Do not trade away a stronger/longer glare event.
    function nearBest(eligible,mode){
        const first=eligible[0];
        if(eligible.length<2)return first;
        const shade=mode==='shade',tier=first.tradeoff?.shadeCheck?.tier;
        const benefit=r=>{
            const t=r.tradeoff;
            if(!t)return NaN;
            if(!shade)return t.glareBurdenSaved+t.continuousGlareSecondsSaved;
            if(t.shadeCheck?.tier!==tier)return NaN;
            return tier?t.shadeCheck.marginSec:t.sunlitTimeReductionSec;
        };
        const gain=benefit(first);
        if(!(gain>0))return first;
        const comparable=eligible.filter(r=>Number.isFinite(benefit(r)));
        const peak=Math.max(...comparable.map(benefit));
        const best=comparable.find(r=>benefit(r)===peak);
        const choices=comparable.filter(r=>benefit(r)>=peak*.90&&
            (r===best||['strongGlareSecondsSaved','continuousGlareSecondsSaved'].every(k=>
                !Number.isFinite(best.tradeoff[k])||r.tradeoff[k]>=Math.min(0,best.tradeoff[k])))&&
            (r.tradeoff.frictionSec||0)<=(best.tradeoff.frictionSec||0));
        const pick=choices.reduce((a,r)=>seconds(r)<seconds(a)?r:a,best);
        // Keep a previously weighted winner if the substitution costs more time.
        return seconds(pick)<seconds(first)?pick:first;
    }
    function apply(data,minutes,options={}){
        if(!data?.routes?.fastest)return data;
        const routes=data.routes,base=routes.fastest,cap=budget(minutes)*60;
        if(options.policy==='auto'&&Number.isFinite(options.manualSec))manualLimits.set(base,options.manualSec);
        else manualLimits.delete(base);
        data.unboundedRoles ||= {glareFree:routes.glareFree,shade:routes.shade};
        const allowed=r=>r&&Number.isFinite(seconds(r))&&seconds(r)>0&&!r.traffic?.blocked&&seconds(r)<=seconds(base)+cap+.001;
        const candidates=[base,...(routes.all||[])].filter(allowed);
        const choices=candidates.filter(r=>r!==base).map(route=>({route,comparison:comfort(base,route,minutes)})).filter(x=>x.comparison.eligible);
        choices.sort((a,b)=>b.comparison.scoreSaved-a.comparison.scoreSaved||seconds(a.route)-seconds(b.route));
        routes.simple=choices[0]?.route||base;
        data.comfortChoice=choices[0]?.comparison||{eligible:false,extraSeconds:0,turnsSaved:0,uturnsSaved:0,rapidTurnsSaved:0,sharpTurnsSaved:0,narrowMetersSaved:null};
        for (const mode of ['glareFree','shade']) {
            const ranked = data.solarAlternatives?.[mode] || [data.unboundedRoles[mode]];
            const eligible=ranked.filter(allowed);
            routes[mode]=(options.policy==='auto'?nearBest(eligible,mode):eligible[0])||base;
        }
        data.preferenceBudgetMinutes=budget(minutes);
        return data;
    }
    function reorder(plan,from,to){
        const points=[plan.current,...plan.pending];
        if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<0||from>=points.length||to>=points.length)throw Error('INVALID_ORDER');
        const [point]=points.splice(from,1);points.splice(to,0,point);
        return {savedAt:Date.now(),current:points[0],pending:points.slice(1)};
    }
    function closureKey(traffic){return (traffic?.closures||[]).map(c=>`${c.source}:${c.id}:${c.name}`).sort().join('|');}
    function proposalCurrent(proposal,state,distance){
        return !!(proposal&&state.live&&state.realtime&&state.snapped&&!state.busy&&state.routeKey===proposal.routeKey&&state.destinationKey===proposal.destinationKey&&
            state.toll===proposal.toll&&state.mode===proposal.mode&&state.budget===proposal.budget&&
            state.now>=proposal.at&&state.now-proposal.at<=120000&&state.now-state.fixAt>=0&&state.now-state.fixAt<=10000&&
            Number.isFinite(state.accuracy)&&state.accuracy<=35&&state.position&&distance(proposal.start,state.position)<=50&&
            (!Number.isFinite(proposal.heading)||(Number.isFinite(state.heading)&&Math.abs(((state.heading-proposal.heading+540)%360)-180)<=60)));
    }
    // Each future leg is independent; stops take time that is deliberately not guessed.
    async function itinerary(points,first,request,inspect,isCurrent=()=>true){
        if(!Array.isArray(points)||points.length<2||points.length>10)throw Error('INVALID_TRIP');
        const legs=[];
        for(let i=1;i<points.length;i++){
            if(!isCurrent())throw Error('STALE_TRIP');
            const raw=i===1?first:await request(points[i-1].coords,points[i].coords);
            if(!raw||!Number.isFinite(raw.duration)||raw.duration<=0||!Number.isFinite(raw.distance)||raw.distance<=0||!Array.isArray(raw.geometry?.coordinates)||raw.geometry.coordinates.length<2)throw Error('INVALID_LEG');
            const dwell=i===points.length-1?0:Math.min(240,Math.max(0,Math.round(Number(points[i].dwell)||0)));
            legs.push({from:points[i-1].name,to:points[i].name,raw,dwell});
        }
        if(!isCurrent()||!await inspect(legs.map(l=>l.raw))||!isCurrent())throw Error('TRIP_UNVERIFIED');
        return {legs,dwell:legs.reduce((n,l)=>n+l.dwell,0),seconds:legs.reduce((n,l)=>n+l.raw.duration,0),meters:legs.reduce((n,l)=>n+l.raw.distance,0)};
    }
    return {seconds,nearBest,canChoose,connectorCount,preference,modes,budget,complexity,friction,comfort,apply,reorder,closureKey,proposalCurrent,itinerary};
});
