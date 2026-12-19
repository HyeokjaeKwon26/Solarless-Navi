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
    // A past exposure is only a short visual reminder. Neither uncertain
    // shade nor a stationary compass can start an exposure on their own.
    function braking(previous,last,s,fix,course){
        const {speed,at,route,progress,heading,accuracy,snap}=fix;
        if(!(Number.isFinite(speed)&&speed>=0&&speed<=160&&Number.isFinite(at)&&
            Number.isFinite(progress)&&angle(heading)&&angle(s.heading)&&accuracy>0&&accuracy<=15&&
            Number.isFinite(snap)&&snap>=0&&snap<=10&&daylight(s)&&s.sunAltitude<=12&&s.irradiance.dni>300&&
            s.irradiance.model==='OPEN_METEO_FORECAST'&&s.occlusionRatio!==1&&!s.shadeBoundary&&
            s.shadeSource!=='tunnel'&&s.shadeFresh!==false))return {};
        const continuous=previous&&previous.route===route&&at>previous.at&&at-previous.at<=2500&&
            progress>=previous.progress-3&&progress-previous.progress<=(at-previous.at)*.055+15&&
            Math.abs(delta(s.heading,previous.road))<=12;
        if(!continuous)last=null;
        const rel=delta(s.sunAzimuth,heading);
        const supported=clear(s)&&speed>=8&&Math.abs(rel)>=22&&Math.abs(rel)<=55&&
            course>=.09&&Math.abs(delta(s.heading,heading))<8;
        const sample={at,route,progress,heading,road:s.heading,speed,supported,side:rel<0?'left':'right'};
        if(continuous&&supported&&previous.supported&&sample.side===previous.side&&
            speed<previous.speed&&speed<=32)last=sample;
        if(last&&(at-last.at>5000||progress-last.progress>20||progress<last.progress||
            Math.abs(delta(s.heading,last.road))>=8||Math.abs(delta(heading,last.heading))>=10||
            sample.side!==last.side||speed>last.speed))last=null;
        return {sample,last,side:last&&at>last.at&&speed<=12&&speed<last.speed?last.side:null};
    }
    // Require two consistent measured yaw rates and a sun-facing turn.
    // The projected tangent is advisory only and has no effect on routing.
    function predictArc(segment,heading,yaw,elapsed,priorRate){
        const rate=yaw*1000/elapsed;
        if(!Number.isFinite(rate)||!Number.isFinite(priorRate)||priorRate*rate<=0||
            Math.min(Math.abs(rate),Math.abs(priorRate))<4||
            Math.max(Math.abs(rate),Math.abs(priorRate))>40||Math.abs(rate-priorRate)>14)return null;
        const gap=delta(segment.sunAzimuth,heading);
        const velocity=.65*rate+.35*priorRate;
        if(gap*velocity<=0||Math.abs(gap)>65||Math.abs(gap)<12)return null;
        const seconds=Math.min(1.8,Math.abs(gap/velocity));
        const h=heading+velocity*seconds;
        if(Math.abs(delta(segment.sunAzimuth,h))>18||direct(segment,h)<=.45)return null;
        return {side:velocity>0?'right':'left',seconds:Math.round(seconds*10)/10};
    }
    // Follow a short chain of real tangents. Small bends can bring the sun into
    // view without any one junction satisfying the signed-crossing test.
    function sweep(edges,index,fraction,speed,heading){
        if(!Number.isInteger(index)||!Number.isFinite(fraction)||!(speed>=8&&speed<=160)||!angle(heading))return null;
        let elapsed=0,prior=heading,turn=0;
        const start=edges?.[index];
        if(!daylight(start)||!angle(start.heading)||Math.abs(delta(start.heading,heading))>42||
            Math.abs(delta(start.sunAzimuth,heading))<20)return null;
        for(let i=index;i<Math.min(index+10,edges.length);i++){
            const s=edges[i];
            if(!daylight(s)||!clear(s)||!angle(s.heading)||s.shadeFresh===false||s.irradiance.weather?.volatile||
                s.irradiance.model!=='OPEN_METEO_FORECAST'||s.shadeTrial?.edge)break;
            if(i!==index){
                const step=delta(s.heading,prior);
                if(Math.abs(step)>100||Math.abs(step)>10&&turn*step<0)break;
                turn+=step;prior=s.heading;
                if(elapsed>=.5&&Math.abs(turn)>=15&&Math.abs(turn)<=100&&
                    Math.abs(delta(s.sunAzimuth,s.heading))<16&&direct(s,s.heading)>.45)
                    return {turn:turn<0?'left':'right',seconds:Math.round(10*elapsed)/10,sweep:true};
            }else prior=s.heading;
            let duration=s.segmentDurationSec;
            if(s.p1&&s.p2){
                const length=111195*Math.hypot(s.p2[0]-s.p1[0],(s.p2[1]-s.p1[1])*Math.cos(s.p1[0]*Math.PI/180));
                if(length>0)duration=3.6*length/speed;
            }
            if(!(duration>0))break;
            elapsed+=duration*(i===index?1-Math.min(1,Math.max(0,fraction)):1);
            if(elapsed>3)break;
        }
        return null;
    }
    function create(){
        let prev=null,sideSince=null,lastCue=null,brake={};
        function reset(){prev=sideSince=lastCue=null;brake={};}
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
            const cabin=eligible&&known&&fix.vehicle?.on?root.ShadeExposure?.cabin(fix.vehicle,heading,
                {azimuth:segment.sunAzimuth,altitude:segment.sunAltitude},segment.roadPitch??0):null;
            const clearFix=known&&eligible&&segment.shadeFresh!==false&&!segment.irradiance.weather?.volatile;
            const shielded=segment.occlusionRatio===1&&segment.shadeFresh!==false&&!segment.shadeBoundary;
            const shadedSince=shielded&&eligible?(continuous&&prev.shadedSince!=null?prev.shadedSince:at):null;
            const exposureMs=clearFix&&course>=.11&&continuous&&prev.lit?
                Math.min(30000,prev.exposureMs+(at-prev.at)):0;
            const exit=!!(clearFix&&continuous&&prev.shadedSince!=null&&at-prev.shadedSince>=1500&&
                Math.abs(delta(segment.sunAzimuth,heading))<=40&&course>.17&&
                (!cabin||cabin.blocked<.35));
            const evaluated=raised?{...segment,glareRisk:Math.max(base,course),peripheralGlare:false}:segment;
            const current=root.RoutePresentation.assessment(evaluated);
            const relative=eligible&&angle(segment.sunAzimuth)?delta(segment.sunAzimuth,heading):null;
            brake=braking(brake.sample,brake.last,segment,fix,course);
            const arc=known&&segment.shadeFresh!==false&&continuous&&prev.trusted&&at-prev.at>=400&&Math.abs(gap)<=65
                ?predictArc(segment,heading,yaw,at-prev.at,prev.rate):null;
            const oblique=known&&eligible&&segment.sunAltitude<=12&&segment.irradiance.dni>=300&&
                Math.abs(relative)>=22&&Math.abs(relative)<=46&&course>=.11;
            if(!continuous){sideSince=null;lastCue=null;}
            if(oblique)sideSince??=at;
            else sideSince=null;
            const side=oblique&&at-sideSince>=900?(relative<0?'left':'right'):null;
            let cue=null;
            if(known&&eligible&&!current.warningRisk){
                if(preview&&clearFix&&(!preview.sweep||continuous))cue='turn-'+preview.turn;
                else if(arc&&clearFix)cue='turn-'+arc.side;
                else if(exit)cue='shade-exit';
                else if(side&&clearFix&&(!cabin||cabin.blocked<.35))cue='side-'+side;
                else if(lastCue&&at-lastCue.at<=2500&&course>.09)cue='linger';
            }
            const held=!current.warningRisk&&!cue&&brake.side;
            if(held)cue='recent-'+held;
            if(current.warningRisk||side)lastCue={at};
            if(!known||!eligible)lastCue=null;
            prev=eligible?{at,heading,progress,route,shadedSince,exposureMs,lit:clearFix&&course>=.11,trusted:known&&segment.shadeFresh!==false,
                rate:continuous&&known&&segment.shadeFresh!==false&&prev.trusted&&at-prev.at>=400?yaw*1000/(at-prev.at):null}:null;
            return {...current,cue,side:evaluated.peripheralGlare,edge:evaluated.shadeBoundary,
                motion:{at,base,course,gap,rotating:!!rotating,raised,preview:preview?.seconds??arc?.seconds??null,
                    sweep:preview?.sweep||undefined,exposureMs,exit,cabin:cabin?{pane:cabin.pane,blocked:+cabin.blocked.toFixed(2)}:undefined,
                    arc:!!arc,holdMs:held?at-brake.last.at:null,
                    reason:raised?'turn':current.warningRisk?'direct':cue||(!clear(segment)?'shade-or-unknown':
                        segment.irradiance?.model!=='OPEN_METEO_FORECAST'?'weather':current.uncertain?'uncertain':'below')}};
        }
        return {evaluate,reset};
    }
    return {create,turns,crossing,ahead,sweep,delta};
});
