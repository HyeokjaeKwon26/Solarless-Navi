/* Post-drive review. No tiles, requests, risk scores or brightness-derived cues. */
(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.FieldReview=api;
})(globalThis,function(){
    'use strict';
    function continuous(a,b){
        return !!a&&!!b&&a.valid&&b.valid&&a.route===b.route&&a.seq+1===b.seq&&
            b.at>a.at&&b.at-a.at<=4000&&!b.resumed;
    }
    // Equal time bins, with one real fix at most in each bin. Do not move a
    // prompt towards a high reading, alert, exposed street or a known label.
    function prompts(rows){
        if(!rows.length)return [];
        const t=rows[0].at,span=rows.at(-1).at-t;
        const count=Math.min(6,Math.max(1,Math.floor(span/30000)));
        const picks=[];
        for(let j=0;j<count;j++){
            const center=t+span*(j+.5)/count;
            let index=-1,error=Infinity;
            for(let i=0;i<rows.length;i++){
                const d=Math.abs(rows[i].at-center);
                if(d<=span/(2*count)&&d<error&&rows[i].accuracy<=15&&rows[i].accuracy>0&&
                   (!picks.length||rows[i].at-rows[picks.at(-1)].at>=20000)){
                    index=i;error=d;
                }
            }
            if(index>=0)picks.push(index);
        }
        return picks;
    }
    function project(rows){
        let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity;
        const origin=rows.find(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lng));
        if(!origin)return {};
        const cos=Math.cos(origin.lat*Math.PI/180);
        const points=rows.map((r,i)=>{
            if(!Number.isFinite(r.lat)||!Number.isFinite(r.lng))return null;
            const x=(((r.lng-origin.lng)+540)%360-180)*cos,y=origin.lat-r.lat;
            left=Math.min(left,x);right=Math.max(right,x);bottom=Math.min(bottom,y);top=Math.max(top,y);
            return {x,y,link:continuous(rows[i-1],r)};
        });
        // Preserve north-up scale. Break the trace across pauses, reroutes and rejected fixes.
        const w=right-left,h=top-bottom;
        return {points,w,h,cx:(left+right)/2,cy:(top+bottom)/2};
    }
    function layout(model,width,height){
        if(!model.points)return [];
        const scale=Math.min((width-36)/Math.max(1e-6,model.w),(height-36)/Math.max(1e-6,model.h));
        return model.points.map(p=>p&&({x:width/2+(p.x-model.cx)*scale,y:height/2+(p.y-model.cy)*scale,link:p.link}));
    }
    function nearest(points,x,y,active){
        let best=24*24,found=-1;
        for(let i=0;i<points.length;i++){
            const p=points[i];
            if(!p)continue;
            const d=(p.x-x)**2+(p.y-y)**2;
            if(d<best||d===best&&Math.abs(i-active)<Math.abs(found-active)){found=i;best=d;}
        }
        return found;
    }
    function paint(canvas,points,index,marks=[],numbers=new Map()){
        const w=canvas.clientWidth,h=canvas.clientHeight;
        if(!w||!h)return;
        const ratio=Math.min(2,globalThis.devicePixelRatio||1);
        canvas.width=w*ratio;canvas.height=h*ratio;
        const c=canvas.getContext('2d');
        c.scale(ratio,ratio);
        c.lineCap='round';c.lineJoin='round';c.lineWidth=3.5;
        function path(stop,color){
            c.beginPath();c.strokeStyle=color;
            for(let i=0;i<=stop;i++){
                const p=points[i];if(!p)continue;
                if(p.link&&points[i-1])c.lineTo(p.x,p.y);
                else c.moveTo(p.x,p.y);
            }
            c.stroke();
        }
        function dot(p,r,color){
            if(!p)return;
            c.fillStyle=color;c.beginPath();c.arc(p.x,p.y,r,0,Math.PI*2);c.fill();
        }
        path(points.length-1,'#79aaff');
        path(index,'#59ddbe');
        dot(points[0],5,'#ffffff');
        const last=points.at(-1);
        if(last){c.fillStyle='#eef5ff';c.fillRect(last.x-4,last.y-4,8,8);}
        const occupied=[];
        function marker(k){
            const p=points[k];
            if(!p)return;
            const active=k===index;
            const number=numbers.get(k);
            if(!active&&occupied.some(q=>Math.hypot(q.x-p.x,q.y-p.y)<23)){
                if(!occupied.some(q=>Math.hypot(q.x-p.x,q.y-p.y)<15))dot(p,3,'#ffbe53');
                return;
            }
            occupied.push(p);
            dot(p,active?13:11,'#ffffff');dot(p,active?11:9,active?'#ffca55':'#24435e');
            if(number){
                c.textAlign='center';c.textBaseline='middle';c.font='bold '+(number>=100?9:12)+'px sans-serif';
                c.fillStyle=active?'#102035':'white';
                c.fillText(String(number),p.x,p.y+.5);
            }
        }
        marker(index);
        for(const k of marks)if(k!==index)marker(k);
    }
    // Retain the independent interval sample. Add blind, equal-sized strata for
    // exploratory review only. The seed is stable across a trip reload.
    function balanced(rows){
        const picks=prompts(rows),tags=new Map(picks.map(i=>[i,'interval']));
        let seed=(rows[0]?.at||1)>>>0;
        function draw(type,predicate){
            let chosen=-1,n=0;
            for(let i=0;i<rows.length;i++){
                const r=rows[i];
                if(!r.valid||!(r.accuracy>0&&r.accuracy<=15)||!(r.live?.sunAltitude>0)||
                    !predicate(r)||picks.some(j=>Math.abs(r.at-rows[j].at)<15000))continue;
                seed=(Math.imul(seed,1664525)+1013904223)>>>0;
                if(seed/4294967296<1/++n)chosen=i;
            }
            if(chosen>=0){picks.push(chosen);tags.set(chosen,type);}
        }
        // Ask about contrasting, time-aligned camera samples without revealing
        // the signal. Leave interval controls untouched even when camera is off.
        const rear=typeof module==='object'&&module.exports?require('./field-evidence.js'):globalThis.FieldEvidence;
        draw('rear-peak',r=>rear?.rearSignal(r)==='localized');
        draw('rear-quiet',r=>rear?.rearSignal(r)==='no-peak');
        for(let i=0;i<2;i++){
            draw('alert',r=>r.display?.kind==='warning');
            draw('quiet',r=>r.display?.kind==='none');
            draw('random',()=>true);
        }
        // Boundary cases are useful for calibration, but remain separate
        // from the time-stratified sample even when the camera is off.
        draw('shade-edge',r=>r.live?.dni>=120&&(r.live?.obstacle?.edge||r.live?.boundary));
        draw('shade-interior',r=>r.live?.dni>=120&&(r.live?.obstacle?.known===5||r.live?.obstacle?.known===true)&&!r.live.obstacle.edge&&
            r.live.obstacle.estimate>=.8);
        return {picks:picks.sort((a,b)=>a-b),tags};
    }
    // Never reveal the prediction while either of the blind questions
    // is outstanding. Only confirmed, paired mismatches may be navigated.
    function disagreements(rows){
        const result=[];
        for(const [i,r] of rows.entries()){
            if(!r.valid||!r.sunLabel||typeof r.glare!=='boolean')continue;
            const l=r.live;
            if(l?.evidence&&Number.isFinite(l.risk)&&(l.risk>.45)!==r.glare)result.push(i);
        }
        return result;
    }
    return {continuous,prompts,balanced,project,layout,nearest,paint,disagreements};
});
