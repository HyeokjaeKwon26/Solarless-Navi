/* Device-only, opt-in estimates. Preserve the unadjusted evidence and all baseline warnings. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;else root.DriverProfile=api;
})(typeof window!=='undefined'?window:globalThis,function(root){
    'use strict';
    const KEY='solarless_driver_profile_v1',heights={sedan:1.2,suv:1.55,truck:1.9};
    function normalize(p){
        const vehicle=Object.hasOwn(heights,p?.vehicle)?p.vehicle:'sedan';
        return {on:p?.on===true,vehicle,eye:p?.on===true?heights[vehicle]:1.5,
            visor:Number.isInteger(p?.visor)&&p.visor>=0&&p.visor<=50?p.visor:0};
    }
    let prefs=normalize(),threshold=.45;
    try{prefs=normalize(JSON.parse(root.localStorage.getItem(KEY)));}catch{}
    function calibrate(rows){
        // Blind observations only. Use the existing day-separated holdout.
        const stats=root.GlareFeedback.evaluateThreshold(rows.filter(r=>r.blinded===true));
        threshold=prefs.on?Math.min(.45,stats.recommendedThreshold??.45):.45;
        return stats;
    }
    function adjust(segment,altitude){
        if(!prefs.on||!segment)return segment;
        const risk=segment.glareRisk;
        if(!(risk>0)||segment.occlusionRatio===1)return segment;
        const screened=prefs.visor>0&&altitude>=prefs.visor;
        const learned=risk>threshold&&risk<=.45&&!screened&&!segment.peripheralGlare;
        // A visor can affect the personal estimate but cannot cancel a standard warning.
        const value=learned?Math.min(1,risk+.45-threshold):screened?Math.max(risk > .45 ? .451 : 0,risk*.85):risk;
        return {...segment,glareRisk:value,visorEstimate:screened,learned};
    }
    function init(){
        const $=id=>document.getElementById(id),t=(a,b)=>root.I18n.getLanguage().startsWith('ko')?a:b;
        const details=document.createElement('details');details.id='glare-profile';
        details.innerHTML='<summary></summary><label><input type="checkbox" id="profile-enable"> <span></span></label><label><span></span><select id="profile-vehicle"><option value="sedan"></option><option value="suv"></option><option value="truck"></option></select></label><label><span></span><input type="range" min="0" max="50" step="1" id="profile-visor"></label><small role="status"></small><button type="button" class="nav-btn secondary"></button><button type="button" class="nav-btn secondary"></button>';
        $('alert-settings-note').after(details);
        const [on,vehicle,visor]=['profile-enable','profile-vehicle','profile-visor'].map($);
        const [enable,type,angle]=details.querySelectorAll('label span'),[review,reset]=details.querySelectorAll('button');
        function render(){
            const rows=root.DriveLab.feedback();calibrate(rows);
            on.checked=prefs.on;vehicle.value=prefs.vehicle;visor.value=prefs.visor;
            vehicle.disabled=visor.disabled=!prefs.on;
            details.querySelector('summary').textContent=t('차량과 눈부심 개인화','Vehicle & glare estimates');
            enable.textContent=t('이 기기에서 개인화 사용','Use personal estimates on this device');
            type.textContent=t('운전자 눈높이 추정값','Estimated eye height');
            [...vehicle.options].forEach((o,i)=>o.textContent=[t('승용차','Sedan'),'SUV',t('트럭','Truck')][i]+' · '+heights[o.value]+' m');
            visor.oninput=()=>angle.textContent=t('선바이저 가림 시작 각도 ','Visor cutoff ')+ (+visor.value?visor.value+'°':t('끔','Off'));visor.oninput();
            details.querySelector('small').textContent=t('기기 내 관찰 ','Local observations ')+rows.length+'/200 · '+t('90일 보관. ','90 days. ')+
                (threshold<.45?t('검증된 추가 경고 적용. ','Validated extra warnings active. '):t('기본 경고 기준 유지. ','Standard warnings retained. '))+
                t('눈높이는 다음 경로 계산부터 반영합니다.','Eye height applies on the next route calculation.');
            review.textContent=t('주행 재생 및 평가','Review recorded drive');reset.textContent=t('개인화 초기화','Reset personalization');
        }
        function store(next){
            try{root.localStorage.setItem(KEY,JSON.stringify(next));prefs=normalize(next);render();}
            catch{render();details.querySelector('small').textContent=t('저장 실패','Could not save.');}
        }
        for(const input of [on,vehicle,visor])input.onchange=()=>store({on:on.checked,vehicle:vehicle.value,visor:+visor.value});
        review.onclick=()=>$('btn-drive-replay').click();
        reset.onclick=()=>store(normalize());
        for(const id of ['btn-glare-yes','btn-glare-no','btn-glare-clear','btn-toggle-lang'])$(id).addEventListener('click',()=>queueMicrotask(render));
        details.ontoggle=()=>{if(details.open)render();};
        render();
    }
    return {init,normalize,adjust,calibrate,get:()=>prefs};
});
