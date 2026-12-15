// Supplemental OSM tiles are independent of road-controls-v1. Municipal data is
// fetched directly with fixed citywide queries. GPS and route coordinates stay local.
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.SpeedHumps=api;
})(globalThis,function(root){
    'use strict';
    const types=['bump','hump','table','cushion','crossing'];
    const names={
        bump:['과속방지턱','Speed bump'],hump:['완만한 방지턱','Speed hump'],
        table:['평탄형 방지턱','Speed table'],cushion:['분리형 방지턱','Speed cushion'],
        crossing:['고원식 횡단보도','Raised crosswalk']
    };
    const label=(type,ko)=>(names[type]||names.bump)[ko?0:1];
    function fromTags(tags){
        const type=tags.traffic_calming?.split(';').map(x=>x.trim()).find(v=>types.slice(0,4).includes(v));
        return type==='table'&&(tags.highway==='crossing'||(tags.crossing&&tags.crossing!=='no'))?'crossing':type;
    }
    function group(items,cue){
        if(cue?.kind!=='bump')return [];
        const list=[{...cue}];
        for(const h of items){
            if(h.at<=cue.at)continue;
            if(Number.isFinite(h.bearing)&&Number.isFinite(list.at(-1).bearing)&&
               Math.abs((h.bearing-list.at(-1).bearing+540)%360-180)>45)break;
            if(h.kind!=='bump'||h.at-list.at(-1).at>115||h.at-cue.at>330)break;
            if(h.at-list.at(-1).at>=12)list.push(h);
        }
        return list;
    }
    function speech(list,ko){
        const n=list.length;
        if(!n)return '';
        const same=list.every(h=>h.type===list[0].type);
        const title=same?label(list[0].type,ko):(ko?'방지턱':'Speed bump');
        const particle=title==='고원식 횡단보도'?'가':'이';
        if(n===1)return ko?'앞에 '+title+particle+' 있습니다.':title+' ahead.';
        if(ko)return '앞에 '+title+particle+' '+(['','한','두','세','네'][n]||n)+' 곳 연속으로 있습니다.';
        return n+' '+title.toLowerCase()+'s in a row ahead.';
    }
    const lead=speed=>Math.max(32,Math.min(150,Math.max(0,speed)/3.6*6+10));
    function canSpeak(h,speed,turnDistance,sinceRoad,sinceBump){
        if(!(speed>=6&&h.distance>=Math.max(8,speed/3.6*1.6)&&h.distance<=lead(speed)))return false;
        if(turnDistance!=null&&turnDistance<Math.max(90,speed*3.5))return false;
        return sinceRoad>=5000&&sinceBump>=8000;
    }
    function delay(h,v,gap,turn){
        // Distance lost during symmetric braking/recovery at the nominal approach
        // speed. These are modelling priors, never a target speed for the driver.
        const floor=({bump:11,hump:20,table:23,cushion:19,crossing:17}[h.type]||16)/3.6;
        if(!(v>floor&&v<22.2))return 0;
        const delta=v-floor;
        const transition=delta*delta/(1.55*v);
        const loss=transition+4*(1/floor-1/v);
        return Math.min(5,loss)*Math.min(1,Math.max(.25,gap/80))*(turn ? .55 : 1);
    }
    function burden(route){
        const count=route?.timeBreakdown?.humps??route?.controls?.filter(h=>h.kind==='bump').length??0;
        return Math.min(8,count*1.5);
    }

    const tiles=new Map(),pending=new Map();
    let revision=0;
    const tile=(x,y)=>Math.floor(x/4)+'_'+Math.floor(y/4);
    function bins(rows){
        const map=new Map();
        for(const row of rows){
            const id=Math.floor(row[0]/2000)*200000+Math.floor(row[1]/2000);
            if(!map.has(id))map.set(id,[]);
            map.get(id).push(row);
        }
        return map;
    }
    function register(key,rows){
        tiles.set(key,bins(rows));
        if(tiles.size>5)tiles.delete(tiles.keys().next().value);
        revision++;
    }
    async function preload(lines,signal,budget){
        if(!root.HumpIndex||!root.GradeTiles||!root.fflate||signal?.aborted)return;
        const keys=new Set();
        for(const line of lines)for(const [x,y] of line){
            const key=tile(x,y),bytes=root.HumpIndex.entries[key]?.[0];
            if(!bytes||tiles.has(key)||keys.has(key)||bytes>budget||keys.size>=3)continue;
            keys.add(key);budget-=bytes;
        }
        for(const key of keys){
            if(signal?.aborted)return;
            if(pending.has(key)){await pending.get(key);continue;}
            const task=(async()=>{
                const bytes=await root.GradeTiles.load(key,signal,false,{index:root.HumpIndex,file:'/humps-'});
                if(!bytes||signal?.aborted)return;
                const rows=JSON.parse(root.fflate.strFromU8(root.fflate.unzlibSync(bytes)));
                if(rows.length===root.HumpIndex.entries[key][2])register(key,rows);
            })().catch(()=>{}).finally(()=>pending.delete(key));
            pending.set(key,task);await task;
        }
    }
    const cities={
        Boston:{bounds:[-71.25,42.2,-70.9,42.43],field:'Name',credit:'City of Boston',
            license:'https://www.boston.gov/government/cabinets/innovation-and-technology/city-boston-data-license-agreement',
            endpoint:'https://services.arcgis.com/sFnw0xNflSi8J0uh/arcgis/rest/services/Speed_Hump_Locations_2_view/FeatureServer/0'},
        Seattle:{bounds:[-122.47,47.45,-122.21,47.76],field:'UNITDESC',credit:'Seattle Department of Transportation',
            license:'https://www.arcgis.com/home/item.html?id=925fac136766438babc7cbe74892aa12',
            endpoint:'https://services.arcgis.com/ZOyb2t4B0UYuYNYH/arcgis/rest/services/Speed_Cushions_(Active)/FeatureServer/0'},
        DC:{bounds:[-77.13,38.78,-76.9,39],field:'VERT_DEF_TYPE',credit:'DC GIS · Vertical Deflections · CC BY 4.0',
            license:'https://www.arcgis.com/home/item.html?id=fc8aab4c929740e1b9f0dec7215fc676',
            endpoint:'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Transportation_Traffic_Calming_WebMercator/MapServer/89'}
    };
    function street(s){
        const suffix={st:'street',rd:'road',ave:'avenue',av:'avenue',dr:'drive',ln:'lane',pl:'place',ct:'court',blvd:'boulevard',ter:'terrace',pkwy:'parkway',sq:'square',cir:'circle'};
        return (s||'').toLowerCase().replace(/\b(ne|nw|se|sw|n|s|e|w)\b/g,a=>({ne:'northeast',nw:'northwest',se:'southeast',sw:'southwest',n:'north',s:'south',e:'east',w:'west'}[a])).replace(/^\d+[a-z]?(?:-\d+)?\s+/,'').replace(/\./g,'').trim().replace(/\s+/g,' ').replace(/\b\w+\b/g,a=>suffix[a]||a);
    }
    const keyFor=id=>'solarless_humps_v1_'+id;
    const local=new Map();
    let cityBins;
    function restore(id,value){
        if(value)local.set(id,value);else local.delete(id);
        cityBins=local.size?bins([...local.values()].flatMap(v=>v.rows)):null;
        revision++;
    }
    if(root.document)for(const id of Object.keys(cities))try{
        const v=JSON.parse(root.localStorage?.getItem(keyFor(id))||'null');
        if(v?.rows?.length&&v.rows.length<=12000&&v.at<=Date.now()&&Date.now()-v.at<90*86400000)restore(id,v);
        else if(v)root.localStorage.removeItem(keyFor(id));
    }catch{}
    // Start early, but never hold up routing, turn guidance or GPS on municipal I/O.
    const downloading=new Map(),retryAfter=new Map(),day=86400000;
    const cityIds=Object.keys(cities);
    function ensureCities(lines){
        if(!root.Capacitor?.isNativePlatform?.()||root.navigator?.onLine===false||
            root.navigator?.connection?.saveData||root.document?.hidden)return;
        const now=Date.now(),work=[];
        for(const id of cityIds){
            const saved=local.get(id);
            if(saved&&now-saved.at>=90*day)removeCity(id);
            if((saved&&now-saved.at<30*day)||now<(retryAfter.get(id)||0))continue;
            const [west,south,east,north]=cities[id].bounds;
            if(!lines.some(line=>line.some(([x,y])=>x>=west&&x<=east&&y>=south&&y<=north)))continue;
            if(!downloading.has(id)){
                const task=importCity(id).catch(()=>{
                    retryAfter.set(id,Date.now()+15*60000);
                }).finally(()=>downloading.delete(id));
                downloading.set(id,task);
            }
            work.push(downloading.get(id));
        }
        if(work.length)return Promise.all(work);
    }
    async function importCity(city){
        const config=cities[city];
        const [west,south,east,north]=config.bounds;
        const endpoint=config.endpoint+'/query';
        const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),25000);
        const get=async params=>{
            const res=await root.fetch(endpoint+'?'+new URLSearchParams({where:'1=1',...params}),{
                signal:ctrl.signal,credentials:'omit',referrerPolicy:'no-referrer'});
            if(!res.ok)throw Error('City data unavailable');
            return res.json();
        };
        try{
            const {count}=await get({returnCountOnly:'true',f:'json'});
            if(!Number.isInteger(count)||count<1||count>12000)throw Error('Unexpected count');
            const ids=new Set(),rows=[];
            for(let off=0;off<count;off+=1000){
                const page=await get({f:'geojson',outSR:4326,outFields:'OBJECTID,'+config.field,resultOffset:off,orderByFields:'OBJECTID',resultRecordCount:1000});
                for(const record of page.features){
                    const [lon,lat]=record.geometry?.coordinates||[];
                    const id=record.properties?.OBJECTID;
                    if(!Number.isInteger(id)||ids.has(id))throw Error('Repeated page');
                    ids.add(id);
                    const description=record.properties[config.field]||'';
                    const type=city==='Boston'?'hump':city==='Seattle'?'cushion':
                        ({Speed_Hump:'hump',Raised_Crosswalk:'crossing',Speed_Table:'table',Speed_Cushion:'cushion'})[description];
                    const streetName=city==='DC'?'':street(description.split(/\s+\d+\s+BLOCK/i)[0]);
                    if(lon>west&&lon<east&&lat>south&&lat<north&&type&&(city==='DC'||streetName)&&streetName.length<=100)
                        rows.push([Math.round(lon*1e6),Math.round(lat*1e6),streetName,city,type]);
                }
            }
            if(ids.size!==count||!rows.length)throw Error('Incomplete city data');
            const next={rows,at:Date.now()};
            try{root.localStorage.setItem(keyFor(city),JSON.stringify(next));}catch{/* Retain a session copy if storage is full. */}
            restore(city,next);
        }finally{clearTimeout(timer);}
    }
    function removeCity(city){try{root.localStorage.removeItem(keyFor(city));}catch{}restore(city,null);}
    function nearby(a,b){
        const id=a*200000+b;
        return tiles.get(tile((a+.5)/500,(b+.5)/500))?.get(id);
    }
    function municipal(a,b){return cityBins?.get(a*200000+b);}
    return {types,fromTags,label,speech,group,lead,canSpeak,delay,burden,register,preload,nearby,municipal,street,
        cities,ensureCities,importCity,removeCity,count:id=>local.get(id)?.rows.length||0,get cityCount(){return local.size;},
        get revision(){return revision;},get ready(){return !!(tiles.size||cityBins);}};
});
