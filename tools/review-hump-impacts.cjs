// Offline review only. No network, no automatic edits to public maps.
const fs=require('node:fs'),zip=require('fflate');
const {impulsePassages}=require('../js/field-evidence');
const validFix=p=>p?.valid&&!p.resumed&&p.accuracy>0&&p.accuracy<=12&&Number.isFinite(p.at)&&
    Number.isFinite(p.lat)&&Number.isFinite(p.lng)&&Math.abs(p.lat)<90&&Math.abs(p.lng)<180;
const gap=(a,b)=>111195*Math.hypot(a.lat-b.lat,(a.lng-b.lng)*Math.cos(a.lat*Math.PI/180));
function events({session,samples}){
    if(session.type!=='solarless-validation'||!session.precise||!Number.isSafeInteger(session.started))return [];
    const seen=new Set(),pass=new Map(),strongest=new Map();
    for(const group of impulsePassages(samples))for(const index of group.indices)pass.set(index,group);
    for(const [i,s] of samples.entries()){
        const h=s.impulseCandidate;
        if(!validFix(s)||!h||seen.has(h.at)||!Number.isFinite(h.at)||Math.abs(s.at-h.at)>1500||
            h.mappedWithin20m!==false||!(h.peakMS2>=1.85&&h.peakMS2<=12&&s.speed>=7&&s.speed<=70))continue;
        const a=h.at<s.at?samples[i-1]:s,b=h.at<s.at?s:samples[i+1];
        if(!validFix(a)||!validFix(b)||a.route!==b.route||!(a.at<=h.at&&h.at<=b.at&&a.at<b.at&&b.at-a.at<=3000))continue;
        const d=gap(a,b),dt=(b.at-a.at)/1000;
        if(d<1||d>dt*23+4||Math.abs(d-s.speed/3.6*dt)>12)continue;
        const t=(h.at-a.at)/(b.at-a.at);
        const heading=Number.isFinite(s.heading)&&s.heading>=0&&s.heading<360?s.heading:
            Math.atan2((b.lng-a.lng)*Math.cos(a.lat*Math.PI/180),b.lat-a.lat)*180/Math.PI;
        const group=pass.get(i);
        if(!strongest.has(group)||strongest.get(group).peak<h.peakMS2)
            strongest.set(group,{peak:h.peakMS2,hit:{drive:session.started,lat:a.lat+(b.lat-a.lat)*t,lng:a.lng+(b.lng-a.lng)*t,heading,area:s.humpArea}});
        seen.add(h.at);
    }
    return [...strongest.values()].map(entry=>entry.hit);
}
function review(drives){
    const groups=[],used=new Set();
    let candidates=0;
    for(const data of drives){
        const hits=events(data);
        if(!hits.length||used.has(data.session.started))continue;
        used.add(data.session.started);
        for(const h of hits){
            candidates++;
            // Complete linkage avoids joining an entire series of closely spaced humps.
            let group=groups.find(g=>g.every(p=>gap(p,h)<=14&&Math.abs((p.heading-h.heading+540)%360-180)<35&&
                (!p.area||!h.area||p.area===h.area)));
            if(!group){group=[];groups.push(group);}
            if(!group.some(p=>p.drive===h.drive))group.push(h);
        }
    }
    const repeated=groups.filter(g=>g.length>=2).map(g=>{
        const mean=key=>Number((g.reduce((n,p)=>n+p[key],0)/g.length).toFixed(6));
        return {drives:g.length,lat:mean('lat'),lng:mean('lng'),area:g.find(p=>p.area)?.area||null,
            status:'needs-field-check'};
    });
    return {candidates,repeated};
}
function read(path){
    const files=zip.unzipSync(fs.readFileSync(path),{filter:f=>['session.json','samples.json'].includes(f.name)&&f.originalSize<=64000000});
    const parse=n=>JSON.parse(zip.strFromU8(files[n+'.json']));
    return {session:parse('session'),samples:parse('samples')};
}
if(require.main===module){
    const args=process.argv.slice(2);
    const out=args[0]==='--out'?args.splice(0,2)[1]:null;
    if(!args.length)throw Error('Expected [--out private.json] trip1.zip trip2.zip ...');
    const drives=args.map(read),{candidates,repeated}=review(drives);
    console.log({drives:drives.length,precise:drives.filter(d=>d.session.precise).length,
        impulses:drives.reduce((n,d)=>n+d.samples.filter(s=>s.impulseCandidate).length,0),
        passages:drives.reduce((n,d)=>n+impulsePassages(d.samples).length,0),
        candidates,repeated:repeated.length,knownAreas:repeated.filter(p=>p.area).length});
    if(out)fs.writeFileSync(out,JSON.stringify(repeated,null,2),{flag:'wx',mode:0o600});
}
module.exports={review,events};
