// Static map evidence only. Never infer signal phase, right of way or lane occupancy.
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.RoadControls=api;
})(globalThis,function(root){
    'use strict';
    const humps=root.SpeedHumps||(typeof require==='function'?require('./speed-humps'):null);
    const kinds=['signal','stop','yield','all','rail','bump','school','noRed','round','bus','noEntry','priority','priorityEnd','emissions','oneWay'];
    const labels={
        signal:['신호등','Signal'],stop:['일시정지','Stop'],all:['전 방향 일시정지','All-way stop'],
        yield:['양보','Yield'],rail:['철도 건널목','Rail crossing'],bump:['과속방지턱','Speed bump'],
        school:['학교 주변','School area'],noRed:['적색 시 회전 제한','No turn on red'],round:['회전교차로','Roundabout'],
        bus:['버스 전용 표지','Bus lane'],noEntry:['진입 금지 표지','No entry'],priority:['우선도로 표지','Priority road'],
        priorityEnd:['우선도로 끝','Priority ends'],emissions:['배출 제한 구역','Emission zone'],oneWay:['일방통행 표지','One way']
    };
    function label(kind,ko,country){
        if(!ko&&kind==='yield'&&country==='GB')return 'Give way';
        if(kind==='stop'&&country==='JP')return ko?'일시정지 · 止まれ':'Stop · 止まれ';
        return labels[kind]?.[ko?0:1]||'';
    }
    const grid=new Map(), jobs=new Map(), routeCache=new WeakMap();
    let revision=0;
    const cell=(x,y)=>Math.floor(x*2)+'_'+Math.floor(y*2);
    const bucket=(x,y)=>x*200000+y;
    function register(key,rows){
        const map=new Map();
        for(const row of rows){
            const id=bucket(Math.floor(row[0]/2000),Math.floor(row[1]/2000));
            if(!map.has(id))map.set(id,[]);
            map.get(id).push(row);
        }
        grid.set(key,map);revision++;
        if(grid.size>10)grid.delete(grid.keys().next().value);
    }
    async function read(key,signal){
        if(grid.has(key)||signal?.aborted)return;
        if(jobs.has(key))return jobs.get(key);
        const task=(async()=>{
            const bytes=await root.GradeTiles.load(key,signal,false,{index:root.ControlIndex,file:'/controls-'});
            if(!bytes)return;
            const rows=JSON.parse(root.fflate.strFromU8(root.fflate.unzlibSync(bytes)));
            register(key,rows);
        })().catch(()=>{}).finally(()=>jobs.delete(key));
        jobs.set(key,task);return task;
    }
    async function preload(lines,signal){
        if(!signal?.aborted)humps?.ensureCities?.(lines);
        if(!root.ControlIndex||!root.GradeTiles||!root.Capacitor?.isNativePlatform?.()||!root.crypto?.subtle||root.navigator?.connection?.saveData)return;
        let budget=760000;
        const queue=new Set();
        for(const line of lines)for(const [x,y] of line){
            const k=cell(x,y),size=root.ControlIndex.entries[k]?.[0];
            if(size>0&&size<=budget&&!queue.has(k)&&!grid.has(k)&&queue.size<5){budget-=size;queue.add(k);}
        }
        const keys=Array.from(queue);
        async function next(){while(keys.length&&!signal?.aborted)await read(keys.shift(),signal);}
        await Promise.all([next(),next(),humps?.preload(lines,signal,budget)]);
    }
    function match(line,steps){
        if((!grid.size&&!humps?.ready)||!line?.length)return [];
        let index=0,end=Number(steps?.[0]?.distance)||0;
        let m=0;
        const hits=[],cityHits=new Map();
        for(let i=1;i<line.length;i++){
            const [x,y]=line[i-1],[u,v]=line[i],c=111195*Math.cos(y*Math.PI/180);
            const dx=(u-x)*c,dy=(v-y)*111195,len=Math.hypot(dx,dy),start=m;
            m+=len;
            if(len<.1||len>1500||c<20000)continue;
            const bearing=Math.atan2(dx,dy)*180/Math.PI;
            const margin=humps?.cityCount?10:4.5;
            const a0=Math.floor((Math.min(x,u)-margin/c)*500),a1=Math.floor((Math.max(x,u)+margin/c)*500);
            const b0=Math.floor((Math.min(y,v)-margin/111195)*500),b1=Math.floor((Math.max(y,v)+margin/111195)*500);
            while(steps&&index<steps.length-1&&start>end+1)end+=Number(steps[++index].distance)||0;
            for(let a=a0;a<=a1;a++)for(let b=b0;b<=b1;b++){
                const base=grid.get(cell((a+.5)/500,(b+.5)/500))?.get(bucket(a,b));
                const typed=humps?.nearby(a,b),municipal=humps?.municipal(a,b);
                if(!base&&!typed&&!municipal)continue;
                for(const rows of [typed,base,municipal])if(rows)for(const row of rows){
                    const lon=row[0]/1e6,lat=row[1]/1e6,kind=rows===base?kinds[row[2]]:'bump';
                    const ex=(lon-x)*c,ey=(lat-y)*111195;
                    const along=(dx*ex+dy*ey)/len;
                    // Match the approach edge, not a road that starts at the junction.
                    if(!kind||along<.05||along>len+.8||
                        Math.abs(dx*ey-dy*ex)/len>(rows===municipal&&row[2]?9:3.5))continue;
                    const at=start+Math.min(len,along);
                    if(at<=5)continue;
                    if(rows===municipal){
                        const step=steps?.[at>end+1?index+1:index];
                        if(!step?.name||(row[2]&&row[2]!==humps.street(step.name))||step.intersections?.some(i=>i.classes?.some(c=>['motorway','tunnel','ferry'].includes(c))))continue;
                        // A pin near two carriageways is not evidence of two bumps.
                        // Compare route projections while we already have the geometry.
                        const offset=Math.abs(dx*ey-dy*ex)/len;
                        const projections=cityHits.get(row)||[];
                        projections.push({offset,hit:{kind,type:row[4],source:row[3],at,lon,lat,bearing:(bearing+360)%360,major:false}});
                        cityHits.set(row,projections);
                        continue;
                    }
                    const angle=row.slice(3).find(h=>Math.abs((h-bearing+540)%360-180)<=32);
                    if(angle===undefined)continue;
                    const h={kind,at,lon,lat,bearing:angle%360,major:angle>=360};
                    if(rows===typed)h.type=humps.types[row[2]];
                    hits.push(h);
                }
            }
        }
        for(const projections of cityHits.values()){
            const min=Math.min(...projections.map(p=>p.offset));
            for(const p of projections){
                if(p.offset>min+1.5)continue;
                const ambiguous=projections.some(q=>q!==p&&q.offset<=min+1.5&&Math.abs(q.hit.at-p.hit.at)>25&&
                    Math.abs((q.hit.bearing-p.hit.bearing+540)%360-180)>45);
                if(!ambiguous)hits.push(p.hit);
            }
        }
        return combine(hits.filter(h=>m-h.at>=4));
    }
    function combine(hits){
        const last=new Map(),out=[];
        for(const h of hits.sort((a,b)=>a.at-b.at)){
            const k=h.kind==='all'?'stop':h.kind;
            const old=last.get(k);
            const spacing=k==='signal'?48:k==='bump'?(h.source||old?.source?20:12):16;
            if(old&&h.at-old.at<spacing){
                if(k==='bump'&&h.type&&(!old.type||(old.source&&!h.source))){
                    out[out.lastIndexOf(old)]=h;last.set(k,h);
                }
                continue;
            }
            last.set(k,h);out.push(h);
        }
        return out.sort((a,b)=>a.at-b.at);
    }
    // A small residual above nominal profile obstacle/turn costs. Never charge the whole wait twice.
    function plan(line,steps,duration,date,allow=true){
        const controls=match(line,steps);
        if(!controls.length||!allow||!(duration>0)||!steps?.length)return {controls,steps,extra:0};
        let end=0,idx=0,extra=0,previousBump=-Infinity;
        const timed=steps.map(s=>({...s})),hour=date.getHours();
        const peak=date.getDay()%6!==0&&((hour>=7&&hour<10)||(hour>=16&&hour<19));
        for(const h of controls){
            while(idx<steps.length&&end+Number(steps[idx].distance)<h.at)end+=Number(steps[idx++].distance);
            const step=steps[idx];
            if(!step||!(step.duration>0))continue;
            const turn=end+Number(step.distance)-h.at<38&&/turn|fork|roundabout/.test(steps[idx+1]?.maneuver?.type||'');
            const v=Math.min(16,step.distance/step.duration);
            let residual={signal:(h.major?4:3)+(peak?1:0),stop:1.5,all:2,yield:.5}[h.kind];
            if(h.kind==='bump'){
                residual=humps?.delay(h,step.distance/step.duration,h.at-previousBump,turn)||0;
                previousBump=h.at;
            }
            if(!residual)continue;
            // Only top up brisk approaches. A low profile speed may already include a queue.
            // Ramp the weight between 30–50 km/h on arterials and 15–35 elsewhere.
            const weight=Math.max(0,Math.min(1,(v*3.6-(h.major?30:15))/20));
            // Lower at a turn (already costed). Bound both local and total impact.
            h.seconds=Math.max(0,Math.min(h.kind==='bump'?residual:residual*weight*(turn ? .6 : 1),
                .35*step.duration-(timed[idx].duration-step.duration),duration*.12-extra));
            timed[idx].duration+=h.seconds;extra+=h.seconds;
        }
        return {controls,steps:extra?timed:steps,extra};
    }
    function ahead(controls,m,speed){
        if(!Number.isFinite(m))return null;
        const h=controls?.find(item=>item.at>=m+3);
        if(!h||h.at-m>Math.min(300,Math.max(95,speed*3)))return null;
        return {...h,distance:h.at-m};
    }
    // Preserve the original price. The HUD uses the difference between this
    // list and the original to budget late signal arrivals.
    const routeCells=new WeakMap();
    function coverage(route){
        const line=route?.analyzed?.coordinates;
        if(!Array.isArray(line))return null;
        let cells=routeCells.get(line);
        if(!cells){
            cells=[...new Set(line.map(([x,y])=>cell(x,y)))];
            routeCells.set(line,cells);
        }
        const available=cells.filter(k=>root.ControlIndex?.entries?.[k]||grid.has(k));
        return {cells:cells.length,available:available.length,loaded:available.filter(k=>grid.has(k)).length,
            pending:available.filter(k=>jobs.has(k)&&!grid.has(k)).length};
    }
    const currentRevision=()=>revision+(humps?.revision||0);
    function onRoute(route) {
        if (!route) return [];
        const line=route.analyzed?.coordinates;
        const old=routeCache.get(route);
        if (old && old.line===line && old.version===currentRevision() && old.source===route.controls) return old.items;
        const original=(route.controls||[]).filter(h=>!humps?.cities?.[h.source]);
        const items=combine([...original,...match(line,route.routeSteps)]);
        routeCache.set(route,{line,version:currentRevision(),source:route.controls,items});
        return items;
    }
    function identity(h) {
        return h.kind+':'+h.lon.toFixed(5)+':'+h.lat.toFixed(5);
    }
    const sign=h=>['signal','stop','all'].includes(h.kind);
    function pins(items,progress,cue) {
        const list=Number.isFinite(progress)?items.filter(h=>(sign(h)||h.kind==='bump')&&h.at>=progress):[];
        if(cue && !list.some(h=>identity(h)===identity(cue))) list.push(cue);
        return list;
    }
    function icon(kind,type){
        if(kind==='bump'){
            const line=type==='crossing'||type==='table'?'M2 16h3l4-7h8l4 7h3':
                type==='cushion'?'M2 16h2q3-11 7 0h4q3-11 7 0h2':'M2 16h3q8-14 16 0h3';
            return '<svg width="22" height="22" viewBox="0 0 26 24" aria-hidden="true"><path d="'+line+'" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"/>'+
                (type==='crossing'?'<path d="M10 12v3m3-3v3m3-3v3" stroke="currentColor" stroke-width="1.6"/>':'')+'</svg>';
        }
        if(kind==='signal')return '<span class="signal-housing"><i></i><i></i><i></i></span>';
        if(kind==='stop'||kind==='all')return '<span class="stop-face">STOP</span>';
        return ({yield:'▽',rail:'×',bump:'⌒',round:'↻'})[kind]||'!';
    }
    // Both map engines keep DOM markers only for visible parts of the route.
    function sync(markers,list,inside,create){
        const seen=new Set();
        for(const h of list){
            if(!inside(h))continue;
            const id=identity(h)+(h.type||'');
            seen.add(id);
            if(!markers.has(id))markers.set(id,create(h,icon(h.kind,h.type)));
        }
        for(const [id,marker] of markers)if(!seen.has(id)){marker.remove();markers.delete(id);}
    }
    return {get revision(){return currentRevision();},coverage,kinds,label,preload,register,match,plan,ahead,onRoute,sign,pins,icon,sync};
});
