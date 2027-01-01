/* Native MapLibre camera for live guidance; Leaflet remains the 2D fallback. */
(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.DrivingView=api;
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const empty=()=>({type:'FeatureCollection',features:[]});
    const valid=p=>Array.isArray(p)&&p.length>=2&&p.slice(0,2).every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=85;
    function quality(previous={},sample={}){
        const now=sample.now||0,thermal=Number(sample.thermalStatus)||0;
        const pressure=thermal>=2||(Number.isFinite(sample.latency)&&sample.latency>80)||(Number.isFinite(sample.fps)&&sample.fps<24);
        const healthy=thermal<2&&(Number.isFinite(sample.latency)?sample.latency<40:(!Number.isFinite(sample.fps)||sample.fps>=40));
        const badSince=pressure?(previous.badSince??now):null;
        const goodSince=healthy?(previous.goodSince??now):null;
        const reduced=thermal>=2||(pressure&&now-badSince>=3000)||!!previous.reduced&&!(healthy&&now-goodSince>=15000);
        return {reduced,badSince,goodSince,interval:reduced?66:33,pixelRatio:reduced?1:1.5};
    }
    // The junction itself can be visible while the entire exit runs under the
    // landscape banner. Check the same road geometry used by the turn arrow.
    const exits=new WeakMap();
    function exitShift(s,y){
        const turn=s.maneuver, start=turn?.progressMeters;
        if(!s.autoZoom||!s.model||turn?.type==='arrive'||!Number.isFinite(start)||
            !valid(s.position)||!(s.width>0&&s.left>32&&s.turnBottom>0))return 0;
        let exit=exits.get(s.model);
        if(!exit||exit.start!==start){
            // Leave enough road past the 35 m arrowhead to identify the exit.
            const length=/fork|ramp/.test(turn.type)?55:48;
            const points=globalThis.NavigationMap?.slice(s.model,start,start+length)||[];
            if(points.length<2)return 0;
            // Bound per-frame projections even on very dense curves.
            const step=Math.ceil((points.length-1)/7);
            exit={start,points:points.filter((_,i)=>i%step===0||i===points.length-1)};
            exits.set(s.model,exit);
        }
        const origin=s.project?.(s.position);
        if(!origin&&!Number.isFinite(s.flatZoom))return 0;
        const angle=(s.bearing||0)*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
        const scale=256*2**s.flatZoom/360,latScale=scale/Math.cos(s.position[1]*Math.PI/180);
        const half=s.width/2,limit=Math.round(s.width*.16);
        let min=-limit,max=limit;
        for(const p of exit.points){
            let x,dy;
            if(origin){
                const v=s.project(p);
                if(!v)continue;
                x=half+v.x-origin.x;dy=v.y-origin.y;
            }else{
                // Local Web Mercator deltas in heading-up screen space.
                const east=(p[0]-s.position[0])*scale,north=(p[1]-s.position[1])*latScale;
                x=half+east*cos-north*sin;dy=-east*sin-north*cos;
            }
            if(!Number.isFinite(x+dy))continue;
            // Taper clearance as the exit passes below the banner. Reserve the
            // right-hand tool rail even when the map is displaying the menu.
            const weight=Math.max(0,Math.min(1,(s.turnBottom+38-y-dy)/20));
            min=Math.max(min,16-x,-limit+(Math.min(limit,s.left+10-x)+limit)*weight);
            max=Math.min(max,s.width-126-x);
        }
        return Math.round(Math.max(-limit,Math.min(limit,Math.max(min,Math.min(max,0)))));
    }
    // Keep the actual GPS point on the route. Move the camera, never the icon.
    function followFrame(s,height,previous,now){
        if(!s.live || !height)return null;
        if(s.panning)return previous;
        const top=Math.min(height-1,Math.max(0,s.top||0));
        const bottom=Math.max(top+1,height-Math.max(0,s.bottom||0));
        const visible=bottom-top,margin=Math.min(36,visible/2);
        const speed=Math.max(0,Number(s.speed)||0);
        const distance=s.maneuver?.distanceFromCar;
        const junction=s.reliable && Number.isFinite(distance) && distance>=0 &&
            distance<Math.max(150, speed/3.6*12);
        // On a shorter portrait map, leave space behind the car for the intersection while turning.
        const turnRatio=Math.min(.85,Math.max(.80,1-72/visible));
        const ratio=visible<240 ? .66 : s.landscape ? (junction ? .62 : .68) :
            s.atStop ? .78 : junction ? turnRatio : .85;
        const center=height/2;
        const limit=y=>Math.max(top+Math.min(140,visible/2),Math.min(bottom-margin,y));
        const middle=!s.headingUp || s.pip || (!s.reliable&&!s.referencePoint);
        if(s.referencePoint && !middle && previous?.height===height && !previous.middle)
            return {height,at:now,middle:false,y:limit(previous.y),shift:previous.shift||0};
        const target=middle ? center : limit(top+visible*ratio);
        const snap=middle || !previous || previous.height!==height || s.reducedMotion ||
            previous.middle || now-previous.at>1500;
        const factor=snap?1:1-Math.exp(-Math.max(0,now-previous.at)/280);
        const y=snap?target:limit(previous.y+(target-previous.y)*factor);
        const desired=!middle&&s.landscape&&junction?exitShift(s,y):0;
        const old=previous?.smoothShift??previous?.shift??0;
        const shift=snap||!s.landscape?desired:old+(desired-old)*factor;
        return {height,at:now,middle,y:Math.abs(target-y)<.75?target:y,
            shift:Math.round(shift),smoothShift:Math.abs(desired-shift)<.75?desired:shift};
    }
    function curve(s){
        const list=s.segments||[], start=s.index||0, end=Math.min(list.length,start+18);
        let total=0,heading,arc=0,walked=0;
        const horizon=Math.max(100,Math.min(180,(s.speed||0)*3.2));
        for(let i=start;i<end&&walked<horizon;i++){
            const {p1:a,p2:b}=list[i]||{};
            if(!a||!b)continue;
            const x=(b[1]-a[1])*Math.cos((a[0]+b[0])*Math.PI/360),y=b[0]-a[0];
            const d=Math.hypot(x,y)*111195;
            if(!(d>=1))continue;
            const dir=Math.atan2(x,y)*180/Math.PI;
            if(heading!==undefined){
                const delta=(dir-heading+540)%360-180;
                total+=Math.abs(delta);arc+=delta;
                if(Math.abs(delta)>30||Math.abs(arc)>=32&&Math.abs(arc)>=total*.65)return true;
            }
            heading=dir;walked+=d;
        }
        return false;
    }
    function fitPolicy(s,points,final=false){
        const d=s.maneuver?.distanceFromCar;
        if(final)return {floor:17.25,targets:points};
        const close=Number.isFinite(d)&&d>=0&&d<=Math.max(150,Math.min(500,(s.speed||0)/3.6*12));
        // Distant labels can still be drawn, but only a near turn drives the camera.
        const pair=close&&points.length>1&&s.maneuver?.following?.distanceAfter<=100&&d<=130;
        return {floor:!close?15.5:d<=80?16.9:d<=160?16.35:15.5,targets:points.slice(0,close?(pair?2:1):0)};
    }
    function finalApproach(s){
        return !!(s.autoZoom && s.reliable && valid(s.end) && Number.isFinite(s.remaining) &&
            s.remaining>=0 && s.remaining<=220 && s.speed<70 && (!s.maneuver||s.maneuver.type==='arrive'));
    }
    function policy(s){
        const m=s.maneuver, distance=m?.distanceFromCar;
        const close=!!(s.reliable&&s.autoZoom&&m&&m.type!=='arrive'&&Number.isFinite(distance)&&distance>=0&&distance<=Math.max(150,Math.min(500,(s.speed||0)/3.6*12)));
        if(finalApproach(s)){
            const near=Math.max(0,Math.min(1,(220-s.remaining)/145));
            return {pitch:38-14*near,zoom:17.35+near,close:false,points:[]};
        }
        if(!close&&s.band&&!curve(s)&&s.speed>=3){
            const fast=s.band==='fast',city=s.band==='city';
            return {pitch:fast?54:city?44:49,zoom:fast?16:city?17.3:16.8,close,points:[]};
        }
        const bending=s.reliable&&curve(s),stopped=s.reliable&&Number.isFinite(s.speed)&&s.speed<3;
        return {pitch:close?32:bending||stopped?42:50,zoom:close?(s.speed>=80?16.7:17.8):(s.speed>=80?16:bending?(s.speed<=30?17.85:s.speed<=55?17.55:16.7):stopped?17.2:17),close,
            points:close?[m.location,m.following?.distanceAfter<=180?m.following.location:null].filter(valid):[]};
    }
    function cadence(state,quality={}){
        // Presentation only: GPS validation, guidance and speech keep their cadence.
        const base=Number.isFinite(state.speed)&&state.speed<3?200:policy(state).close||curve(state)?33:50;
        return Math.max(base,quality.reduced?66:0);
    }
    function routeData(segments,index,position,color,uncertain,stop=Infinity){
        const result=empty();let last=null;
        for(let i=Math.max(0,index||0);i<Math.min((segments||[]).length,stop);i++){
            const s=segments[i],a=i===index&&valid(position)?position:[s.p1?.[1],s.p1?.[0]],b=[s.p2?.[1],s.p2?.[0]];
            if(!valid(a)||!valid(b)){last=null;continue;}
            const properties={color:color(s),uncertain:!!uncertain(s)};
            const tail=last?.geometry.coordinates.at(-1);
            if(last&&last.properties.color===properties.color&&last.properties.uncertain===properties.uncertain&&tail[0]===a[0]&&tail[1]===a[1])last.geometry.coordinates.push(b);
            else{last={type:'Feature',properties,geometry:{type:'LineString',coordinates:[a,b]}};result.features.push(last);}
        }
        return result;
    }
    const CHUNK_SIZE=64;
    function routeChunks(segments,color,uncertain){
        const data=empty();
        for(let start=0;start<(segments||[]).length;start+=CHUNK_SIZE){
            const chunk=routeData(segments,start,null,color,uncertain,start+CHUNK_SIZE);
            for(const feature of chunk.features){feature.properties.chunk=start/CHUNK_SIZE;data.features.push(feature);}
        }
        return data;
    }
    function create(options){
        const {container,library:gl,onActive=()=>{},onPan=()=>{},onFailure=()=>{}}=options;
        let zoomBias=0;
        let map=null,vehicle=null,end=null,ready=false,failed=false,state=null,timer=null,theme='',generation=0;
        let lastAlternative=null;
        let lastDataAt=0,lastSegments=null,lastIndex=-1,lastReliable=null,lastFrame=0,lastCameraAt=0,errors=[],fitKey='',fitCeiling=20,lastPoint=null;
        let lastReference=null,fitUntil=0,fitTrace=null;
        const controls=new Map();
        let pinSource=null,pinAt=0;
        function drawControls(){
            const items=state?.reliable?state.controls:null;
            if(!items?.length&&!controls.size)return;
            const now=Date.now();
            if(items===pinSource&&now-pinAt<300&&!state.panning)return;
            pinAt=now;pinSource=items;
            const bounds=map.getBounds();
            window.RoadControls.sync(controls,items||[],h=>bounds.contains([h.lon,h.lat]),(h,symbol)=>{
                const element=makeMarker('control-anchor','');
                element.innerHTML='<span class="road-control-pin kind-'+h.kind+'">'+symbol+'</span>';
                return new gl.Marker({element,anchor:'center',pitchAlignment:'viewport',rotationAlignment:'viewport'})
                    .setLngLat([h.lon,h.lat]).addTo(map);
            });
        }
        let active=false,viewSize=null,lastChunk=-1,lastJunctionKey='',roadLabels=[],labelAt=0,labelKey='';
        let performanceState={},appliedRatio=0,heldBearing=null,pendingRender=null,renderLatencies=[],lastSpeed=null,lastTurn='',cameraKey='',lastRenderAt=0,details=null;
        function markRender(){if(pendingRender===null)pendingRender=performance.now();}
        let presented=null;
        function rendered(){
            if(active&&presented&&state?.visible&&state.live&&window.FieldJournal?.running?.()){
                window.FieldJournal.trace('arrowRender',map);
                window.FieldJournal.trace('render',state.satellite?'satellite':'3d',presented.segments,lastIndex,
                    map.getZoom(),map.getPitch(),presented.held,state.alternative,fitTrace);
            }
            if(pendingRender===null)return;
            const elapsed=performance.now()-pendingRender;pendingRender=null;
            lastRenderAt=Date.now();renderLatencies.push(elapsed);if(renderLatencies.length>24)renderLatencies.shift();
        }
        const activate=value=>{if(active===value)return;active=value;container.classList.toggle('ready',value);onActive(value);};
        function destroy(){
            for(const pin of controls.values())pin.remove();
            controls.clear();pinSource=null;pinAt=0;
            roadLabels.forEach(m=>m.remove());roadLabels=[];labelAt=0;labelKey='';
            details?.dispose();details=null;options.onDetailStatus?.({});
            pendingRender=null;renderLatencies=[];performanceState={};lastSpeed=null;lastTurn='';cameraKey='';heldBearing=null;appliedRatio=0;
            generation++;clearTimeout(timer);ready=false;activate(false);
            if(map){vehicle?.remove();end?.remove();map.remove();}
            presented=null;map=null;vehicle=null;end=null;lastSegments=null;lastIndex=-1;lastChunk=-1;lastReliable=null;lastJunctionKey='';viewSize=null;lastDataAt=0;lastFrame=0;lastCameraAt=0;container.replaceChildren();
        }
        function fail(){if(failed)return;failed=true;const satellite=state.satellite;destroy();onFailure(satellite);}
        function makeMarker(className,text){const el=document.createElement('div');el.className=className;el.textContent=text;el.setAttribute('aria-hidden','true');return el;}
        function start(){
            const token=++generation;
            try{
                theme=state.theme;errors=[];
                map=new gl.Map({container,style:theme,center:state.position,zoom:17,pitch:50,bearing:state.bearing||0,
                    attributionControl:false,maxPitch:60,minZoom:2,maxZoom:20,renderWorldCopies:false,
                    maxTileCacheSize:state.satellite?32:48,transformRequest:window.MapCache?.transformRequest,
                    pixelRatio:Math.min(state.satellite?1.25:1.5,window.devicePixelRatio||1),fadeDuration:0});
                map.on('render',rendered);
                map.touchZoomRotate.enable();map.touchPitch?.disable();
                map.on('dragstart',onPan);map.on('drag',onPan);map.on('rotate',e=>{if(e.originalEvent)onPan();});
                map.on('zoom',e=>{if(e.originalEvent)onPan();});
                map.getCanvas().addEventListener('webglcontextlost',e=>{e.preventDefault();if(token===generation)fail();},{once:true});
                map.on('error',e=>{if(token!==generation||e.sourceId==='nav-dem')return;const now=Date.now();errors=errors.filter(t=>now-t<10000);errors.push(now);if(errors.length>=(ready?6:2))fail();});
                timer=setTimeout(()=>{if(token===generation&&!ready)fail();},8000);
                map.once('load',()=>{
                    if(token!==generation)return;
                    try{
                    clearTimeout(timer);
                    // Buildings can cover the route at shallow camera angles.
                    for(const layer of map.getStyle().layers||[])if(layer.type==='fill-extrusion')map.setLayoutProperty(layer.id,'visibility','none');
                    lastAlternative=null;
                    map.addSource('driving-alternative',{type:'geojson',data:empty()});
                    for(const edge of [true,false])map.addLayer({id:edge?'driving-alt-edge':'driving-alternative',type:'line',source:'driving-alternative',
                        layout:{'line-cap':'round','line-join':'round'},
                        paint:{'line-color':edge?'#254e78':'#87daff','line-width':edge?9:6}});
                    const ink=window.RoutePresentation.guidanceInk(theme===window.MapProvider?.OPENFREEMAP_STYLES.dark,state.satellite);
                    const routeCasing=ink.edge;
                    const routeColor=['match',['get','color'],window.RoutePresentation.colors.normal,ink.normal,['get','color']];
                    map.addSource('driving-route-ahead',{type:'geojson',data:empty()});
                    map.addLayer({id:'driving-ahead-casing',type:'line',source:'driving-route-ahead',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':routeCasing,'line-width':14,'line-opacity':.9}});
                    for(const dashed of [false,true])map.addLayer({id:dashed?'driving-ahead-uncertain':'driving-ahead-solid',type:'line',source:'driving-route-ahead',
                        filter:['==',['get','uncertain'],dashed],layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':routeColor,'line-width':10,...(dashed?{'line-dasharray':[1.5,1.5]}:{})}});
                    map.addSource('driving-route',{type:'geojson',data:empty()});
                    map.addLayer({id:'driving-route-casing',type:'line',source:'driving-route',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':routeCasing,'line-width':14,'line-opacity':.9}});
                    for(const dashed of [false,true])map.addLayer({id:dashed?'driving-route-uncertain':'driving-route-solid',type:'line',source:'driving-route',
                        filter:['==',['get','uncertain'],dashed],layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':routeColor,'line-width':10,...(dashed?{'line-dasharray':[1.5,1.5]}:{})}});
                    map.addSource('driving-junctions',{type:'geojson',data:empty()});
                    map.addLayer({id:'driving-junctions',type:'circle',source:'driving-junctions',paint:{'circle-radius':8,'circle-color':'#f8fafc','circle-stroke-color':'#0369a1','circle-stroke-width':3}});
                    vehicle=new gl.Marker({element:makeMarker('driving-vehicle','▲'),rotationAlignment:'map',pitchAlignment:'viewport'}).setLngLat(state.position).addTo(map);
                    end=new gl.Marker({element:makeMarker('driving-end','⚑')}).setLngLat(state.position).addTo(map);
                    details=window.NavigationMap?.create(map,{dark:theme===window.MapProvider?.OPENFREEMAP_STYLES.dark,onStatus:options.onDetailStatus});
                    map.on('moveend',drawControls);
                    ready=true;activate(true);draw(true);
                    }catch{fail();}
                });
            }catch{fail();}
        }
        function draw(force=false){
            if(!ready||!map||!state)return;
            if(state.panning || !state.reliable)drawControls();
            const alternative=state.alternative||null;
            if(lastAlternative!==alternative){
                map.getSource('driving-alternative').setData(alternative?
                    {type:'Feature',properties:{},geometry:state.alternativeParts?{type:'MultiLineString',coordinates:state.alternativeParts}:{type:'LineString',coordinates:alternative}}:empty());
                lastAlternative=alternative;
            }
            const now=Date.now(),p=policy(state);
            const samples=renderLatencies.slice().sort((a,b)=>a-b);
            const latency=Math.max(samples.length>=4?samples[Math.floor((samples.length-1)*.9)]:0,pendingRender===null?0:performance.now()-pendingRender);
            performanceState=quality(performanceState,{now,latency,thermalStatus:state.thermalStatus});
            details?.update(state,performanceState.reduced,force);
            const nextLabelKey=JSON.stringify([state.details?.style,state.reliable,state.maneuver?.sequence,state.language,state.panning]);
            if(force||nextLabelKey!==labelKey||now-labelAt>=1000){
                labelAt=now;labelKey=nextLabelKey;
                const labels=state.details?.style!==false&&!state.panning?window.NavigationMap?.focusLabels(state)||[]:[];
                while(roadLabels.length<labels.length)roadLabels.push(new gl.Marker({element:makeMarker('driving-road-label',''),anchor:'bottom',offset:[0,-12]}).setLngLat(state.position).addTo(map));
                roadLabels.forEach((m,i)=>{
                    const l=labels[i],el=m.getElement();
                    if(!l){el.hidden=true;el.textContent='';delete el.dataset.turn;return;}
                    if(el.textContent!==l.name)el.textContent=l.name;
                    if(l.number)el.dataset.turn=l.number;else delete el.dataset.turn;
                    el.classList.toggle('next-road',l.kind==='next');
                    m.setLngLat(l.position);
                });
            }
            const interval=cadence(state,performanceState),turn=JSON.stringify([state.maneuver?.location,p.close]);
            const reference=state.reliable?null:state.referencePoint;
            const routeChanged=state.reliable!==lastReliable || reference!==lastReference;
            const urgent=routeChanged||turn!==lastTurn||lastSpeed<3&&state.speed>=3;
            if(!force&&!urgent&&now-lastFrame<interval)return;
            lastFrame=now;lastSpeed=state.speed;lastTurn=turn;
            const ratio=Math.min(state.satellite?1.25:1.5,performanceState.pixelRatio,window.devicePixelRatio||1);
            if(ratio!==appliedRatio){markRender();map.setPixelRatio(ratio);appliedRatio=ratio;options.onQuality?.(performanceState.reduced);}
            vehicle.setLngLat(state.position).setRotation(Number.isFinite(state.heading)?state.heading:0);
            vehicle.getElement().classList.toggle('uncertain',!state.reliable);
            end.getElement().hidden=!valid(state.end);if(valid(state.end))end.setLngLat(state.end);
            const changed=state.segments!==lastSegments,chunk=Math.floor(Math.max(0,state.index||0)/CHUNK_SIZE);
            if(changed){markRender();map.getSource('driving-route-ahead').setData(routeChunks(state.segments,options.color,options.uncertain));}
            if(force||changed||chunk!==lastChunk||routeChanged){
                markRender();
                const future=['all',['>', ['get','chunk'],chunk],['==',['literal',!!(state.reliable||reference)],true]];
                map.setFilter('driving-ahead-casing',future);
                for(const dashed of [false,true])map.setFilter(dashed?'driving-ahead-uncertain':'driving-ahead-solid',['all',future,['==',['get','uncertain'],dashed]]);
                lastChunk=chunk;
            }
            // Only this bounded near-car chunk moves; the far route stays in the worker.
            // A stationary car need not re-upload unchanged geometry to the worker.
            const moved=!lastPoint||lastPoint[0]!==state.position[0]||lastPoint[1]!==state.position[1];
            if(force||changed||state.index!==lastIndex||routeChanged||(state.reliable&&moved&&now-lastDataAt>=500)){
                markRender();
                // Freeze the first point at the last road match. A raw GPS jump
                // must neither erase the path nor draw a shortcut to the car.
                const origin=state.reliable?state.position:reference;
                map.getSource('driving-route').setData(origin?routeData(state.segments,state.index,origin,options.color,options.uncertain,(chunk+1)*CHUNK_SIZE):empty());
                presented={segments:origin?state.segments:null,held:!state.reliable};
                lastReference=reference;
                lastSegments=state.segments;lastIndex=state.index;lastReliable=state.reliable;lastDataAt=now;lastPoint=state.position.slice();
            }
            if(state.autoZoom&&state.reliable&&roadLabels[1]?.getElement().dataset.turn&&roadLabels[1].getElement().textContent){
                p.points=roadLabels.map(label=>label.getLngLat().toArray());
            }
            const junctionKey=JSON.stringify(p.points);
            if(junctionKey!==lastJunctionKey){
                markRender();
                map.getSource('driving-junctions').setData({type:'FeatureCollection',features:p.points.map(coordinates=>({type:'Feature',properties:{},geometry:{type:'Point',coordinates}}))});
                lastJunctionKey=junctionKey;
            }
            // Losing the match removes the junction fit target. Do not animate
            // to a different zoom or pitch until we have another verified fix.
            // Explicit recenter/zoom and resize still redraw with force=true.
            if(reference && cameraKey){
                // A resize may force a redraw. Keep the last verified camera,
                // even if a turn label disappeared during a brief signal gap.
                fitTrace={cause:'hold',forced:force};
                for(const label of roadLabels)label.getElement().hidden=true;
                return;
            }
            if(state.panning)return;
            const size=viewSize||(viewSize=container.getBoundingClientRect());
            if(size.width<64||size.height<64)return;
            // The shared follow frame is in screen pixels, independent of pitch.
            const top=Math.min(size.height*.4,Math.max(20,state.top||0)),bottom=Math.min(Math.max(20,size.height-top-60),Math.max(20,state.bottom||0));
            const left=Math.min(size.width*.48,Math.max(24,state.left||32)),right=state.left>32?24:Math.min(88,size.width*.2);
            const margin=Math.min(26,(size.height-top-bottom)/2);
            let y=Math.max(top+margin,Math.min(Math.round(state.frame?.y??size.height/2),size.height-bottom-margin));
            // A hairpin can put the next instruction behind the current
            // heading. Reserve room for it instead of shrinking the street.
            if(p.close&&p.points.length&&!state.landscape){
                const [lng,lat]=state.position, [x,y2]=p.points[0];
                const theta=(state.bearing||0)*Math.PI/180;
                const forward=111195*((x-lng)*Math.cos(lat*Math.PI/180)*Math.sin(theta)+(y2-lat)*Math.cos(theta));
                if(forward<0)y=Math.max(top+(size.height-top-bottom)*.54,y+Math.max(-100,forward*2));
            }
        const shift=Math.round(state.frame?.shift||0);
        const padding={top:Math.max(0,2*y-size.height),bottom:Math.max(0,size.height-2*y),
            left:Math.max(0,2*shift),right:Math.max(0,-2*shift)};
            const desired=state.bearing||0;
            if(heldBearing===null||state.speed>=3||state.bearing===0)heldBearing=desired;
            const delta=(heldBearing-map.getBearing()+540)%360-180;
            const camera={center:state.position,bearing:force?heldBearing:map.getBearing()+delta*Math.min(1,Math.max(.05,(now-lastCameraAt)/350)),pitch:p.pitch,padding};
            // Smooth the camera's zoom/pitch rather than starting overlapping
            // easeTo animations on every GPS interpolation frame.
            const dt=Math.min(1,(now-lastCameraAt)/500);lastCameraAt=now;
            const pitch=force||state.reducedMotion?p.pitch:map.getPitch()+(p.pitch-map.getPitch())*dt;
            // Fit the turn first. A distant pin across the junction must not keep
            // the camera wide through the turn. Re-evaluate as we move and rotate.
            const final=finalApproach(state);
            const fitEnd=final&&!p.points.length;
            const fit=fitPolicy(state,fitEnd?[state.end]:p.points,fitEnd);
            const fitPoints=fit.targets;
            const range=fitEnd?state.remaining:state.maneuver?.distanceFromCar;
            const key=JSON.stringify([fitPoints,Math.floor(range/12),Math.round(desired/15),
                size.width,size.height,top,bottom,left,Math.round(y/16)]);
        // A timer alone must not repeatedly zoom out and back at a red light.
        // Changed targets, layout or route, and explicit user actions still refit.
        const retry=fitCeiling<20&&now>=fitUntil&&(state.speed!==0||moved);
            if(key!==fitKey||retry||force||routeChanged||changed){
                fitKey=key;fitCeiling=20;fitUntil=now+2500;
            }
            const targetZoom=Math.min(18.5,Math.max(14,p.zoom+zoomBias),fitCeiling);
            const zoom=state.autoZoom?(force||state.reducedMotion?targetZoom:map.getZoom()+(targetZoom-map.getZoom())*dt):map.getZoom();
            const nextCameraKey=JSON.stringify([camera.center.map(v=>v.toFixed(7)),camera.bearing.toFixed(1),pitch.toFixed(1),zoom.toFixed(2),padding]);
            if(force||retry||nextCameraKey!==cameraKey){cameraKey=nextCameraKey;markRender();map.jumpTo({...camera,pitch,zoom});}
            // Always fit the primary turn before considering a second one.
            let cause=fitEnd?'arrival':p.close?'turn':p.pitch===42?'local':'follow';
            if(state.autoZoom&&fitPoints.length){
            const outside=pos=>{
                const v=map.project(pos);
                const inset=state.landscape&&v.y>state.turnBottom+12?24:left;
                return v.x<inset||v.x>size.width-right||v.y<top+12||v.y>size.height-bottom-12;
            };
                if(outside(state.position)){
                    map.jumpTo({...camera,pitch,zoom});cause='repair-center';
                }
                let z=map.getZoom();
                if(!outside(state.position)){
                    for(const [i,pos] of fitPoints.entries()){
                        let floor=i?Math.max(fit.floor,p.zoom+zoomBias-.5):fit.floor;
                        if(!i&&!fitEnd&&outside(pos)){
                            // The primary instruction may use a little more
                            // space at a hairpin, but never zoom to town scale.
                            const v=map.project(pos);
                            if(v.y>y||Math.abs(v.x-size.width/2)>size.width*.35)floor=15.5;
                        }
                        while(z>floor&&outside(pos)){
                            z=Math.max(floor,z-.25);fitCeiling=z;markRender();map.jumpTo({zoom:z});
                            cause=i?'second-turn':'fit-primary';
                        }
                    }
                }
            }
            fitTrace={cause,forced:force,retry,targets:fitPoints.length,floor:fit.floor,
                target:p.zoom,range:Number.isFinite(range)?Math.round(range):null,limit:fitCeiling};
            drawControls();
            // Project at the current camera; keep names clear of HUD/controls
            // and prefer the next road when the two labels would collide.
            let occupied=null;
            const numbered=roadLabels[0]?.getElement().dataset.turn;
            for(const marker of numbered?roadLabels:roadLabels.slice().reverse()){
                const el=marker.getElement();if(!el.textContent)continue;const pos=map.project(marker.getLngLat()),w=el.offsetWidth||180,h=el.offsetHeight||44;
                const shift=numbered?Math.round(Math.min(size.width-right-w/2,Math.max(left+w/2,pos.x))-pos.x):0;
                const offset=Math.max(-w/2,Math.min(w/2,shift));
                let dy=-16;
                const box={x:pos.x+offset-w/2,y:pos.y-h+dy,w,h};
                const overlaps=r=>r&&box.x<r.x+r.w+5&&box.x+w>r.x-5&&box.y<r.y+r.h+5&&box.y+h>r.y-5;
                // Place the second caption beyond the arrow if both bends project onto one row.
                if(numbered&&overlaps(occupied)){
                    dy=h+26;
                    box.y=pos.y+26;
                }
                const hide=!state.reliable||state.details?.style===false||box.x<left-1||box.x+w>size.width-right+1||
                box.y<top+12||box.y+h>size.height-bottom-12||overlaps(occupied)||overlaps({x:size.width/2+shift-31,y:y-32,w:62,h:64});
                if(!hide){
                    if(marker.labelOffset!==offset||marker.labelHeight!==dy){
                        marker.labelOffset=offset;marker.labelHeight=dy;marker.setOffset([offset,dy]);
                    }
                    occupied=box;
                }
                el.hidden=!!hide;
            }
        }
        function update(next){
            state=next;
            const allowed=next.live&&next.wanted&&!next.saver&&!next.pip&&next.visible&&next.available&&valid(next.position);
            if(!allowed){if(map)destroy();return;}
            if(failed)return;
            if(map&&theme!==next.theme)destroy();
            if(!map)start();else draw();
        }
        const resize=()=>{viewSize=null;if(map){map.resize();draw(true);}};
        const observer=new ResizeObserver(resize);observer.observe(container);
        return {update,resize,project:p=>active&&map&&ready?map.project(p):null,zoom:delta=>{if(map&&ready){if(state?.autoZoom){zoomBias=Math.max(-2,Math.min(2,zoomBias+delta));draw(true);}else map.setZoom(map.getZoom()+delta);}},recenter:()=>{zoomBias=0;if(state){state.panning=false;draw(true);}},retry:()=>{failed=false;},
            metrics:()=>({samples:renderLatencies.length,renderLatencyMs:active&&Date.now()-lastRenderAt<=5000&&renderLatencies.length?renderLatencies.at(-1):null,reduced:!!performanceState.reduced,interval:state?cadence(state,performanceState):null}),active:()=>active,failed:()=>failed,dispose:()=>{observer.disconnect();destroy();}};
    }
    return {followFrame,policy,curve,fitPolicy,finalApproach,routeData,routeChunks,CHUNK_SIZE,create,quality,cadence};
});
