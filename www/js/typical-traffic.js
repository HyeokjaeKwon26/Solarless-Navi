/* Directional historical times, distinct from PublicTraffic's live observations.
 * Only city/state-wide queries leave the device. Empty or stale data is neutral. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(globalThis,require('./public-traffic'));
    else root.TypicalTraffic=factory(root,root.PublicTraffic);
})(typeof window!=='undefined'?window:globalThis,function(root,geo){
    'use strict';
    const MA='https://services1.arcgis.com/ceiitspzDAHrdGO1/arcgis/rest/services/MassDOT_Corridors_and_API_Service_Update/FeatureServer';
    const NY='https://data.cityofnewyork.us/resource/i4gi-tjb9.json';
    const day=86400000, regions={ma:[-73.6,41.2,-69.8,43],ny:[-74.3,40.45,-73.65,40.95]};
    const cache=new Map(),pending=new Map();
    let revision=0,formatter;
    const inside=(p,b)=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&
        p[0]>=b[0]&&p[0]<=b[2]&&p[1]>=b[1]&&p[1]<=b[3];
    const available=(key,now)=>{const v=cache.get(key);return v&&now>=v.start&&now<v.end?v.data:null;};
    async function cached(key,ttl,load){
        const now=Date.now(),hit=available(key,now);
        if(hit!==null)return hit;
        if(pending.has(key))return pending.get(key);
        if(pending.size>=8)return [];
        const request=Promise.resolve().then(load).catch(()=>[]).then(data=>{
            cache.delete(key);
            if(cache.size>=10)cache.delete(cache.keys().next().value);
            cache.set(key,{start:now,end:now+(data.length?ttl:300000),data});
            if(data.length&&key!=='ma:edit'&&key!=='ma:roads')revision++;
            return data;
        }).finally(()=>pending.delete(key));
        pending.set(key,request);
        return request;
    }
    function local(date){
        const t=+date;
        if(!Number.isFinite(t))return null;
        formatter??=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',
            month:'numeric',day:'numeric',hour:'numeric',hourCycle:'h23'});
        const p={};
        for(const part of formatter.formatToParts(t))p[part.type]=+part.value;
        const midnight=Date.UTC(p.year,p.month-1,p.day);
        return {midnight,hour:p.hour,weekday:new Date(midnight).getUTCDay(),key:midnight+':'+p.hour};
    }
    async function fetchJSON(url,limit){
        const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),4600);
        try{
            const res=await root.fetch(url,{signal:ctrl.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'});
            if(!res.ok||Number(res.headers?.get?.('content-length'))>limit)throw Error('http');
            const reader=res.body?.getReader();
            if(!reader){const s=await res.text();if(s.length>limit)throw Error('size');return JSON.parse(s);}
            const decoder=new TextDecoder();let size=0,s='';
            for(;;){
                const part=await reader.read();if(part.done)break;
                if((size+=part.value.length)>limit){ctrl.abort();throw Error('size');}
                s+=decoder.decode(part.value,{stream:true});
            }
            return JSON.parse(s+decoder.decode());
        }finally{clearTimeout(timer);}
    }
    function segment(points,seconds,region,extra={}){
        if(!Array.isArray(points)||points.length<2||points.length>5000||!points.every(p=>inside(p,regions[region])))return;
        const length=points.slice(1).reduce((m,p,i)=>m+geo.distance(points[i],p),0);
        if(!(seconds>0&&seconds<9000&&length>=180&&length<=75000&&length/seconds>=1&&length/seconds<=45))return;
        return {points,seconds,length,...extra};
    }
    async function mass(slot){
        // The dashboard describes a rolling 30-day average, yet its public table
        // can stop updating. Check data edits (not schema edits or HTTP age).
        const edit=await cached('ma:edit',6*3600000,async()=>{
            const meta=await fetchJSON(MA+'/2?f=json',80000);
            const at=meta.editingInfo?.dataLastEditDate;
            return Number.isFinite(at)?[at]:[];
        });
        const age=Date.now()-edit[0];
        if(!(age>=0&&age<=31*day))return [];
        const where=encodeURIComponent('DayOfWeekNum='+slot.weekday+' AND MilitaryTime='+slot.hour);
        const [roads,times]=await Promise.all([
            cached('ma:roads',day,async()=>{
                const data=await fetchJSON(MA+'/0/query?where=1%3D1&outFields=SegID,Corridor&outSR=4326&geometryPrecision=6&f=geojson',1400000);
                if(data.exceededTransferLimit||!Array.isArray(data.features)||data.features.length>300)return [];
                return data.features;
            }),
            fetchJSON(MA+'/2/query?where='+where+'&outFields=SegmentId,DayOfWeekNum,MilitaryTime,TravelTime,Speed,Miles&f=json',120000)
        ]);
        if(times.exceededTransferLimit||!Array.isArray(times.features)||times.features.length>300)return [];
        const byId=new Map();
        for(const {attributes:a} of times.features){
            if(!a||a.DayOfWeekNum!==slot.weekday||a.MilitaryTime!==slot.hour||!a.SegmentId)continue;
            byId.set(a.SegmentId,byId.has(a.SegmentId)?null:a);
        }
        const links=[];
        for(const {geometry:g,properties:p} of roads){
            const row=byId.get(p?.SegID);
            if(g?.type!=='LineString'||!row||!/^(I|MA|US)-\d+[A-Z]?$/.test(p.Corridor))continue;
            // TravelTime in minutes is independently checked against miles / mph.
            if(!(row.Speed>0&&row.Miles>0&&Math.abs(row.TravelTime*row.Speed/(60*row.Miles)-1)<.05))continue;
            const link=segment(g.coordinates,row.TravelTime*60,'ma',{ref:p.Corridor.replace('-',''),at:edit[0]});
            if(link&&Math.abs(link.length/(row.Miles*1609.344)-1)<.08)links.push(link);
        }
        return links;
    }
    async function newYork(slot){
        const days=new Set(),where=[];
        const now=local(Date.now());
        for(let i=1;i<=4;i++){
            const t=slot.midnight-7*i*day;
            if(t>=now.midnight||now.midnight-t>35*day)continue;
            const start=new Date(t+slot.hour*3600000).toISOString().slice(0,19);
            const end=new Date(t+(slot.hour+1)*3600000).toISOString().slice(0,19);
            days.add(start.slice(0,10));
            where.push("(data_as_of>='"+start+"' AND data_as_of<'"+end+"')");
        }
        if(days.size<3)return [];
        const group='link_id,encoded_poly_line,encoded_poly_line_lvls,link_points,date_trunc_ymd(data_as_of)';
        const query=new URLSearchParams({
            '$select':group+' as day,avg(travel_time::number) as sec,count(*) as n',
            '$group':group,'$where':'travel_time::number>0 AND ('+where.join(' OR ')+')',
            '$limit':'3500'
        });
        const rows=await fetchJSON(NY+'?'+query,1800000);
        if(!Array.isArray(rows)||rows.length>=3500)return [];
        const groups=new Map();
        for(const r of rows){
            const d=String(r?.day).slice(0,10),sec=Number(r?.sec);
            if(!r?.link_id||!days.has(d)||!(Number(r.n)>=5&&sec>0&&sec<7200))continue;
            const key=[r.link_id,r.link_points,r.encoded_poly_line,r.encoded_poly_line_lvls].join('|');
            const group=groups.get(key)||{row:r,times:new Map()};
            group.times.set(d,sec);groups.set(key,group);
        }
        const result=[];
        for(const {row:r,times} of groups.values()){
            if(times.size<3)continue;
            const vals=[...times.values()].sort((a,b)=>a-b);
            const seconds=(vals[1]+vals[vals.length-2])/2;
            if(vals.at(-1)>vals[0]*2.5)continue;
            const points=geo.decode(r.encoded_poly_line),prefix=String(r.link_points||'').trim().split(/\s+/);
            // The text field is often truncated at 255 characters. Never
            // extrapolate a partial geometry from a sensor travel time.
            if(!points.length||r.encoded_poly_line_lvls?.length!==points.length||prefix.length<2)continue;
            const truncated=r.link_points.length>=255;
            if(!truncated&&prefix.length!==points.length)continue;
            if((truncated?prefix.slice(0,-1):prefix).some((s,i)=>{
                const [lat,lng]=s.split(',').map(Number);
                return !points[i]||!inside([lng,lat],regions.ny)||geo.distance([lng,lat],points[i])>4;
            }))continue;
            const link=segment(points,seconds,'ny');
            if(link)result.push(link);
        }
        return result;
    }
    async function warm(line,date){
        if(!geo||!Array.isArray(line)||root.navigator?.onLine===false||root.navigator?.connection?.saveData||
            root.document?.visibilityState==='hidden'||Math.abs(+date-Date.now())>6*day)return;
        const active=Object.keys(regions).filter(k=>line.some(p=>inside(p,regions[k])));
        if(!active.length)return;
        const slot=local(date);if(!slot)return;
        await Promise.all(active.map(k=>cached(k+':'+slot.key,4*3600000,()=>k==='ma'?mass(slot):newYork(slot))));
    }
    // A complete link must follow the route from start to finish. Resample
    // sparse vertices to rule out shortcuts, detours and endpoint-only matches.
    function indexRoute(line){
        const grid=new Map(),scale=500;
        let meters=0,budget=100000;
        for(let i=1;i<line.length;i++){
            const a=line[i-1],b=line[i],length=geo.distance(a,b);
            if(!(length>=0&&length<10000))return null;
            if(length===0)continue;
            const edge={a,b,meters,length};
            const parts=Math.ceil(length/90);
            if((budget-=parts+1)<0)return null;
            for(let n=0;n<=parts;n++){
                const x=Math.floor((a[0]+(b[0]-a[0])*n/parts)*scale);
                const y=Math.floor((a[1]+(b[1]-a[1])*n/parts)*scale);
                const key=x+','+y;
                if(!grid.has(key))grid.set(key,[]);
                const list=grid.get(key);
                if(list.at(-1)!==edge)list.push(edge);
            }
            meters+=length;
        }
        function nearest(p){
            const x=Math.floor(p[0]*scale),y=Math.floor(p[1]*scale);
            let best=12,where=null;
            for(let u=x-1;u<=x+1;u++)for(let v=y-1;v<=y+1;v++){
                const list=grid.get(u+','+v);
                if(!list)continue;
                for(const e of list){
                    if(--budget<0)return null;
                    const m=geo.project(p,e.a,e.b);
                    if(m.distance>=best)continue;
                    best=m.distance;
                    where={at:e.meters+e.length*m.t,error:best};
                }
            }
            return where;
        }
        return {nearest,meters};
    }
    function match(link,index){
        const pts=link.points;
        const start=index.nearest(pts[0]),end=index.nearest(pts.at(-1));
        if(!start||!end)return;
        const span=end.at-start.at;
        if(span<link.length*.92||span>link.length*1.08)return;
        let prev=start.at,total=0,n=0;
        for(let i=1;i<pts.length;i++){
            const a=pts[i-1],b=pts[i],parts=Math.ceil(geo.distance(a,b)/55);
            for(let j=1;j<=parts;j++){
                const p=[a[0]+(b[0]-a[0])*j/parts,a[1]+(b[1]-a[1])*j/parts];
                const q=index.nearest(p);
                if(!q||q.at<prev-2||q.at-prev>80)return;
                total+=q.error;n++;prev=q.at;
            }
        }
        if(!n||total/n>7)return;
        return {start:start.at,end:end.at,span,link};
    }
    function describe(line,steps,date){
        const out=new Array(Array.isArray(steps)?steps.length:0).fill(null);
        if(!cache.size||!out.length||!Array.isArray(line)||line.length<2||line.length>25000||
            !line.every(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1])))return out;
        const now=Date.now(),slot=local(date);if(!slot)return out;
        const links=Object.keys(regions).flatMap(k=>available(k+':'+slot.key,now)||[]);
        if(!links.length)return out;
        const index=indexRoute(line);
        const meters=steps.reduce((m,s)=>m+Number(s?.distance),0);
        if(!index||!(meters>0&&Math.abs(index.meters/meters-1)<.06))return out;
        const spans=[];
        for(const link of links){
            if(link.at&&now-link.at>31*day)continue;
            const m=match(link,index);
            if(!m||spans.some(s=>s.start<m.end&&s.end>m.start))continue;
            spans.push(m);
        }
        let at=0,seconds=0;
        for(const [i,step] of steps.entries()){
            const length=step.distance*index.meters/meters;
            const begin=at;at+=length;
            const midpoint=seconds+Number(step.duration)/2;seconds+=Number(step.duration);
            if(!(length>0&&step.duration>0&&Number.isFinite(midpoint)))continue;
            let covered=0,estimate=0,source=null;
            for(const span of spans){
                const m=Math.min(at,span.end)-Math.max(begin,span.start);
                if(m<=0)continue;
                if(span.link.ref&&!String(step.ref||'').toUpperCase().split(';').some(r=>r.replace(/[\s-]/g,'')===span.link.ref))continue;
                covered+=m;estimate+=span.link.seconds*m/span.span;
                source=span.link.ref?'MassDOT':'NYC DOT';
            }
            // A route may extend into the next hour; don't invent its profile.
            if(covered>=length*.60&&local(+date+1000*midpoint)?.key===slot.key)
                out[i]={seconds:estimate,coverage:Math.min(1,covered/length),source};
        }
        return out;
    }
    return {warm,describe,get revision(){return revision;}};
});
