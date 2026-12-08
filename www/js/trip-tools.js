(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.TripTools=factory();})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const KEY='solarless_stop_plan';
    const point=p=>p&&Number.isFinite(p.coords?.lat)&&Number.isFinite(p.coords?.lng)&&Math.abs(p.coords.lat)<=85&&Math.abs(p.coords.lng)<=180&&typeof p.name==='string'&&p.name.length<=300&&(p.dwell===undefined||Number.isInteger(p.dwell)&&p.dwell>=0&&p.dwell<=60);
    const same=(a,b)=>!!(a&&b&&Math.abs(a.lat-b.lat)<.00001&&Math.abs(a.lng-b.lng)<.00001);
    function valid(plan,now=Date.now()){return !!(plan&&point(plan.current)&&Array.isArray(plan.pending)&&plan.pending.length<=8&&plan.pending.every(point)&&Number.isFinite(plan.savedAt)&&now>=plan.savedAt&&now-plan.savedAt<12*3600000);}
    function get(){try{const p=JSON.parse(localStorage.getItem(KEY));return valid(p)?p:null;}catch{return null;}}
    function set(plan){if(!valid(plan))throw Error('INVALID_TRIP');localStorage.setItem(KEY,JSON.stringify(plan));return plan;}
    function insert(current,stop,previous,now=Date.now()){
        if(!point(current)||!point(stop)||same(current.coords,stop.coords))throw Error('INVALID_STOP');
        const pending=[previous&&valid(previous,now)&&same(previous.current.coords,current.coords)?previous.current:current,...(valid(previous,now)&&same(previous.current.coords,current.coords)?previous.pending:[])];
        if(pending.length>8||pending.some(p=>same(p.coords,stop.coords)))throw Error('STOP_LIMIT_OR_DUPLICATE');
        return {savedAt:now,current:stop,pending};
    }
    function planFor(points,now=Date.now()){
        const plan={savedAt:now,current:points[0],pending:points.slice(1)};
        if(!valid(plan,now)||points.some((p,i)=>points.slice(0,i).some(other=>same(p.coords,other.coords))))throw Error('INVALID_TRIP');
        return plan;
    }
    // Exact shortest order for the supplied directed time matrix. The start
    // and final destination stay fixed. No requests inside the optimizer.
    function order(points,times){
        const n=points.length-1;
        if(n<1||n>8||times?.length!==n+2||times.some(row=>!Array.isArray(row)||row.length!==n+2))throw Error('INVALID_MATRIX');
        const cache=new Map();
        const cost=(a,b)=>Number.isFinite(times[a][b])&&times[a][b]>=0?times[a][b]:Infinity;
        function best(at,mask){
            if(!mask)return {seconds:cost(at,n+1),path:[]};
            const key=at*256+mask;if(cache.has(key))return cache.get(key);
            let result={seconds:Infinity,path:[]};
            for(let i=0;i<n;i++)if(mask&(1<<i)){
                const next=best(i+1,mask^(1<<i)),seconds=cost(at,i+1)+next.seconds;
                if(seconds<result.seconds)result={seconds,path:[i,...next.path]};
            }
            cache.set(key,result);return result;
        }
        const answer=best(0,(1<<n)-1);
        const original=points.reduce((sum,_,i)=>sum+cost(i,i+1),0);
        if(!Number.isFinite(answer.seconds)||!Number.isFinite(original))throw Error('UNREACHABLE');
        return {savedSeconds:original-answer.seconds,points:[...answer.path.map(i=>points[i]),points[n]]};
    }
    async function optimize(start,points,toll,fetcher,signal){
        planFor(points);
        const coords=[start,...points.map(p=>p.coords)];
        if(!point({coords:start,name:''})||points.length<3)throw Error('INVALID_POINTS');
        const url='https://router.project-osrm.org/table/v1/driving/'+coords.map(p=>p.lng+','+p.lat).join(';')+
            '?annotations=duration'+(toll?'&exclude=toll':'');
        const res=await fetcher(url,{signal});
        if(!res.ok)throw Error('TABLE_FAILED');
        const data=await res.json();
        if(data.code!=='Ok'||[data.sources,data.destinations].some(list=>!Array.isArray(list)||list.length!==coords.length||
            list.some(p=>!Number.isFinite(p?.distance)||p.distance>60||p.distance<0)))throw Error('ACCESS_UNVERIFIED');
        return order(points,data.durations);
    }
    function corridor(coordinates,progress=0){
        const out=[];let at=0,next=progress;
        for(let i=1;i<coordinates.length&&out.length<6;i++){
            const a=coordinates[i-1],b=coordinates[i],length=Math.hypot((b[0]-a[0])*Math.cos((a[1]+b[1])*Math.PI/360),b[1]-a[1])*111195;
            while(length>0&&next<=at+length&&out.length<6){if(next>=at){const t=(next-at)/length;out.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]);}next+=2000;}
            at+=length;
        }
        return out;
    }
    return {get,set,insert,valid,same,corridor,planFor,order,optimize,clear:()=>localStorage.removeItem(KEY)};
});
