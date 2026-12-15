/* PiP is a navigation diagram. Never reuse a provider's imagery without its credits. */
(function(root){
    'use strict';
    let last=0,trail=[],previous;
    function render(input){
        const canvas=document.getElementById('pip-route');
        if(!canvas)return;
        if(!input){trail=[];previous=null;last=0;return;}
        previous=input;
        if(performance.now()-last<150&&last)return;
        last=performance.now();
        const w=canvas.clientWidth,h=canvas.clientHeight;
        if(!w||!h)return;
        const ratio=Math.min(2,devicePixelRatio||1);
        if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){
            canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
        }
        const ctx=canvas.getContext('2d');
        if(!ctx)return;
        ctx.setTransform(ratio,0,0,ratio,0,0);
        ctx.fillStyle='#102335';ctx.fillRect(0,0,w,h);
        const {point,heading,route,index,valid,speed}=input;
        const line=route?.analyzed?.coordinates;
        const anchored=point?.every(Number.isFinite);
        const position=anchored?point:line?.[index];
        const bearing=(heading||0)*Math.PI/180,cos=Math.cos(bearing),sin=Math.sin(bearing);
        ctx.translate(w*.5,h*.73);ctx.lineCap=ctx.lineJoin='round';
        const scale=h/Math.min(650,Math.max(180,(speed||0)*6));
        function project(p){
            const x=(p[0]-position[0])*111195*Math.cos(position[1]*Math.PI/180)*scale;
            const y=(p[1]-position[1])*111195*scale;
            return [x*cos-y*sin,-x*sin-y*cos];
        }
        function stroke(points,width,color){
            if(points.length<2)return;
            ctx.beginPath();ctx.moveTo(...points[0]);
            for(let i=1;i<points.length;i++)ctx.lineTo(...points[i]);
            ctx.lineWidth=width;ctx.strokeStyle=color;ctx.stroke();
        }
        if(position){
            if(anchored&&valid&&(!trail.length||root.RoadGraph.distance(point,trail.at(-1))>4)){
                if(trail.length&&root.RoadGraph.distance(point,trail.at(-1))>120)trail=[];
                trail.push(point);if(trail.length>60)trail.shift();
            }
            const graph=root.RoadPack?.graph;
            if(graph&&Date.now()-graph.pack.savedAt<604800000){
                for(const edge of graph.around(position,Math.min(700,w/scale),450)){
                    stroke([project(edge.a),project(edge.b)],2.2,'#556e81');
                }
            }
            if(line?.length){
                const from=Math.max(0,Math.min(line.length-1,index||0));
                for(const step of route.routeSteps||[]){
                    const p=step.maneuver?.location;
                    if(!p)continue;
                    const [x,y]=project(p);
                    if(Math.abs(x)>w/2||Math.abs(y)>h)continue;
                    for(const deg of step.intersections?.[0]?.bearings||[]){
                        const a=deg*Math.PI/180-bearing;
                        stroke([[x,y],[x+Math.sin(a)*24,y-Math.cos(a)*24]],2.6,'#668397');
                    }
                }
                stroke(line.slice(Math.max(0,from-40),from+1).map(project).concat([[0,0]]),4,'#657f98');
                const ahead=line.slice(from+1,from+220).map(project);
                ahead.unshift(valid?[0,0]:project(line[from]));
                stroke(ahead,Math.max(7,h*.06),'#071427');
                stroke(ahead,Math.max(4.8,h*.039),'#46d4ff');
                const end=ahead.at(-1);
                if(from+220>=line.length&&Math.hypot(...end)>14){
                    ctx.beginPath();ctx.arc(...end,5,0,2*Math.PI);ctx.fillStyle='#ffbb62';ctx.fill();
                }
            }else stroke(trail.map(project),3,'#7395ad');
        }
        const s=Math.max(8,Math.min(16,h*.095));
        ctx.beginPath();ctx.moveTo(0,-s*1.4);ctx.lineTo(s,s);ctx.lineTo(0,s*.6);ctx.lineTo(-s,s);ctx.closePath();
        ctx.fillStyle=valid&&anchored?'#1476ef':'#64748b';ctx.fill();ctx.lineWidth=2;ctx.strokeStyle='white';ctx.stroke();
        ctx.setTransform(ratio,0,0,ratio,0,0);
        const notice=!valid||!anchored?'GPS':!line?document.getElementById('speed-val').textContent+' '+document.getElementById('speed-unit-val').textContent:document.getElementById('pip-mini-distance')?.textContent;
        if(notice&&notice!=='--'&&notice!=='—'){
            ctx.fillStyle='#071427';ctx.font='bold '+Math.max(12,Math.min(19,h*.11))+'px sans-serif';
            const width=Math.min(w*.42,ctx.measureText(notice).width+14);
            ctx.fillRect(4,4,width,24);ctx.fillStyle='#fff';ctx.fillText(notice,10,21,width-10);
        }
    }
    root.addEventListener('resize',()=>{if(previous){last=0;render(previous);}});
    root.PipRoute={render};
})(window);
