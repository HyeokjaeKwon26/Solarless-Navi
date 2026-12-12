// Paired synthetic runs for two releases. Each pair gets identical raw fixes.
// The paths are generated independently from the recognition thresholds.
const roads=require('../js/road-network');
const rad=Math.PI/180;
const point=(x,y)=>[-71+x/(111195*Math.cos(42*rad)),42+y/111195];
function scenario(seed,missed) {
    let value=seed;
    const rnd=()=>(value=(Math.imul(value,1664525)+1013904223)>>>0)/4294967296;
    const side=rnd()<.5?-1:1;
    const angle=side*(7+Math.floor(35*rnd()));
    const stayOnMain=rnd()<.5, speed=6+12*rnd(), step=rnd()<.5?1:.5;
    const selected=stayOnMain?0:angle;
    const bend=side*35*rnd(), through=-side*15*rnd();
    const accuracy=6+10*rnd(), drift=(rnd()-.5)*36, phase=rnd()*Math.PI*2;
    const missingCourse=rnd()<.2, gap=rnd()<.25;
    const at=(distance,exit)=>{
        let x=0,y=Math.min(distance,0),heading=0;
        for(let d=0;d<distance;d+=5){
            const amount=Math.min(5,distance-d);
            const curve=Math.max(0,Math.min(1,(d-20)/60));
            heading=exit?angle+bend*curve:through*curve;
            x+=amount*Math.sin(heading*rad);
            y+=amount*Math.cos(heading*rad);
        }
        return {x,y,heading};
    };
    const coords=[point(0,-100)];
    for(let d=0;d<=120;d+=5){
        const p=at(d,!stayOnMain);
        coords.push(point(p.x,p.y));
    }
    const end=at(850,!stayOnMain);
    coords.push(point(end.x,end.y));
    const bearings=[0,(angle+360)%360,180].sort((a,b)=>a-b);
    const junction={location:coords[1],bearings,entry:bearings.map(b=>b!==180),in:bearings.indexOf(180),
        out:bearings.indexOf((selected+360)%360)};
    const route={analyzed:{coordinates:coords},maneuvers:[
        {location:coords[1],type:'fork',modifier:selected<0?'slight left':selected>0?'slight right':'straight',junction},
        {location:coords.at(-1),type:'arrive'}
    ]};
    const fixes=[];
    for(let t=-Math.floor(80/speed/step)*step;t<=25;t+=step){
        if(gap&&t>=3&&t<5)continue;
        const path=at(t*speed,missed?stayOnMain:!stayOnMain);
        // Bias builds over two seconds. Add independent position and course errors.
        const cross=drift*Math.max(0,Math.min(1,t/2))+3*Math.sin(phase+t)+(rnd()-.5)*3;
        const [lng,lat]=point(path.x+cross*Math.cos(path.heading*rad),path.y-cross*Math.sin(path.heading*rad));
        const heading=missingCourse?null:(path.heading+(rnd()-.5)*16+360)%360;
        fixes.push({lat,lng,heading,speedKmh:speed*3.6,accuracy,timestamp:100000+1000*t});
    }
    return {route,fixes,missingCourse};
}
function run({guidance,junction,state},data){
    const model=guidance.model(data.route);
    let previous={},fork=null,evidence={};
    for(const fix of data.fixes) {
        const match=guidance.match(data.route,fix,previous.snap);
        const {result,pending,recovering}=guidance.confirmMatch(match,fix,previous);
        previous={result,pending,recovering,snap:result.isSnapped?result:previous.snap};
        const turn=guidance.next(data.route,result);
        const choice=turn?.distanceFromCar<=65?junction.choice(model,turn):null;
        const uncertain=['ambiguous','motion-conflict','reacquiring'].includes(result.reason);
        let distanceMeters=result.isSnapped?result.distMeters:Infinity;
        if(!result.isSnapped)for(let i=1;i<model.coordinates.length;i++){
            const offset=roads.projection([fix.lng,fix.lat],model.coordinates[i-1],model.coordinates[i]).distance;
            distanceMeters=Math.min(distanceMeters,offset);
        }
        const sample={...fix,distanceMeters,uncertain};
        fork=state.observeFork(fork,choice,{...sample,matched:result.isSnapped,followsRouteCourse:result.followsRouteCourse});
        evidence=state.evaluateOffRoute(evidence,{...sample,forkConfirmed:fork?.confirmed,oppositeDirection:result.reason==='opposite-direction'});
        if(evidence.shouldReroute)return (fix.timestamp-100000)/1000;
    }
    return null;
}
module.exports=function compare(previous,current){
    for(const missed of [false,true]){
        const pairs=[];
        for(let index=1;index<=1000;index++){
            const data=scenario(Math.imul(index,2654435761)>>>0,missed);
            pairs.push([run(previous,data),run(current,data),data.missingCourse]);
        }
        const both=pairs.filter(([a,b])=>a!==null&&b!==null);
        const median=a=>{
            if(!a.length)return null;
            a.sort((x,y)=>x-y);
            return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
        };
        const report={missed,total:pairs.length,previousRequests:pairs.filter(([a])=>a!==null).length,
            currentRequests:pairs.filter(([,b])=>b!==null).length,both:both.length,
            medianBefore:median(both.map(([a])=>a)),medianAfter:median(both.map(([,b])=>b)),
            earlier:both.filter(([a,b])=>b<a).length,later:both.filter(([a,b])=>b>a).length};
        report.noCourse=pairs.filter(([, ,missing])=>missing).length;
        report.requestsWithoutCourse=pairs.filter(([,t,missing])=>missing&&t!==null).length;
        console.log(JSON.stringify(report));
    }
};
