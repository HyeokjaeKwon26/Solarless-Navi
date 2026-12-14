/* Evaluate the gap between map bearings and the actual sweep of a turn.
 * Advisory cues never enter the voice channel or change a driver's labels. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.GlareMotion=api;
})(globalThis,function(root){
    'use strict';
    const delta=(a,b)=>((a-b)%360+540)%360-180;
    const angle=x=>Number.isFinite(x)&&x>=0&&x<=360;
    const clear=s=>s?.occlusionRatio===0&&!s.shadeBoundary&&s.shadeSource!=='tunnel';
    const daylight=s=>s?.sunAltitude>0&&s.sunAltitude<=20&&angle(s.sunAzimuth)&&s.irradiance?.dni>=250;
    function direct(s,h){
        const sun={azimuth:s.sunAzimuth,altitude:s.sunAltitude},pitchDeg=s.roadPitch??s.sceneOcclusion?.pitch;
        const value=angle=>root.SolarPhysics.disabilityGlare(h,sun,s.irradiance,s.occlusionRatio,
            {pitchDeg:angle}).normalizedPotential;
        // A downhill estimate alone cannot cancel a previously supported warning.
        return (s.terrainTrial||s.sceneOcclusion?.terrainTrial)&&pitchDeg>0?Math.max(value(0),value(pitchDeg)):value(0);
    }
    // Examine the signed arc (including north crossings), not a fictitious
    // line through the junction. A U-turn with unknown turn side is ambiguous.
    function crossing(a,b){
        if(!daylight(a)||!clear(a)||!clear(b)||!angle(a.heading)||!angle(b.heading))return 0;
        const turn=delta(b.heading,a.heading),gap=delta(a.sunAzimuth,a.heading);
        if(Math.abs(turn)<28||Math.abs(turn)>=175||gap/turn<=0||gap/turn>=1)return 0;
        const peak=direct(a,a.sunAzimuth);
        return peak>.45?peak:0;
    }
    function turns(segments){
        let count=0,cost=0,elapsed=0,last=-Infinity;
        for(let i=0;i+1<segments.length;i++){
            const a=segments[i],b=segments[i+1];
            elapsed+=Math.max(0,Number(a.segmentDurationSec)||0);
            if(elapsed-last<4)continue;
            const peak=crossing(a,b);
            if(!peak)continue;
            count++;last=elapsed;
            // Bound this tie-breaker. No extra time or exposure seconds are fabricated.
            cost+=Math.max(0,peak-Math.max(a.glareRisk||0,b.glareRisk||0))*3;
        }
        return {turnCount:count,turnCost:Math.min(12,cost)};
    }
    function ahead(edges,index,fraction,speed){
        if(!edges||!Number.isInteger(index)||speed<6||!Number.isFinite(fraction))return null;
        let seconds=0;
        for(let i=index;i<Math.min(edges.length-1,index+12);i++){
            const a=edges[i],b=edges[i+1],duration=a.segmentDurationSec;
            if(!(duration>0)||!clear(a)||a.irradiance?.model!=='OPEN_METEO_FORECAST')break;
            seconds+=duration*(i===index?1-Math.max(0,Math.min(fraction,1)):1);
            if(seconds>7)break;
            if(seconds>=.5&&b?.irradiance?.model==='OPEN_METEO_FORECAST'&&crossing(a,b))
                return {turn:delta(b.heading,a.heading)>0?'right':'left',seconds:Math.round(seconds)};
        }
        return null;
    }
    function create(){
        let prev=null,sideSince=null,lastCue=null;
        function reset(){prev=sideSince=lastCue=null;}
        function evaluate(segment,fix,preview=null){
            const {at,speed,accuracy,heading,route,progress}=fix;
            const eligible=Number.isFinite(at)&&Number.isFinite(speed)&&speed>=8&&speed<=160&&
                accuracy>0&&accuracy<=15&&angle(heading)&&angle(segment.heading)&&
                Number.isFinite(progress)&&Number.isFinite(fix.snap)&&fix.snap>=0&&fix.snap<=15;
            const gap=eligible?delta(heading,segment.heading):null;
            const continuous=eligible&&prev&&prev.route===route&&at>prev.at&&at-prev.at<=2500&&
                progress>=prev.progress-3&&progress-prev.progress<=(at-prev.at)*.055+15;
            const yaw=continuous?delta(heading,prev.heading):0;
            const rotating=continuous&&Math.abs(yaw)>=6&&Math.abs(yaw)<=48&&
                Math.abs(yaw)*1000/(at-prev.at)<=55&&Math.abs(gap)>=10&&Math.abs(gap)<=65;
            const known=daylight(segment)&&clear(segment)&&segment.irradiance.model==='OPEN_METEO_FORECAST';
            const base=segment.glareRisk;
            const course=known&&eligible?direct(segment,heading):null;
            // Do not substitute an inferred grade or a lateral glance for measured motion.
            const raised=!!(known&&rotating&&course>.45&&(course>base||segment.peripheralGlare));
            const evaluated=raised?{...segment,glareRisk:Math.max(base,course),peripheralGlare:false}:segment;
            const current=root.RoutePresentation.assessment(evaluated);
            const relative=eligible&&angle(segment.sunAzimuth)?delta(segment.sunAzimuth,heading):null;
            const oblique=known&&eligible&&segment.sunAltitude<=12&&segment.irradiance.dni>=300&&
                Math.abs(relative)>=22&&Math.abs(relative)<=46&&course>=.11;
            if(!continuous){sideSince=null;lastCue=null;}
            if(oblique)sideSince??=at;
            else sideSince=null;
            const side=oblique&&at-sideSince>=900?(relative<0?'left':'right'):null;
            let cue=null;
            if(known&&eligible&&!current.warningRisk){
                if(preview)cue='turn-'+preview.turn;
                else if(side)cue='side-'+side;
                else if(lastCue&&at-lastCue.at<=2500&&course>.09)cue='linger';
            }
            if(current.warningRisk||side)lastCue={at};
            if(!known||!eligible)lastCue=null;
            prev=eligible?{at,heading,progress,route}:null;
            return {...current,cue,side:evaluated.peripheralGlare,edge:evaluated.shadeBoundary,
                motion:{base,course,gap,rotating:!!rotating,raised,preview:preview?.seconds??null,
                    reason:raised?'turn':current.warningRisk?'direct':cue||(!clear(segment)?'shade-or-unknown':
                        segment.irradiance?.model!=='OPEN_METEO_FORECAST'?'weather':current.uncertain?'uncertain':'below')}};
        }
        return {evaluate,reset};
    }
    return {create,turns,crossing,ahead,delta};
});
