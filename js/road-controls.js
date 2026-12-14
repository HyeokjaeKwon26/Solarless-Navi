// Static map evidence only. Never infer signal phase, right of way or lane occupancy.
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.RoadControls=api;
})(globalThis,function(root){
    'use strict';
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
        if(!root.ControlIndex||!root.GradeTiles||!root.Capacitor?.isNativePlatform?.()||!root.crypto?.subtle||root.navigator?.connection?.saveData)return;
        let budget=760000;
        const queue=new Set();
        for(const line of lines)for(const [x,y] of line){
            const k=cell(x,y),size=root.ControlIndex.entries[k]?.[0];
            if(size>0&&size<=budget&&!queue.has(k)&&!grid.has(k)&&queue.size<5){budget-=size;queue.add(k);}
        }
        const keys=Array.from(queue);
        async function next(){while(keys.length&&!signal?.aborted)await read(keys.shift(),signal);}
        await Promise.all([next(),next()]);
    }
    function match(line){
        if(!grid.size||!line?.length)return [];
        let m=0;
        const hits=[];
        for(let i=1;i<line.length;i++){
            const [x,y]=line[i-1],[u,v]=line[i],c=111195*Math.cos(y*Math.PI/180);
            const dx=(u-x)*c,dy=(v-y)*111195,len=Math.hypot(dx,dy),start=m;
            m+=len;
            if(len<.1||len>1500||c<20000)continue;
            const bearing=Math.atan2(dx,dy)*180/Math.PI;
            const a0=Math.floor((Math.min(x,u)-.0002)*500),a1=Math.floor((Math.max(x,u)+.0002)*500);
            const b0=Math.floor((Math.min(y,v)-.00005)*500),b1=Math.floor((Math.max(y,v)+.00005)*500);
            for(let a=a0;a<=a1;a++)for(let b=b0;b<=b1;b++){
                const rows=grid.get(cell((a+.5)/500,(b+.5)/500))?.get(bucket(a,b));
                if(!rows)continue;
                for(const row of rows){
                    const lon=row[0]/1e6,lat=row[1]/1e6,kind=kinds[row[2]];
                    const ex=(lon-x)*c,ey=(lat-y)*111195;
                    const along=(dx*ex+dy*ey)/len;
                    // Match the approach edge, not a road that starts at the junction.
                    if(!kind||along<.05||along>len+.8||Math.abs(dx*ey-dy*ex)/len>3.5)continue;
                    const angle=row.slice(3).find(h=>Math.abs((h-bearing+540)%360-180)<=32);
                    if(angle===undefined)continue;
                    const at=start+Math.min(len,along);
                    if(at>5)hits.push({kind,at,lon,lat,bearing:angle%360,major:angle>=360});
                }
            }
        }
        const last=new Map();
        return hits.sort((a,b)=>a.at-b.at).filter(h=>{
            const k=h.kind==='all'?'stop':h.kind;
            if(m-h.at<4||h.at-last.get(k)<(k==='signal'?48:16))return false;
            last.set(k,h.at);return true;
        });
    }
    // A small residual above nominal profile obstacle/turn costs. Never charge the whole wait twice.
    function plan(line,steps,duration,date,allow=true){
        const controls=match(line);
        if(!controls.length||!allow||!(duration>0)||!steps?.length)return {controls,steps,extra:0};
        let end=0,idx=0,extra=0;
        const timed=steps.map(s=>({...s})),hour=date.getHours();
        const peak=date.getDay()%6!==0&&((hour>=7&&hour<10)||(hour>=16&&hour<19));
        for(const h of controls){
            while(idx<steps.length&&end+Number(steps[idx].distance)<h.at)end+=Number(steps[idx++].distance);
            const step=steps[idx];
            if(!step||!(step.duration>0))continue;
            const turn=end+Number(step.distance)-h.at<38&&/turn|fork|roundabout/.test(steps[idx+1]?.maneuver?.type||'');
            const v=Math.min(16,step.distance/step.duration);
            const residual={signal:(h.major?4:3)+(peak?1:0),stop:1.5,all:2,yield:.5,bump:.4}[h.kind];
            if(!residual)continue;
            // Only top up brisk approaches. A low profile speed may already include a queue.
            // Ramp the weight between 30–50 km/h on arterials and 15–35 elsewhere.
            const weight=Math.max(0,Math.min(1,(v*3.6-(h.major?30:15))/20));
            // Lower at a turn (already costed). Bound both local and total impact.
            h.seconds=Math.max(0,Math.min(residual*weight*(turn ? .6 : 1),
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
    // Cells may finish loading after the route selection deadline. Only refresh
    // visual/approach evidence, leaving the chosen route's cost and ETA intact.
    function onRoute(route) {
        if (!route) return [];
        const line=route.analyzed?.coordinates;
        const old=routeCache.get(route);
        if (old && old.line===line && old.version===revision && old.source===route.controls) return old.items;
        const items=[...(route.controls||[])];
        const ids=new Set(items.map(identity));
        for(const hit of match(line)) if(!ids.has(identity(hit))) items.push(hit);
        items.sort((a,b)=>a.at-b.at);
        routeCache.set(route,{line,version:revision,source:route.controls,items});
        return items;
    }
    function identity(h) {
        return h.kind+':'+h.lon.toFixed(5)+':'+h.lat.toFixed(5);
    }
    const sign=h=>['signal','stop','all'].includes(h.kind);
    function pins(items,progress,cue) {
        const list=Number.isFinite(progress)?items.filter(h=>sign(h)&&h.at>=progress):[];
        if(cue && !list.some(h=>identity(h)===identity(cue))) list.push(cue);
        return list;
    }
    function icon(kind){
        if(kind==='signal')return '<span class="signal-housing"><i></i><i></i><i></i></span>';
        if(kind==='stop'||kind==='all')return '<span class="stop-face">STOP</span>';
        return ({yield:'▽',rail:'×',bump:'⌒',round:'↻'})[kind]||'!';
    }
    // Both map engines keep DOM markers only for visible parts of the route.
    function sync(markers,list,inside,create){
        const seen=new Set();
        for(const h of list){
            if(!inside(h))continue;
            const id=identity(h);
            seen.add(id);
            if(!markers.has(id))markers.set(id,create(h,icon(h.kind)));
        }
        for(const [id,marker] of markers)if(!seen.has(id)){marker.remove();markers.delete(id);}
    }
    return {get revision(){return revision;},kinds,label,preload,register,match,plan,ahead,onRoute,sign,pins,icon,sync};
});
