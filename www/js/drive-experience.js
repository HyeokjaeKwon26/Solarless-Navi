/* Presentation policies; none of these settings change route matching or GPS. */
(function(root,factory){const api=factory(root);if(typeof module==='object'&&module.exports)module.exports=api;else root.DriveExperience=api;})(typeof window!=='undefined'?window:globalThis,function(root){
    'use strict';
    const $=id=>root.document.getElementById(id),ko=()=>root.I18n.getLanguage().startsWith('ko');
    const t=(a,b)=>ko()?a:b;
    let initialized=false,compact=false,constrained=false,open=false,retract=null;
    try{compact=root.localStorage?.getItem('solarless_compact_controls')==='true';}catch{}
    function same(a,b){
        const x=a?.analyzed?.coordinates,y=b?.analyzed?.coordinates;
        return a===b||!!(x?.length>1&&x.length===y?.length&&x.every((p,i)=>p[0]===y[i][0]&&p[1]===y[i][1]));
    }
    function groups(routes){
        const result=[];
        for(const role of ['fastest','glareFree','shade']){const route=routes[role];if(!route)continue;let group=result.find(g=>same(g.route,route));if(!group){group={route,roles:[]};result.push(group);}group.roles.push(role);}
        return result;
    }
    function controls(){
        if(!initialized)return;
        const effective=compact||constrained||root.document.body.classList.contains('assist-moving');
        root.document.body.classList.toggle('constrained-controls',constrained);
        root.document.body.classList.toggle('compact-controls',effective);
        root.document.body.classList.toggle('map-tools-open',open&&effective);
        $('toggle-compact-controls').checked=compact;
        $('btn-map-tools').setAttribute('aria-expanded',String(open&&effective));
        $('btn-map-tools').textContent=open?t('닫기','Close'):t('더보기','More');
        $('btn-map-tools').setAttribute('aria-label',open?t('지도 도구 닫기','Close map tools'):t('지도 도구 펼치기','Expand map tools'));
    }
    function init(){
        if(initialized)return;initialized=true;
        const section=root.document.createElement('section');section.className='settings-section';section.id='experience-settings';
        section.innerHTML='<h4 id="experience-title"></h4><div class="option-row settings-option"><div class="option-label-group"><span class="option-title" id="compact-controls-label"></span></div><label class="toggle-switch"><input type="checkbox" id="toggle-compact-controls" aria-labelledby="compact-controls-label"><span class="slider"></span></label></div><small id="compact-controls-note"></small><h4 id="alert-settings-title"></h4><div id="alert-settings-options"></div><small id="alert-settings-note"></small><button type="button" class="nav-btn secondary" id="btn-clear-entrances"></button><small id="experience-status" role="status"></small>';
        const roadStatus=root.document.createElement('small');
        roadStatus.id='road-rule-status';roadStatus.hidden=true;
        section.querySelector('#alert-settings-note').after(roadStatus);
        $('toggle-driving-focus').closest('.card-body').append(section);
        for(const type of ['glare','speeding','road']){
            const row=root.document.createElement('label');row.className='alert-setting-row';
            const label=root.document.createElement('span');label.id='alert-label-'+type;
            const select=root.document.createElement('select');select.id='alert-mode-'+type;select.setAttribute('aria-labelledby',label.id);
            for(const mode of ['both','visual','off']){const o=root.document.createElement('option');o.value=mode;select.append(o);}
            select.addEventListener('change',()=>{
                const ok=root.AlertSettings.set({...root.AlertSettings.get(),[type]:select.value});
                $('experience-status').textContent=ok?t('경고 설정을 저장했습니다.','Alert settings saved.'):t('설정을 저장하지 못했습니다.','Could not save settings.');render();
            });row.append(label,select);$('alert-settings-options').append(row);
        }
        const city=root.document.createElement('details');
        city.id='city-humps';
        city.innerHTML='<summary></summary><small></small><select aria-label="City"></select><a target="_blank" rel="noopener noreferrer"></a><button type="button" class="nav-btn secondary"></button><small role="status"></small>';
        $('alert-settings-options').after(city);
        const action=city.querySelector('button'),places=city.querySelector('select');
        for(const id of Object.keys(root.SpeedHumps.cities)){
            const option=root.document.createElement('option');
            option.value=id;option.textContent=id==='DC'?'Washington, DC':id;
            places.append(option);
        }
        places.addEventListener('change',()=>{city.lastElementChild.textContent='';render();});
        action.addEventListener('click',async()=>{
            const panel=city.lastElementChild,id=places.value;
            action.disabled=places.disabled=true;
            try{
                if(root.SpeedHumps.count(id)){
                    root.SpeedHumps.removeCity(id);
                    panel.textContent=t('기기에서 삭제했습니다.','Removed from this device.');
                }else{
                    panel.textContent=t('시 자료 확인 중…','Checking city data…');
                    await root.SpeedHumps.importCity(id);
                    panel.textContent=t('다음 경로 검색부터 반영합니다.','Available on your next route search.');
                }
            }catch{panel.textContent=t('자료를 변경하지 못했습니다. 연결과 저장 공간을 확인하세요.','Could not change data. Check your connection and storage.');}
            finally{action.disabled=places.disabled=false;render();}
        });
        $('btn-clear-entrances').addEventListener('click',()=>{$('experience-status').textContent=root.EntranceMemory.clear(root.localStorage)?t('기억한 입구를 삭제했습니다. 즐겨찾기는 유지됩니다.','Remembered entrances deleted. Favorites are unchanged.'):t('삭제하지 못했습니다.','Could not delete entrances.');});
        $('toggle-compact-controls').addEventListener('change',e=>{try{root.localStorage.setItem('solarless_compact_controls',String(e.target.checked));compact=e.target.checked;open=false;controls();}catch{e.target.checked=compact;$('experience-status').textContent=t('설정을 저장하지 못했습니다.','Could not save settings.');}});
        const button=root.document.createElement('button');button.type='button';button.id='btn-map-tools';button.className='map-floating-btn';button.setAttribute('aria-controls','btn-driving-view btn-route-legend btn-toggle-battery-saver btn-toggle-compass');
        $('btn-recenter-gps').before(button);button.addEventListener('click',()=>{open=!open;controls();clearTimeout(retract);
            if(open&&root.document.body.classList.contains('assist-moving'))retract=setTimeout(()=>{open=false;controls();},6000);
        });
        for(const id of ['btn-driving-view','btn-route-legend','btn-toggle-battery-saver','btn-toggle-compass'])$(id).classList.add('map-aux-tool');
        root.document.addEventListener('keydown',e=>{if(e.key==='Escape'&&open){open=false;controls();button.focus();}});
        root.document.addEventListener('pointerdown',e=>{if(open&&!e.target.closest('.map-controls-group')){open=false;controls();}});
        const arrival=root.document.createElement('p');arrival.id='arrival-pin-note';arrival.hidden=true;$('route-summary-box').append(arrival);
        const about=root.document.createElement('details');about.id='search-model-details';const heading=root.document.createElement('summary');heading.id='search-model-heading';about.append(heading,$('search-modal-sub'));$('search-modal-title').after(about);
        render();
    }
    let roadErrorAt = null;
    function roadRuleAvailability(unavailable, at = Date.now()) {
        roadErrorAt = unavailable ? at : null;
        const note = $('road-rule-status');
        if (!note) return;
        note.hidden = !unavailable;
        note.textContent = unavailable ? t('도로 정보 수신 불가 · ','Road data unavailable · ') +
            new Date(at).toLocaleTimeString(ko()?'ko-KR':'en-US',{hour:'2-digit',minute:'2-digit'}) : '';
    }
    function render(){
        if(!initialized)return;
        $('experience-title').textContent=t('주행 화면과 알림','Driving display and alerts');
        $('compact-controls-label').textContent=t('간결한 지도 도구','Compact map controls');
        $('compact-controls-note').textContent=t('재중앙은 항상 표시합니다. 좁은 화면에서는 자동으로 접습니다. 지도 도구는 더보기에서 펼칩니다.','Recenter stays visible. Controls also fold automatically when space is limited. Expand More for map tools.');
        $('alert-settings-title').textContent=t('경고별 알림','Alerts by type');
        const labels=ko()?['눈부심 예상','과속','방지턱·도로 표지']:['Predicted glare','Speeding','Speed bumps and signs'];
        ['glare','speeding','road'].forEach((type,i)=>{$('alert-label-'+type).textContent=labels[i];const select=$('alert-mode-'+type);select.value=root.AlertSettings.get()[type];[...select.options].forEach((o,j)=>o.textContent=(ko()?['음성 + 화면','화면만','끔']:['Voice + display','Display only','Off'])[j]);});
        $('alert-settings-note').textContent=t('회전·도착 안내와 경로 색상은 유지됩니다. 회전 안내 중에는 일반 경고 음성을 보류합니다.','Turn/arrival guidance and route colors stay enabled. General alert speech waits while turn guidance is protected.');
        const city=$('city-humps'),places=city.querySelector('select'),place=places.value;
        places.setAttribute('aria-label',t('도시 선택','Choose city'));
        const source=root.SpeedHumps.cities[place],count=root.SpeedHumps.count(place);
        city.querySelector('summary').textContent=t('도시별 방지턱 보완 자료','City speed hump data');
        city.querySelector('small').textContent=t('위치를 보내지 않고 시 전체 자료를 기기에 90일간 저장합니다.','Save citywide data on this device for 90 days without sharing your location.');
        city.querySelector('a').href=source.license;
        city.querySelector('a').textContent=source.credit+t(' · 출처와 조건',' · Source and terms')+(count?' · '+count:'');
        city.querySelector('button').textContent=count?t('기기에서 삭제','Remove from device'):t('조건에 동의하고 내려받기','Agree and download');
        roadRuleAvailability(!!roadErrorAt, roadErrorAt);
        $('btn-clear-entrances').textContent=t('기억한 차량 입구 삭제','Delete remembered vehicle entrances');
        $('search-model-heading').textContent=t('햇빛 경로는 어떻게 계산하나요?','How are sun-aware routes estimated?');controls();
    }
    function routeSummary(data){
        if(!initialized)return;
        const container=root.document.querySelector('.mode-options'),routes=data.routes;
        const buttons=Object.fromEntries(['fastest','glareFree','shade'].map(role=>[role,container.querySelector('[data-mode="'+role+'"]')]));
        const active=root.document.activeElement;
        const fragment=root.document.createDocumentFragment();
        for(const group of groups(routes)){
            const wrapper=root.document.createElement('section');wrapper.className='route-choice-group';
            const title=root.document.createElement('p');title.className='route-choice-summary';
            const trade=root.JourneyPolicy.solarTradeoff(routes.fastest,group.route);
            const delta=group.route.durationSec-routes.fastest.durationSec;
            const elapsed=seconds=>root.RoutePresentation.elapsedLabel(seconds,root.I18n.getLanguage());
            const time=Math.abs(delta)<.5?t('추가 시간 없음','No extra time'):(delta>=0?'+':'−')+elapsed(Math.abs(delta));
            const saved=group.route.tradeoff?.strongGlareSecondsSaved;
            let gain=t('햇빛 감소 확인 안 됨','No estimated sun reduction');
            if(same(group.route,routes.fastest)) gain=t('최단시간 경로','Fastest route');
            else if(!trade?.comparable) gain=t('햇빛 비교 자료 부족','Insufficient comparable sun data');
            else if(group.roles.includes('glareFree') && saved>=.5) gain=t('강한 눈부심 예상 시간 −','Strong glare potential −')+elapsed(saved);
            else if(group.roles.includes('shade') && trade.sunlitSecondsSaved>=.5) gain=t('직사광 노출 예상 시간 −','Predicted direct sun −')+elapsed(trade.sunlitSecondsSaved);
            else if(trade.glareReductionPoints>=.5) gain=t('눈부심 위험 추정 −','Estimated glare risk −')+Math.round(trade.glareReductionPoints)+t('%p',' pp');
            title.textContent=time+' · '+gain;
            if(group.roles.length>1)title.textContent+=' · '+t('같은 경로, 선호도만 선택','Same route; choose a preference');
            wrapper.append(title);
            group.roles.forEach((role,i)=>{
                const button=buttons[role];button.classList.toggle('shared-route-role',i>0);wrapper.append(button);
                if(role==='glareFree'&&same(group.route,routes.fastest)){
                    const reason=root.document.createElement('small');reason.className='route-choice-reason';
                    reason.textContent=data.enrichmentPending?t('기상·차폐 분석 중입니다.','Weather and shade analysis pending.'):root.RoutePresentation.fallbackText(root.ShadowRouter.glareAlternativeReason(routes,routes.glareFree,data.preferenceBudgetMinutes),root.I18n.getLanguage());wrapper.append(reason);
                }
                if(role==='shade'&&same(group.route,routes.fastest)){
                    const note=root.document.createElement('small');note.className='route-choice-reason';
                    note.textContent=t('그늘 우선: 확인한 후보에서 우회 한도와 햇빛 감소 조건을 함께 충족한 다른 경로가 없습니다.','Shade preference: no other evaluated candidate met both detour and sun-reduction requirements.');wrapper.append(note);
                }
            });fragment.append(wrapper);
        }
        container.replaceChildren(fragment);if(active?.isConnected&&Object.values(buttons).includes(active))active.focus({preventScroll:true});
    }
    function arrival(live,remaining,end,route){
        if(!initialized)return;
        const el=$('arrival-pin-note');el.hidden=!(live&&Number.isFinite(remaining)&&remaining<=500&&end);
        if(el.hidden)return;
        const endpoint=root.ShadowRouter.getRouteEndpoint(route),gap=endpoint?root.ShadowRouter.calculateDistanceMeters(end.lat,end.lng,endpoint.lat,endpoint.lng):null;
        const side=remaining<=200?root.DriveAssist?.side(route?.analyzed?.coordinates,end):'';
        const prefix=side==='left'?t('목적지 왼쪽','Pin on left'):side==='right'?t('목적지 오른쪽','Pin on right'):t('목적지 근처','Near destination');
        const entrance=end.entranceConfirmed?t('선택한 차량 입구','selected entrance'):t('차량 입구 미확인','vehicle entrance unverified');
        el.textContent=prefix+' · '+entrance+(gap>25?' · '+t(`핀까지 ${root.NavigationUnits.distance(gap)}`,`${root.NavigationUnits.distance(gap)} from pin`):'');
    }
    // Layout measurements may cross the folding threshold during resize or
    // junction refinement. Preserve an explicit user opening across those
    // measurements; outside taps / Escape / the toggle still close it.
    return {init,render,roadRuleAvailability,routeSummary,arrival,groups,same,moving(value){
        if(root.document.body.classList.contains('assist-moving')!==value){
            root.document.body.classList.toggle('assist-moving',value);controls();
        }
    },setConstrained(value){if(constrained!==value){constrained=value;controls();}},closeTools(){open=false;controls();}};
});
