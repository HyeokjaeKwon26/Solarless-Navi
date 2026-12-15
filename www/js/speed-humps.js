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
        Boston:{kind:'hump',bounds:[-71.25,42.2,-70.9,42.43],field:'Name',credit:'City of Boston',
            license:'https://www.boston.gov/government/cabinets/innovation-and-technology/city-boston-data-license-agreement',
            endpoint:'https://services.arcgis.com/sFnw0xNflSi8J0uh/arcgis/rest/services/Speed_Hump_Locations_2_view/FeatureServer/0'},
        Seattle:{kind:'cushion',bounds:[-122.47,47.45,-122.21,47.76],field:'UNITDESC',credit:'Seattle Department of Transportation',
            license:'https://www.arcgis.com/home/item.html?id=925fac136766438babc7cbe74892aa12',
            endpoint:'https://services.arcgis.com/ZOyb2t4B0UYuYNYH/arcgis/rest/services/Speed_Cushions_(Active)/FeatureServer/0'},
        DC:{bounds:[-77.13,38.78,-76.9,39],typeField:'VERT_DEF_TYPE',
            types:{Speed_Hump:'hump',Raised_Crosswalk:'crossing',Speed_Table:'table',Speed_Cushion:'cushion'},credit:'DC GIS · Vertical Deflections · CC BY 4.0',
            license:'https://www.arcgis.com/home/item.html?id=fc8aab4c929740e1b9f0dec7215fc676',
            endpoint:'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Transportation_Traffic_Calming_WebMercator/MapServer/89'}
    };
    function street(s){
        const suffix={st:'street',rd:'road',ave:'avenue',av:'avenue',dr:'drive',ln:'lane',pl:'place',ct:'court',blvd:'boulevard',ter:'terrace',pkwy:'parkway',sq:'square',cir:'circle',hwy:'highway'};
        return (s||'').toLowerCase().trim().replace(/^(\d+) (st|street|ave|avenue|rd|road)\b/,(m,n,suffix)=>{
            const k=Number(n)%100;
            return n+(k>=11&&k<=13?'th':({1:'st',2:'nd',3:'rd'}[k%10]||'th'))+' '+suffix;
        }).replace(/\b(ne|nw|se|sw|n|s|e|w)\b/g,a=>({ne:'northeast',nw:'northwest',se:'southeast',sw:'southwest',n:'north',s:'south',e:'east',w:'west'}[a])).replace(/^\d+[a-z]?(?:-\d+)?\s+/,'').replace(/\./g,'').trim().replace(/\s+/g,' ').replace(/\b\w+\b/g,a=>suffix[a]||a);
    }
    const makeZones=root.HumpZones||(typeof require==='function'?require('./hump-zones'):null);
    const zones=makeZones?.(street,root.TorontoZones);
    const section=(lng,lat,name)=>zones?.section(lng,lat,name)||null;
    // The nearby-road provider can be offline in free drive. Require successive
    // moving fixes on the same public centerline, clear of other named streets.
    const corridorData=root.HumpCorridors||(typeof require==='function'?(require('./hump-corridors'),root.HumpCorridors):null);
    const corridorGrid=new Map();
    for(const [id,x,y,u,v] of corridorData?.rows||[]){
        const key=Math.floor((x+u)/2000)*1000+Math.floor((y+v)/2000);
        if(!corridorGrid.has(key))corridorGrid.set(key,[]);
        corridorGrid.get(key).push([id,x,y,(u-x)*.0823,(v-y)*.111195]);
    }
    function localStreet(lng,lat,heading,accuracy){
        if(!corridorData||!(lng> -71.16&&lng< -71.1&&lat>42.32&&lat<42.41&&accuracy>0&&accuracy<=12&&
            Number.isFinite(heading)&&heading>=0&&heading<360))return null;
        const ax=(lng+71)*1e6,ay=(lat-42)*1e6,key=Math.floor(ax/1000)*1000+Math.floor(ay/1000);
        let best=Infinity,other=Infinity,id=null,angle=0;
        for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
            const list=corridorGrid.get(key+i*1000+j);if(!list)continue;
            for(const [road,x,y,dx,dy] of list){
                const d=dx*dx+dy*dy;if(d<.01)continue;
                const a=(ax-x)*.0823,b=(ay-y)*.111195;
                const t=Math.min(1,Math.max(0,(a*dx+b*dy)/d));
                const delta=Math.hypot(a-t*dx,b-t*dy);
                if(delta<best){
                    if(road!==id)other=best;
                    best=delta;id=road;angle=Math.atan2(dx,dy)*180/Math.PI;
                }else if(road!==id)other=Math.min(other,delta);
            }
        }
        if(id===null||id<0||best>8||other<Math.max(13,best+7)||Math.abs((angle-heading+630)%180-90)>27)return null;
        const name=corridorData.names[id];
        return section(lng,lat,name)?name:null;
    }
    function trackStreet(){
        let prev=null;
        return function(lng,lat,heading,speed,accuracy,at){
            const name=speed>=6&&Number.isFinite(at)?localStreet(lng,lat,heading,accuracy):null;
            const last=prev;
            prev=name?{name,lng,lat,at}:null;
            if(!name||name!==last?.name||at<=last.at||at-last.at>4000)return null;
            const dx=(lng-last.lng)*82300,dy=(lat-last.lat)*111195;
            const length=Math.hypot(dx,dy);
            if(length<1||length>(at-last.at)*.035+5||
                Math.abs((Math.atan2(dx,dy)*180/Math.PI-heading+540)%360-180)>45)return null;
            return name;
        };
    }

    const extra=root.MunicipalHumps||(typeof require==='function'?require('./municipal-humps'):{});
    for(const [id,source] of Object.entries(extra))if(!source.hold)cities[id]=source;
    // A field observation alone never creates a route feature. Publicly verified
    // corrections are independent of a phone's trip history and municipal cache.
    const corrections=bins((extra.reviewed||[]).filter(p=>p.status==='verified'&&p.street&&
        /^https:\/\//.test(p.evidence)&&types.includes(p.kind)&&Number.isFinite(p.lon)&&Number.isFinite(p.lat)&&
        Math.abs(p.lon)<180&&Math.abs(p.lat)<90).map(p=>[Math.round(p.lon*1e6),Math.round(p.lat*1e6),
        street(p.street),'FieldReview',p.kind]));
    const keyFor=id=>'solarless_humps_v1_'+id;
    const local=new Map(),day=86400000,cityIds=Object.keys(cities);
    const fields=c=>[...new Set([c.oid||'OBJECTID',c.field,c.typeField,c.variant,c.quantity,c.year,c.retired,
        c.installedYear,c.secondary,...Object.keys(c.require||{}),...Object.keys(c.exclude||{})].filter(Boolean))];
    const text=value=>String(value??'').trim();
    function installed(value){
        if(typeof value==='number')return value>0&&value<=Date.now();
        const match=text(value).match(/^(?:[a-z]+ )?((?:19|20)\d\d)(?:[–-]((?:19|20)\d\d))?$/i);
        return !!match&&+(match[2]||match[1])<=new Date().getFullYear();
    }
    function inclusion(c,p){
        for(const [key,value] of Object.entries(c.require||{}))if(text(p[key])!==value)return false;
        for(const [key,value] of Object.entries(c.exclude||{}))if(text(p[key]).startsWith(value))return false;
        if(c.retired&&p[c.retired]!=null)return false;
        if(c.quantity&&!(Number(p[c.quantity])>0))return false;
        if(c.year&&!installed(p[c.year]))return false;
        if(c.installedYear){
            const ok=s=>/^Installed(?: in Previous Years)?$/.test(s)||(/^Installed in \d{4}$/.test(s)&&installed(s.slice(-4)));
            if(!ok(text(p[c.installedYear]))||(text(p[c.secondary])&&!ok(text(p[c.secondary]))))return false;
        }
        return true;
    }
    function pointIn(c,p){
        if(!Array.isArray(p))return false;
        const [x,y]=p,[w,s,e,n]=c.bounds;
        return Number.isFinite(x)&&Number.isFinite(y)&&x>w&&x<e&&y>s&&y<n;
    }
    function records(city,c,feature,add){
        const p=feature.properties,g=feature.geometry;
        if(!g||!inclusion(c,p))return;
        const desc=text(p[c.field]);
        const type=c.types?c.types[text(p[c.typeField])]:c.variant&&p[c.variant]==='Speed Table'?'table':c.kind;
        if(!types.includes(type))return;
        const name=c.field?street(desc.split(/\s+\d+\s+BLOCK|\s*-\s*between\s+|\s+(?:north|south|east|west) of\s+/i)[0]
            .replace(/\s+\d+$/,'')):'';
        if(name.length>100||(c.field&&!name))return;
        const xy=g.coordinates;
        if(c.geometry==='corridor'){
            const lines=g.type==='LineString'?[xy]:g.type==='MultiLineString'?xy:[];
            for(const line of lines)for(let i=1;i<line.length;i++){
                const a=line[i-1],b=line[i];
                if(pointIn(c,a)&&pointIn(c,b)&&(a[0]!==b[0]||a[1]!==b[1])&&
                    Math.hypot(a[0]-b[0],a[1]-b[1])<.015)add(a,name,'section',b);
            }
            return;
        }
        let center=xy;
        if(c.geometry==='footprint'){
            const ring=g.type==='Polygon'?xy?.[0]:g.type==='MultiPolygon'&&xy.length===1?xy[0][0]:null;
            if(!ring||ring.length<4||ring.length>500||!ring.every(q=>pointIn(c,q)))return;
            const [x,y]=[0,1].map(i=>ring.map(q=>q[i]));
            const w=Math.min(...x),s=Math.min(...y),e=Math.max(...x),n=Math.max(...y);
            if(Math.hypot((e-w)*Math.cos(s*Math.PI/180),n-s)*111195>35)return;
            center=[(w+e)/2,(s+n)/2];
        }else if(g.type&&g.type!=='Point')return;
        if(pointIn(c,center))add(center,name,c.advisory?'section':type,c.advisory?center:null);
    }
    // Keep only normalized records. Avoid charging another city's data against
    // the budget until the new reply has passed all schema and paging checks.
    let cityBins;
    function restore(id,value){
        if(value)local.set(id,value);else local.delete(id);
        zones?.replace(id,value?.rows||[]);
        const ordered=[...local].sort((a,b)=>b[1].at-a[1].at);
        let size=0;
        for(const [i,[key,v]] of ordered.entries()){
            size+=v.bytes;
            if(i<8&&size<=1800000)continue;
            local.delete(key);zones?.replace(key,[]);
            try{root.localStorage.removeItem(keyFor(key));}catch{}
        }
        cityBins=local.size?bins([...local.values()].flatMap(v=>v.rows.filter(r=>r[4]!=='section'))):null;
        revision++;
    }
    function validRow(id,row){
        if(!Array.isArray(row)||row[3]!==id||typeof row[2]!=='string'||row[2].length>100||
            !pointIn(cities[id],[row[0]/1e6,row[1]/1e6]))return false;
        return row[4]==='section'?!!row[2]&&pointIn(cities[id],[row[5]/1e6,row[6]/1e6]):types.includes(row[4]);
    }
    if(root.document)for(const id of cityIds)try{
        const raw=root.localStorage?.getItem(keyFor(id));
        if(!raw)continue;
        const v=JSON.parse(raw);
        if(Array.isArray(v?.rows)&&v.rows.length<=30000&&v.rows.every(r=>validRow(id,r))&&
            v.at<=Date.now()&&Date.now()-v.at<90*day)restore(id,{...v,bytes:raw.length});
        else root.localStorage.removeItem(keyFor(id));
    }catch{}
    const downloading=new Map(),retryAfter=new Map(),queue=[];
    let active=0;
    const blocked=()=>root.navigator?.onLine===false||root.navigator?.connection?.saveData||root.document?.hidden;
    function pump(){
        while(active<2&&queue.length){
            const {id,done}=queue.shift();
            active++;
            (blocked()?Promise.resolve():importCity(id)).catch(()=>{
                retryAfter.set(id,Date.now()+15*60000);
            }).finally(()=>{downloading.delete(id);active--;done();pump();});
        }
    }
    function ensureCities(lines){
        if(!root.Capacitor?.isNativePlatform?.())return;
        const now=Date.now(),work=[];
        for(const id of cityIds){
            const saved=local.get(id);
            if(saved&&now-saved.at>=90*day)removeCity(id);
            if(blocked()||(saved&&now-saved.at<30*day)||now<(retryAfter.get(id)||0))continue;
            if(!lines.some(line=>line.some(p=>pointIn(cities[id],p))))continue;
            if(!downloading.has(id))downloading.set(id,new Promise(done=>queue.push({id,done})));
            work.push(downloading.get(id));
        }
        if(work.length){pump();return Promise.all(work);}
    }
    async function importCity(city){
        const c=cities[city];
        if(!Object.hasOwn(cities,city)||!c?.endpoint)throw Error('Unsupported source');
        const oid=c.oid||'OBJECTID',keys=fields(c);
        const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),45000);
        const get=async params=>{
            const res=await root.fetch(c.endpoint+'/query?'+new URLSearchParams({where:'1=1',...params}),{
                signal:ctrl.signal,credentials:'omit',referrerPolicy:'no-referrer'});
            if(!res.ok)throw Error('City data unavailable');
            return res.json();
        };
        try{
            const {count}=await get({returnCountOnly:'true',f:'json'});
            const prev=local.get(city);
            if(!Number.isInteger(count)||count<1||count>12000||count<(prev?.count||0)*.65)throw Error('Unexpected count');
            const ids=new Set(),rows=[],seen=new Set(),removed=new Set();
            function add([x,y],name,kind,end){
                const row=[Math.round(x*1e6),Math.round(y*1e6),name,city,kind];
                if(end)row.push(Math.round(end[0]*1e6),Math.round(end[1]*1e6));
                const key=[row[0],row[1],row[5],row[6]].join(',');
                if(seen.has(key))return;
                seen.add(key);rows.push(row);
                if(rows.length>30000)throw Error('Too many features');
            }
            while(ids.size<count){
                const page=await get({f:'geojson',outSR:4326,outFields:keys.join(','),resultOffset:ids.size,
                    orderByFields:oid,resultRecordCount:c.limit||1000});
                if(!page.features?.length)throw Error('Missing page');
                for(const record of page.features){
                    const p=record.properties,id=p?.[oid];
                    if(!Number.isInteger(id)||ids.has(id)||!keys.every(k=>Object.hasOwn(p,k)))throw Error('Invalid schema or page');
                    // Keep confirmed retirements distinct from an empty or broken feed.
                    const point=record.geometry?.coordinates;
                    if(pointIn(c,point)&&((c.retired&&p[c.retired]!=null)||
                        Object.keys(c.require||{}).some(k=>/^(removed|retired|rmvd|demolished|decommissioned)$/i.test(text(p[k])))))
                        removed.add(Math.round(point[0]*1e6)+','+Math.round(point[1]*1e6));
                    ids.add(id);records(city,c,record,add);
                }
            }
            const expected=prev?.rows.filter(r=>!removed.has(r[0]+','+r[1])).length;
            if(ids.size!==count||(!rows.length&&!(prev?.rows.length&&expected===0))||
                rows.length<(expected||0)*.65)throw Error('Incomplete city data');
            const next={rows,count,at:Date.now()},raw=JSON.stringify(next);
            if(raw.length>1500000)throw Error('Excessive data');
            restore(city,{...next,bytes:raw.length});
            try{root.localStorage.setItem(keyFor(city),raw);}catch{/* session copy remains usable */}
        }finally{clearTimeout(timer);}
    }

    function removeCity(city){try{root.localStorage.removeItem(keyFor(city));}catch{}restore(city,null);}
    function nearby(a,b){
        const id=a*200000+b;
        return tiles.get(tile((a+.5)/500,(b+.5)/500))?.get(id);
    }
    function municipal(a,b){
        const key=a*200000+b,city=cityBins?.get(key),verified=corrections.get(key);
        return verified?(city?city.concat(verified):verified):city;
    }
    return {types,fromTags,label,speech,group,lead,canSpeak,delay,burden,register,preload,nearby,municipal,street,
        cities,section,trackStreet,ensureCities,importCity,removeCity,count:id=>local.get(id)?.rows.length||0,get cityCount(){return local.size+(corrections.size?1:0);},
        get revision(){return revision;},get ready(){return !!(tiles.size||cityBins||corrections.size);}};
});
