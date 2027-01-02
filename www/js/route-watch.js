/* Local geometry and evidence for live alternatives. GeoJSON coordinates throughout. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./road-network'));
    else root.RouteWatch=factory(root.RoadGraph);
})(typeof window==='undefined'?globalThis:window,function(roads){
    'use strict';
    // Index the current route at 16 m intervals. Never use the nearest vertex
    // alone: a motorway can have hundreds of metres between vertices.
    function separate(current,other){
        if(!current?.length||!other?.length)return null;
        return indexRoute(current)(other);
    }
    // Reuse the spatial index only within one comparison. No trip cache.
    function indexRoute(current){
        const x0=current[0][0],y0=current[0][1],scale=111195*Math.cos(y0*Math.PI/180);
        const xy=p=>[(p[0]-x0)*scale,(p[1]-y0)*111195];
        const cells=new Map();
        const m=16,cell=48;
        function sample(points,fn){
            let along=0;
            for(let i=1;i<points.length;i++){
                const a=points[i-1],b=points[i],d=roads.distance(a,b);
                if(!Number.isFinite(d)||along+d>480000||i>60000)break;
                if(!d)continue;
                const n=Math.ceil(d/m);
                for(let t=0;t<n;t++)fn([a[0]+(b[0]-a[0])*t/n,a[1]+(b[1]-a[1])*t/n],along+d*t/n);
                along+=d;
            }
        }
        sample(current,(p,d)=>{
            const [x,y]=xy(p),key=Math.floor(x/cell)+','+Math.floor(y/cell);
            if(!cells.has(key))cells.set(key,[]);
            cells.get(key).push({x,y,d});
        });
        function nearest(p){
            const [x,y]=xy(p);
            let best=Infinity,at;
            for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
                const pts=cells.get((Math.floor(x/cell)+i)+','+(Math.floor(y/cell)+j));
                for(const v of pts||[]){
                    const dist=(x-v.x)**2+(y-v.y)**2;
                    if(dist<best){best=dist;at=v.d;}
                }
            }
            return best<=22*22?at:null;
        }
        return other=>{
            const line=[];
            let run=null,last=0,previous=null;
            const parts=[];
            function finish(p){
                if(!run)return;
                if(p)run.points.push(p);
                if(run.length>=48)parts.push(run);
                run=null;
            }
            sample(other,(p,d)=>{
                const at=nearest(p);
                if(at!=null){finish(p);last=at;}
                else{
                    if(!run)run={at:last,start:d,points:previous?[previous]:[]};
                    run.points.push(p);run.length=d-run.start;
                }
                previous=p;
            });
            finish(null);
            if(!parts.length)return null;
            const first=parts[0],path=first.points;
            for(const r of parts){
                // The base map already displays the common portions.
                const keep=r.points.filter((p,i)=>i===0||i===r.points.length-1||i%2||roads.projection(p,r.points[i-1],r.points[i+1]).distance>1);
                line.push(keep);
            }
            const signature=[path[1],path[Math.floor(path.length/2)],path.at(-2)];
            return {lines:line,divergenceMeters:first.length,at:Math.min(first.at,first.start),anchors:path.slice(1,33),
                key:signature.map(([x,y])=>[Math.round(x*1000),Math.round(y*1000)].join(',')).join('/')};
        };
    }
    function branches(reference,sorted,similar){
        if(!reference?.geometry?.coordinates?.length)return [];
        const selected=[],keys=new Set(),compare=indexRoute(reference.geometry.coordinates);
        for(const r of sorted.slice(0,6)){
            if(r===reference||!r.geometry?.coordinates?.length||r.geometry.coordinates===reference.geometry.coordinates)continue;
            const part=compare(r.geometry.coordinates);
            if(!part||keys.has(part.key))continue;
            if(part.divergenceMeters<120&&similar({geometry:reference.geometry},{geometry:r.geometry}))continue;
            keys.add(part.key);selected.push(r);
            if(selected.length===3)break;
        }
        return selected;
    }
    function safe(split,base,s){
        if(!split)return false;
        const ahead=split.at-Math.max(0,s.progress-base.progress);
        // A fix arriving late or one slow observation cannot make a fork
        // safe again. Reserve time to notice, accept and hear the new turn.
        const speed=Math.max(0,s.speed||0,base.speed||0)/3.6;
        const age=Number.isFinite(s.fixAt)&&Number.isFinite(s.observedAt)?
            Math.max(0,(s.observedAt-s.fixAt)/1000):0;
        if(age>5||!Number.isFinite(ahead))return false;
        return ahead>Math.max(220,speed*18)+speed*age+Math.min(35,Math.max(base.accuracy||0,s.accuracy||0));
    }
    function constrained(health){
        const low=health?.batteryPercent;
        const unplugged=!health?.charging&&!health?.externalPowerConnected;
        if(health?.thermalStatus>=3||health?.batteryTemperatureC>=45||unplugged&&Number.isFinite(low)&&low<=10)return 2;
        if(health?.thermalStatus>=2||health?.batteryTemperatureC>=41||unplugged&&Number.isFinite(low)&&low<=25)return 1;
        return 0;
    }
    // A slow sample alone is not a queue. Measure progress against the route
    // clock over two independent windows, requiring movement in both.
    function monitor(){
        let history=[],session,route,forecast,skyAt=0,peak=0,clearedAt=null,highAt=0;
        function resetDelay(){peak=0;highAt=0;clearedAt=null;}
        function observe(s,now){
            if(session!==s.session||route!==s.route){
                history=[];session=s.session;route=s.route;skyAt=0;forecast=s.sky;resetDelay();
            }
            const prev=history.at(-1);
            if(!s.snapped||s.constrained||!(s.accuracy>0&&s.accuracy<=25)||
                !Number.isFinite(s.remainingSec)||now-s.fixAt>10000){
                history=[];resetDelay();return {};
            }
            if(prev&&(now<prev.at||now-prev.at>10000||s.progress<prev.atMeters-15||s.remainingSec>prev.left+25)){history=[];resetDelay();}
            if(!history.length||now-history.at(-1).at>=950)history.push({at:now,atMeters:s.progress,left:s.remainingSec});
            while(history.length&&history[0].at<now-90000)history.shift();
            const a=history[0],b=history[Math.floor(history.length/2)],c=history.at(-1);
            const slow=(x,y)=>y.at-x.at>=21000&&y.atMeters-x.atMeters>=30&&x.left-y.left>=1&&
                (x.left-y.left)*2000<=y.at-x.at;
            const creeping=slow(a,b)&&slow(b,c);
            if(s.sky!=null&&forecast!=null&&forecast!==s.sky)skyAt=now;
            if(s.sky!=null)forecast=s.sky;
            // Withdraw a queue-based offer only after sustained recovery on the
            // same route. One quick GPS fix cannot clear a queue.
            if(Number.isFinite(s.delay)&&s.delay>=45&&(s.congested||creeping)){
                peak=Math.max(peak,s.delay);highAt=now;clearedAt=null;
            }
            if(now-highAt>180000)peak=0;
            if(peak>=45&&!s.congested&&!creeping&&s.delay<=peak*.35&&s.delay<=20&&
                now-highAt>=20_000&&c.at-a.at>=20_000&&c.atMeters-a.atMeters>=120&&s.speed>=24){
                clearedAt=now;peak=0;
            }
            return {creeping,skyChanged:skyAt>0&&now-skyAt<=120000,
                clearing:clearedAt!==null&&now-clearedAt<=60000};
        }
        return {observe};
    }
    function weather(analysis){
        const samples=analysis?.segments;
        if(!samples?.length)return null;
        let count=0,dni=0;
        const every=Math.max(1,Math.ceil(samples.length/24));
        for(let i=0;i<samples.length;i+=every){
            const s=samples[i];
            if(!s.weather||!Number.isFinite(s.irradiance?.dni))continue;
            dni+=s.irradiance.dni;count++;
        }
        return !count?null:dni/count<80?'dim':dni/count>300?'bright':'mixed';
    }
    return {separate,branches,safe,constrained,monitor,weather};
});
