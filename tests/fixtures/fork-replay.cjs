// Synthetic fixes at 1 Hz along two measured rays. No routing server or wall-clock timers.
module.exports=function replay(api,angle,options={}){
    const {guidance,junction,state}=api,rad=Math.PI/180;
    const at=(x,y)=>[-71+x/(111195*Math.cos(42*rad)),42+y/111195];
    const center=at(0,0),end=at(0,800);
    const bearings=[0,angle,180].sort((a,b)=>a-b);
    const turn={type:'fork',modifier:'straight',location:center,junction:{location:center,bearings,
        entry:bearings.map(b=>b===0||b===angle&&!options.closed),in:bearings.indexOf(180),out:0}};
    const route={analyzed:{coordinates:[at(0,-100),center,end]},maneuvers:[turn,{type:'arrive',location:end}]};
    const model=guidance.model(route);
    let snap=null,pass=null,evidence={},requests=[],firstGeometry=null;
    for(let t=options.late?1:-5;t<=45;t++){
        const a=(options.stay?0:angle)*rad, advance=t*10;
        const point=t<0?at(0,advance):at(advance*Math.sin(a)+(options.jitter?Math.sin(t)*5:0),advance*Math.cos(a));
        const fix={lng:point[0],lat:point[1],accuracy:options.accuracy||10,speedKmh:36,heading:t<0||options.stay?0:angle,timestamp:100000+t*1000};
        const match=guidance.match(route,fix,snap);
        if(match.isSnapped)snap=match;
        const next=guidance.next(route,match);
        const choice=next?.distanceFromCar<=65&&junction.choice?.(model,next);
        const dx=(point[0]-center[0])*111195*Math.cos(42*rad);
        const distanceMeters=Math.abs(dx);
        if(t>=0&&distanceMeters>Math.max(9,fix.accuracy*1.35)&&firstGeometry===null)firstGeometry=t;
        const uncertain=!!options.uncertain||['motion-conflict','ambiguous','reacquiring'].includes(match.reason);
        if(state.observeFork)pass=state.observeFork(pass,choice,{...fix,distanceMeters,matched:match.isSnapped,uncertain,followsRouteCourse:match.followsRouteCourse});
        evidence=state.evaluateOffRoute(evidence,{...fix,distanceMeters,uncertain,forkConfirmed:pass?.confirmed,pending:requests.length>0});
        if(evidence.shouldReroute)requests.push(t);
    }
    return {first:requests[0]??null,requests:requests.length,firstGeometry,arms:junction.layout(model,model.maneuvers[0]).branches.length};
};
