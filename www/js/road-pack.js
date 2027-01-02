(function(root){
    'use strict';
    let graph=null,pack=null,db=null,layer=null, drawnGraph=null, lastDownload=0,catalog=[],generation=0,journey=null;
    const MAX_BYTES=12*1024*1024;
    const bytes=value=>new TextEncoder().encode(JSON.stringify(value));
    const verifiedSizes=new WeakMap();
    const decodedSizes=new WeakMap();
    async function digest(value){
        const payload=[value.bounds,value.elements];
        if(value.boxes)payload.push(value.boxes);
        const hash=await crypto.subtle.digest('SHA-256',bytes(payload));
        return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
    }
    const valid=()=>pack&&Date.now()>=pack.savedAt&&Date.now()-pack.savedAt<=7*86400000;
    const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    const status=text=>{const el=document.getElementById('road-pack-status');if(el)el.textContent=text;};
    const localized=(ko,en)=>root.I18n?.getLanguage().startsWith('ko')?ko:en;
    function show(){status(pack?localized(`OSM 지역 저장됨 · ${((verifiedSizes.get(pack)??bytes(pack).length)/1048576).toFixed(1)} MB · 장소/주소 ${catalog.length}개 · ${new Date(pack.savedAt).toLocaleString()} · 7일 유효`,`Saved OSM area · ${((verifiedSizes.get(pack)??bytes(pack).length)/1048576).toFixed(1)} MB · ${catalog.length} places/addresses · ${new Date(pack.savedAt).toLocaleString()} · valid 7 days`):localized('직접 저장한 도로 없음','No offline road pack saved manually'));}
    const districts=root.RoadDistricts;
    let archive=[],atlasSize=0,external=false,wifi=false,regionalPair=null;
    const archived=a=>!!a&&archive.includes(a);
    const diskUsage=()=>archive.reduce((s,a)=>s+a.disk,0);
    function purge(store){
        districts?.prune(store);
        root.AtlasCache?.clear(store);
    }
    function forget(){
        archive=[];regionalPair=null;atlasSize=0;atlas?.stop();
    }
    let initialLoad,placeBytes=0,unavailable='empty',pair=null;
    function invalidSnapshot(snapshot){
        const age=Date.now()-snapshot?.savedAt;
        return age<0||age>7*86400000?'expired':'incomplete';
    }
    function init(){
        if (!initialLoad) initialLoad = loadStoredPacks().catch(error => { initialLoad=null; throw error; });
        return initialLoad;
    }
    async function loadStoredPacks(){
        const epoch=windowEpoch;
        const r=indexedDB.open('solarless-road-pack',1);r.onupgradeneeded=()=>r.result.createObjectStore('packs');db=await req(r);
        // Read one consistent snapshot, without an extra event loop round trip per key.
        const store=db.transaction('packs').objectStore('packs');
        const [places,stored,trip,index,areas,stats]=await Promise.all((auto?['places','local','journey','automatic-index',...(districts?['district-index','atlas-stats']:[])]:['places','local','journey']).map(key=>req(store.get(key))));
        if(auto&&districts&&epoch===windowEpoch){
            const now=Date.now();
            archive=auto.enabled&&Array.isArray(areas)?districts.rank(areas.slice(0,6),now):[];
            const atlasFresh=auto.enabled&&stats?.bytes>0&&stats.bytes<=2097152&&now>=stats.at&&now-stats.at<7*86400000;
            atlasSize=atlasFresh?stats.bytes:0;
            if((areas&&archive.length!==areas.length)||(stats&&!atlasFresh)){
                const out=db.transaction('packs','readwrite').objectStore('packs');
                districts.prune(out,archive);
                if(!atlasFresh)root.AtlasCache?.clear(out);
            }
        }
        if(auto&&epoch===windowEpoch&&index){
            if(auto.enabled&&root.AutoRoads.fresh(index,Date.now())&&index.size>0&&index.size<=3*1048576&&
               index.entryCount>0&&index.entryCount<=30000&&index.disk>0&&index.disk<=index.size){
                automatic=index;updateAutomatic();
                if(!stored)primePlanner(index,index.size);
            }else{
                if(auto.enabled)unavailable=invalidSnapshot(index);
                await dropAutomatic();
            }
        }
        if(places && window.PlaceLibrary) {
            try{
                const length=bytes(places).length;
                if(length<=2*1048576 && Array.isArray(places.elements) && places.sha256===await digest(places)){
                    placeBytes=length;PlaceLibrary.attach(places);
                }
            }catch{}
        }
        try{if(trip&&bytes(trip).length<=1048576&&trip.sha256===await digest({bounds:[trip.destination,trip.at,trip.avoidTolls],elements:trip.raw}))journey=trip;}catch{journey=null;}
        if(stored){
            // Overlap the optional read with integrity checks. Do no scene
            // work on cold launches without a stored road area.
            if(canWarm())root.SceneShadow?.warmSearchScene?.();
            let saved=stored;
            try{
                if(stored.codec)saved=await RoadGraph.decodePack(stored);
                const size=bytes(saved).length;
                if(size>MAX_BYTES||saved.sha256&&saved.sha256!==await digest(saved))throw Error('CORRUPT_PACK');
                if(epoch!==windowEpoch||pack)return;
                // Overlap worker startup with the main graph and place index.
                // Neither the first route nor init() waits for this warm-up.
                verifiedSizes.set(saved,stored.gzip?.byteLength||size);
                decodedSizes.set(saved,size);
                primePlanner(saved,size);
                graph=RoadGraph.build(saved);catalog=OfflineCatalog.build(saved);pack=saved;
            }catch(e){
                unavailable=invalidSnapshot(saved);
                if(planner?.area===saved)retirePlanner();
                status(localized('도로 자료 만료 또는 손상 · 다시 저장하세요','Road pack expired or damaged. Save it again.'));return;
            }
        }
        show();
    }
    async function download(query,limit,timeout=30000,signal){
        const run=()=>readDownload(query,limit,timeout,signal);
        return root.ServiceHealth?(await root.ServiceHealth.shared.run('place-area',async()=>({ok:true,data:await run()}))).data:run();
    }
    async function readDownload(query,limit,timeout,signal){
        const deadline=AbortSignal.timeout(timeout);
        const response=await fetch('https://overpass.private.coffee/api/interpreter',{method:'POST',body:new URLSearchParams({data:query}),signal:signal&&AbortSignal.any?AbortSignal.any([deadline,signal]):deadline});
        if(response.status===429)throw Object.assign(Error('ROAD_PROVIDER_BUSY'),{status:429,retryAfter:response.headers?.get?.('retry-after')});
        if(!response.ok)throw Error('ROAD_DOWNLOAD_FAILED');
        if(Number(response.headers.get('content-length'))>limit)throw Error('ROAD_PACK_TOO_LARGE');
        const reader=response.body?.getReader();let text;
        if(reader){const chunks=[];let length=0;while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>limit){await reader.cancel();throw Error('ROAD_PACK_TOO_LARGE');}chunks.push(value);}const data=new Uint8Array(length);let at=0;for(const chunk of chunks){data.set(chunk,at);at+=chunk.length;}text=new TextDecoder().decode(data);}
        else {text=await response.text();if(new TextEncoder().encode(text).length>limit)throw Error('ROAD_PACK_TOO_LARGE');}
        if(text.trimStart().startsWith('<'))throw Error('ROAD_PROVIDER_BUSY');
        const data=JSON.parse(text);if(data.remark)throw Error('INCOMPLETE_ROAD_PACK');
        return data;
    }
    async function storePlaces(next,token){
        if(token!==generation || root.StorageBudget?.protected())throw Error('DOWNLOAD_CANCELLED');
        await new Promise((resolve,reject)=>{
            const tx=db.transaction('packs','readwrite'),store=tx.objectStore('packs');
            if(next)store.put(next,'places');else store.delete('places');
            tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);
        });
        placeBytes=next?bytes(next).length:0;
        root.PlaceLibrary.attach(next);
    }
    async function clearPlaces(){
        await init();
        return storePlaces(null,++generation);
    }
    async function savePlaces(center,side=1,loadedFeatures=()=>[]){
        await init();
        if(root.StorageBudget?.protected())throw Error('STORAGE_IN_USE');
        if(!Number.isFinite(center?.lat)||!Number.isFinite(center?.lng)||Math.abs(center.lat)>75||Math.abs(center.lng)>179.95)throw Error('LOCATION_UNAVAILABLE');
        const localOnly=side==='loaded';
        if(!localOnly && Date.now()-lastDownload<60000)throw Error('DOWNLOAD_COOLDOWN');
        if(!localOnly)lastDownload=Date.now();
        const token=++generation,lat=(Number(side)===2?1:.5)/111.195,lng=lat/Math.cos(center.lat*Math.PI/180);
        const bounds=[center.lat-lat,center.lng-lng,center.lat+lat,center.lng+lng];
        const box=bounds.join(',');
        // No route graph, geometry recursion, imagery, or background refresh.
        const query='[out:json][timeout:20];(nwr["name"][~"^(shop|amenity|office|tourism|leisure|healthcare|craft|public_transport|railway)$"~"."]('+box+');nwr["addr:housenumber"]["addr:street"]('+box+'););out center;';
        const local=()=>root.PlaceLibrary.fromMap(loadedFeatures(),bounds);
        let elements;
        if(localOnly)elements=local();
        else try{
            const data=await download(query,4*1048576,18000);
            elements=root.PlaceLibrary.compile(data.elements,bounds);
        }catch(error){
            // Never replace a previous download with partial data by surprise.
            if(placeBytes || token!==generation || error.message==='ROAD_PACK_TOO_LARGE')throw error;
            elements=local();
            if(!elements.length)throw error;
        }
        if(!elements.length)throw Error('NO_PLACES');
        const next={bounds,elements,savedAt:Date.now(),source:'© OpenStreetMap contributors · ODbL'};
        next.sha256=await digest(next);
        const size=bytes(next).length;
        if(size>2*1048576 || size+(pack?bytes(pack).length:0)+(journey?bytes(journey).length:0)>MAX_BYTES)throw Error('ROAD_PACK_TOO_LARGE');
        if(auto&&size+sizeOf(pack)+sizeOf(journey)+(automatic?.size||0)+diskUsage()>MAX_BYTES)await dropAutomatic();
        await storePlaces(next,token);
        return elements.length;
    }
    async function save(center,diameterKm=3,routeCoords=null,isCurrent=()=>true){
        if(root.StorageBudget?.protected())throw Error('STORAGE_IN_USE');
        if(!db)throw Error('STORAGE_UNAVAILABLE');
        if(!Number.isFinite(center?.lat)||!Number.isFinite(center?.lng)||Math.abs(center.lat)>75)throw Error('LOCATION_UNAVAILABLE');
        if (Date.now()-lastDownload<60000) throw Error('DOWNLOAD_COOLDOWN');
        lastDownload=Date.now();
        auto?.reset();
        const token=++generation;
        status(localized('주변 도로 다운로드 중…','Downloading roads…'));
        const size=[3,6].includes(Number(diameterKm))?Number(diameterKm):3;
        const lat=size/2/111.195,lng=lat/Math.cos(center.lat*Math.PI/180),corridor=routeCoords?root.JourneyPreparation.corridor(routeCoords):null,bounds=corridor?.bounds||[center.lat-lat,center.lng-lng,center.lat+lat,center.lng+lng];
        // Ways, their nodes, and all turn restrictions involving those ways. No map tiles are downloaded.
        const box=bounds.join(',');
        const query=corridor?`[out:json][timeout:25];(${corridor.boxes.map(b=>`way[highway](${b.join(',')});`).join('')})->.roads;(.roads;rel(bw.roads)[type~"^restriction"];);(._;>;);out body;`:`[out:json][timeout:25];way[highway](${box})->.roads;(.roads;rel(bw.roads)[type~"^restriction"];node["addr:housenumber"](${box});way["addr:housenumber"](${box});nwr[amenity~"^(fuel|parking|charging_station)$"](${box}););(._;>;);out body;`;
        const data=await download(query,MAX_BYTES);
        const next={version:1,savedAt:Date.now(),bounds,source:'© OpenStreetMap contributors · ODbL',elements:data.elements};
        if(corridor){
            next.boxes=corridor.boxes;
            if(Array.isArray(data.elements)&&data.elements.length<=80000)
                next.elements=root.JourneyPreparation.compactCorridor(data.elements);
        }
        const built=RoadGraph.build(next);
        const nextCatalog=OfflineCatalog.build(next);next.sha256=await digest(next);
        const raw=bytes(next);
        if(placeBytes+raw.length+(journey?bytes(journey).length:0)>MAX_BYTES)throw Error('ROAD_PACK_TOO_LARGE');
        if(automatic&&raw.length+sizeOf(journey)+placeBytes+automatic.size+diskUsage()>MAX_BYTES)await dropAutomatic();
        const stored=RoadGraph.encodePack?await RoadGraph.encodePack(next,raw):next;
        verifiedSizes.set(next,stored.gzip?.byteLength||raw.length);
        decodedSizes.set(next,raw.length);
        if(token!==generation||!isCurrent()||root.StorageBudget?.protected())throw Error('DOWNLOAD_CANCELLED');
        await new Promise((resolve,reject)=>{const tx=db.transaction('packs','readwrite');tx.objectStore('packs').put(stored,'local');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});
        if(token!==generation)throw Error('DOWNLOAD_CANCELLED');
        guidanceArea=null;
        retirePlanner();
        pair=null;pack=next;graph=built;catalog=nextCatalog;show();warmForSearch();return graph;
    }
    async function clear(all=true){if(root.StorageBudget?.protected())return false;generation++;if(db)await new Promise((resolve,reject)=>{const tx=db.transaction('packs','readwrite');const store=tx.objectStore('packs');purge(store);if(all)store.clear();else{store.delete('local');store.delete('journey');store.delete('automatic');store.delete('automatic-index');}tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});if(all){placeBytes=0;root.PlaceLibrary?.attach(null);}pack=graph=null;catalog=[];if(layer){layer.remove();layer=null;}show();}
    function route(start,end,options={}){
        if(!valid())return Promise.reject(Error('NO_OFFLINE_ROAD_PACK'));
        options={simpler:root.LocalPreferences?.read('solarless_offline_simpler')==='true',...options};
        return new Promise((resolve,reject)=>{
            const worker=new Worker('js/road-network-worker.js'),timer=setTimeout(()=>{worker.terminate();reject(Error('OFFLINE_ROUTING_TIMEOUT'));},10000);
            const done=()=>{clearTimeout(timer);worker.terminate();};
            worker.onmessage=e=>{done();e.data.error?reject(Error(e.data.error)):resolve(e.data.route);};worker.onerror=()=>{done();reject(Error('OFFLINE_ROUTING_FAILED'));};
            worker.postMessage({id:1,pack,start:[start.lng,start.lat],end:[end.lng,end.lat],options});
        });
    }
    function draw(map){if(!valid()){if(layer){layer.remove();layer=null;}return;}if(drawnGraph===graph&&layer)return;drawnGraph=graph;if(layer){layer.remove();layer=null;}if(!graph||!map)return;
        const seen=new Set();
        layer=L.geoJSON({type:'FeatureCollection',features:graph.edges.filter((e,i,all)=>{const key=[Math.min(e.from,e.to),Math.max(e.from,e.to),e.way].join('|');if(seen.has(key))return false;seen.add(key);return true;}).map(e=>({type:'Feature',properties:{name:e.name},geometry:{type:'LineString',coordinates:[e.a,e.b]}}))},{style:{color:'#8594a5',weight:3,opacity:.8},onEachFeature:(feature,item)=>{const label=document.createElement('span');label.textContent=feature.properties.name||localized('저장 도로','Saved road');item.bindTooltip(label);}}).addTo(map);
        for(const item of catalog.filter(i=>i.amenity).slice(0,500)){const label=document.createElement('span');label.textContent=item.displayName;L.circleMarker([item.lat,item.lng],{radius:4,color:'#fbbf24'}).bindTooltip(label).addTo(layer);}
    }
    async function saveJourney(route,destination,avoidTolls,isCurrent=()=>true){
        if(!db||root.StorageBudget?.protected())throw Error('STORAGE_IN_USE');
        const token=generation,raw=route?.raw;if(!raw?.legs?.[0]?.steps?.length)throw Error('NO_ROUTE');
        root.JourneyPreparation.samples(raw.geometry.coordinates);
        const next={at:Date.now(),destination:[destination.lng,destination.lat],avoidTolls:!!avoidTolls,raw:JSON.parse(JSON.stringify(raw))};
        next.sha256=await digest({bounds:[next.destination,next.at,next.avoidTolls],elements:next.raw});
        if(bytes(next).length>1048576||placeBytes+bytes(next).length+(pack?bytes(pack).length:0)>MAX_BYTES)throw Error('ROAD_PACK_TOO_LARGE');
        if(automatic&&sizeOf(next)+sizeOf(pack)+placeBytes+automatic.size+diskUsage()>MAX_BYTES)await dropAutomatic();
        if(token!==generation||!isCurrent()||root.StorageBudget?.protected())throw Error('DOWNLOAD_CANCELLED');
        await new Promise((resolve,reject)=>{const tx=db.transaction('packs','readwrite');tx.objectStore('packs').put(next,'journey');tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});
        if(token===generation)journey=next;
    }
    // Two ephemeral windows. No background work, no replacement of the user's offline pack.
    const windows=[];
    let lastWindow=-Infinity,windowEpoch=0;
    async function corridor(center,allowDownload=false,signal){
        if(!center||!center.every(Number.isFinite)||Math.abs(center[1])>75||Math.abs(center[0])>179.96)return null;
        const now=Date.now();
        const covers=g=>g?.pack?.bounds&&center[1]>g.pack.bounds[0]+.001&&center[1]<g.pack.bounds[2]-.001&&
            center[0]>g.pack.bounds[1]+.001&&center[0]<g.pack.bounds[3]-.001;
        if(valid()&&covers(graph))return graph;
        const cached=windows.find(g=>now-g.pack.savedAt<1800000&&now>=g.pack.savedAt&&covers(g));
        if(cached)return cached;
        if(!allowDownload||signal?.aborted||now-lastWindow<120000||root.navigator?.connection?.saveData||
            root.document?.visibilityState==='hidden'||root.document?.body?.classList.contains('battery-saver-active'))return null;
        lastWindow=now;
        const token=windowEpoch;
        const [lng,lat]=center.map(x=>Math.round(x*1000)/1000);
        const h=.0055,w=h/Math.cos(lat*Math.PI/180),bounds=[lat-h,lng-w,lat+h,lng+w],box=bounds.join(',');
        const query='[out:json][timeout:5];way[highway]('+box+')->.r;(.r;rel(bw.r)[type~"^restriction"];way[building]('+box+');node[natural=tree]('+box+');way[barrier~"^(wall|retaining_wall|hedge)$"][height]('+box+'););(._;>;);out body;';
        try{
            const data=await download(query,2097152,3200,signal);
            if(token!==windowEpoch||signal?.aborted)return null;
            const g=root.RoadGraph.build({version:1,savedAt:now,bounds,elements:data.elements});
            windows.unshift(g);windows.length=Math.min(2,windows.length);
            return g;
        }catch{return null;}
    }
    // Only try local guidance on complete, already available road areas. A
    // pre-existing corridor stores just an envelope, so only its old offline
    // fallback is available. Area downloads have exact 3 km/6 km dimensions.
    function complete(saved){
        if(!saved?.sha256||!Array.isArray(saved.bounds)||saved.bounds.length!==4||
           !saved.bounds.every(Number.isFinite))return false;
        if(saved.boxes)return Array.isArray(saved.boxes)&&saved.boxes.length>0&&saved.boxes.length<=32&&
            saved.boxes.every(b=>Array.isArray(b)&&b.length===4&&b.every(Number.isFinite)&&
                b[0]>=-76&&b[2]<=76&&b[1]>=-180&&b[3]<180&&b[0]<b[2]&&b[1]<b[3]);
        const [s,w,n,e]=saved.bounds,dy=(n-s)*111195,dx=(e-w)*111195*Math.cos((s+n)*Math.PI/360);
        return [3000,6000].some(m=>Math.abs(dy-m)<.001&&Math.abs(dx-m)<.001);
    }
    function eligibility(start,end){
        if(typeof Worker!=='function')return {reason:'worker-unavailable'};
        if(![start,end].every(p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lng)&&Math.abs(p.lat)<=75&&Math.abs(p.lng)<180))
            return {reason:'invalid-location'};
        if(Number.isFinite(start.accuracy)&&start.accuracy>20||
            Number.isFinite(start.courseFix?.accuracy)&&start.courseFix.accuracy>20)return {reason:'gps-accuracy'};
        const now=Date.now();
        const fromAuto=hasAuto(),fromPack=valid()&&complete(pack);
        const sources=[];
        if(fromAuto)sources.push([automatic,'automatic']);
        if(fromPack)sources.push([pack,'manual']);
        if(auto?.enabled)for(const area of archive){
            if(districts.valid(area,now)&&complete(area))sources.push([area,'automatic']);
        }
        for(const g of windows)if(now>=g.pack.savedAt&&now-g.pack.savedAt<1800000)sources.push([g.pack,'window']);
        if(!sources.length){
            if(automatic||pack)return {reason:invalidSnapshot(automatic||pack)};
            return {reason:windows.length?'expired':unavailable};
        }
        let raw=0,inside=0,savedInside=0,primaryInside=0;
        for(const [area,source] of sources){
            let covered=0;
            for(const [s,w,n,e] of area.boxes||[area.bounds]){
                // Match DeviceRouting.coverage exactly, including the most
                // poleward latitude. Expose only flags, never a box or fix.
                const h=45/111195,d=h/Math.cos(Math.max(Math.abs(s),Math.abs(n))*Math.PI/180);
                const test=(p,bit)=>{
                    if(p.lat>=s&&p.lat<=n&&p.lng>=w&&p.lng<=e)raw|=bit;
                    if(p.lat>s+h&&p.lat<n-h&&p.lng>w+d&&p.lng<e-d)covered|=bit;
                };
                test(start,1);test(end,2);
                if(covered===3)return {reason:'ready',area,source};
            }
            inside|=covered;
            if(source!=='window')savedInside|=covered;
            if(area===pack||area===automatic)primaryInside|=covered;
        }
        if(primaryInside===3&&fromAuto&&fromPack){
            if(pair?.automatic!==automatic||pair?.pack!==pack){
                const boxes=root.AutoRoads.jointBoxes(automatic,pack,now);
                pair={automatic,pack,area:boxes?{savedAt:Math.min(pack.savedAt,automatic.savedAt),boxes}:null};
            }
            if(pair.area)return {reason:'ready',area:pair.area,source:'combined'};
        }
        if(savedInside===3&&auto?.enabled&&archive.length){
            // Admit a pair only on overlapping, individually verified ground.
            // The worker still checks shared node IDs, restrictions and tags.
            const saved=sources.filter(([,kind])=>kind!=='window').map(([a])=>a);
            const has=(a,p)=>(a.boxes||[a.bounds]).some(([s,w,n,e])=>{
                const h=45/111195,d=h/Math.cos(Math.max(Math.abs(s),Math.abs(n))*Math.PI/180);
                return p.lat>s+h&&p.lat<n-h&&p.lng>w+d&&p.lng<e-d;
            });
            for(const a of saved)if(has(a,start))for(const b of saved)if(a!==b&&has(b,end)&&(archived(a)||archived(b))){
                if(regionalPair?.first!==a||regionalPair?.last!==b){
                    const boxes=root.AutoRoads.jointBoxes(a,b,now);
                    if(!boxes||sizeOfRoad(a)+sizeOfRoad(b)>3*1048576)continue;
                    regionalPair={first:a,last:b,area:{boxes,savedAt:Math.min(a.savedAt,b.savedAt)}};
                }
                return {reason:'ready',area:regionalPair.area,source:'combined'};
            }
        }
        if(inside===3)return {reason:'split-areas'};
        return {reason:raw===3?'edge-margin':raw===1?'outside-end':raw===2?'outside-start':'outside-both'};
    }
    const eligibleArea=(start,end)=>eligibility(start,end).area||null;
    function deviceEligibility(start,end){
        const {area,reason,source}=eligibility(start,end);
        return {eligible:!!area,reason,source:source||'none',
            cacheState:auto?.enabled?auto.state:'disabled',boxes:area?(area.boxes?.length||1):0};
    }
    let planner=null,planId=0,guidanceArea=null;
    // The user-managed area, turn list and places have priority. A separate
    // index lets the UI decide coverage without decoding geometry on startup.
    let automatic=null,guidancePoints=null;
    const hasAuto=()=>auto?.enabled&&root.AutoRoads.fresh(automatic,Date.now());
    const storedKey=area=>({savedAt:area.savedAt,sha256:area.sha256,
        ...(area===automatic||archived(area)?{auto:true,coverage:area.boxes||[area.bounds],...(archived(area)?{slot:area.slot}:{})}:{})});
    const sizeOf=p=>p?(decodedSizes.get(p)??bytes(p).length):0;
    const sizeOfRoad=a=>a===pack?sizeOf(a):a.size;
    const room=()=>MAX_BYTES-placeBytes-sizeOf(pack)-sizeOf(journey);
    function updateAutomatic(state=auto?.state){
        const el=root.document?.getElementById('auto-road-status');
        if(!el)return;
        const messages={
            loading:['경로 주변 도로 준비 중…','Preparing roads along the route…'],
            paused:['연결 또는 절전 상태로 자동 저장 대기','Waiting for connectivity or normal power'],
            waiting:['추가 도로 저장 대기','Waiting to add roads'],
            limit:['자동 저장 한도 도달','Automatic saving limit reached'],
            failed:['도로를 받지 못했습니다. 기존 자료는 유지됩니다.','Download failed. Existing roads retained.'],
            unavailable:['이 경로는 자동 저장할 수 없습니다.','Automatic saving unavailable for this route.'],
            covered:['경로 주변 도로 준비됨','Roads around the route ready']
        };
        const total=(hasAuto()?automatic.disk:0)+diskUsage()+atlasSize;
        const amount=total?(total/1048576).toFixed(1)+' MiB'+(archive.length?localized(' · 추가 구역 '+archive.length,' · '+archive.length+' saved areas'):'')+(atlasSize?localized(' · 장거리 색인',' · regional index'):''):'';
        el.textContent=auto?.enabled?[messages[state]?localized(...messages[state]):'',amount].filter(Boolean).join(' · '):'';
    }
    function commitAutomatic({stored,meta}){
        const tx=db.transaction('packs','readwrite'),store=tx.objectStore('packs');
        const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});
        // Request errors already abort the IDB transaction. A synchronous
        // DataCloneError on the second put must roll back the first as well.
        try{
            if(districts){
                const now=Date.now();
                const keep=districts.keep(automatic,archive,meta,now,Math.max(0,room()-meta.size));
                if(keep.move!=null){
                    const prior=automatic,read=store.get('automatic');
                    read.onsuccess=()=>{
                        const previous=read.result;
                        if(previous?.sha256===prior.sha256&&previous.savedAt===prior.savedAt)
                            store.put(previous,districts.name(keep.move));
                        else{
                            keep.rows=keep.rows.filter(r=>r.slot!==keep.move);
                            districts.prune(store,keep.rows);
                        }
                    };
                }
                districts.prune(store,keep.rows);
                done.then(()=>{archive=keep.rows;regionalPair=null;},()=>{});
            }
            store.put(stored,'automatic');store.put(meta,'automatic-index');
        }
        catch{tx.abort();}
        return {tx,done};
    }
    function useAutomatic(meta){
        const previous=automatic;
        if(pair?.area&&planner?.area===pair.area&&!planner.finish)retirePlanner();
        pair=null;
        automatic=meta;
        if(previous&&planner?.area===previous&&!planner.finish)retirePlanner();
        if(guidancePoints){
            guidance(...guidancePoints);
            if(!planner)refreshGuidance();
        }else if(!planner&&meta)primePlanner(meta,meta.size,true);
    }
    async function dropAutomatic(keepRoute=false){
        if(!keepRoute)auto?.reset();
        forget();
        if(!db)return;
        await new Promise((resolve,reject)=>{
            const tx=db.transaction('packs','readwrite'),store=tx.objectStore('packs');
            purge(store);store.delete('automatic');store.delete('automatic-index');
            tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);
        });
        useAutomatic(null);updateAutomatic();
    }
    const optionalAllowed=()=>external&&wifi&&canWarm()&&root.navigator?.onLine!==false&&
        root.navigator?.connection?.type!=='cellular'&&root.navigator?.deviceMemory>=4;
    const atlas=root.AtlasCache?.create({
        db:()=>db,req,api:root.RoadAtlas,index:root.RoadAtlasIndex,
        nation:root.NationAtlas,nationIndex:root.NationIndex,
        allowed:()=>auto?.enabled&&canWarm()&&!planner?.finish,
        downloadAllowed:optionalAllowed,reserve:items=>auto.reserve(items),
        fetch:(url,options)=>root.fetch(url,options),worker:()=>new Worker('js/atlas-worker.js'),
        saved:stats=>{atlasSize=stats.bytes;updateAutomatic();}
    });
    function environment(health){
        const previous=external&&wifi;
        external=!!(health?.externalPowerConnected||health?.charging);
        wifi=health?.unmeteredWifi===true;
        if(!canWarm())atlas?.stop();
        else if(!external||!wifi)atlas?.networkChanged();
        else if(!previous&&auto?.state==='covered')atlas?.warm();
    }
    const auto=root.AutoRoads?.create({
        atlas,localArea:(src,p,now)=>optionalAllowed()?districts?.home(src,p,now):null,
        supplement:(area,line,hints)=>districts?.supplement(area,atlas?.use(line))||
            (optionalAllowed()&&area.need.length<=12&&hints?.length?districts?.supplement(area,hints):null),
        storage:{getItem:k=>root.localStorage.getItem(k),setItem:(k,v)=>root.localStorage.setItem(k,v)},
        ready:init,now:()=>Date.now(),allowed:()=>typeof Worker==='function'&&canWarm()&&
            root.navigator?.onLine!==false&&!['slow-2g','2g'].includes(root.navigator?.connection?.effectiveType),
        areas:()=>[automatic,valid()&&complete(pack)?pack:null,...archive],room,key:storedKey,
        foreground:()=>{
            if(!planner?.finish)return null;
            const active=planner;
            return active.settled??=new Promise(resolve=>{active.release=resolve;});
        },
        worker:()=>new Worker('js/road-network-worker.js'),
        notify:updateAutomatic,commit:commitAutomatic,accept:useAutomatic,
        diagnostic:data=>root.FieldJournal?.trace?.('add','road-coverage',data)
    });
    async function setAuto(enabled){
        auto?.toggle(enabled);
        if(!enabled){await init();await dropAutomatic(true);}
        updateAutomatic();
    }

    // No worker launch, graph read, idle extension or network access for a
    // sign. A private reply port cannot replace the planner's onmessage.
    function guidanceRules(lat,lng,heading,signal){
        const active=planner;
        if(!active?.ready||active.finish||active.area===pack||!active.held||!hold(active.area)||
            signal.aborted||!Number.isFinite(heading)||typeof MessageChannel!=='function')return null;
        return new Promise(resolve=>{
            const {port1,port2}=new MessageChannel();
            function close(){
                clearTimeout(timer);
                signal.removeEventListener('abort',close);
                port1.close();
                resolve(null);
            }
            const timer=setTimeout(close,200);
            signal.addEventListener('abort',close,{once:true});
            port1.onmessage=e=>{
                if(planner===active&&active.held&&hold(active.area)&&!signal.aborted)resolve(e.data);
                close();
            };
            try{active.worker.postMessage({rulePort:port2,point:[lng,lat],heading},[port2]);}
            catch{port2.close();close();}
        });
    }
    function warmForSearch(){
        if(archived(guidanceArea))primePlanner(guidanceArea,guidanceArea.size,true);
        else if(hasAuto()&&(!guidanceArea||guidanceArea===automatic))primePlanner(automatic,automatic.size,true);
        else if(valid())primePlanner(pack,decodedSizes.get(pack)??Infinity,true);
    }
    function canPrepare(area,size,requested){
        const memory=root.navigator?.deviceMemory;
        const larger=requested&&memory>=4;
        const maxBytes=memory===2?1572864:(larger?3:2)*1048576;
        const count=area===automatic||archived(area)?area.entryCount:area.elements?.length;
        if(typeof Worker!=='function'||size>maxBytes||!count||count>(larger?30000:18000)||!Number.isFinite(area.savedAt)||Date.now()<area.savedAt||
            Date.now()-area.savedAt>7*86400000||!complete(area))return false;
        return canWarm();
    }
    function canWarm(){
        const doc=root.document,nav=root.navigator,classes=doc?.body?.classList;
        if(doc?.visibilityState!=='visible'||doc.hidden||doc.pictureInPictureElement||
            classes?.contains('battery-saver-active')||classes?.contains('thermal-reduced')||
            classes?.contains('pip-mode')||nav?.connection?.saveData||
            (nav?.deviceMemory>0&&nav.deviceMemory<2))return false;
        try{return root.localStorage?.getItem('solarless_battery_saver')!=='true';}
        catch{return false;}
    }
    // No periodic work. Only hold the single verified graph of the current
    // foreground journey. Ordinary searches keep their 45-second lifetime.
    function hold(area){
        return area===guidanceArea&&(area===automatic||archived(area)?auto?.enabled&&root.AutoRoads.fresh(area,Date.now())&&canPrepare(area,area.size,true):
            area===pack&&valid()&&canPrepare(area,decodedSizes.get(area)??Infinity,true));
    }
    function scheduleIdle(active){
        clearTimeout(active.idle);
        const keep=hold(active.area);
        if(!keep&&active.held){retirePlanner('guidance-ended');return;}
        active.held=!!keep;
        const untilExpiry=active.area.savedAt+7*86400000-Date.now();
        active.idle=setTimeout(()=>{if(planner===active&&!active.finish)retirePlanner();},
            keep?Math.max(1,untilExpiry):45000);
    }
    function guidance(start,end){
        const previous=guidancePoints?.[1];
        if(!start||!end||previous&&(previous.lng!==end.lng||previous.lat!==end.lat))clearBranches();
        guidancePoints=start&&end?[start,end]:null;
        const candidate=guidancePoints?eligibleArea(start,end):null;
        const area=candidate===pack||candidate===automatic||archived(candidate)?candidate:null;
        if(area===guidanceArea)return;
        guidanceArea=area;
        refreshGuidance();
    }
    function refreshGuidance(){
        auto?.refresh();
        if(planner?.finish)return;
        if(planner?.held&&!hold(planner.area))retirePlanner('guidance-ended');
        if(!guidanceArea||!hold(guidanceArea))return;
        if(planner&&planner.area!==guidanceArea)retirePlanner();
        if(!planner)warmForSearch();
        else if(planner.area===guidanceArea&&!planner.held)scheduleIdle(planner);
    }
    function primePlanner(area,size,requested=false){
        if(planner||!canPrepare(area,size,requested))return;
        try{
            root.SceneShadow?.warmSearchScene?.();
            const active={area,worker:new Worker('js/road-network-worker.js'),primed:true};
            planner=active;
            const stop=()=>{if(planner===active&&active.primed)retirePlanner();};
            active.worker.onerror=active.worker.onmessageerror=stop;
            active.worker.onmessage=e=>{
                if(e.data?.error)stop();
                else if(e.data?.id===0&&e.data.ready)active.ready=true;
            };
            scheduleIdle(active);
            active.worker.postMessage({device:true,prime:true,id:0,stored:storedKey(area)});
        }catch{if(planner?.area===area)retirePlanner();}
    }
    function retirePlanner(reason='superseded',trace){
        const old=planner;
        if(!old)return;
        planner=null;
        clearTimeout(old.idle);
        old.preparing?.(reason);
        old.worker.terminate();
        old.finish?.(null,reason,trace);
    }
    const canPlanDevice=(start,end)=>!!eligibleArea(start,end);
    const warmCoverage=(start,end)=>!!planner?.ready&&!planner.finish&&planner.area===eligibleArea(start,end);
    const exactEnd=(end,options)=>options.endpointExact===true||end.source==='user-pin'||end.entranceConfirmed===true;
    function recentTrack(start,track){
        if(!Array.isArray(track)||track.length<3||track.length>20)return;
        const last=track.at(-1),now=Date.now();
        if(last?.lng===start.lng&&last?.lat===start.lat&&Number.isFinite(last.at)&&
            last.at<=now+300&&last.at>=now-3500)return track;
    }
    function clearBranches(){
        const active=planner;
        if(!active?.branches)return;
        active.preparing?.('cleared');
        active.branches=false;
        try{active.worker.postMessage({clearBranches:true});}catch{/* also drop the client permission to consume */}
    }
    // No acquisition or idle extension. A route request owns this worker
    // immediately, even while preparation is queued or running.
    async function prepareBranches(start,end,options={}){
        const active=planner;
        const miss=reason=>({reason,attempts:0,count:0,elapsedMs:0});
        if(active?.finish||active?.preparing)return miss('busy');
        if(!warmCoverage(start,end))return miss('cold');
        if(!canWarm())return miss('resource-limit');
        const {branchKey,line,heading,speed,accuracy,tollFree,mode,dateMs,detour,maxExtraSec}=options;
        const track=recentTrack(start,options.track);
        if(!track)return miss('stale-fix');
        if(typeof branchKey!=='string'||!branchKey||branchKey.length>256||
            !Array.isArray(line)||line.length<2||line.length>128)return miss('invalid-request');
        const id=++planId;
        return new Promise(resolve=>{
            const finish=(reason,stats)=>{
                if(active.preparing!==finish)return;
                active.preparing=null;
                clearTimeout(timer);
                active.worker.onmessage=active.worker.onerror=active.worker.onmessageerror=null;
                if(stats&&!stats.count&&!stats.retained)active.branches=false;
                resolve(stats||miss(reason));
            };
            const timer=setTimeout(()=>{finish('time-limit');clearBranches();},200);
            active.preparing=finish;
            active.branches=true;
            active.worker.onerror=active.worker.onmessageerror=()=>{
                if(planner===active&&active.preparing===finish)retirePlanner('worker-error');
            };
            active.worker.onmessage=event=>{
                if(event.data?.id!==id||active.preparing!==finish)return;
                if(!warmCoverage(start,end)||!canWarm()){clearBranches();return;}
                if(!event.data.branchStats){finish('worker-error');clearBranches();return;}
                finish(null,event.data.branchStats);
            };
            try{
                active.worker.postMessage({id,device:true,prepareBranches:true,start:[start.lng,start.lat],
                    end:[end.lng,end.lat],options:{branchKey,line,heading,speed,accuracy,track,budgetMs:options.budgetMs,
                        tollFree,mode,dateMs,detour,maxExtraSec,endpointExact:exactEnd(end,options)}});
            }catch{finish('worker-error');clearBranches();}
        });
    }
    // Use only warm data. Enrichment never waits for the disk, GPS or network.
    // A short deadline is reserved entirely for ordinary turn-by-turn recovery.
    function searchPriors(request,limit,useForecast){
        const {start,end,options:o}=request,nav=root.navigator;
        if(limit<400||!['glareFree','shade'].includes(o.mode)||o.mode==='glareFree'&&o.weight===0||
            !Number.isFinite(o.dateMs)||!canWarm())return;
        const atlas=root.SceneShadow?.cachedSearchScene?.();
        const lidar=root.ShadeIndex&&root.ShadeExposure?.tileKeys&&root.GradeTiles?.cached&&nav?.deviceMemory>=4;
        if(!atlas&&!lidar)return;
        const mid=start.map((v,i)=>(v+end[i])*.5);
        const sun=root.SolarPhysics?.spaPosition?.(new Date(o.dateMs),mid[1],mid[0]);
        if(sun&&(sun.altitude<=0||sun.altitude>=70))return;
        if(atlas)o.solarScene=atlas;
        if(lidar){
            let bytes=0;
            for(const key of root.ShadeExposure.tileKeys([[start,mid,end]],root.ShadeIndex)){
                const tile=root.GradeTiles.cached(root.ShadeIndex,key);
                if(!tile?.byteLength||bytes+tile.byteLength>400000)continue;
                bytes+=tile.byteLength;
                (o.shadeTiles??={})[key]=tile;
                if(Object.keys(o.shadeTiles).length===2)break;
            }
        }
        if(!atlas&&!o.shadeTiles)return;
        o.eye=root.DriverProfile?.get?.()?.eye;
        if(!useForecast)return;
        // A single volatile or missing probe invalidates the planning hint.
        // Final scoring still obtains independent coverage at passage times.
        const api=root.WeatherRadiation,coverSec=1800;
        const probe={geometry:{coordinates:[start,mid,end]},duration:coverSec};
        const profile=api?.cachedForRoutes?.([probe],new Date(o.dateMs));
        if(!profile||!api.interpolateAt)return;
        const values=[];
        for(const p of [start,mid,end])for(let sec=0;sec<=coverSec;sec+=600){
            const v=api.interpolateAt(profile,p[1],p[0],new Date(o.dateMs+sec*1000));
            if(v?.volatile||!Number.isFinite(v?.dni)||v.dni<0||v.distanceToSampleMeters>5000)return;
            values.push(v.dni);
        }
        const maxDni=Math.max(...values);
        if(maxDni-Math.min(...values)>120)return;
        o.solarWeather={dateMs:o.dateMs,coverSec,dni:values.reduce((a,b)=>a+b,0)/values.length,maxDni};
    }
    // One bounded, local-only attempt while the driver reviews a pin.
    // Only reuse a completed graph search. Never wait for speculation on
    // cancellation, diversion, movement, new graph or changed options.
    let review=null;
    function discardReview(){
        const old=review;
        review=null;
        if(old){clearTimeout(old.timer);old.controller.abort();}
    }
    function reviewKey(start,end,o){
        return JSON.stringify([start.lng,start.lat,end.lng,end.lat,exactEnd(end,o),
            o.mode,o.tollFree,o.detour,o.weight,o.heading,o.maxExtraSec,
            o.disableWeatherRefinement===true,o.endpointAccess===true,o.streetExpansion!==false,
            root.DriverProfile?.get?.()?.eye]);
    }
    function prepareReview(start,end,o){
        discardReview();
        if(!canWarm()||!start||!end||!Number.isFinite(o.dateMs)||!warmCoverage(start,end)||
            root.navigator?.onLine===false||planner?.preparing||planner?.branches)return false;
        const controller=new AbortController();
        const entry={area:planner.area,key:reviewKey(start,end,o),at:Date.now(),date:o.dateMs,controller};
        review=entry;
        entry.timer=setTimeout(discardReview,8000);
        planNow(start,end,{...o,signal:controller.signal,timeoutMs:650}).then(result=>{
            if(review===entry)entry.result=result;
        },()=>{if(review===entry)discardReview();});
        return true;
    }
    async function devicePlan(start,end,options={}){
        const entry=review;
        if(entry&&!options.observation){
            const age=Date.now()-entry.at;
            discardReview();
            if(entry.result&&age>=0&&age<8000&&Math.abs(entry.date-options.dateMs)<8000&&
                !options.recovery&&!options.followup&&!options.track&&!options.branchKey&&
                !options.signal?.aborted&&canWarm()&&entry.area===eligibleArea(start,end)&&
                entry.area.savedAt===entry.result.packSavedAt&&reviewKey(start,end,options)===entry.key){
                options.onDecision?.('review-hit',{stage:'review',detail:'exact',attempts:1});
                return entry.result;
            }
        }
        return planNow(start,end,options);
    }
    async function planNow(start,end,options={}){
        const {signal,heading,tollFree,detour,maxExtraSec,weight,mode,dateMs}=options;
        const decision=(reason,trace)=>{try{options.onDecision?.(reason,trace||{stage:'planner',detail:reason,attempts:0});}catch{}};
        if(signal?.aborted){decision('cancelled');return null;}
        const {area,reason}=eligibility(start,end);
        if(!area){decision('no-coverage',{stage:'coverage',detail:reason,attempts:0});return null;}
        if(options.followup&&(!warmCoverage(start,end)||!canWarm()||planner?.preparing)){
            decision('busy');return null;
        }
        if(options.observation&&planner?.finish){decision('busy');return null;}
        const id=++planId;
        if(planner?.area!==area||planner?.finish)retirePlanner();
        const first=!planner;
        if(first){
            try{ planner={area,worker:new Worker('js/road-network-worker.js')}; }
            catch{decision('worker-error');return null;}
        }
        const active=planner;
        active.preparing?.('foreground');
        const useBranches=active.branches&&options.recovery===true&&!options.observation&&canWarm();
        active.branches=false;
        active.primed=false;
        clearTimeout(active.idle);
        const limit=Number.isFinite(options.timeoutMs)?Math.max(1,Math.min(1500,options.timeoutMs)):650;
        return new Promise(resolve=>{
            const stop=(reason,trace)=>{if(planner===active&&active.finish===finish)retirePlanner(reason,trace);};
            const abort=()=>stop('cancelled');
            const finish=(value,reason,trace)=>{
                if(active.finish!==finish)return;
                active.finish=null;
                active.release?.();active.release=active.settled=null;
                clearTimeout(timer);
                signal?.removeEventListener('abort',abort);
                active.worker.onmessage=active.worker.onerror=active.worker.onmessageerror=null;
                if(planner===active)scheduleIdle(active);
                decision(reason,trace);resolve(value);
            };
            const timer=setTimeout(()=>stop('time-limit'),limit);
            active.finish=finish;
            signal?.addEventListener('abort',abort,{once:true});
            active.worker.onerror=active.worker.onmessageerror=()=>stop('worker-error');
            active.worker.onmessage=event=>{
                if(active.finish!==finish||event.data?.id!==id)return;
                if(event.data.error){
                    const detail=({CONFLICTING_ROAD_PACK:'snapshot-conflict',INCOMPATIBLE_ROAD_PACKS:'split-areas',
                        CORRUPT_PACK:'corrupt',STALE_ROAD_PACK:'stale',ROAD_PACK_TOO_LARGE:'too-large',
                        EMPTY_ROAD_PACK:'empty',INCOMPLETE_ROAD_PACK:'incomplete'})[event.data.error];
                    stop('worker-error',{stage:'graph',detail:detail||'worker-error',attempts:0});return;
                }
                // A cache refresh may finish during a verified manual-area search.
                const retained=area===pack&&valid()&&complete(pack);
                if(signal?.aborted||(!retained&&eligibleArea(start,end)!==area)){abort();return;}
                const result=event.data.plan;
                if(result&&(result.packSavedAt!==area.savedAt||!result.routes?.length)){
                    stop('worker-error',{stage:'graph',detail:'stale-result',attempts:0});return;
                }
                active.ready=true;
                finish(result||null,event.data.reason,event.data.trace);
            };
            const request={device:true,id,start:[start.lng,start.lat],end:[end.lng,end.lat],
                options:{heading,tollFree,detour,maxExtraSec,weight,mode,dateMs,recovery:options.recovery===true,
                    expandedSearch:!options.observation,endpointAccess:options.endpointAccess===true,
                    endpointExact:exactEnd(end,options),
                    streetSearch:limit>=500&&!options.recovery&&!options.observation&&canWarm(),
                    streetExpansion:options.streetExpansion!==false,
                solarDeadline:Date.now()+Math.max(0,limit-65)}};
            if(!options.observation)try{searchPriors(request,limit,options.disableWeatherRefinement!==true);}catch{/* optional */}
            const track=recentTrack(start,options.track);
            if(track)request.options.track=track;
            if(useBranches&&track&&typeof options.branchKey==='string')request.options.branchKey=options.branchKey;
            if(track&&options.recovery===true&&!options.observation&&Array.isArray(options.rejoinLine)&&
                options.rejoinLine.length<=512)request.options.rejoinLine=options.rejoinLine;
            if(options.recovery===true&&options.minLead){
                const {speed,accuracy,at,previous}=options.minLead;
                request.options.minLead={speed,accuracy,at,...(previous?{previous}:{})};
            }
            if(first){
                if(area===pack||area===automatic||archived(area))request.stored=storedKey(area);
                else if(area===regionalPair?.area){
                    request.stored=storedKey(regionalPair.first);request.other=storedKey(regionalPair.last);
                }
                else if(area===pair?.area){request.stored=storedKey(automatic);request.other=storedKey(pack);}
                else request.pack=area;
            }
            try{active.worker.postMessage(request);}catch{stop('worker-error');}
        });
    }
    root.addEventListener?.('pagehide',()=>{discardReview();auto?.refresh();retirePlanner('page-hidden');});
    root.addEventListener?.('offline',()=>auto?.refresh());
    root.addEventListener?.('online',()=>auto?.refresh());
    root.navigator?.connection?.addEventListener?.('change',()=>auto?.refresh());
    root.addEventListener?.('pageshow',()=>refreshGuidance());
    root.document?.addEventListener?.('visibilitychange',()=>{
        if(root.document.visibilityState!=='visible'){
            discardReview();auto?.refresh();
            if(planner&&!planner.finish)retirePlanner('page-hidden');
        }else refreshGuidance();
    });
    root.RoadPack={auto,setAuto,environment,updateAutomatic,get hasRoads(){return !!valid()||!!hasAuto()||!!(auto?.enabled&&archive.some(a=>districts.valid(a,Date.now())));},canPlanDevice,deviceEligibility,devicePlan,warmForSearch,prepareReview,discardReview,guidanceRules,
        warmCoverage,prepareBranches,clearBranches,guidance,refreshGuidance,get glareGraphs(){
        const now=Date.now();
        return [valid()?graph:null,...windows.filter(g=>now>=g.pack.savedAt&&now-g.pack.savedAt<1800000)].filter(Boolean);
    },corridor,init,save,saveJourney,savePlaces,clearPlaces,clear:async(all=false)=>{if(root.StorageBudget?.protected())return false;auto?.reset();guidancePoints=guidanceArea=null;retirePlanner();windowEpoch++;windows.length=0;const result=await clear(all);if(result!==false){journey=automatic=pair=null;forget();unavailable='empty';updateAutomatic();}return result;},
        savedRoute:(start,end,options)=>root.JourneyPreparation.savedRoute(journey,start,end,{...options,graph:valid()?graph:null}),get journey(){return journey&&Date.now()-journey.at<86400000?journey:null;},
        storageStats:async()=>{const saved=db?await req(db.transaction('packs').objectStore('packs').get('local')):null;return {bytes:(automatic?.disk||0)+diskUsage()+atlasSize+placeBytes+(saved?saved.gzip?.byteLength||bytes(saved).length:0)+(journey?bytes(journey).length:0),count:(automatic?1:0)+archive.length+(atlasSize?1:0)+(placeBytes?1:0)+(saved?1:0)+(journey?1:0),unknown:!db};},route,draw,show,search:(query,origin)=>valid()?OfflineCatalog.search(catalog,query,origin):[],along:(coordinates,kind,progress)=>valid()?OfflineCatalog.along(catalog,coordinates,kind,progress):[],get pack(){return valid()?pack:null;},get catalog(){return valid()?catalog:[];},get graph(){return valid()?graph:null;}};
    // Start the existing local read while the remaining scripts load. The app
    // awaits this same promise on DOMContentLoaded and handles storage errors.
    if(root.document?.readyState==='loading'&&root.OfflineCatalog&&root.RoadGraph&&root.PlaceLibrary&&
        typeof indexedDB!=='undefined')init().catch(()=>{});
})(window);
