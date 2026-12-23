/* Offline, chronological replay. Results are process checks, not independent validation.
 * No GPS coordinates, absolute times or trip identifiers are emitted.
 */
'use strict';
global.SolarPhysics=require('../js/solar-physics');
global.RoutePresentation=require('../js/route-presentation');
const motion=require('../js/glare-motion');
global.ShadeExposure=require('../js/shade-exposure');
function replay(rows,engine=motion,vehicle=null){
    const tracker=engine.create();
    return rows.map(r=>{
        const p=r.live;
        if(!r.valid||r.resumed||!Number.isFinite(p?.sunAzimuth)||!Number.isFinite(p?.heading)||
            !Number.isFinite(p?.risk)||!Number.isFinite(r.progress)){
            tracker.reset();return null;
        }
        const sun={azimuth:p.sunAzimuth,altitude:p.sunAltitude};
        const irradiance={dni:p.dni,model:p.weather,weather:{volatile:p.volatile??p.beam?.volatile}};
        const segment={...global.SolarPhysics.drivingGlare(p.heading,sun,irradiance,p.occlusion),
            heading:p.heading,roadPitch:p.pitch,glareRisk:p.risk,sunAltitude:sun.altitude,sunAzimuth:sun.azimuth,
            irradiance,occlusionRatio:p.occlusion,shadeSource:p.source,shadeFresh:p.shadeFresh,
            shadeBoundary:p.boundary??(!p.evidence&&p.risk>.45)};
        const saved=r.motion?.input;
        if(saved?.segment)Object.assign(segment,saved.segment);
        return tracker.evaluate(segment,{at:r.at,vehicle,speed:r.speed,accuracy:r.accuracy,heading:r.heading,
            route:r.route,progress:r.progress,snap:r.snapDistance,...saved?.fix},saved?.preview);
    });
}
function windows(rows,marks){
    const after=replay(rows);
    return marks.map(m=>{
        if(m.seq==null||!rows[m.seq])return {linked:false};
        const sample=rows[m.seq],r=after[m.seq],p=sample.live;
        const span=rows.filter(x=>x.route===sample.route&&Math.abs(x.at-m.at)<=15000&&x.valid);
        return {linked:true,seq:m.seq,judgement:sample.glare??null,eligible:p?.evidence===true,
            baseline:p?.risk,screen:sample.screenRisk,warning:sample.warningRisk,logged:sample.motion,
            replay:r?{score:+r.risk.toFixed(4),reason:r.motion.reason,warning:r.warningRisk>.45,cue:r.cue}:null,
            window:{samples:span.length,fromMs:span[0]?.at-m.at,toMs:span.at(-1)?.at-m.at,
                alerts:span.filter(x=>x.warningRisk>.45).length,
                cues:span.filter(x=>x.motion?.cue).length,
                gradeSamples:span.filter(x=>Number.isFinite(x.live?.gradeDeg)).length,
                gaps:span.filter((x,i)=>i>0&&(x.resumed||x.at-span[i-1].at>4000||x.seq!==span[i-1].seq+1)).length}};
    });
}
module.exports={replay,windows};
if(require.main===module){
    const {decode}=require('./analyze-validation.cjs');
    const {rows,session}=decode(require('node:fs').readFileSync(process.argv[2]));
    const predictions=replay(rows);
    console.log(JSON.stringify({samples:rows.length,originalWarningSamples:rows.filter(x=>x.warningRisk>.45).length,
        turnPromotions:predictions.filter(r=>r?.motion.raised&&r.motion.base<=.45).length,
        visualSamples:predictions.filter(r=>r?.cue).length,marks:windows(rows,session.marks||[])},null,2));
}
