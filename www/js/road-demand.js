/* Static exposure features for ETA only. No network access or cross-trip data. */
(function(root,factory){
    if(typeof module==='object'&&module.exports){
        module.exports=factory(require('./road-demand-data'));
        module.exports.create=factory;
    }else root.RoadDemand=factory(root.RoadDemandData);
})(globalThis,function(pack){
    'use strict';
    // Coordinates use a local metric grid in the Boston area. Tile lookup is
    // lazy, bounded, and independent of location / navigation update timers.
    const usable=pack?.version===1&&pack.tiles&&pack.bounds?.length===4;
    const hot=new Map(),groups=usable?pack.groups:{};
    const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const meters=p=>[(p[0]+71.2)*82200,(p[1]-42.25)*111195];
    const suffix={ST:'STREET',AV:'AVENUE',AVE:'AVENUE',BLVD:'BOULEVARD',RD:'ROAD',HWY:'HIGHWAY',PKWY:'PARKWAY',LN:'LANE',DR:'DRIVE',CIR:'CIRCLE',PL:'PLACE',TER:'TERRACE',CT:'COURT',SQ:'SQUARE'};
    function signature(name){
        const text=String(name||'').toUpperCase().replace(/[.']/g,'').trim()
            .replace(/\b[A-Z]+$/,w=>suffix[w]||w).replace(/[^A-Z0-9]/g,'');
        let h=2166136261;
        for(const c of text)h=Math.imul(h^c.charCodeAt(0),16777619);
        return text?(h&0xffffff)||1:0;
    }
    function tile(x,y){
        const ix=Math.floor(x/320),iy=Math.floor(y/320),id=ix+iy*256;
        if(hot.has(id))return hot.get(id);
        const data=pack.tiles[id];
        if(!data)return [];
        const lines=[];
        let pos=0;
        function read(){
            let n=0;
            for(let shift=0;shift<=25;shift+=5){
                const v=chars.indexOf(data[pos++]);
                if(v<0)return NaN;
                n|=(v&31)<<shift;
                if(v<32)return n;
            }
            return NaN;
        }
        function coord(){
            const n=read();
            return n&1?-(n+1)/2:n/2;
        }
        while(pos<data.length){
            const name=read(),bits=read(),vol=read(),len=read();
            if(!(len>=2&&len<=8192)||![name,bits,vol].every(Number.isFinite))return [];
            let a=ix*320+coord(),b=iy*320+coord();
            for(let j=1;j<len;j++){
                const c=a+coord(),d=b+coord(),dx=c-a,dy=d-b,l2=dx*dx+dy*dy;
                if(!Number.isFinite(l2))return [];
                if(l2>0)lines.push({a,b,dx,dy,l2,name,bits,vol});
                a=c;b=d;
            }
        }
        if(hot.size>=64)hot.delete(hot.keys().next().value);
        hot.set(id,lines);
        return lines;
    }
    function match(x,y,nx,ny,name){
        let best,score=Infinity,ambiguous=Infinity;
        const radius=name?14:8;
        for(const e of tile(x,y)){
            if(name&&name!==e.name)continue;
            const dot=nx*e.dx+ny*e.dy,dir=(e.bits>>17)&3;
            if(dot*dot<.80*e.l2||(dir===1&&dot<0)||(dir===2&&dot>0))continue;
            const t=((x-e.a)*e.dx+(y-e.b)*e.dy)/e.l2;
            // Don't project a disconnected street onto a nearby segment end.
            if(t<0||t>1)continue;
            const err=Math.abs((x-e.a)*e.dy-(y-e.b)*e.dx)/Math.sqrt(e.l2);
            if(err>radius)continue;
            const penalty=err+(1-dot*dot/e.l2)*14;
            if(penalty<score){
                if(best&&(best.e.name!==e.name||best.e.vol!==e.vol||best.e.bits!==e.bits))ambiguous=score;
                best={e,reverse:dot<0};score=penalty;
            }else if(best.e.name!==e.name||best.e.vol!==e.vol||best.e.bits!==e.bits)ambiguous=Math.min(ambiguous,penalty);
        }
        return ambiguous-score<2?null:best;
    }
    function describe(line,steps,date){
        const result=Array.isArray(steps)?steps.map(()=>null):[];
        if(!usable||!Array.isArray(line)||line.length<2||!result.length||line.length>100000||steps.length>4096)return result;
        const [w,s,e,n]=pack.bounds;
        if(!line.some(p=>p&&p[0]>=w&&p[0]<=e&&p[1]>=s&&p[1]<=n))return result;
        const distances=steps.map(v=>v?.distance??v?.meters);
        if(!distances.every(d=>Number.isFinite(d)&&d>=0))return result;
        const total=distances.reduce((a,b)=>a+b,0);
        if(total<20||total>1000000)return result;
        let length=0,prev;
        const edges=[];
        for(const ll of line){
            if(!Array.isArray(ll)||!Number.isFinite(ll[0])||!Number.isFinite(ll[1])||
               Math.abs(ll[0])>180||Math.abs(ll[1])>90)return result;
            const xy=meters(ll);
            if(prev){
                const dx=xy[0]-prev[0],dy=xy[1]-prev[1],d=Math.hypot(dx,dy);
                if(d>.01)edges.push({x:prev[0],y:prev[1],dx:dx/d,dy:dy/d,d});
                length+=d;
            }
            prev=xy;
        }
        if(!edges.length||!Number.isFinite(length)||Math.abs(total-length)>Math.max(8,total*.065))return result;
        let i=0,offset=0,checks=0;
        for(let j=0;j<steps.length;j++){
            const name=signature(steps[j].name),span=distances[j]*length/total;
            let todo=span,hit=0,volume=0,peak=0,peakWeight=0,speed=0,kms=0,weightedLanes=0,load=0;
            const votes=new Array(8).fill(0);
            while(todo>.001&&i<edges.length){
                const f=edges[i],part=Math.min(todo,f.d-offset);
                const count=Math.ceil(part/22);
                if(span>=20&&part>0){
                    for(let q=0;q<count;q++){
                        const at=offset+(q+.5)*part/count,x=f.x+f.dx*at,y=f.y+f.dy*at;
                        if(x<(w+71.2)*82200||x>(e+71.2)*82200||y<(s-42.25)*111195||y>(n-42.25)*111195)continue;
                        if(++checks>8000)return result.map(()=>null);
                        const pick=match(x,y,f.dx,f.dy,name);
                        if(!pick)continue;
                        const wt=part/count,{bits,vol}=pick.e,cls=bits&7,lanes=(bits>>3)&15;
                        if(!cls||!lanes)continue;
                        const mph=5*((bits>>(pick.reverse?12:7))&31);
                        hit+=wt;votes[cls]+=wt;weightedLanes+=lanes*wt;
                        if(mph>=5&&mph<=85){speed+=mph*wt;kms+=wt;}
                        const k=(bits>>19)&31;
                        if(vol&&vol<=400000){
                            volume+=wt;load+=vol*wt;
                            if(k>=4&&k<=20){peak+=k*wt;peakWeight+=wt;}
                        }
                    }
                }
                todo-=part;offset+=part;
                if(offset>=f.d-.001){i++;offset=0;}
            }
            const winning=Math.max(...votes);
            if(hit<Math.max(18,span*.55)||winning<hit*.6)continue;
            const full=volume>=span*.55;
            result[j]={distance:Math.min(distances[j],hit*total/length),coverage:Math.min(1,hit/span),
                lanes:weightedLanes/hit,aadt:full?Math.round(load/volume):null,
                kFactor:full&&peakWeight>=span*.55?peak/peakWeight/100:null,
                limitKmh:kms>=span*.55?speed/kms*1.609344:null,roadClass:votes.indexOf(winning),
                volumeCoverage:Math.min(1,volume/span)};
        }
        return result;
    }
    return {describe,groups,signature};
});
