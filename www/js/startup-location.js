/* Startup hints control the map only. Never restore a route origin from storage. */
(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.StartupLocation=api;
})(globalThis,()=>{
    'use strict';
    const key='solarless_map_hint_v1', hour=3600000;
    function valid(p,now,age){
        return !!p && Number.isFinite(p.lat) && Math.abs(p.lat)<=90 &&
            Number.isFinite(p.lng) && Math.abs(p.lng)<=180 &&
            Number.isFinite(p.accuracy) && p.accuracy>0 && p.accuracy<=5000 &&
            Number.isFinite(p.timestamp) && p.timestamp>0 &&
            p.timestamp<=now+2000 && now-p.timestamp<=age;
    }
    function fromPosition(pos){
        return {lat:pos?.coords?.latitude,lng:pos?.coords?.longitude,
            accuracy:pos?.coords?.accuracy,timestamp:pos?.timestamp};
    }
    function cache(storage){
        let last=0;
        const clear=()=>{last=0;try{storage()?.removeItem(key);}catch{}};
        function read(now=Date.now()){
            try{
                const raw=storage()?.getItem(key);
                if(!raw)return null;
                const p=JSON.parse(raw);
                if(valid(p,now,12*hour))return p;
            }catch{}
            clear();
            return null;
        }
        function remember(p,now=Date.now()){
            if(!valid(p,now,5000)||p.accuracy>100||p.timestamp-last<30000)return;
            // One approximate map center, rounded to ~110 m. No route or heading.
            const hint={lat:Math.round(p.lat*1000)/1000,lng:Math.round(p.lng*1000)/1000,
                timestamp:p.timestamp,accuracy:Math.ceil(p.accuracy)+80};
            try{storage()?.setItem(key,JSON.stringify(hint));last=p.timestamp;}catch{}
        }
        return {read,remember,clear};
    }
    function zoom(accuracy){
        return accuracy<=50?16:accuracy<=100?15:accuracy<=200?14:accuracy<=400?13:
            accuracy<=800?12:accuracy<=1600?11:accuracy<=3200?10:9;
    }
    // Used only after a permission check. Both one-shot providers share a
    // deadline. An early hint is independent of the route readiness promise.
    function acquire(geo,preview,now=Date.now){
        return new Promise((resolve,reject)=>{
            let done=false,remaining=2,best=null;
            const finish=(pos,err,precise)=>{
                if(done)return;
                if(err?.code===1){done=true;reject(err);return;}
                const instant=now(),p=fromPosition(pos);
                if(valid(p,instant,5000)){
                    if(!valid(fromPosition(best),instant,2000)||(instant-p.timestamp<=2000 && p.accuracy<best.coords.accuracy)){
                        best=pos;
                        if(p.accuracy>(precise?50:30)||instant-p.timestamp>2000)preview(p);
                    }
                    if(p.accuracy<=(precise?50:30)&&instant-p.timestamp<=2000){
                        done=true;resolve(pos);return;
                    }
                }
                if(--remaining===0){
                    done=true;
                    if(valid(fromPosition(best),instant,5000))resolve(best);
                    else reject(err||Object.assign(new Error('No recent location'),{code:2}));
                }
            };
            for(const precise of [false,true]){
                if(done)return;
                try{
                    geo.getCurrentPosition(p=>finish(p,null,precise),e=>finish(null,e,precise),
                        {enableHighAccuracy:precise,timeout:precise?12000:8000,maximumAge:2000});
                }catch(e){finish(null,e,precise);}
            }
        });
    }
    return {valid,fromPosition,cache,zoom,acquire};
});
