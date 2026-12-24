/* Recovery decisions are made on provider road geometry. Predicted points are
 * search hints only; never use them as positions, actual origins or guidance. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory();
    else root.MovingRecovery=factory();
})(globalThis,function(){
    'use strict';
    const rad=Math.PI/180,finite=Number.isFinite;
    const clip=(x,a,b)=>Math.max(a,Math.min(b,x));
    const diff=(a,b)=>Math.abs((a-b+540)%360-180);
    const ll=p=>[p.lng,p.lat];
    const xy=(a,b)=>[(b[0]-a[0])*111195*Math.cos(a[1]*rad),(b[1]-a[1])*111195];
    const dist=(a,b)=>Math.hypot(...xy(a,b));
    const angle=(x,y)=>(Math.atan2(x,y)/rad+360)%360;
    const bearing=(a,b)=>angle(...xy(a,b));
    const valid=p=>p&&[p.lat,p.lng,p.at,p.accuracy,p.speed].every(finite)&&p.accuracy>0&&p.accuracy<=25&&p.speed>=0;
    const round=x=>Math.round(x*10)/10;
    function forward(a,course,m){
        const cos=Math.cos(a[1]*rad);
        if(Math.abs(cos)<.05)return null;
        const v=[a[0]+Math.sin(course*rad)*m/(111195*cos),a[1]+Math.cos(course*rad)*m/111195];
        return Math.abs(v[0])<=180&&Math.abs(v[1])<=90?v:null;
    }
    function at(line,m){
        for(let i=1;i<line.length;i++){
            const a=line[i-1],b=line[i],d=dist(a,b);
            if(d>0&&m<=d)return a.map((v,k)=>v+(b[k]-v)*m/d);
            m-=d;
        }
        return line.at(-1);
    }
    function prefix(line,p,limit){
        let best=Infinity,s=0,along=0;
        for(let i=1;i<line.length&&s<limit;i++){
            const a=line[i-1],[x,y]=xy(a,p),[u,v]=xy(a,line[i]),l=Math.hypot(u,v);
            if(!l)continue;
            const r=clip((x*u+y*v)/(l*l),0,Math.min(1,(limit-s)/l));
            const d=Math.hypot(x-u*r,y-v*r);
            if(d<best){best=d;along=s+r*l;}
            s+=l;
        }
        return {along,gap:best};
    }
    const geometry=r=>r?.analyzed?.coordinates||r?.geometry?.coordinates;
    const steps=r=>r?.routeSteps||r?.raw?.legs?.flatMap(l=>l.steps||[])||r?.legs?.flatMap(l=>l.steps||[])||[];
    function turns(route,max=550){
        let meters=0;const out=[];
        for(const s of steps(route)){
            if(meters>max)break;
            const m=s.maneuver||{},mod=m.modifier||'';
            if(m.type&&!['depart','arrive','notification'].includes(m.type)&&
                (!['new name','continue'].includes(m.type)||/right|left|uturn/.test(mod))){
                out.push({meters,mod,type:m.type,hard:/sharp|uturn/.test(mod)});
            }
            meters+=Math.max(0,Number(s.distance)||0);
        }
        for(const m of route?.maneuvers||[]){
            if(m.cumulativeDistance>max)break;
            if(m.verifiedBranch)out.push({meters:m.cumulativeDistance,mod:m.modifier,type:'fork',hard:false});
        }
        return out.sort((a,b)=>a.meters-b.meters);
    }
    function complexity(r){
        const list=turns(r,1800);
        let cost=0;
        for(let i=0;i<list.length;i++){
            const m=list[i];
            cost+=m.mod==='uturn'?25:m.hard?10:0;
            if(i&&m.meters-list[i-1].meters<70)cost+=6;
        }
        return Math.min(48,cost);
    }
    function requiredLead(fix,turn){
        const v=fix.speed/3.6;
        const complex=turn?.hard||/ramp|fork|roundabout|rotary/.test(turn?.type)||fix.speed>=50;
        return v<1.5?0:clip(v*(turn?.hard?6:complex?4.5:3.5)+Math.min(8,fix.accuracy),12,130);
    }
    function assess(r,origin,fix,now,misses=[]){
        const line=geometry(r),list=turns(r),turn=list[0];
        const ok={allowed:true,reason:'clear',risk:complexity(r)};
        if(!line||line.length<2||!valid(origin)||origin.speed<7||!finite(origin.heading))return ok;
        const fresh=valid(fix)&&fix.at>=origin.at&&now-fix.at<=4000&&now>=fix.at-300;
        if(!fresh)return {...ok,allowed:false,reason:'await-fix'};
        const seconds=Math.max(0,(now-origin.at)/1000),v=fix.speed/3.6;
        const moved=dist(ll(origin),ll(fix));
        // Keep only the prefix: a nearby crossing later in a loop is not progress.
        const bound=Math.max(60,moved+35,Math.min(300,seconds*(v+origin.speed/3.6)*.65+35));
        const pos=prefix(line,ll(fix),bound);
        const projected=pos.along+v*Math.min(1.2,Math.max(0,(now-fix.at)/1000));
        // Ordinary turns need a minimum lead, with a longer margin for
        // reversals, ramps and high speeds. Score marginal but usable
        // alternatives locally instead of delaying them with another fetch.
        const complex=turn?.hard||/ramp|fork|roundabout|rotary/.test(turn?.type)||fix.speed>=50;
        const need=requiredLead(fix,turn);
        let left=turn?turn.meters-projected:null;
        const point=turn?at(line,turn.meters):null;
        const exit=point?bearing(point,at(line,turn.meters+23)):null;
        const repeat=point&&misses.some(h=>now>=h.at&&now-h.at<90000&&dist(h.point,point)<32&&diff(h.exit,exit)<38);
        const first=bearing(line[0],at(line,Math.min(22,Math.max(6,turn?.meters??22))));
        const error=diff(first,origin.heading);
        // At a right-angle turn, a perpendicular projection can stop exactly
        // at the corner even when the car has already passed it and stopped.
        if(turn&&turn.meters<=150&&moved>10&&error<32&&fix.accuracy<=15){
            const approach=bearing(at(line,Math.max(0,turn.meters-24)),point);
            const beyond=dist(point,ll(fix));
            if(diff(approach,origin.heading)<28&&diff(approach,bearing(point,ll(fix)))<30&&
                diff(approach,exit)>55&&beyond>Math.max(8,fix.accuracy*1.5))left=Math.min(left,-beyond);
        }
        const report={...ok,leadM:left===null?null:round(left),needM:round(need),movedM:round(moved),
            turnM:turn?round(turn.meters):null,headingError:Math.round(error),repeat:!!repeat,
            risk:ok.risk+(repeat?75:0)+(left!==null&&left<need+40?15:0)};
        let reason;
        if(pos.gap>Math.max(24,fix.accuracy*2)&&moved>20)reason='road-missed';
        else if(turn&&moved>10&&left< -Math.max(4,fix.accuracy))reason='passed-turn';
        else if(turn&&need&&left<need){
            // Only a gentle continuation already aligned with the course
            // can use a shorter cue. Never expedite a crossing or a U-turn.
            const continuing=!complex&&!repeat&&turn.type==='continue'&&v<7&&
                left>=Math.max(10,v*2.7+fix.accuracy)&&pos.gap<6&&fix.accuracy<=6&&
                finite(fix.heading)&&error<=20&&diff(fix.heading,exit)<20;
            if(!continuing)reason='short-lead';
            else report.reason='aligned-continuation';
        }
        else if(error>120&&origin.speed>=12&&origin.accuracy<=15)reason='backwards';
        else if(repeat&&turn.meters<110&&v>2)reason='repeat-turn';
        return reason?{...report,allowed:false,reason}:report;
    }
    function create(){
        let last=null,misses=[],latency=1,departure=null,probeAt=-Infinity,history=[];
        function reset(){last=departure=null;misses=[];latency=1;probeAt=-Infinity;history=[];}
        function observe(fix){
            if(!valid(fix)){last=null;history=[];return;}
            if(last&&fix.at<last.at)return;
            last={...fix};
            // A short in-memory course, never extrapolated. A bad fix, gap
            // or stop breaks the evidence rather than spanning two roads.
            if(fix.speed<7||fix.accuracy>10||!finite(fix.heading)){history=[];return;}
            if(history.length&&fix.at-history.at(-1).at>2500)history=[];
            while(history.length&&history[0].at<fix.at-8000)history.shift();
            if(history.at(-1)?.at===fix.at)history.pop();
            const {at,lng,lat,heading,accuracy,speed}=fix;
            history.push({at,lng,lat,heading,accuracy,speed});
            if(history.length>20)history.shift();
        }
        function missed(r,progress,now){
            if(!finite(progress)||!geometry(r)?.length)return;
            const turn=turns(r,progress+45).filter(m=>m.meters>=progress-45)
                .sort((a,b)=>Math.abs(a.meters-progress)-Math.abs(b.meters-progress))[0];
            if(!turn)return;
            const point=at(geometry(r),turn.meters),exit=bearing(point,at(geometry(r),turn.meters+23));
            misses=[...misses.filter(h=>now-h.at<90000).slice(-3),{at:now,point,exit}];
        }
        function request(now){
            const origin=last;
            if(!valid(origin)||now<origin.at-300||now-origin.at>3500||origin.speed<7||!finite(origin.heading))return null;
            function check(r,time){
                const decision=assess(r,origin,last,time,misses);
                if(decision.reason!=='await-fix'||!valid(last)||time-last.at<=4000)return decision;
                // A gap alone cannot invalidate a usable road. Keep the
                // geometry for reacquisition only. presentRouteAtLastFix(true)
                // withholds directions until two new fixes confirm the match.
                const atFix=assess(r,origin,last,last.at,misses);
                return atFix.allowed?{...atFix,reason:'position-hold',positionOnly:true}:decision;
            }
            const ready=time=>{latency=.6*latency+.4*clip((time-now)/1000,.2,4);};
            function probe(raw,time){
                if(time-probeAt<12000||!last||time-last.at>2500||last.speed<7||
                    !finite(last.heading)||diff(last.heading,origin.heading)>40)return null;
                const v=last.speed/3.6;
                const radius=clip((Math.max(0,(time-last.at)/1000)+latency+5)*v,32,125);
                // A legally enterable cross street beyond the reaction window
                // can break a U-turn loop. Never invent a junction or connection.
                let hint=forward(ll(last),last.heading,radius),type='forward';
                for(const s of steps(raw)){
                    for(const x of s.intersections||[]){
                        if(!x.location||!Array.isArray(x.bearings))continue;
                        const d=dist(ll(last),x.location);
                        if(d<radius||d>radius+75||diff(bearing(ll(last),x.location),last.heading)>32)continue;
                        if(!Number.isInteger(x.in)||!Number.isInteger(x.out))continue;
                        const i=x.bearings.findIndex((h,i)=>finite(h)&&x.entry?.[i]===true&&i!==x.in&&i!==x.out&&diff(h,last.heading)<105);
                        if(i<0)continue;
                        hint=forward(x.location,x.bearings[i],38);type='junction';break;
                    }
                    if(type==='junction')break;
                }
                if(!hint)return null;
                probeAt=time;
                return {hint,type,heading:last.heading,start:ll(last),radius:round(radius)};
            }
            return {origin,check,ready,probe,previous:history.length===2?history[0]:undefined,track:history.length>=3?history.slice():undefined};
        }
        function departureConflict(line,now){
            if(!last||last.accuracy>12||!finite(last.heading)||!line?.length||now-last.at>2500)return false;
            if(!departure||departure.line!==line)departure={line,start:last,count:0};
            const d=departure;
            if(d.done||now-d.start.at>90000||dist(line[0],ll(last))>110)return false;
            if(last.speed<8||diff(last.heading,bearing(line[0],at(line,32)))<125){d.count=0;return false;}
            if(d.lastAt===last.at)return false;
            d.count=d.lastAt&&last.at-d.lastAt<=3000?d.count+1:1;d.lastAt=last.at;
            if(d.count<3||dist(ll(d.start),ll(last))<22||diff(bearing(ll(d.start),ll(last)),last.heading)>45)return false;
            d.done=true;return true;
        }
        return {observe,reset,request,missed,departureConflict};
    }
    // Only use an intermediate, mapped Y junction when road geometry and
    // the legal outbound bearings independently agree on the chosen branch.
    function forks(r){
        const found=[],real=r.maneuvers||[];
        let offset=0;
        for(const s of steps(r)){
            const line=s.geometry?.coordinates;
            const length=Number(s.distance)||0;
            if(line?.length>=3&&length>=145&&!/roundabout|rotary/.test(s.maneuver?.type)){
                let cursor=0,walk=0;
                for(const j of (s.intersections||[]).slice(1)){
                    const b=j.bearings,incoming=b?.[j.in],outgoing=b?.[j.out];
                    if(!j.location||!Array.isArray(b)||!finite(incoming)||!finite(outgoing)||j.in===j.out||
                        !Array.isArray(j.entry)||j.entry.length!==b.length||j.entry[j.out]!==true)continue;
                    const approach=(incoming+180)%360;
                    const arms=b.filter((h,k)=>j.entry[k]===true&&k!==j.in&&finite(h)&&diff(h,approach)<=55);
                    if(arms.length!==2||!arms.includes(outgoing)||diff(...arms)<21||diff(...arms)>78)continue;
                    while(cursor<line.length&&dist(line[cursor],j.location)>3){
                        if(cursor+1<line.length)walk+=dist(line[cursor],line[cursor+1]);
                        cursor++;
                    }
                    if(cursor>=line.length||walk<70||length-walk<70||dist(at(line,walk),j.location)>4)continue;
                    const before=bearing(at(line,walk-16),j.location),after=bearing(j.location,at(line,walk+16));
                    if(diff(approach,before)>15||diff(outgoing,after)>15||
                        real.some(m=>Math.abs(m.cumulativeDistance-offset-walk)<80)||
                        found.some(m=>Math.abs(m.cumulativeDistance-offset-walk)<120))continue;
                    const other=arms.find(h=>h!==outgoing);
                    if(diff(other,after)<20)continue;
                    found.push({type:'fork',modifier:(outgoing-other+540)%360-180<0?'slight left':'slight right',
                        location:j.location,bearingBefore:before,bearingAfter:after,name:s.name||'',ref:s.ref||'',
                        junction:j,cumulativeDistance:offset+walk,verifiedBranch:true});
                }
            }
            offset+=length;
        }
        return found;
    }
    return {create,assess,requiredLead,turns,complexity,bearing,dist,forks};
});
