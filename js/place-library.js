// No location watch, polling, or background downloads. Only explicit search
// results are persisted, never the query string or the user's position.
(function(root) {
    'use strict';
    const KEY='solarless_place_results_v1', OPT='solarless_remember_places';
    const TTL=7*86400000, LIMIT=48*1024, MAX_ROWS=40;
    let epoch=0, memo=null, index=null, area=null;
    const current=at=>Number.isFinite(at) && Date.now()>=at && Date.now()-at<TTL;
    const valid=p=>p && Number.isFinite(p.lat) && Math.abs(p.lat)<=90 && Number.isFinite(p.lng) &&
        Math.abs(p.lng)<=180 && typeof p.displayName==='string' && !!p.displayName;
    const enabled=()=>{try{return root.localStorage.getItem(OPT)!=='false';}catch{return false;}};
    function clear(){
        epoch++; memo=[];root.Geocoder.clearSearchCache();
        try{root.localStorage.removeItem(KEY);}catch{}
    }
    function setEnabled(on){
        try{root.localStorage.setItem(OPT,String(!!on));}catch{}
        if(!on)clear();
    }
    function recent(){
        if(memo===null){
            memo=[];
            try{
                const raw=root.localStorage.getItem(KEY);
                if(raw && raw.length<=LIMIT) memo=JSON.parse(raw).filter(valid).slice(0,MAX_ROWS);
            }catch{}
        }
        if(memo.some(p=>!current(p.at))){
            memo=memo.filter(p=>current(p.at));
            try{root.localStorage.setItem(KEY,JSON.stringify(memo));}catch{}
        }
        return memo;
    }
    function remember(list,token){
        if(token!==epoch || !enabled())return;
        const added=list.filter(r=>valid(r)&&!r.unconfirmed&&['photon','nominatim'].includes(r.source))
            .slice(0,4).map(({lat,lng,shortTitle,displayName,road,houseNumber,regionCode,placeId,alias})=>
                ({lat,lng,shortTitle,displayName,road,houseNumber,regionCode,placeId,alias,source:'device-search',at:Date.now()}));
        if(!added.length)return;
        const unique=new Map();
        let size=2;
        for(const row of [...added,...recent()]){
            const key=row.placeId || [row.lat,row.lng,row.shortTitle].join('|');
            if(unique.has(key))continue;
            const bytes=new TextEncoder().encode(JSON.stringify(row)).length+1;
            if(bytes>4096 || size+bytes>LIMIT)continue;
            unique.set(key,row); size+=bytes;
            if(unique.size===MAX_ROWS)break;
        }
        memo=[...unique.values()];
        try{root.localStorage.setItem(KEY,JSON.stringify(memo));}catch{}
    }
    function compile(elements,bounds){
        const rows=[];
        for(const element of elements){
            const p=element.center || element,t=element.tags||{};
            const lat=p.lat,lng=p.lon,road=t['addr:street']||'',houseNumber=t['addr:housenumber']||'';
            const address=[houseNumber,road].filter(Boolean).join(' ');
            const name=t.name||t['name:en']||t['name:ko']||'';
            if(!name && !(road && houseNumber))continue;
            const displayName=[name,address,t['addr:city'],t['addr:state'],t['addr:postcode']].filter(Boolean).join(', ');
            if(!valid({lat,lng,displayName})||lat<bounds[0]||lat>bounds[2]||lng<bounds[1]||lng>bounds[3])continue;
            rows.push({lat,lng,houseNumber,road,displayName,shortTitle:name||address,
                alias:[t['name:ko'],t['name:en'],t.brand,t.short_name,t.alt_name].filter(Boolean).join(' '),
                placeId:element.type[0]+'/'+element.id,source:'local-places'});
        }
        if(!rows.length)throw Error('NO_PLACES');
        return rows;
    }
    // Read only vector tiles already resident in the renderer. These contain
    // POI names and coordinates, but often no verifiable address or city.
    function fromMap(features,bounds){
        const entries=new Map();
        for(const f of features){
            if(f.geometry?.type!=='Point')continue;
            const [lng,lat]=f.geometry.coordinates,t=f.properties||{},name=t.name||t['name:en']||t['name:ko'];
            if(!name || !valid({lat,lng,displayName:name}) || lat<bounds[0] || lat>bounds[2] || lng<bounds[1] || lng>bounds[3])continue;
            const key=[name,lat.toFixed(5),lng.toFixed(5)].join('|');
            entries.set(key,{lat,lng,shortTitle:name,displayName:name,source:'map-place',
                alias:[t['name:en'],t['name:ko']].filter(Boolean).join(' ')});
        }
        return [...entries.values()];
    }
    function attach(next){
        area=next;index=null;
    }
    function candidates(info){
        const out=enabled()?recent().slice():[];
        if(!area || !current(area.savedAt) || !info.words.length)return out;
        // Index once per saved area. Never normalize the whole catalog on each keystroke.
        if(!index){
            index=area.elements.filter(valid).map(place=>({place,keys:root.Geocoder.tokens(
                [place.displayName,place.alias].join(' ')).join(' ')}));
        }
        const words=info.words, first=words[0];
        const matches=[],loose=[];
        for(const {place,keys} of index){
            if(info.numbered && String(place.houseNumber).toLowerCase()!==first)continue;
            if(info.numbered || words.every(w=>keys.includes(w)))matches.push(place);
            else if(words.length>=2 && words.some(w=>w.length>=3 && keys.includes(w)))loose.push(place);
            else if(words.length===1 && first.length>=4 && (keys.includes(first.slice(0,2))||keys.includes(first.slice(-2))))loose.push(place);
        }
        return out.concat(matches.slice(0,150),loose.slice(0,100));
    }
    root.PlaceLibrary={candidates,compile,fromMap,attach,remember,clear,enabled,setEnabled,epoch:()=>epoch,
        stats:()=>({count:area?.elements.length||0,partial:area?.elements[0]?.source==='map-place',expired:!!area&&!current(area.savedAt),cached:enabled()?recent().length:0})};
})(window);
