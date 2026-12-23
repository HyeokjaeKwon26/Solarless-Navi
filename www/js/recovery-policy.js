/* Select only verified provider candidates. Never fabricate a road connection. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.RecoveryPolicy=factory();})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    function profile(route){
        let meters=0,earlyUturns=0,turns=0;
        for(const s of route?.raw?.legs?.flatMap(l=>l.steps||[])||route?.routeSteps||[]){
            if(meters>500)break;
            const m=s.maneuver||{};
            if(m.modifier==='uturn'&&meters<=250)earlyUturns++;
            if(['turn','fork','end of road','on ramp','off ramp','roundabout'].includes(m.type))turns++;
            meters+=Math.max(0,Number(s.distance)||0);
        }
        return {earlyUturns,turns};
    }
    function choose(data,mode,budgetMinutes,glareMetrics,preferenceAllows=()=>true,assess){
        const original=data?.routes?.[mode]||data?.routes?.fastest;
        const rating=r=>assess?.(r)||{allowed:true,risk:0};
        const elevated=original&&rating(original).risk>=6;
        if(!original||(!profile(original).earlyUturns&&!elevated))return {route:original,reason:'preferred'};
        // Respect the selected sun preference: only improve its complexity when
        // sun metrics are comparable. For an early U-turn only, tolerate at
        // most 1 percentage point and 5 risk-weighted seconds of mild glare.
        const baseline=data.routes.fastest||original;
        const seconds=r=>r.passage?.durationSec??r.durationSec;
        const cap=Math.min(120,Math.max(0,Number(budgetMinutes)||0)*60);
        const forward=profile(original).earlyUturns>0&&mode==='glareFree';
        const originalGlare=mode==='glareFree'&&typeof glareMetrics==='function'&&original.analyzed?.segments?.length?glareMetrics(original.analyzed):null;
        const glareNotWorse=r=>{
            if(mode!=='glareFree')return true;
            if(!originalGlare||!r.analyzed?.segments?.length)return false;
            const candidate=glareMetrics(r.analyzed);
            return ['burden','strongSeconds','longestSeconds'].every(k=>Number.isFinite(candidate[k])&&Number.isFinite(originalGlare[k])&&candidate[k]<=originalGlare[k]+(forward&&k==='burden'?5:0));
        };
        const allowed=(data.routes.all||[]).filter(r=>r&&r!==original&&rating(r).allowed&&preferenceAllows(r)&&r.analyzed?.coordinates?.length>1&&!r.traffic?.blocked&&
            Number.isFinite(seconds(r))&&seconds(r)>0&&seconds(r)<=seconds(original)+cap&&seconds(r)<=seconds(baseline)+Math.max(0,Number(budgetMinutes)||0)*60&&
            !profile(r).earlyUturns&&(['fastest','simple'].includes(mode)||['heuristic','scene','hybrid-scene'].includes(r.analysisMode)&&r.analysisMode===original.analysisMode&&
                !!r.weatherMode&&r.weatherMode!=='unknown'&&r.weatherMode===original.weatherMode&&
                Number.isFinite(r.analyzed?.[mode==='shade'?'sunlitTimeSeconds':'avgGlareRisk'])&&
                Number.isFinite(original.analyzed?.[mode==='shade'?'sunlitTimeSeconds':'avgGlareRisk'])&&
                r.analyzed[mode==='shade'?'sunlitTimeSeconds':'avgGlareRisk']<=original.analyzed[mode==='shade'?'sunlitTimeSeconds':'avgGlareRisk']+(forward ? .01 : 0)&&
                glareNotWorse(r)));
        if(elevated&&!profile(original).earlyUturns){
            const score=r=>seconds(r)+rating(r).risk;
            const winner=allowed.filter(r=>rating(r).risk<rating(original).risk&&score(r)<score(original))
                .sort((a,b)=>score(a)-score(b))[0];
            return {route:winner||original,reason:winner?'lower-complexity':'preferred'};
        }
        allowed.sort((a,b)=>seconds(a)-seconds(b)||profile(a).turns-profile(b).turns);
        return {route:allowed[0]||original,reason:allowed.length?'forward-recovery':'uturn-required-by-candidates',extraSeconds:allowed.length?seconds(allowed[0])-seconds(original):0};
    }
    return {profile,choose};
});
