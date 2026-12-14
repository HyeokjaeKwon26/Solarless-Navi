/* Device-only, opt-in estimates. Preserve the unadjusted evidence and all baseline warnings. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;else root.DriverProfile=api;
})(typeof window!=='undefined'?window:globalThis,function(root){
    'use strict';
    const KEY='solarless_driver_profile_v1',heights={sedan:1.2,suv:1.55,truck:1.9};
    function normalize(p){
        const vehicle=Object.hasOwn(heights,p?.vehicle)?p.vehicle:'sedan';
        const angle=(key,min,max,value)=>Number.isInteger(p?.[key])&&p[key]>=min&&p[key]<=max?p[key]:value;
        return {header:angle('header',0,65,0),left:angle('left',0,85,0),right:angle('right',0,85,0),
            width:angle('width',1,15,6),on:p?.on===true,vehicle,eye:p?.on===true?heights[vehicle]:1.5,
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
    // Angular mask from the driver's seat. Width is the full angular width.
    // Rotate the sun vector into the road frame before checking the edge of glass.
    function obstruction(heading,sun,pitch,p=prefs){
        if(!p.on||![heading,sun?.azimuth,sun?.altitude,pitch].every(Number.isFinite)||
            sun.altitude<=0||sun.altitude>=90||Math.abs(pitch)>15)return null;
        const rad=Math.PI/180,az=(sun.azimuth-heading)*rad,el=sun.altitude*rad,a=pitch*rad;
        const x=Math.cos(el)*Math.cos(az),y=Math.cos(el)*Math.sin(az),z=Math.sin(el);
        const f=x*Math.cos(a)+z*Math.sin(a),v=z*Math.cos(a)-x*Math.sin(a);
        if(f<=0)return null;
        const h=Math.atan2(y,f)/rad,up=Math.atan2(v,f)/rad;
        const pillar=p.left>0&&Math.abs(h+p.left)<=p.width/2?'left':
            p.right>0&&Math.abs(h-p.right)<=p.width/2?'right':null;
        return {horizontal:Math.round(h*10)/10,vertical:Math.round(up*10)/10,pillar,
            visor:p.visor>0&&up>=p.visor,header:p.header>0&&up>=p.header};
    }
    function init(){
        const $=id=>document.getElementById(id),t=(a,b)=>root.I18n.getLanguage().startsWith('ko')?a:b;
        const details=document.createElement('details');details.id='glare-profile';
        details.innerHTML='<summary></summary><label><input type="checkbox" id="profile-enable"> <span></span></label><label><span></span><select id="profile-vehicle"><option value="sedan"></option><option value="suv"></option><option value="truck"></option></select></label><label><span></span><input type="range" min="0" max="50" step="1" id="profile-visor"></label><small role="status"></small><button type="button" class="nav-btn secondary"></button><button type="button" class="nav-btn secondary"></button>';
        $('alert-settings-note').after(details);
        const masks=[['header',0,65,'앞유리 상단','Windshield top'],['left',0,85,'왼쪽 앞 기둥 중심','Left pillar centre'],
            ['right',0,85,'오른쪽 앞 기둥 중심','Right pillar centre'],['width',1,15,'기둥의 보이는 폭','Apparent pillar width']];
        const group=document.createElement('details'),title=document.createElement('summary'),note=document.createElement('small');
        group.append(title,note);
        const sliders=masks.map(([key,min,max])=>{
            const label=document.createElement('label'),caption=document.createElement('span'),range=document.createElement('input');
            range.type='range';range.min=min;range.max=max;range.id='profile-'+key;
            label.append(caption,range);group.append(label);
            return {key,range,caption};
        });
        details.querySelector('small').before(group);
        const status=details.querySelector('small[role=status]');
        const [on,vehicle,visor]=['profile-enable','profile-vehicle','profile-visor'].map($);
        const [enable,type,angle]=details.querySelectorAll('label span'),[review,reset]=details.querySelectorAll('button');
        function render(){
            const rows=root.DriveLab.feedback();calibrate(rows);
            on.checked=prefs.on;vehicle.value=prefs.vehicle;visor.value=prefs.visor;
            vehicle.disabled=visor.disabled=!prefs.on;
            title.textContent=t('앞유리 가림 각도 · 검증용','Windshield angles · validation');
            note.textContent=t('정차 후 운전석에서 정면을 기준으로 설정하세요. 앞유리 위쪽과 양쪽 기둥은 검증 기록에만 반영합니다. 모르면 꺼 두세요.',
                'Set when parked. Measure from straight ahead. The top edge and pillars affect validation logs only. Leave unknown angles off.');
            sliders.forEach(({key,range,caption},i)=>{
                range.disabled=!prefs.on;range.value=prefs[key];
                const [,,,ko,en]=masks[i];
                range.oninput=()=>caption.textContent=t(ko,en)+' · '+(+range.value?range.value+'°':t('끔','Off'));
                range.oninput();
            });
            details.querySelector('summary').textContent=t('차량과 눈부심 개인화','Vehicle & glare estimates');
            enable.textContent=t('이 기기에서 개인화 사용','Use personal estimates on this device');
            type.textContent=t('운전자 눈높이 추정값','Estimated eye height');
            [...vehicle.options].forEach((o,i)=>o.textContent=[t('승용차','Sedan'),'SUV',t('트럭','Truck')][i]+' · '+heights[o.value]+' m');
            visor.oninput=()=>angle.textContent=t('선바이저 가림 시작 각도 ','Visor cutoff ')+ (+visor.value?visor.value+'°':t('끔','Off'));visor.oninput();
            status.textContent=t('기기 내 관찰 ','Local observations ')+rows.length+'/200 · '+t('90일 보관. ','90 days. ')+
                (threshold<.45?t('검증된 추가 경고 적용. ','Validated extra warnings active. '):t('기본 경고 기준 유지. ','Standard warnings retained. '))+
                t('눈높이는 다음 경로 계산부터 반영합니다.','Eye height applies on the next route calculation.');
            review.textContent=t('주행 재생 및 평가','Review recorded drive');reset.textContent=t('개인화 초기화','Reset personalization');
        }
        function store(next){
            try{root.localStorage.setItem(KEY,JSON.stringify(next));prefs=normalize(next);render();}
            catch{render();status.textContent=t('저장 실패','Could not save.');}
        }
        for(const input of [on,vehicle,visor,...sliders.map(s=>s.range)])input.onchange=()=>store({
            on:on.checked,vehicle:vehicle.value,visor:+visor.value,
            ...Object.fromEntries(sliders.map(({key,range})=>[key,+range.value]))});
        review.onclick=()=>$('btn-drive-replay').click();
        reset.onclick=()=>store(normalize());
        for(const id of ['btn-glare-yes','btn-glare-no','btn-glare-clear','btn-toggle-lang'])$(id).addEventListener('click',()=>queueMicrotask(render));
        details.ontoggle=()=>{if(details.open)render();};
        render();
    }
    return {init,normalize,adjust,obstruction,calibrate,get:()=>prefs};
});
