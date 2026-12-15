/* Pure navigation decisions. No timers, position subscriptions or remote services. */
(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.DriveAssist=api;
})(globalThis,function(){
    'use strict';
    const rad=Math.PI/180;
    const delta=(a,b)=>[(b[0]-a[0])*111195*Math.cos(a[1]*rad),(b[1]-a[1])*111195];
    function side(line,pin){
        if(!Array.isArray(line)||line.length<2||!Number.isFinite(pin?.lat)||!Number.isFinite(pin.lng))return '';
        const end=line.at(-1),offset=delta(end,[pin.lng,pin.lat]);
        for(let i=line.length-2;i>=Math.max(0,line.length-60);i--){
            const [x,y]=delta(line[i],end),len=Math.hypot(x,y);
            if(len<9)continue;
            const across=(x*offset[1]-y*offset[0])/len,along=(x*offset[0]+y*offset[1])/len;
            // Don't infer a driveway from a distant building or a short bend.
            if(len>1500||Math.abs(along)>15||Math.abs(across)<6||Math.abs(across)>55)return '';
            for(let j=i+1;j<line.length-1;j++){
                const v=delta(line[j],end);
                if(Math.abs(x*v[1]-y*v[0])/len>2)return '';
            }
            return across>0?'left':'right';
        }
        return '';
    }
    function laneAdvice(turn){
        const l=turn?.lanes,next=turn?.following;
        if(!l||!Number.isInteger(l.total)||l.total<2||l.total>12||!Array.isArray(l.valid)||!l.valid.length||
           l.valid.some(v=>!Number.isInteger(v)||v<1||v>l.total)||l.valid.length>=l.total)return null;
        const sorted=Array.from(new Set(l.valid)).sort((a,b)=>a-b);
        // Only suggest an edge within a continuous set of mapped valid lanes.
        const short=next&&next.distanceAfter>=35&&next.distanceAfter<=180&&
            /^(turn|fork|on ramp|off ramp|end of road)$/.test(next.type)&&sorted.length>1&&
            sorted.at(-1)-sorted[0]+1===sorted.length&&!/roundabout|rotary|merge/.test(turn.type);
        const toward=short&&/^(slight |sharp )?(left|right)$/.test(next.modifier)?next.modifier.split(' ').at(-1):'';
        return {valid:sorted,toward,preferred:toward==='left'?sorted[0]:toward==='right'?sorted.at(-1):null};
    }
    function command(value){
        const q=String(value||'').trim().replace(/[.!?]+$/,'').toLowerCase().replace(/\s+/g,' ');
        if(/^(음소거|안내 음소거|mute|mute guidance|unmute|음소거 해제)$/.test(q))return {type:'mute',value:!q.includes('해제')&&q!=='unmute'};
        if(/^(내 위치|재중앙|현재 위치|recenter|my location)$/.test(q))return {type:'recenter'};
        if(/^(도착 시간|도착 예정 시간|언제 도착해|eta|arrival time)$/.test(q))return {type:'eta'};
        if(/^(?:(?:새 ?경로로? |경로 )?(?:변경|바꿔)(?: ?해)?(?: ?줘)?|switch(?: to (?:the )?(?:new|alternate|alternative))?(?: route)?|take (?:the )?(?:new|alternate|alternative) route)$/.test(q))return {type:'offer',action:'switch'};
        if(/^(그대로 ?가(?:자)?|(?:현재 ?경로 )?유지(?:해 ?줘)?|stay on (?:this|the current) route|keep (?:this|the current) route|stay|keep)$/.test(q))return {type:'offer',action:'keep'};
        if(/^(우회 취소|경유 취소|cancel detour|keep route)$/.test(q))return {type:'cancel'};
        if(/^(다음 )?(경유지|목적지) ?(건너뛰기|건너뛰어|건너뛰어 줘|건너뛰어줘)$|^skip (the )?(next |this )?stop$/.test(q))return {type:'skip'};
        if(/^(안내 ?다시( 해줘| 해 줘| 말해줘| 말해 줘| 듣기)?|다시 말해줘|repeat( directions| guidance| that)?)$/.test(q))return {type:'repeat'};
        if(/^(지도 ?확대(해줘)?|zoom in)$/.test(q))return {type:'zoom',delta:1};
        if(/^(지도 ?축소(해줘)?|zoom out)$/.test(q))return {type:'zoom',delta:-1};
        if(/^(다른 (길|경로)( 찾아줘| 보여줘)?|alternate routes?|other routes?)$/.test(q))return {type:'alternatives'};
        if(/^(눈부심(이)? 적은 길(로)?( 변경해줘)?|역광 회피( 경로)?|avoid glare)$/.test(q))return {type:'glare'};
        const place=q.replace(/^(근처 |주변 |find (a |nearby )?|nearest )/,'').replace(/( 찾아줘| 찾아 줘| near me| nearby)$/,'');
        const kinds={주유소:'fuel','gas station':'fuel',주차장:'parking',parking:'parking',식당:'restaurant',restaurant:'restaurant',
            카페:'cafe',커피:'cafe',coffee:'cafe',cafe:'cafe',화장실:'toilets',restroom:'toilets',충전소:'charging_station','charging station':'charging_station',편의점:'convenience','convenience store':'convenience'};
        if(Object.hasOwn(kinds,place))return {type:'nearby',kind:kinds[place]};
        const add=q.match(/^(?:add (?:a )?stop (?:at |for )?(.+)|(.+?) ?경유지(?:로)? ?추가(?:해줘|해 줘)?)$/);
        return add?{type:'stop',query:(add[1]||add[2]).trim().slice(0,180)}:null;
    }
    // Sample up to 36 equal distances per leg, using each leg's own departure.
    // Clear-sky only, no building/weather claim. Cost bounded independently of GPS rate.
    function timeline(legs,at,risk){
        let time=at;
        return legs.map(({raw,dwell})=>{
            const line=raw.geometry.coordinates,dist=[0];
            for(let i=1;i<line.length;i++)dist.push(dist[i-1]+Math.hypot(...delta(line[i-1],line[i])));
            const n=Math.max(1,Math.min(36,Math.ceil(raw.duration/20)));
            let seconds=0,j=1;
            for(let k=0;k<n&&dist.at(-1)>0;k++){
                const f=(k+.5)/n,d=dist.at(-1)*f;
                while(j<line.length-1&&dist[j]<d)j++;
                const a=line[j-1],b=line[j],r=(d-dist[j-1])/(dist[j]-dist[j-1]);
                const heading=(Math.atan2(...delta(a,b))/rad+360)%360;
                if(risk(a[1]+(b[1]-a[1])*r,a[0]+(b[0]-a[0])*r,heading,new Date(time+raw.duration*1000*f))>.45)seconds+=raw.duration/n;
            }
            const arrival=time+raw.duration*1000;
            time=arrival+dwell*60000;
            return {arrival,seconds};
        });
    }
    function band(last,speed){
        if(!Number.isFinite(speed))return last;
        if(speed>(last==='fast'?65:75))return 'fast';
        if(speed<(last==='city'?35:25))return 'city';
        return 'road';
    }
    return {side,laneAdvice,command,timeline,band};
});
