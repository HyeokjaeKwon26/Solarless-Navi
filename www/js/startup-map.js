/* One launch, one pair of location requests, one map. A saved sketch is for
 * display only. It can never supply a fix, an origin or a route. */
(function(root){
    'use strict';
    const policy=root.StartupLocation;
    const key='solarless_start_roads_v1', maxAge=12*3600000;
    const hints=policy.cache(()=>root.localStorage);
    const native=root.Capacitor?.getPlatform?.()==='android' && root.Capacitor.Plugins?.Pip;
    let accepted=false,stopped=false,permission=null,system=null,position=null,preview=null,
        latest=null,forward=null,prepared=null,ready=false,overlay=null,sketch=null,savedCenter=null,stamp=0;
    const stats={};
    let offset=0, handed=false;
    function surface(action,props={}){
        if(!native?.launchRoads||handed&&action==='handoff')return;
        if(action==='handoff'&&props.live)handed=true;
        try{
            Promise.resolve(native.launchRoads({action,...props})).then(values=>{
                if(action!=='handoff'||!values)return;
                for(const key of ['preview','nativePoint']){
                    if(Number.isFinite(values[key])&&values[key]>=0)
                        stats[key]=Math.min(stats[key]??Infinity,values[key]);
                }
                root.dispatchEvent(new Event('solarless:startup'));
            }).catch(()=>{});
        }catch{/* Existing WebView fallback remains available. */}
    }
    function handoff(live=false){
        if(native&&!handed)requestAnimationFrame(()=>requestAnimationFrame(()=>surface('handoff',{live})));
    }
    function mark(what){
        if(stats[what]!=null||document.hidden)return;
        stats[what]=Math.round(performance.now()+offset);
        root.dispatchEvent(new Event('solarless:startup'));
    }
    const onPaint=what=>requestAnimationFrame(()=>requestAnimationFrame(()=>mark(what)));
    function dismiss(){
        document.getElementById('launch-map-sketch')?.remove();
        overlay?.remove();overlay=null;sketch=null;
        document.getElementById('launch-map-badge')?.remove();
    }
    function clear(){
        stamp++;savedCenter=null;dismiss();surface('clear');
        try{root.localStorage.removeItem(key);}catch{}
    }
    function close(){
        if(!handed){handed=true;surface('stop');}
        stopped=true;dismiss();
    }
    function enabled(){
        try{return !!native && permission?.fine &&
            JSON.parse(root.localStorage.getItem('solarless_map_details')||'{}')?.cache!==false;}
        catch{return false;}
    }
    function nearby(a,b){
        return a&&b&&Math.abs(a.lat-b.lat)<.002&&Math.abs(a.lng-b.lng)<.0025;
    }
    function ko(){
        try{return (root.localStorage.getItem('solarless_ui_language')||navigator.language).startsWith('ko');}
        catch{return false;}
    }
    function display(){
        const container=document.getElementById('map');
        if(!sketch||!container||stopped||document.hidden||overlay||document.getElementById('launch-map-sketch'))return;
        const image=document.createElement('img');
        image.id='launch-map-sketch';image.alt='';image.src=sketch.image;
        const badge=document.createElement('div');
        badge.id='launch-map-badge';badge.textContent=ko()?'최근 위치 · 저장 지도':'Last known area · Saved map';
        container.append(image,badge);
        image.onload=()=>{if(image.isConnected)onPaint('preview');};
        setTimeout(dismiss,12000);
    }
    function readSketch(saved){
        try{
            const value=JSON.parse(root.localStorage.getItem(key)||'null');
            if(!value)return;
            if(!enabled()||!nearby(saved,value)||!policy.valid(value,Date.now(),maxAge)||
               typeof value.image!=='string'||value.image.length>100000||
               !/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(value.image)){clear();return;}
            savedCenter={lat:value.lat,lng:value.lng};sketch=value;display();
            if(document.readyState==='loading'&&!document.getElementById('map')){
                const wait=()=>{
                    if(stopped||!sketch)return;
                    if(document.getElementById('map'))display();
                    else if(document.readyState==='loading')requestAnimationFrame(wait);
                };
                requestAnimationFrame(wait);
            }
        }catch{clear();}
    }
    function attach(map,p){
        if(!sketch||stopped)return;
        if(!nearby(sketch,p)||p.accuracy>200){dismiss();return;}
        if(overlay)return;
        const c=map.project([sketch.lat,sketch.lng],16);
        const bounds=[map.unproject(c.subtract([256,384]),16),map.unproject(c.add([256,384]),16)];
        overlay=root.L.imageOverlay(sketch.image,bounds,{interactive:false,pane:'tilePane',zIndex:350});
        overlay.once('load',()=>{
            if(!overlay)return;
            document.getElementById('launch-map-sketch')?.remove();
            const badge=document.getElementById('launch-map-badge');
            if(badge)badge.textContent=ko()?'저장 지도':'Saved map';
            onPaint('preview');
        });
        overlay.addTo(map);
    }
    function consider(p,live=false){
        if(accepted||stopped||document.hidden||!policy.valid(p,Date.now(),live?5000:maxAge))return;
        if(!live&&latest&&(latest.live||latest.timestamp>=p.timestamp))return;
        latest={...p,live};
        if(sketch&&!nearby(p,sketch))clear();
        if(ready)prepare();
    }
    function receive(p){
        if(!permission?.granted||document.hidden)return;
        preview=p;
        if(forward)forward(p);else consider(p,true);
    }
    function previewZoom(p,fallback){
        return sketch&&nearby(sketch,p)&&!p.live&&p.accuracy<=200?16:fallback;
    }
    function prepare(){
        ready=true;
        display();
        if(!native||!latest||prepared||accepted||stopped||document.hidden||!permission?.granted)return;
        let map;
        try{
            const layers=root.MapProvider.createRoadLayers(root.L,root.maplibregl);
            if(!layers.vectorSupported)return;
            const zoom=previewZoom(latest,policy.zoom(latest.live?latest.accuracy:Math.max(160,latest.accuracy)));
            map=root.L.map('map',{zoomControl:false,attributionControl:false});
            map.setView([latest.lat,latest.lng],zoom);
            const layer=layers.primary.light;
            layer.addTo(map);
            prepared={map,layers,panned:false};
            const pan=()=>{if(!accepted){prepared.panned=true;close();}};
            map.once('dragstart',pan);map.once('boxzoomstart',pan);
            attach(map,latest);
        }catch{
            // A WebGL failure must leave the regular raster fallback available.
            try{map?.remove();}catch{}
            prepared=null;dismiss();
        }
    }
    function acquire(callback){
        forward=callback;
        const acquireNow=()=>policy.acquire(navigator.geolocation,callback);
        const request=position;position=null;
        if(!request)return acquireNow();
        if(preview&&policy.valid(preview,Date.now(),5000))callback(preview);
        preview=null;
        // Requests may complete before the app has parsed. Never promote a
        // stale handoff to a live position.
        return request.then(p=>policy.valid(policy.fromPosition(p),Date.now(),2000)?p:acquireNow());
    }
    async function start(){
        if(!native||document.hidden)return;
        try{
            const info=await native.getLocationPermissionState();
            if(stopped||accepted||document.hidden)return;
            permission=info;
            // Include time spent waiting for the WebView callback. All later
            // measurements use the same monotonic page clock.
            const delay=Date.now()-info.sampleTimeMs;
            if(Number.isFinite(info.elapsedMs)){
                offset=Math.max(0,info.elapsedMs+(delay>=0&&delay<10000?delay:0)-performance.now());
            }
            if(!info?.fine){clear();hints.clear();}
            if(!info?.granted)return;
            system=Promise.resolve(native.getMapHint?.()).then(p=>{
                if(policy.valid(p,Date.now(),1800000))consider(p);
                return p;
            }).catch(()=>null);
            const fine=info.fine;
            position=policy.acquire(navigator.geolocation,p=>{
                if(permission?.granted&&permission.fine===fine)receive(p);
            });
            position.then(()=>{if(permission?.granted)mark('fix');},()=>{});
            position.then(pos=>{if(permission?.granted)consider(policy.fromPosition(pos),true);},e=>{if(e?.code===1)clear();});
            if(info.fine){
                const saved=hints.read();
                readSketch(saved);
                consider(saved);
            }
        }catch{/* The usual permission path remains available. */}
    }
    function claim(){
        mark("app");
        handoff();
        accepted=true;
        const result=prepared;prepared=null;
        return result;
    }
    function confirm(info){
        if(permission?.fine&&!info?.fine){position=null;system=null;preview=null;}
        permission=info;
        if(!info?.fine)clear();
        if(info?.granted===false){position=null;system=null;preview=null;close();}
    }
    function getSystem(fallback){
        const pending=system;system=null;
        return pending||fallback();
    }
    function save(value,token){
        if(stamp!==token||!enabled()||!value?.image?.startsWith('data:image/webp;base64,')||value.image.length>100000)return;
        try{
            const hint=hints.read();
            if(!nearby(hint,value))return;
            savedCenter={lat:value.lat,lng:value.lng};
            const data=JSON.stringify({...value,ko:ko()});
            root.localStorage.setItem(key,data);
            surface('save',{data});
        }catch{clear();}
    }
    function moved(p){
        if(savedCenter&&p?.accuracy>0&&p.accuracy<=50&&policy.valid(p,Date.now(),5000)&&!nearby(savedCenter,p))clear();
    }
    root.StartupMap={moved,handoff,previewZoom,prepare,claim,acquire,confirm,getSystem,close,clear,attach,mark,onPaint,save,
        enabled,nearby,stats,token:()=>stamp};
    if(native){
        document.addEventListener('visibilitychange',()=>{
            if(document.hidden){position=null;system=null;preview=null;close();}
        });
        document.addEventListener('DOMContentLoaded',display,{once:true});
        start();
    }
})(window);
