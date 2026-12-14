// Short-lived pace evidence. This state never leaves memory or learns across trips.
(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.EtaProgress=api;
})(globalThis,function(){
    'use strict';
    function tracker(){
        let key=null,rows=[],stationary=null,delay=0,departed=false;
        function reset(){key=null;rows=[];stationary=null;delay=0;departed=false;}
        function observe(route,now,base,meters,eligible,nearControl=false){
            if(!eligible||!route||![now,base,meters].every(Number.isFinite)||base<0||meters<0){reset();return 0;}
            const last=rows.at(-1);
            if(route!==key||last&&(now<last.now||now-last.now>12000||meters>last.meters+25||
                base>last.base+20||last.meters-meters>50+(now-last.now)*.055))reset();
            else if(last&&now-last.now<950)return delay;
            key=route;
            if(!stationary||Math.abs(meters-stationary.meters)>8)stationary={now,meters};
            // Don't project waiting at a light onto every subsequent intersection or learn parking.
            const stopped=(now-stationary.now)/1000;
            if(stopped>(nearControl?95:55)){rows=[];delay=0;return 0;}
            rows=rows.filter(p=>now-p.now<=150000);
            rows.push({now,base,meters});
            // Ignore the departure queue until continuous progress is established.
            if(!departed){
                if(rows[0].meters-meters<35)return 0;
                departed=true;rows=[rows.at(-1)];return 0;
            }
            const start=rows[0],dt=(now-start.now)/1000,planned=start.base-base,travel=start.meters-meters;
            let target=0;
            if(dt>=32&&planned>=20&&travel>120&&meters>75){
                // Independent halves must both show faster motion before reducing the ETA.
                const mid=rows[Math.floor(rows.length/2)];
                const early=start.base-mid.base-(mid.now-start.now)/1000;
                const late=mid.base-base-(now-mid.now)/1000;
                const gain=planned-dt;
                if(gain>4&&early>1&&late>1){
                    target=-Math.min(100,base*.22,gain/planned*Math.min(base,300)*Math.min(1,dt/90));
                }else if(gain< -5&&early< -1&&late< -1){
                    target=Math.min(90,base*.25,(-gain-Math.min(stopped,nearControl?60:20))*.65);
                    target=Math.max(0,target);
                }
            }
            delay=Math.max(-base*.22,Math.min(base*.25,delay+Math.max(-2,Math.min(2,target-delay))));
            if(meters<=50)delay=0;
            return delay;
        }
        return {observe,reset};
    }
    function passages(samples,controls){
        const out=[];let start=0,prior=null,waiting=0,queue=0;
        for(const row of samples){
            if(!row.valid||!Number.isFinite(row.progress)||!Number.isFinite(row.at)){prior=null;waiting=queue=0;continue;}
            if(!prior||row.at-prior.at>4000||row.at<=prior.at||row.progress<prior.progress-10){
                waiting=queue=0;
                while(start<controls.length&&controls[start].at<=row.progress)start++;
            }else{
                const dt=row.at-prior.at;
                while(start<controls.length&&controls[start].at<=row.progress){
                    const h=controls[start++];
                    if(prior.progress<h.at&&row.progress-prior.progress<150){
                        const at=prior.at+Math.round(dt*(h.at-prior.progress)/(row.progress-prior.progress));
                        out.push({kind:h.kind,m:Math.round(h.at),at,dwellMs:waiting,approachMs:queue});
                    }
                    waiting=queue=0;
                }
                if(controls[start]?.at-row.progress<=75&&Number.isFinite(row.speed)&&row.speed<=3&&Number.isFinite(prior.speed)&&prior.speed<=3){
                    queue+=dt;
                    if(controls[start].at-row.progress<=45)waiting+=dt;
                }
            }
            prior=row;
        }
        return out;
    }
    return {tracker,passages};
});
