/* Context is separate from physical DNI and confirmed strong-glare seconds.
 * Bounded modifiers only rank already eligible alternatives. No sensor or query. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.GlareContext=api;
})(typeof window==='undefined'?globalThis:window,function(root){
    'use strict';
    const rad=Math.PI/180, clamp=x=>Math.min(1,Math.max(0,x));
    const gap=(a,b)=>Math.abs(((a-b)%360+540)%360-180);
    const cache=new WeakMap(), walls=new WeakMap();
    const key=(a,b)=>a*400000+b;
    let weight=75;
    function setWeight(value){
        weight=Number.isFinite(value)?Math.max(0,Math.min(100,Math.round(value))):75;
        return weight;
    }
    try{const v=root.localStorage?.getItem('solarless_glare_weight');if(v!=null&&v!=='')setWeight(+v);}catch{}
    function historyIndex(rows){
        const cells=new Map();
        for(const [x,y,h] of rows)cells.set(key(x,y),(cells.get(key(x,y))||0)|(1<<h));
        return (p,at)=>{
            if(!p||p[0]<17||p[0]>72||p[1]>-64)return false;
            const h=new Date(at).getHours();
            if(!Number.isFinite(h))return false;
            const mask=(1<<h)|(1<<((h+1)%24))|(1<<((h+23)%24));
            const a=p[0]*1000,b=p[1]*1000,scale=Math.cos(p[0]*rad);
            for(let i=Math.round(a)-1;i<=Math.round(a)+1;i++)
                for(let j=Math.round(b)-2;j<=Math.round(b)+2;j++){
                    if((cells.get(key(i,j))&mask)&&Math.hypot(a-i,(b-j)*scale)<1.1)return true;
                }
            return false;
        };
    }
    const nearHistory=historyIndex(root.GlareHistory||[]);
    // A horizontal wet plane reflects the solar ray below the horizon. Only
    // consider a forward, low grazing angle and rain in the forecast interval.
    function wet(s){
        if(!(s.weather?.rainMm>0&&s.sunAltitude>0&&s.sunAltitude<24&&s.irradiance?.dni>=120)
            ||s.occlusionRatio>=.95||s.shadeSource==='tunnel'||!Number.isFinite(s.heading)||!Number.isFinite(s.sunAzimuth))return 0;
        const pitch=Number.isFinite(s.roadPitch)?Math.max(-7,Math.min(7,s.roadPitch)):0;
        const grazing=s.sunAltitude-pitch;
        if(grazing<=0||grazing>=20)return 0;
        return clamp(1-gap(s.heading,s.sunAzimuth)/28)*clamp(1-grazing/20)*
            clamp((s.irradiance.dni-100)/300)*clamp(s.weather.rainMm/.5);
    }
    // Index only explicitly tagged glass faces with height data. A facade
    // seen by a driver is never evidence that a building actually reflects.
    function glassIndex(graph){
        if(!graph?.pack?.elements||!graph.nodes)return null;
        if(walls.has(graph))return walls.get(graph);
        const cells=new Map();
        for(const f of graph.pack.elements){
            const t=f.tags;
            if(f.type!=='way'||!t?.building||t.building==='no'||!f.nodes||f.nodes.length>180||
                ![t['building:material'],t['facade:material']].includes('glass'))continue;
            const height=Number(t.height)||Number(t['building:levels'])*3;
            if(!(height>2&&height<600))continue;
            for(let i=1;i<f.nodes.length;i++){
                const a=graph.nodes.get(f.nodes[i-1]),b=graph.nodes.get(f.nodes[i]);
                if(!a||!b)continue;
                const k=key(Math.floor((a[1]+b[1])*250),Math.floor((a[0]+b[0])*250));
                if(!cells.has(k))cells.set(k,[]);
                cells.get(k).push({a,b,height});
            }
        }
        const result=cells.size?cells:null;
        walls.set(graph,result);
        return result;
    }
    function glass(s,index){
        if(!index||!s.p1||s.shadeSource==='tunnel'||!(s.sunAltitude>0&&s.sunAltitude<35&&s.irradiance?.dni>=200)
            ||!Number.isFinite(s.sunAzimuth)||!Number.isFinite(s.heading))return false;
        const [lat,lon]=s.p1, east=111195*Math.cos(lat*rad);
        const x=Math.floor(lat*500),y=Math.floor(lon*500);
        const sx=Math.sin(s.sunAzimuth*rad),sy=Math.cos(s.sunAzimuth*rad);
        for(let i=x-1;i<=x+1;i++)for(let j=y-2;j<=y+2;j++){
            const list=index.get(key(i,j));if(!list)continue;
            for(const {a,b,height} of list){
                const ax=(a[0]-lon)*east,ay=(a[1]-lat)*111195,dx=(b[0]-a[0])*east,dy=(b[1]-a[1])*111195;
                const len=Math.hypot(dx,dy);
                if(len<2||len>180)continue;
                const nx=dy/len,ny=-dx/len,dot=sx*nx+sy*ny;
                if(Math.abs(dot)<.12)continue;
                const rx=sx-2*dot*nx,ry=sy-2*dot*ny;
                const d=-(ax*nx+ay*ny)/dot;
                if(d<4||d>90||1.5+d*Math.tan(s.sunAltitude*rad)>height||
                    gap(Math.atan2(rx,ry)/rad,s.heading)>25)continue;
                const fraction=((d*rx-ax)*dx+(d*ry-ay)*dy)/(len*len);
                if(fraction>=0&&fraction<=1)return true;
            }
        }
        return false;
    }
    function inspect(analysis,graphs=root.RoadPack?.glareGraphs||[]){
        if(!analysis?.segments?.length)return {cost:0,exits:0,wet:false,glass:false,history:false};
        const old=cache.get(analysis);
        if(old&&old.graphs.length===graphs.length&&graphs.every((g,i)=>old.graphs[i]===g))return old.result;
        const indexes=graphs.map(glassIndex).filter(Boolean);
        let covered=0,exits=0,rain=0,mirror=0,history=false;
        for(const s of analysis.segments){
            const seconds=Math.max(0,s.segmentDurationSec||0);
            if(s.shadeSource==='tunnel'||(s.confirmedShade&&s.occlusionRatio>=.95)){
                covered+=seconds;
            }else{
                if(covered>=3&&s.occlusionRatio===0&&!s.shadeBoundary&&s.glareRisk>.45&&s.irradiance?.dni>=200)exits++;
                covered=0;
                rain+=seconds*wet(s);
            }
            if(indexes.some(index=>glass(s,index)))mirror+=seconds;
            if(!history&&s.glareRisk>.45&&s.sunAltitude>0&&s.irradiance?.dni>=120)
                history=nearHistory(s.p1,s.passTime);
        }
        const result={exits,wet:rain>0,glass:mirror>0,history,
            cost:Math.min(30,exits*5+Math.min(10,rain*.3)+Math.min(6,mirror*.15)+(history?2:0))};
        cache.set(analysis,{graphs,result});
        return result;
    }
    function exitAhead(edges,index,fraction){
        const start=edges[index];
        if(!start?.confirmedShade||start.shadeFresh===false)return false;
        let sec=0;
        for(let i=index;i<Math.min(index+16,edges.length);i++){
            const s=edges[i];
            if(s.shadeFresh===false||s.shadeBoundary||s.occlusionRatio==null)return false;
            if(!s.confirmedShade)return sec>=.5&&sec<=7&&s.occlusionRatio===0&&s.glareRisk>.45&&
                s.irradiance?.model==='OPEN_METEO_FORECAST'&&!s.irradiance.weather?.volatile&&s.irradiance.dni>=200;
            sec+=s.segmentDurationSec*(i===index?1-clamp(fraction):1);
            if(sec>7)break;
        }
        return false;
    }
    function describe(c,ko){
        const a=[];
        if(c.exits)a.push(ko?'그늘 직후 역광 '+c.exits+'곳':'Glare after shade × '+c.exits);
        if(c.wet)a.push(ko?'젖은 노면 반사 가능':'Possible wet-road reflection');
        if(c.glass)a.push(ko?'유리 외벽 반사 가능':'Possible glass reflection');
        if(c.history)a.push(ko?'주변 주간 눈부심 사고 기록 · 햇빛 원인 미확인':'Nearby daytime glare record · cause unconfirmed');
        return a.join(' · ');
    }
    // No positive credit for missing data. The initial eligibility screen is
    // the existing route policy. Penalties cannot rescue a rejected detour.
    function rank(base,alternatives,w=weight){
        if(w===0)return [];
        if(!alternatives.length)return [];
        const measured=root.ShadowRouter.glareMetrics;
        const ref=measured(base.analyzed);
        const gain=r=>{
            const m=measured(r.analyzed);
            const extra=Math.max(0,(r.passage?.durationSec??r.durationSec)-(base.passage?.durationSec??base.durationSec));
            const light=ref.burden-m.burden+ref.longestSeconds-m.longestSeconds;
            return light-extra*(100-w)/w-(r.tradeoff?.frictionSec||0);
        };
        return alternatives.map((r,i)=>({r,i,net:gain(r)}))
            .filter(v=>v.net>0)
            .map(v=>({...v,score:v.net-inspect(v.r.analyzed).cost-(root.SpeedHumps?.burden(v.r)||0)}))
            .sort((a,b)=>b.score-a.score||a.i-b.i).map(v=>v.r);
    }
    // Compare waiting at a quoted parking/fuel stop against leaving it
    // immediately. Only compare the same downstream road. Do not carry a
    // current building shadow into a future departure or extrapolate weather.
    function rest(analysis,items,progress,now,estimate){
        if(!analysis?.segments?.length||!Number.isFinite(now)||!Number.isFinite(progress))return null;
        const places=items.filter(p=>p.detour&&!p.blocked&&p.detour.uturns===0&&p.detour.extraSeconds<=300&&
            p.aheadMeters>=150&&p.aheadMeters<=10000&&p.corridorMeters<=500&&p.detour.arriveSec>0).slice(0,3);
        if(!places.length)return null;
        const segments=[];
        let meters=0,time=0;
        for(const s of analysis.segments){
            const m=s.distanceMeters??s.distance??(s.p1&&s.p2?
                root.RoadGraph.distance([s.p1[1],s.p1[0]],[s.p2[1],s.p2[0]]):0);
            if(!(m>0&&s.segmentDurationSec>=0))continue;
            meters+=m;
            if(meters<=progress)continue;
            const sec=s.segmentDurationSec*Math.min(1,(meters-progress)/m);
            segments.push({s,time,sec,from:Math.max(0,meters-m-progress)});
            time+=sec;
        }
        const at=estimate||((s,ms)=>{
            if(!s.p1||!Number.isFinite(s.heading))return null;
            if(s.shadeSource==='tunnel')return 0;
            const date=new Date(ms),[lat,lon]=s.p1;
            const sun=root.SunCalc.getPosition(date,lat,lon,s.atmosphereOptions||{});
            if(sun.altitude<=0)return 0;
            const weather=root.WeatherRadiation.interpolateAt(analysis.weatherProfile,lat,lon,date);
            if(analysis.weatherProfile&&!weather)return null;
            const light=weather?{dni:weather.dni,model:'OPEN_METEO_FORECAST'}:root.SolarPhysics.birdClearSky(sun,date,s.atmosphereOptions||{});
            return root.SolarPhysics.drivingGlare(s.heading,sun,light,0,{pitchDeg:s.roadPitch}).glareRisk;
        });
        let best=null;
        for(const place of places){
            const tail=segments.filter(v=>v.from>=place.aheadMeters+place.corridorMeters);
            if(!tail.length||!tail.some(v=>v.s.glareRisk>.45))continue;
            const offset=Math.max(0,place.detour.arriveSec-tail[0].time);
            const duration=tail.at(-1).time+tail.at(-1).sec-tail[0].time;
            if(duration<120)continue;
            const samples=[],n=32;
            for(let i=0,j=0;i<n;i++){
                const t=tail[0].time+duration*(i+.5)/n;
                while(j+1<tail.length&&tail[j+1].time<=t)j++;
                samples.push({s:tail[j].s,ms:now+1000*(offset+t)});
            }
            function exposure(wait){
                let total=0,run=0,longest=0;
                for(const sample of samples){
                    const risk=at(sample.s,sample.ms+wait*60000);
                    if(!Number.isFinite(risk))return null;
                    if(risk>.45){total+=duration/n;run+=duration/n;longest=Math.max(run,longest);}
                    else run=0;
                }
                return {total,longest};
            }
            const base=exposure(0);
            if(!base||base.total<120)continue;
            for(const wait of [5,10,15,20,30,45]){
                const a=exposure(wait),b=exposure(wait+2);
                if(!a||!b||Math.max(a.longest,b.longest)>base.longest)continue;
                const saved=base.total-Math.max(a.total,b.total);
                if(saved<Math.max(90,.4*base.total))continue;
                const cost=place.detour.extraSeconds+wait*60;
                if(!best||cost<best.cost||cost===best.cost&&saved>best.saved)
                    best={place,wait,saved,cost,forecast:!!analysis.weatherProfile};
                break;
            }
        }
        return best;
    }
    return {exitAhead,rest,setWeight,get weight(){return weight;},wet,glassIndex,glass,historyIndex,inspect,describe,rank};
});
