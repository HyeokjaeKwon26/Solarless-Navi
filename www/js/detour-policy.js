/* Extra travel, in seconds. The time budget belongs to the journey. */
(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.DetourPolicy=api;
})(globalThis,function(){
    'use strict';
    const presets={quick:[.10,120,600],auto:[.35,0,1500],solar:[.20,300,1500],
        pct10:[.10,0,1500],pct15:[.15,0,1500],pct20:[.20,0,1500]};
    const parse=v=>Object.hasOwn(presets,v)?v:['0','2','5','10'].includes(String(v))?Number(v):'auto';
    function limit(value,seconds){
        const key=parse(value),t=Number(seconds);
        const [ratio,min,max]=presets[key]||[0,key*60,key*60];
        if(!Number.isFinite(t)||t<=0)return Number.isFinite(max)?min:0;
        return Math.min(Math.floor(t*.35+.0001),max,Math.max(min,Math.round(t*ratio)));
    }
    // Candidate search is deliberately wider than the default choice.
    function recommend(value,seconds){
        const t=Number(seconds);
        if(parse(value)!=='auto')return limit(value,t);
        if(!Number.isFinite(t)||t<=60)return 0;
        return Math.floor(Math.min(t*.20,t*.10+60,t*.05+180,720)+.0001);
    }
    function label(value,ko){
        const names=ko?{auto:'자동',quick:'시간 우선',solar:'햇빛 회피'}:{auto:'Auto',quick:'Quicker',solar:'Less sun'};
        const key=parse(value);
        return names[key]||(typeof key==='number'?key+(ko?'분':' min'):key.slice(3)+'%');
    }
    function describe(value,seconds,ko,explore){
        const t=Math.max(0,Math.round(seconds)),m=Math.floor(t/60),s=t%60;
        const [p,lo,hi]=presets[value]||[];
        const rule=p?Math.round(p*100)+'%'+(lo?' · '+lo/60+'–'+hi/60+(ko?'분':' min'):(ko?' · 최대 25분':' · 25 min cap')):'';
        const cap=(m||!s?m+(ko?'분':' min'):'')+(s?' '+s+(ko?'초':' s'):'');
        if(parse(value)==='auto'){
            const wider=explore>t?Math.round(explore):0;
            const more=wider?(wider>=60?Math.floor(wider/60)+(ko?'분':' min'):'')+(wider%60?' '+wider%60+(ko?'초':' s'):''):'';
            return (ko?'자동 추천 최대 +':'Auto up to +')+cap.trim()+(more?(ko?' · 비교만 최대 +':' · Compare up to +')+more:'');
        }
        return (rule?rule+' · ':'')+(ko?'최속 대비 최대 +':'Up to +')+cap.trim()+(ko?' (35% 이내)':' (35% cap)');
    }
    // Reserve the selected leg once. Charge only accepted, incremental diversions.
    function ledger(){
        let balance=null,held=0,spent=0,remaining=null;
        function reset(){balance=null;held=spent=0;remaining=null;}
        function start(limitSec,extra,count){
            if(!Number.isFinite(limitSec)||limitSec<0)return;
            if(balance===null||remaining!==count){reset();balance=limitSec;}
            remaining=count;held=Math.max(0,extra||0);
        }
        function next(extra=held){
            if(balance===null)return;
            if(!remaining){reset();return;}
            spent+=Math.max(0,extra);remaining--;held=0;
        }
        function available(setting,base,total=base){
            const cap=balance===null?limit(setting,total):Math.max(0,balance-spent);
            return Math.min(cap,Math.floor(base*.35+.0001));
        }
        function recommended(setting,base,total=base){
            return Math.min(available(setting,base,total),recommend(setting,base));
        }
        function additional(){
            return balance===null?Infinity:Math.max(0,balance-spent-held);
        }
        function charge(seconds){
            if(balance!==null&&Number.isFinite(seconds)&&seconds>0)spent+=seconds;
        }
        return {start,next,available,recommended,additional,charge,reset,active:()=>balance!==null,
            remember:()=>{const snap=[balance,held,spent,remaining];return ()=>{[balance,held,spent,remaining]=snap;};}};
    }
    return {limit,recommend,parse,label,describe,ledger};
});
