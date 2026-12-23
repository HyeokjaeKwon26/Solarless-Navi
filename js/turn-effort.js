/* Direction-specific difficulty. No vehicle lane or driver intent is inferred. */
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./route-state'));
    else root.TurnEffort=factory(root.RouteState);
})(globalThis,function(state){
    'use strict';
    const side=m=>/^(slight |sharp )?(left|right)$/.test(m?.modifier)&&
        ['turn','end of road','fork','merge','off ramp','on ramp'].includes(m.type)?m.modifier.split(' ').at(-1):null;
    const key='solarless_turn_choices_v1', ttl=45*86400000;
    let enabled=false,store,clock=Date.now,hash,rows=[],approach=null;
    const valid=r=>r&&typeof r.id==='string'&&Number.isFinite(r.at)&&clock()>=r.at&&clock()-r.at<ttl;
    function configure(storage,on,now,id){
        enabled=!!on;store=storage;clock=now||Date.now;hash=id;rows=[];approach=null;
        if(enabled)try{
            rows=JSON.parse(storage.getItem(key)||'[]').filter(valid).slice(-120);
            if(rows.length||storage.getItem(key))store.setItem(key,JSON.stringify(rows));
        }catch{}
    }
    function clear(){rows=[];approach=null;store?.removeItem(key);}
    function identity(m){
        const p=m?.location,h=m?.bearing_before??m?.bearingBefore;
        if(!enabled||!side(m)||!Array.isArray(p)||![p[0],p[1],h].every(Number.isFinite))return null;
        try{return hash(['turn',p[0].toFixed(4),p[1].toFixed(4),Math.round(h/30)%12,side(m)].join('|'));}catch{return null;}
    }
    function repeated(m){
        if(!enabled||rows.length<3)return false;
        const id=identity(m);
        return !!id&&rows.filter(r=>r.id===id&&valid(r)).length>=3;
    }
    function observe(turn,fix,trip){
        if(!enabled)return;
        if(approach&&(approach.trip!==trip||fix.at-approach.at>25000))approach=null;
        if(!trip||!turn||fix.accuracy>10||turn.distanceFromCar>85||turn.distanceFromCar<0)return;
        const id=identity(turn);
        if(id)approach={id,at:fix.at,trip,point:turn.location,incoming:turn.bearingBefore};
    }
    function bypass(fix,trip){
        const a=approach;approach=null;
        if(!enabled||!a||a.trip!==trip||fix.at<a.at||fix.at-a.at>25000||
            ![fix.speed,fix.accuracy,fix.heading,fix.lat,fix.lng,fix.at].every(Number.isFinite)||
            fix.speed<7||fix.accuracy<=0||fix.accuracy>10||Math.abs(clock()-fix.at)>3500)return false;
        const x=(fix.lng-a.point[0])*111195*Math.cos(fix.lat*Math.PI/180),y=(fix.lat-a.point[1])*111195;
        const delta=b=>Math.abs((b-a.incoming+540)%360-180);
        // Count a verified straight-through departure, not a GPS jump,
        // uncertain position, or stopping near the approach.
        if(Math.hypot(x,y)<18||Math.hypot(x,y)>135||delta(Math.atan2(x,y)*180/Math.PI)>28||delta(fix.heading)>30)return false;
        const at=new Date(fix.at).setHours(0,0,0,0);
        if(rows.some(r=>r.id===a.id&&r.at===at))return false;
        const next=[...rows.filter(valid),{id:a.id,at}].slice(-120);
        try{store.setItem(key,JSON.stringify(next));rows=next;return true;}catch{return false;}
    }
    function assess(step,next){
        const m=next?.maneuver,dir=side(m),from=side(step?.maneuver),meters=step?.distance;
        const lanes=dir&&state?.maneuverLaneGuidance?.(next);
        // Count the minimum span from the entry side, not actual lane changes.
        const span=lanes&&from&&from!==dir?Math.min(...lanes.valid.map(i=>from==='right'?lanes.total-i:i-1)):0;
        const weave=span>=1&&meters>0&&meters<=Math.min(180,55+span*40);
        const across=!!dir&&['right','left'].includes(next.driving_side)&&dir!==next.driving_side;
        const tagged=next?.tags?.turn_protection||m?.protection;
        const exposed=across&&tagged==='unprotected';
        const avoided=!!dir&&repeated(m);
        const weight=weave?Math.min(7,1+span+(meters<100?2:0)):0;
        return {weave,span,across,exposed,avoided,score:weight+(exposed?2:0)+(avoided?3:0)};
    }
    function delay(s,activity,controlled,learned){
        if(learned)return 0;
        // Unknown signal phases stay unknown. Only charge a residual for
        // short cross-lane transfers or an explicitly unprotected turn.
        return Math.min(16,(s.weave?Math.min(9,2*s.span):0)*(0.6+activity)+
            (s.exposed&&!controlled?2+activity*4:0));
    }
    return {assess,delay,configure,clear,observe,bypass};
});
