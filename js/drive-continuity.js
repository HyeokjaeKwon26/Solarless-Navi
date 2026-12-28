/* Trip-local evidence only. No place, position or stopping history is persisted. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory();
    else root.DriveContinuity=factory();
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const gap=(a,b)=>111195*Math.hypot(a.lat-b.lat,(a.lng-b.lng)*Math.cos(a.lat*Math.PI/180));
    function place(features,fix){
        let kind=null,nearest=40;
        for(const f of features||[]){
            const p=f.properties||f,g=f.geometry||(Number.isFinite(f.lng)?{type:'Point',coordinates:[f.lng,f.lat]}:null);
            if(g?.type!=='Point')continue;
            const tag=[p.class,p.subclass,p.amenity].find(k=>['fuel','parking','parking_entrance'].includes(k));
            if(!tag)continue;
            const d=gap(fix,{lng:g.coordinates[0],lat:g.coordinates[1]});
            if(d<nearest){nearest=d;kind=tag==='fuel'?'fuel':'parking';}
        }
        return kind;
    }

    // The first GPS course at a standstill may be a compass/default value.
    // Keep the verified approach as a routing hint only within its origin.
    function departure(coords,fix){
        if(fix.speedKmh>=8&&Number.isFinite(fix.heading))return fix.heading;
        if(!coords?.length||!(fix.accuracy>0&&fix.accuracy<=20))return null;
        const [lng,lat]=coords[0],from={lng,lat};
        if(!(gap(from,fix)<=20))return null;
        for(let i=1;i<Math.min(20,coords.length);i++){
            const [x,y]=coords[i];
            if(gap(from,{lng:x,lat:y})>=10)
                return (Math.atan2((x-lng)*Math.cos(lat*Math.PI/180),y-lat)*180/Math.PI+360)%360;
        }
        return null;
    }
    function create(){
        let last,approach,dwell,rest,leaving,releaseAt,poi,lastLookup,state;
        function reset(){
            last=approach=dwell=rest=leaving=releaseAt=poi=lastLookup=null;
            state={held:false};
        }
        reset();
        function observe(fix,candidate,env={}){
            const {timestamp:at,speedKmh:v,accuracy:a}=fix;
            const offset=candidate.rawDistanceMeters??candidate.distMeters;
            if(![fix.lat,fix.lng,at,v,a].every(Number.isFinite)||a<=0||a>25||v<0||last&&at<=last.timestamp)
                return {...state,enter:false,exit:false};
            const interrupted=last&&at-last.timestamp>5000;
            if(interrupted){approach=dwell=leaving=null;}
            last=fix;
            if(rest){
                const travel=gap(fix,rest.anchor);
                const backOnRoad=candidate.isSnapped&&offset<7&&v>=5;
                if(v>=8||backOnRoad||travel>85)leaving??=fix;
                else leaving=null;
                if(!leaving||at-leaving.timestamp<750||a>20||
                    !(travel>85||gap(fix,leaving)>1.2||backOnRoad&&v>=8)){
                    state={held:true,reason:rest.reason,since:rest.since};
                    return state;
                }
                const prior=rest;
                reset();last=fix;releaseAt=at;
                return state={held:false,exit:true,reason:prior.reason,since:prior.since,resuming:true};
            }
            state={held:false,resuming:releaseAt!==null&&at-releaseAt<25000};
            if(candidate.isSnapped&&offset<=6&&v>=8&&a<=12)approach=fix;
            if(state.resuming&&candidate.isSnapped&&offset<=7){releaseAt=null;state.resuming=false;}
            const progress=candidate.progressMeters??env.progress;
            const controlled=v<=4.5&&Number.isFinite(progress)&&(env.controls||[]).some(c=>
                ['signal','stop','all','yield'].includes(c.kind)&&c.at>=progress-18&&c.at<=progress+60);
            // Require lateral separation even beside a mapped fuel or parking POI.
            // Never infer a stop from duration alone, a bad fix or GPS silence.
            if(v>4.5||a>10||!(offset>=Math.max(9,a*1.65)&&offset<75)||controlled||
               env.queue||env.nearEnd||state.resuming||candidate.reason==='opposite-direction'){
                dwell=null;
                return state;
            }
            if(!dwell||gap(fix,dwell)>15)dwell=fix;
            const elapsed=at-dwell.timestamp;
            if(elapsed<6000)return state;
            if(!lastLookup||at-lastLookup.timestamp>=20000||gap(fix,lastLookup)>25){
                lastLookup=fix;poi=env.lookup?.(fix)||null;
            }
            const mapped=poi||(env.service?'access':null);
            const pulledOff=approach&&at-approach.timestamp<=45000&&gap(approach,fix)>=10&&offset>=12;
            if(!(mapped||pulledOff&&elapsed>=10000))return state;
            rest={anchor:fix,since:dwell.timestamp,reason:mapped||'off-road-dwell'};
            return state={held:true,enter:true,reason:rest.reason,since:rest.since};
        }
        return {reset,observe,status:()=>state};
    }
    function context(snap,nearby,stop){
        const round=n=>Number.isFinite(n)?Math.round(n*10)/10:null;
        return {reason:snap.reason,offsetM:round(snap.rawDistanceMeters),match:snap.evidence?.reason,
            candidates:snap.evidence?.candidates||[],nearby:nearby?.status||'unavailable',
            paths:nearby?.paths?.length||0,pathMarginM:nearby?.margin??null,
            pathAgrees:nearby?.paths?.length?nearby.preferred===nearby.way:null,resolved:!!nearby?.resolved,
            noisy:!!nearby?.motion?.active,markerShiftM:round(snap.marker?.offset),
            roads:(nearby?.candidates||[]).slice(0,3).map(c=>({kind:c.kind,distanceM:round(c.distance),
                angle:round(c.difference),score:round(c.score),connected:c.connected})),
            stop:stop?.held?stop.reason:null,resuming:!!stop?.resuming,skipToM:round(snap.skipTo)};
    }
    return {create,place,departure,context};
});
