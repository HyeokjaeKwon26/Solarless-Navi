/* Bounded foreground look-ahead. No timers, network, storage or GPS requests.
 * Projected route positions are used to select work only. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory();
    else root.BranchSchedule=factory();
})(globalThis,function(){
    'use strict';
    const finite=Number.isFinite;
    const valid=p=>Array.isArray(p)&&finite(p[0])&&finite(p[1])&&Math.abs(p[0])<180&&Math.abs(p[1])<=75;
    function index(line){
        if(!Array.isArray(line)||line.length<2||line.length>50000||!valid(line[0]))return null;
        const m=new Float64Array(line.length);
        for(let i=1;i<m.length;i++){
            const a=line[i-1],b=line[i];
            if(!valid(b))return null;
            m[i]=m[i-1]+111195*Math.hypot((b[0]-a[0])*Math.cos((b[1]+a[1])*Math.PI/360),b[1]-a[1]);
        }
        return m;
    }
    function lowerBound(m,p){
        let lo=0,hi=m.length-1;
        while(lo<hi){
            const mid=(lo+hi)>>1;
            if(m[mid]<p)lo=mid+1;else hi=mid;
        }
        return lo;
    }
    function create(){
        let current,shape,meters,busy=false,lastAt=-Infinity,lastTurn=-Infinity,lastLoc=-Infinity;
        let recent=[],allocated=0,defer=-Infinity,stamp=-Infinity;
        // Do not reset the rolling power budget on a reroute or a new leg.
        function reset(){
            current=shape=meters=null;
            busy=false;lastAt=lastTurn=lastLoc=-Infinity;
        }
        function sample({now,key,line,enabled,fix,progress,gap,turnMeters}){
            if(!enabled||!key||!finite(now)||!fix||!finite(fix.at)||now-fix.at>2500||now-fix.at< -300||
                !valid([fix.lng,fix.lat])||!finite(fix.speed)||fix.speed<7||fix.speed>=160||
                !finite(fix.accuracy)||fix.accuracy<=0||fix.accuracy>10||
                !finite(fix.heading)||fix.heading<0||fix.heading>=360||
                !finite(progress)||progress<0||!finite(gap)||gap<0||gap>65)return null;
            if(current!==key||shape!==line){
                reset();current=key;shape=line;meters=index(line);
            }
            if(!meters||busy||fix.at<=lastAt||now<defer||meters.at(-1)-progress<55)return null;
            lastAt=fix.at;
            recent=recent.filter(batch=>now-batch.at<60000);
            if(recent.length>=4)return null;
            const drift=gap>Math.max(8,1.5*fix.accuracy);
            if(now-stamp<(drift?3500:11000))return null;
            const from=Math.max(0,lowerBound(meters,progress-24)-1);
            const to=Math.min(from+128,lowerBound(meters,progress+230)+1);
            if(to-from<2||meters[to-1]<progress+20)return null;
            const horizon=Math.max(45,Math.min(210,fix.speed/3.6*15));
            let turn=finite(turnMeters)&&turnMeters>0&&turnMeters<=horizon?progress+turnMeters:null;
            for(let i=from+1;turn===null&&i<to-1&&meters[i]<=progress+horizon;i++){
                if(meters[i]<=progress+3)continue;
                const a=line[i-1],b=line[i],c=line[i+1],k=Math.cos(b[1]*Math.PI/180);
                const x=(b[0]-a[0])*k,y=b[1]-a[1],u=(c[0]-b[0])*k,v=c[1]-b[1];
                if(x*u+y*v<.86*Math.hypot(x,y)*Math.hypot(u,v))turn=meters[i];
            }
            if(!drift&&(progress-lastLoc<40||turn!==null&&Math.abs(turn-lastTurn)<35||
                turn===null&&(now-stamp<29000||recent.length>=3)))return null;
            // Keep one call and the minimum useful budget available for
            // the first drift in a minute, even on a road with many turns.
            // Cancelled work remains fully charged across route changes.
            const trigger=drift?'drift':turn!==null?'turn':'crossing';
            const minimum=12,reserve=!drift&&recent.length>=2&&!recent.some(job=>job.drift);
            if(reserve&&recent.length>=3)return null;
            const left=100-recent.reduce((n,v)=>n+v.ms,0)-(reserve?minimum:0);
            const budgetMs=Math.floor(Math.min(left,drift?65:turn!==null?40:24));
            if(budgetMs<minimum)return null;
            if(!drift){lastLoc=progress;if(turn!==null)lastTurn=turn;}
            stamp=now;allocated=budgetMs;recent.push({at:now,ms:budgetMs,drift});busy=true;
            return {line:line.slice(from,to),trigger,budgetMs};
        }
        function complete(result,now){
            if(!busy)return;
            busy=false;
            if(finite(result?.elapsedMs)&&result.elapsedMs>=0&&result.reason!=='foreground')
                recent.at(-1).ms=Math.max(result.reason==='time-limit'?allocated:1,Math.ceil(result.elapsedMs));
            if(finite(now)&&(!result||result.elapsedMs>65))defer=now+30000;
            else if(finite(now)&&result.reason==='time-limit')defer=now+Math.min(30000,allocated*450);
        }
        // Reuse the active distance index on the navigation thread. A cold
        // request still uses the same validated path as the offline replay.
        return {sample,complete,reset,remainder:(line,progress)=>
            remainder(line,progress,shape===line?meters:undefined)};
    }
    // Forward only. A route hint ends at the existing leg's destination.
    // Even for an unusually long journey the worker gets at most 512 pairs.
    function remainder(line,progress,known){
        if(!finite(progress)||progress<0)return;
        const meters=known||index(line);
        if(!meters)return;
        const from=Math.max(line.length-512,lowerBound(meters,progress+15));
        if(line.length-from<3)return;
        return line.slice(from);
    }
    return {create,remainder};
});
