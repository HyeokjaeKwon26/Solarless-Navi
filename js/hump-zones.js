// Street-level evidence is deliberately separate from point pins, speech and ETA.
(function(root,factory){
    if(typeof module==='object'&&module.exports){
        require('./toronto-zones');
        module.exports=factory;
    }else root.HumpZones=factory;
})(globalThis,function(street,toronto){
    'use strict';
    const byName=new Map(),areas=new Map();
    // Bounding boxes limit the scope of the official street lists. They are
    // not surveyed bump positions. A matched road name is always required.
    const local={
        Brookline:[
            ['Tappan Street',-71.1388,42.3314,-71.1257,42.3384],
            ['Beaconsfield Road',-71.1415,42.3340,-71.1353,42.3365],
            ['Clinton Road',-71.1543,42.3306,-71.1346,42.3354],
            ['Clark Road',-71.1418,42.3297,-71.1283,42.3356],
            ['Buckminster Road',-71.1467,42.3292,-71.1314,42.3335]
        ],
        Cambridge:[
            ['Clarendon Avenue',-71.1328,42.3993,-71.1276,42.4035],
            ['Gold Star Road',-71.1314,42.3983,-71.1298,42.3998],
            ['Rice Street',-71.1308,42.3936,-71.1279,42.3954],
            ['Fayerweather Street',-71.1379,42.3768,-71.1328,42.3856],
            ['Raymond Street',-71.1288,42.3829,-71.1249,42.3896],
            ['Buckingham Street',-71.1301,42.3782,-71.1288,42.3812],
            ['Coolidge Avenue',-71.1405,42.3700,-71.1397,42.3749],
            ['Magee Street',-71.1136,42.3653,-71.1115,42.3664],
            ['Dover Street',-71.1271,42.3945,-71.1225,42.3966],
            ['Lakeview Avenue',-71.1409,42.3815,-71.1402,42.3834],
            ['Field Street',-71.1379,42.3861,-71.1365,42.3872],
            ['Garden Street',-71.1366,42.3857,-71.1360,42.3866],
            ['Reservoir Street',-71.1359,42.3814,-71.1355,42.3826],
            ['Walden Street',-71.1356,42.3825,-71.1340,42.3839]
        ]
    };
    for(const [city,roads] of Object.entries(local))for(const [name,...bbox] of roads)
        byName.set(street(name),[city,...bbox]);
    function replace(city,rows){
        const index=new Map();
        for(const [x,y,name,,kind,u,v] of rows){
            if(kind!=='section'||!name)continue;
            if(!index.has(name))index.set(name,[]);
            index.get(name).push([x/1e6,y/1e6,u/1e6,v/1e6]);
        }
        if(index.size)areas.set(city,index);else areas.delete(city);
    }
    replace('Toronto',(toronto||[]).map(([s,x,y,u,v])=>[x*10,y*10,street(s),'Toronto','section',u*10,v*10]));
    function section(lng,lat,road){
        if(!Number.isFinite(lng)||!Number.isFinite(lat)||!road)return null;
        const name=street(road),bounds=byName.get(name);
        if(bounds){
            const [city,w,s,e,n]=bounds;
            if(lng>w-.0004&&lng<e+.0004&&lat>s-.0003&&lat<n+.0003)return city;
        }
        const scale=111195*Math.cos(lat*Math.PI/180);
        for(const [city,index] of areas){
            const rows=index.get(name);if(!rows)continue;
            for(const [x,y,u,v] of rows){
                const a=(lng-x)*scale,b=(lat-y)*111195,dx=(u-x)*scale,dy=(v-y)*111195;
                const d=dx*dx+dy*dy,t=d?Math.max(0,Math.min(1,(a*dx+b*dy)/d)):0;
                if(Math.hypot(a-t*dx,b-t*dy)<(d?(city==='Toronto'?35:15):65))return city;
            }
        }
        return null;
    }
    return {section,replace};
});
