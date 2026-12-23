/* Developer experiment. Compare bus running speeds locally. Never route on
 * these observations. Only a fixed city-wide URL is sent to MBTA. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./public-traffic'));
    else root.TransitTrial=factory(root.PublicTraffic);
})(globalThis,function(geo){
    'use strict';
    const url='https://api-v3.mbta.com/vehicles?filter%5Broute_type%5D=3&fields%5Bvehicle%5D=latitude,longitude,bearing,current_status,current_stop_sequence,updated_at,trip,route,stop';
    const angle=(a,b)=>Math.abs((a-b+540)%360-180);
    const inside=([x,y])=>x>=-71.35&&x<=-70.88&&y>=42.15&&y<=42.55;
    function shared(graph,point,heading){
        const hits=graph.nearby(point,heading).filter(h=>h.distance<=10&&angle(h.edge.heading,heading)<=20);
        const e=hits[0]?.edge;
        if(!e||e.transitLane||e.ramp||e.bridge||e.tunnel||e.service||
           hits.some(h=>h.edge.transitLane||h.edge.way!==e.way&&h.distance<hits[0].distance+3))return;
        return e;
    }
    function observe(previous,feed,now,graph,origin){
        if(!Array.isArray(feed?.data)||feed.data.length>1200)throw Error('invalid feed');
        const next=new Map(),groups=new Map(),duplicate=new Set();
        for(const v of feed.data){
            const a=v?.attributes,r=v?.relationships,trip=r?.trip?.data?.id,stop=r?.stop?.data?.id;
            if(!a||!trip||!stop||!v.id||a.current_status!=='IN_TRANSIT_TO'||!Number.isInteger(a.current_stop_sequence))continue;
            if(next.has(v.id)){duplicate.add(v.id);continue;}
            const p=[a.longitude,a.latitude],h=a.bearing,at=Date.parse(a.updated_at);
            if(!p.every(Number.isFinite)||!inside(p)||!(h>=0&&h<360&&Number.isFinite(h))||
                !(at<=now&&now-at<=60000)||geo.distance(p,origin)>3500)continue;
            const edge=shared(graph,p,h);
            if(!edge)continue;
            const row={p,h,at,trip,stop,seq:a.current_stop_sequence,way:edge.way};
            next.set(v.id,row);
        }
        for(const id of duplicate)next.delete(id);
        for(const [id,b] of next){
            const a=previous.get(id);
            if(!a||a.way!==b.way||a.trip!==b.trip||a.stop!==b.stop||a.seq!==b.seq||angle(a.h,b.h)>18)continue;
            const dt=(b.at-a.at)/1000,d=geo.distance(a.p,b.p),speed=d*3.6/dt;
            const h=(Math.atan2((b.p[0]-a.p[0])*.74,b.p[1]-a.p[1])*180/Math.PI+360)%360;
            if(dt<25||dt>115||speed<5||speed>70||d<65||d>1000||angle(h,b.h)>20)continue;
            const mid=[(b.p[0]+a.p[0])/2,(b.p[1]+a.p[1])/2];
            if(shared(graph,mid,h)?.way!==b.way)continue;
            if(!groups.has(b.way))groups.set(b.way,[]);
            groups.get(b.way).push({mid,h,speed,trip:b.trip});
        }
        const estimates=[];
        for(const [way,group] of groups){
            for(const anchor of group){
                const votes=new Map();
                for(const row of group)if(geo.distance(row.mid,anchor.mid)<450&&angle(row.h,anchor.h)<20)votes.set(row.trip,row.speed);
                const speeds=[...votes.values()].sort((a,b)=>a-b);
                if(speeds.length<2||speeds.at(-1)>speeds[0]*1.6)continue;
                const middle=Math.floor(speeds.length/2);
                estimates.push({way,h:anchor.h,mid:anchor.mid,speed:(speeds[middle]+speeds[Math.floor((speeds.length-1)/2)])/2,n:speeds.length,at:now});
                break;
            }
        }
        return {next,estimates};
    }
    function create(get=globalThis.fetch){
        let busy,prior=new Map(),estimates=[],last=-Infinity,count=0,failed=false;
        const suspend=()=>{busy?.abort();busy=null;prior.clear();estimates=[];};
        function sample(point,heading,speed,graph,allowed,now=Date.now()){
            if(!allowed||!graph?.nearby||!inside(point)||failed){suspend();return;}
            if(!busy&&count<8&&now-last>=75000){
                count++;last=now;
                const ac=busy=new AbortController(),timer=setTimeout(()=>ac.abort(),6000);
                (async()=>{
                    try{
                        const r=await get(url,{signal:ac.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'});
                        if(!r.ok||!r.body||Number(r.headers.get('content-length'))>480000)throw Error('provider unavailable');
                        const reader=r.body.getReader(),decoder=new TextDecoder();let size=0,text='';
                        for(;;){
                            const part=await reader.read();if(part.done)break;
                            if((size+=part.value.length)>480000){ac.abort();throw Error('budget');}
                            text+=decoder.decode(part.value,{stream:true});
                        }
                        if(busy!==ac||ac.signal.aborted)return;
                        const result=observe(prior,JSON.parse(text+decoder.decode()),Date.now(),graph,point);
                        prior=result.next;estimates=result.estimates;
                    }catch{if(busy===ac){failed=true;prior.clear();estimates=[];}}
                    finally{clearTimeout(timer);if(busy===ac)busy=null;}
                })();
            }
            const state={requests:count,status:failed?'unavailable':count===8&&!busy?'budget':'sampling'};
            if(speed>=8&&Number.isFinite(heading)&&estimates.length){
                const e=shared(graph,point,heading);
                const hit=estimates.find(t=>now>=t.at&&now-t.at<=90000&&e?.way===t.way&&
                    angle(t.h,heading)<=20&&geo.distance(point,t.mid)<450);
                if(hit)return {...state,status:'comparison',vehicles:hit.n,kph:Math.round(hit.speed),ageSec:Math.round((now-hit.at)/1000)};
            }
            return failed||last===now?state:undefined;
        }
        return {sample,suspend,get failed(){return failed;}};
    }
    return {observe,create,url};
});