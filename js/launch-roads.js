/* Store a single north-up road sketch, never a screenshot. Only already
 * rendered OpenMapTiles geometry is sampled. No symbol text or user layers. */
(function(root){
    'use strict';
    const launch=root.StartupMap;
    let saved=false,scheduled=false;
    function draw(gl,hint,dark){
        const center=gl.project([hint.lng,hint.lat]);
        const factor=2**(15-gl.getZoom());
        if(!Number.isFinite(factor)||factor<.25||factor>2.1)return;
        const layers=gl.getStyle().layers.filter(l=>l.source==='openmaptiles'&&(
            (l.type==='line'&&l['source-layer']==='transportation'&&!/casing|tunnel|rail|path|pedestrian/i.test(l.id))||
            (l.type==='fill'&&['park','water','landcover'].includes(l['source-layer']))));
        if(!layers.length)return;
        const ids=layers.map(l=>l.id);
        const features=gl.queryRenderedFeatures([[center.x-256/factor,center.y-384/factor],
            [center.x+256/factor,center.y+384/factor]],{layers:ids});
        const canvas=document.createElement('canvas');
        canvas.width=512;canvas.height=768;
        const ctx=canvas.getContext('2d',{alpha:false});
        ctx.fillStyle=dark?'#112130':'#eef2f4';ctx.fillRect(0,0,512,768);
        const paths=Array.from({length:5},()=>new Path2D());
        let segments=0,points=0;
        function line(coords,kind){
            let first=true;
            for(const c of coords){
                if(++points>12000)return;
                const pt=gl.project(c),x=256+(pt.x-center.x)*factor,y=384+(pt.y-center.y)*factor;
                if(first)paths[kind].moveTo(x,y);else paths[kind].lineTo(x,y);
                first=false;
            }
            if(kind>=2)segments++;else paths[kind].closePath();
        }
        for(const feature of features){
            const source=feature.layer['source-layer'],cls=feature.properties.class||'';
            const geometry=feature.geometry;
            if(source==='transportation'){
                if(!/^(motorway|trunk|primary|secondary|tertiary|minor|residential|service|street|living_street|unclassified)(_link)?$/.test(cls))continue;
                const kind=/motorway|trunk|primary|secondary/.test(cls)?4:cls==='service'?2:3;
                if(geometry.type==='LineString')line(geometry.coordinates,kind);
                else if(geometry.type==='MultiLineString')geometry.coordinates.forEach(c=>line(c,kind));
            }else{
                const kind=source==='water'?1:0;
                if(geometry.type==='Polygon')geometry.coordinates.forEach(c=>line(c,kind));
                else if(geometry.type==='MultiPolygon')geometry.coordinates.forEach(poly=>poly.forEach(c=>line(c,kind)));
            }
            if(points>12000)return;
        }
        if(segments<4)return;
        ctx.lineCap='round';ctx.lineJoin='round';
        ctx.fillStyle=dark?'#193c35':'#d3eacb';ctx.fill(paths[0]);
        ctx.fillStyle=dark?'#154264':'#acd6f6';ctx.fill(paths[1]);
        const colors=dark?['#476078','#718aa2','#b3c4d8']:['#a5b3c1','#74869a','#445d76'];
        for(let i=2;i<5;i++){
            ctx.strokeStyle=colors[i-2];ctx.lineWidth=[1.8,3.6,6][i-2];ctx.stroke(paths[i]);
        }
        return canvas;
    }
    function remember(gl,options){
        if(saved||scheduled||!launch.enabled()||!options.canSave()||document.hidden)return;
        const hint=options.hint();
        if(!hint||!launch.nearby(gl.getCenter(),hint)||gl.getZoom()<14)return;
        scheduled=true;
        const token=launch.token();
        const work=()=>{
            scheduled=false;
            if(!options.active()||!options.canSave()||document.hidden||token!==launch.token()||
                !launch.enabled()||gl.isMoving()||!launch.nearby(gl.getCenter(),hint))return;
            try{
                const canvas=draw(gl,hint,options.dark);
                if(!canvas)return;
                saved=true;
                canvas.toBlob(blob=>{
                    if(!blob||blob.type!=='image/webp'||blob.size>74000)return;
                    const reader=new FileReader();
                    reader.onload=()=>launch.save({...hint,image:reader.result},token);
                    reader.readAsDataURL(blob);
                },'image/webp',.74);
            }catch{/* Never delay or fail the interactive map for a preview. */}
        };
        if(root.requestIdleCallback)root.requestIdleCallback(work,{timeout:1400});else setTimeout(work,300);
    }
    function monitor(gl,options){
        let done=false;
        const rendered=()=>{
            if(done||!options.active()||document.hidden||gl.isMoving?.())return;
            launch.close();
            launch.onPaint('map');
            if(options.hasFix()&&launch.nearby(gl.getCenter(),options.current())){
                launch.onPaint('detail');
                remember(gl,options);
                detach();
            }
        };
        // A stationary GPS fix may arrive after an idle map without
        // triggering another camera move or render.
        const onFix=()=>{
            if(!done&&options.hasFix()&&gl.loaded?.())requestAnimationFrame(()=>{if(!done&&gl.loaded?.())rendered();});
        };
        const detach=()=>{done=true;gl.off('idle',rendered);root.removeEventListener('solarless:startup',onFix);};
        gl.on('idle',rendered);
        root.addEventListener('solarless:startup',onFix);
        if(gl.loaded?.())rendered();
        setTimeout(()=>{if(!done)detach();},30000);
    }
    let staged=false;
    function stage(gl,active){
        if(staged||!launch.enabled()||launch.stats.map!=null)return;
        staged=true;
        const later=[];
        for(const l of gl.getStyle().layers){
            if(l.source!=='openmaptiles'||l.layout?.visibility==='none')continue;
            if((l.type==='symbol'&&l['source-layer']==='poi')||
               (l.type==='fill'&&l['source-layer']==='building')){
                later.push([l.id,l.layout?.visibility??null]);
                gl.setLayoutProperty(l.id,'visibility','none');
            }
        }
        // The first pass prioritises road geometry and labels. Never delay
        // signals, route lines, or the live navigation overlays.
        let restored=false;
        const restore=()=>{
            if(restored||!active())return;
            restored=true;
            for(const [id,value] of later)if(gl.getLayer(id))gl.setLayoutProperty(id,'visibility',value);
        };
        gl.once('load',()=>requestAnimationFrame(restore));
        setTimeout(restore,5000);
    }
    root.LaunchRoads={monitor,draw,stage};
    launch.prepare();
})(window);
