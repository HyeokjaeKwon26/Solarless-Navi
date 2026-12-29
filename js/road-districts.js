// Local-only retention policy. The active snapshot remains authoritative.
// A region is a collection of verified road rectangles, never their convex hull.
(function(root,factory){
    if(typeof module==='object'&&module.exports)module.exports=factory(require('./auto-roads'));
    else root.RoadDistricts=factory(root.AutoRoads);
})(typeof self!=='undefined'?self:globalThis,function(A){
    'use strict';
    const slots=6,day=86400000,budget=3*1048576;
    const name=i=>'district-'+i;
    const valid=(r,now)=>r&&A.fresh(r,now)&&/^[a-f0-9]{64}$/.test(r.sha256)&&
        Number.isInteger(r.slot)&&r.slot>=0&&r.slot<slots&&
        Number.isInteger(r.disk)&&r.disk>0&&r.disk<=r.size&&r.size<=budget&&
        Number.isInteger(r.entryCount)&&r.entryCount>0&&r.entryCount<=30000&&
        Number.isFinite(r.visited)&&r.visited<=now&&r.visited>=r.savedAt&&Array.isArray(r.boxes);
    function rank(rows,now,limit=budget){
        const used=new Set(),out=[];
        let size=0;
        for(const r of rows.filter(r=>valid(r,now)).sort((a,b)=>
            (+!!b.regular- +!!a.regular)||b.visited-a.visited||b.savedAt-a.savedAt)){
            if(used.has(r.slot)||size+r.disk>Math.min(budget,limit))continue;
            size+=r.disk;used.add(r.slot);out.push(r);
        }
        return out;
    }
    function keep(old,rows,next,now,limit){
        const live=rank(rows,now,limit).filter(r=>r.sha256!==next.sha256);
        if(!old||!A.fresh(old,now)||old.sha256===next.sha256||
            !A.missing(old.boxes,next.boxes).length)return {rows:live};
        const slot=Array.from({length:slots},(_,i)=>i).find(i=>!live.some(r=>r.slot===i))??live.at(-1).slot;
        const archived={...old,slot,visited:now};
        if(!valid(archived,now))return {rows:live};
        if(live.length===slots&&live.at(-1).regular&&!archived.regular)return {rows:live};
        const kept=rank([archived,...live.filter(r=>r.slot!==slot)],now,limit);
        return kept.includes(archived)?{rows:kept,move:slot}:{rows:live};
    }
    function prune(store,rows=[]){
        for(let i=0;i<slots;i++)if(!rows.some(r=>r.slot===i))store.delete(name(i));
        if(rows.length)store.put(rows,'district-index');else store.delete('district-index');
    }
    // Learn only from verified snapshots from another visit. Quantize an area
    // around the departure; don't store an origin, destination or a new track.
    function home(src,point,now){
        if(!src||!A.fresh(src,now)||src.boxes.length>=32||src.size>2*1048576||
            now-src.savedAt<6*3600000||!point?.every(Number.isFinite))return;
        const [lon,lat]=point;
        if(Math.abs(lat)>74||Math.abs(lon)>179)return;
        const y=Math.round(lat*200)/200,x=Math.round(lon*200)/200;
        const h=.009,w=Math.ceil(h*2000/Math.cos(y*Math.PI/180))/2000;
        const box=[y-h,x-w,y+h,x+w].map(v=>Math.round(v*2000)/2000);
        const need=A.missing([box],src.boxes);
        if(!src.boxes.some(([s,l,n,e])=>lat>s&&lat<n&&lon>l&&lon<e)||!need.length||need.length>32)return;
        return {src,boxes:src.boxes.concat([box]),need,home:true};
    }
    // A hint may add coverage beside an actual route; it may not remove any
    // rectangle, create a detached island, certify a turn or set an ETA.
    function supplement(area,points){
        if(!area||!Array.isArray(points)||!area.need?.length||area.boxes.length>=32||area.other)return;
        for(const p of points){
            if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite))continue;
            const [x,y]=p,k=Math.cos(y*Math.PI/180);
            if(Math.abs(x)>179||Math.abs(y)>74)continue;
            const gap=Math.min(...area.boxes.map(([s,w,n,e])=>111195*Math.hypot(
                Math.max(0,s-y,y-n),Math.max(0,w-x,x-e)*k)));
            if(gap<20||gap>100)continue;
            const h=250/111195;
            const box=[y-h,x-h/k,y+h,x+h/k].map((v,j)=>(j<2?Math.floor:Math.ceil)(v*2000)/2000);
            const more=A.missing([box],[...area.boxes,...area.src?.boxes||[]]);
            if(more.length&&area.need.length+more.length<=128)
                return {...area,boxes:area.boxes.concat([box]),need:area.need.concat(more),fallback:area.fallback||area.boxes};
        }
    }
    return {slots,name,valid,rank,keep,prune,home,supplement};
});
