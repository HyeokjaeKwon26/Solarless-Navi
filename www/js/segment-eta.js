/* Opt-in, bounded local observations of complete directed road steps. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory(require('./navigation-guidance'));else root.SegmentEta=factory(root.NavigationGuidance);})(typeof window!=='undefined'?window:globalThis,function(guidance){
    'use strict';
    const KEY='solarless_eta_segments_v1',TTL=90*86400000,LIMIT=600,cache=new WeakMap();
    const distance=(a,b)=>Math.hypot((b[0]-a[0])*Math.cos((a[1]+b[1])*Math.PI/360),b[1]-a[1])*111195;
    const median=v=>{const a=v.slice().sort((x,y)=>x-y);return a[Math.floor(a.length/2)];};
    const slot=at=>{const d=new Date(at);return `${d.getDay()}:${Math.floor(d.getHours()/2)}:${d.getTimezoneOffset()}`;};
    function segments(route){
        if(!route?.analyzed?.coordinates||!route.raw?.legs)return [];
        if(cache.has(route))return cache.get(route);
        const model=guidance.model(route),out=[];let cursor=0,index=0;
        for(const leg of route.raw.legs)for(const step of leg.steps||[]){
            const coords=step.geometry?.coordinates,adjusted=route.controlSeconds>0||route.timeBreakdown?.roadSec>0||route.timeBreakdown?.turnSec>0?route.routeSteps?.[index]?.duration:null;
            index++;
            const base=adjusted??step.duration;
            if(!Array.isArray(coords)||coords.length<2||coords.length>2000||!(base>=10&&base<3600)||!coords.every(p=>p?.length>=2&&p.slice(0,2).every(Number.isFinite)))continue;
            const locate=(p,from)=>{for(let i=from;i<model.coordinates.length;i++)if(distance(p,model.coordinates[i])<2)return i;return -1;};
            const first=locate(coords[0],cursor),last=first<0?-1:locate(coords.at(-1),first+1);if(first<0||last<0)continue;cursor=last;
            const start=model.cumulative[first],end=model.cumulative[last];if(end-start<100||end-start>5000)continue;
            // Every coordinate and its direction participates; a parallel road cannot borrow this history.
            const priced=route.routeSteps?.[index-1];
            const prefix=priced?.priorDelta||priced?.typicalDelta?'road-v4|':
                adjusted>step.duration?(route.timeBreakdown?'road-v3|':'control-v1|'):'';
            let a=2166136261,b=5381;const identity=prefix+(step.name||'')+'|'+(step.ref||'')+'|'+coords.map(p=>p.slice(0,2).map(n=>n.toFixed(5)).join(',')).join(';');
            for(const c of identity){a=Math.imul(a^c.charCodeAt(0),16777619);b=Math.imul(b,33)^c.charCodeAt(0);}
            out.push({key:`${coords.length}:${a>>>0}:${b>>>0}`,start,end,base,index:index-1});
        }
        cache.set(route,out);return out;
    }
    function valid(r,now){return r&&typeof r.key==='string'&&r.key.length<100&&typeof r.slot==='string'&&r.slot.length<40&&Number.isFinite(r.trip)&&Number.isFinite(r.at)&&now>=r.at&&now-r.at<=TTL&&Number.isFinite(r.base)&&r.base>=10&&r.base<=3600&&Number.isFinite(r.actual)&&r.actual/r.base>=.5&&r.actual/r.base<=3;}
    // Broaden the weekday only after testing on later, independent driving days.
    // Old rows already carry the local two-hour slot and UTC offset.
    function weekdayEstimate(rows, at) {
        if(rows.length<6)return null;
        const [weekday, band, offset] = slot(at).split(':');
        if (+weekday === 0 || +weekday === 6) return null;
        const days = new Map();
        for (const r of rows) {
            const [day, period, zone] = r.slot.split(':');
            if (!(+day >= 1 && +day <= 5) || band !== period || zone !== offset) continue;
            const date = Math.floor((r.at - Number(offset)*60000) / 86400000);
            if (!days.has(date)) days.set(date, {day, ratios:[]});
            days.get(date).ratios.push(r.actual/r.base);
        }
        if (days.size < 6) return null;
        const samples = [...days].sort((a,b)=>a[0]-b[0]).map(([,d])=>({day:d.day, ratio:median(d.ratios)}));
        if (new Set(samples.map(s=>s.day)).size < 3) return null;
        const train = samples.slice(0,-2).map(s=>s.ratio), held = samples.slice(-2);
        const factor = Math.max(.85, Math.min(1.3, median(train)));
        if (Math.abs(factor-1) < .03 || median(train.map(r=>Math.abs(r-factor))) > .15) return null;
        const error = (sample, f) => sample.reduce((sum,s)=>sum+Math.abs(s.ratio-f),0);
        const improves = group => error(group,factor) < .9 * error(group,1);
        if (!improves(held) || held.some(s=>Math.abs(s.ratio-factor)>Math.abs(s.ratio-1))) return null;
        const target = samples.filter(s=>s.day===weekday);
        if (target.length && !improves(target)) return null;
        const ordered = samples.map(s=>s.ratio).sort((a,b)=>a-b);
        return {basis:'weekdays',factor,count:days.size,low:Math.min(factor,ordered[Math.floor((ordered.length-1)*.1)]),
            high:Math.max(factor,ordered[Math.ceil((ordered.length-1)*.9)])};
    }

    function profile(rows,route,at){
        const parts=[];
        // A later road may fall in a different time slot from departure.
        const byKey=new Map();
        for(const row of rows)if(valid(row,at)){
            if(!byKey.has(row.key))byKey.set(row.key,[]);
            byKey.get(row.key).push(row);
        }
        const total=route?.analyzed?.coordinates?guidance.model(route).total||1:1;
        let adjustment = 0;
        const starts=[];
        let elapsed=0;
        for(const step of route?.routeSteps||[]){
            starts.push(elapsed);elapsed+=Math.max(0,Number(step.duration)||0);
        }
        for(const s of segments(route)){
            const fraction=elapsed>0&&Number.isFinite(starts[s.index])?
                starts[s.index]/elapsed:s.start/total;
            const pass=at+1000*((route?.durationSec||0)*fraction+adjustment);
            const seen=new Set(),observations=(byKey.get(s.key)||[]).filter(r=>r.slot===slot(pass)).sort((a,b)=>b.at-a.at).filter(r=>{const day=Math.floor((r.at-new Date(r.at).getTimezoneOffset()*60000)/86400000);
                if(seen.has(day)||seen.has('trip:'+r.trip))return false;
                seen.add(day);seen.add('trip:'+r.trip);return true;});
            if(observations.length<5) {
                const pooled = weekdayEstimate(byKey.get(s.key)||[], pass);
                if (pooled) {
                    parts.push({...s,...pooled});
                    adjustment += s.base*(pooled.factor-1);
                }
                continue;
            }
            const held=observations.slice(0,2),train=observations.slice(2),ratios=train.map(r=>r.actual/r.base),factor=Math.max(.8,Math.min(1.5,median(ratios)));
            const baseline=held.reduce((sum,r)=>sum+Math.abs(r.actual-r.base),0),corrected=held.reduce((sum,r)=>sum+Math.abs(r.actual-r.base*factor),0);
            if(held.some(r=>Math.abs(r.actual-r.base*factor)>Math.abs(r.actual-r.base))||corrected>=baseline*.9||median(ratios.map(v=>Math.abs(v-factor)))>.25||Math.abs(factor-1)<.03)continue;
            const factors=observations.map(r=>r.actual/r.base).sort((a,b)=>a-b);
            adjustment += s.base*(factor-1);
            parts.push({...s,factor,count:observations.length,low:Math.min(factor,factors[Math.floor((factors.length-1)*.1)]),high:Math.max(factor,factors[Math.ceil((factors.length-1)*.9)])});
        }
        const remaining=(progress,base,field='factor')=>{
            if(!(base>0)||!Number.isFinite(progress))return 1;
            const delta=parts.reduce((sum,s)=>sum+s.base*(s[field]-1)*Math.max(0,Math.min(1,(s.end-progress)/(s.end-s.start))),0);
            return Math.max(.8,Math.min(1.5,1+delta/base));
        };
        const stepDurations=parts.length&&route?.routeSteps?.map(s=>s.duration);
        if(stepDurations)for(const s of parts){
            if(stepDurations[s.index]>0)stepDurations[s.index]*=s.factor;
        }
        return {factor:remaining(0,route?.durationSec),basis:parts.some(p=>p.basis==='weekdays')?'weekdays':'exact',count:parts.length?Math.min(...parts.map(s=>s.count)):0,applied:parts.length>0,segmentCount:parts.length,remainingFactor:remaining,
            ...(stepDurations?{stepDurations}:{}),
            remainingRange:(p,b)=>parts.some(s=>s.end>p)?{lowFactor:remaining(p,b,'low'),highFactor:remaining(p,b,'high'),count:Math.min(...parts.filter(s=>s.end>p).map(s=>s.count)),segments:true}:null};
    }
    function create(storage,clock=()=>Date.now()){
        let rows=[],session=null;
        try{const value=JSON.parse(storage.getItem(KEY));if(Array.isArray(value)){rows=value.filter(r=>valid(r,clock())).slice(-LIMIT);if(rows.length!==value.length)storage.setItem(KEY,JSON.stringify(rows));}}catch{}
        function save(){rows=rows.filter(r=>valid(r,clock())).slice(-LIMIT);try{storage.setItem(KEY,JSON.stringify(rows));}catch{}}
        return {get count(){return rows.filter(r=>valid(r,clock())).length;},estimate:(route,at)=>profile(rows,route,at??clock()),clear(){storage.setItem(KEY,'[]');rows=[];session=null;},cancel(){session=null;},
            start(route,tripId){session={route,trip:Number.isFinite(tripId)?tripId:clock(),parts:segments(route),previous:null,active:null};},
            sample(route,fix){
                if(!session)return;
                if(session.route!==route && (!session.route.raw?.geometry?.coordinates ||
                    session.route.raw.geometry.coordinates!==route?.raw?.geometry?.coordinates))return;
                const s=session,p=fix.progressMeters,now=clock(),at=fix.timestamp;
                if(!fix.isSnapped||!Number.isFinite(p)||!Number.isFinite(at)||Math.abs(now-at)>10000){s.active=null;s.previous=null;return;}
                const prev=s.previous;s.previous={p,at};
                if(!prev||at<=prev.at||at-prev.at>15000||p<prev.p-5){s.active=null;return;}
                const crossing=position=>prev.at+(at-prev.at)*Math.max(0,Math.min(1,(position-prev.p)/Math.max(.001,p-prev.p)));
                if(s.active){
                    const active=s.active;
                    if(fix.speedKmh<3){active.stoppedAt??=at;const atControl=route.controls?.some(h=>h.at>=p-5&&h.at-p<50);
                        if(at-active.stoppedAt>(atControl?120000:60000))active.invalid=true;}else active.stoppedAt=null;
                    if(p>=active.part.end){
                        const row={key:active.part.key,slot:slot(active.at),trip:s.trip,at:active.at,base:active.part.base,actual:(crossing(active.part.end)-active.at)/1000};
                        if(!active.invalid&&valid(row,now)){rows.push(row);save();}s.active=null;
                    }
                }
                if(!s.active){const part=s.parts.find(v=>prev.p<=v.start&&p>=v.start&&p<v.end);if(part)s.active={part,at:crossing(part.start),stoppedAt:null,invalid:false};}
            }};
    }
    return {KEY,segments,profile,valid,create,weekdayEstimate};
});
