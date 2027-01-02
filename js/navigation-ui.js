/* The same actions back both the full controls and the compact phone views. */
window.NaviUI = (() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const t = (ko,en) => I18n.getLanguage().startsWith('ko') ? ko : en;
    const elapsed = seconds => RoutePresentation.elapsedLabel(seconds,I18n.getLanguage());
    const make = (tag,id,parent) => {
        const el=document.createElement(tag);
        el.id=id;
        if (parent) parent.append(el);
        return el;
    };
    const proxy = (id,target,parent) => {
        const button=make('button',id,parent);
        button.type='button';
        button.onclick=()=>$(target).click();
        return button;
    };
    const summary=$('route-summary-box');
    const choices=make('div','quick-routes');
    const info=make('button','quick-sun');
    info.type='button';
    info.onclick=()=>{
        const open=info.getAttribute('aria-expanded')!=='true';
        info.setAttribute('aria-expanded',String(open));
    };
    const links=make('div','quick-actions');
    proxy('quick-compare','btn-compare-routes',links);
    proxy('quick-time','btn-departures',links);
    proxy('quick-trip','btn-add-stop',links);
    summary.prepend(choices);
    $('departure-countdown').before(info,links);
    const banner=$('mobile-turn-banner');
    const free=proxy('free-destination','btn-header-home',banner);
    const strip=make('div','sun-warning',$('drive-status-layer'));
    strip.setAttribute('role','status');
    strip.hidden=true;
    const reason=make('p','arrival-reason');
    $('arrival-val-score').parentElement.parentElement.after(reason);
    const back=make('button','search-return');
    back.type='button';
    $('search-modal-title').before(back);
    back.onclick=()=>{
        for(const id of ['origin-results','destination-results']) $(id).classList.remove('active');
        $('start-search-modal').classList.remove('editing-address');
    };
    const search=$('start-search-modal');
    const sheet=search.querySelector('.start-search-card');
    const handle=make('button','search-grip');
    handle.type='button';
    handle.setAttribute('aria-controls','start-search-modal');
    sheet.prepend(handle);
    function bindPull(action,commit){
        let drag=null;
        const title=sheet.querySelector('.start-card-title');
        const reset=()=>{
            drag=null;
            sheet.classList.remove('pulling','release-ready');
            sheet.style.removeProperty('transform');
            handle.setAttribute('aria-expanded',String(!search.classList.contains('hidden')));
        };
        function allowed(){
            return !search.matches('.hidden,.editing-address') && sheet.scrollTop<=0 &&
                !search.querySelector('.search-results-dropdown.active') && !document.hidden && handle.offsetHeight>0;
        }
        sheet.addEventListener('pointerdown',e=>{
            if(drag){reset();return;}
            if(!e.isPrimary||e.button!==0||(e.target!==handle && e.target.closest('button,input,a,select,summary,label,details'))||
                !(handle.contains(e.target)||title.contains(e.target))||!allowed())return;
            const mode=action();
            if(!mode)return;
            drag={id:e.pointerId,x:e.clientX,y:e.clientY,mode,threshold:Math.min(100,Math.max(64,sheet.clientHeight*.15))};
            sheet.setPointerCapture(e.pointerId);
        });
        sheet.addEventListener('pointermove',e=>{
            if(!drag||drag.id!==e.pointerId)return;
            const dy=e.clientY-drag.y,dx=Math.abs(e.clientX-drag.x);
            if(dy < -10 || (dx>12 && dx>dy))return reset();
            if(dy<6&&!sheet.classList.contains('pulling'))return;
            sheet.classList.add('pulling');
            const armed=dy>=drag.threshold;
            sheet.classList.toggle('release-ready',armed);
            sheet.style.transform='translateY('+Math.max(0,Math.min(dy,drag.threshold*1.6))+'px)';
        });
        sheet.addEventListener('pointerup',e=>{
            if(!drag||drag.id!==e.pointerId)return;
            const {mode,y,x,threshold}=drag;
            const tap=handle.contains(document.elementFromPoint(e.clientX,e.clientY)) && Math.hypot(e.clientX-x,e.clientY-y)<6;
            const ok=tap&&allowed()&&action()===mode || e.clientY-y>=threshold&&e.clientY-y>Math.abs(e.clientX-x)&&
                sheet.classList.contains('release-ready')&&allowed()&&action()===mode;
            reset();
            if(ok)commit(mode);
        });
        for(const type of ['pointercancel','lostpointercapture'])sheet.addEventListener(type,e=>{
            if(drag?.id===e.pointerId)reset();
        });
        handle.addEventListener('click',e=>{ if(e.detail===0 && allowed() && action())commit(action()); });
        window.addEventListener('blur',reset);
        document.addEventListener('visibilitychange',reset);
        new MutationObserver(reset).observe(search,{attributes:true,attributeFilter:['class']});
        handle.addEventListener('keydown',e=>{
            if(e.key==='Escape' && allowed() && action()){e.preventDefault();commit(action());}
        });
        reset();
    }
    search.addEventListener('focusin',e=>{
        if (e.target.matches('#destination-input,#origin-input')) search.classList.add('editing-address');
    });
    new MutationObserver(()=>{
        if(search.classList.contains('hidden') && search.classList.contains('editing-address'))search.classList.remove('editing-address');
    }).observe(search,{attributes:true,attributeFilter:['class']});
    const review=make('div','review-actions');
    $('btn-review-confirm').before(review);
    review.append($('btn-review-cancel'),$('btn-review-confirm'));
    // Native selects remain the data source for the preference controller.
    // Both grids reuse the same confirmation, persistence and routing path.
    const groups=['route-preference','route-budget'];
    for(const id of groups){
        const select=$(id), grid=make('div',id+'-choices');
        grid.className='choice-grid';
        grid.setAttribute('role','group');
        grid.setAttribute('aria-labelledby',id+'-label');
        select.after(grid);
        for(const option of select.options){
            const b=make('button',id+'-'+option.value,grid);
            b.type='button';
            b.value=option.value;
            b.onclick=()=>{
                if(select.disabled || select.value===b.value)return;
                select.value=b.value;
                select.dispatchEvent(new Event('change',{bubbles:true}));
            };
        }
        select.hidden=true;
    }
    function preferences(){
        for(const id of groups){
            const select=$(id);
            for(const [index,b] of Array.from($(id+'-choices').children).entries()){
                const label=select.options[index].textContent;
                if(b.textContent!==label)b.textContent=label;
                b.setAttribute('aria-pressed',String(b.value===select.value));
                b.disabled=select.disabled;
            }
        }
    }
    const presets=make('div','voice-speeds');
    if ($('speech-rate')) {
        $('speech-rate').after(presets);
        for (const value of [.85,1,1.15,1.25]) {
            const b=make('button','voice-rate-'+Math.round(value*100),presets);
            b.type='button';
            b.textContent=value.toFixed(2)+'×';
            b.onclick=()=>{
                const rate=$('speech-rate');
                rate.value=Number(rate.max)>5?Math.round(value*100):value;
                for (const name of ['input','change']) rate.dispatchEvent(new Event(name,{bubbles:true}));
            };
        }
    }
    function translate(){
        $('browse-search-label').textContent=t('목적지 검색','Search destination');
        $('browse-free-drive').textContent=t('자유 주행','Free drive');
        $('departure-cancel').textContent=t('취소','Cancel');
        $('departure-now').textContent=t('바로 시작','Start now');
        handle.setAttribute('aria-label',t('지도 둘러보기','Browse map'));
        banner.dataset.freeLabel=t('자유 주행 · 현재 위치','Free drive · Current location');
        $('quick-compare').textContent=t('경로 비교','Compare');
        $('quick-time').textContent=t('출발 시각','Departure');
        $('quick-trip').textContent=t('＋ 경유지','＋ Stop');
        free.textContent=t('목적지 설정','Set destination');
        if ($('search-model-heading')) $('search-model-heading').textContent=t('계산 방식','How it works');
        back.textContent=t('← 돌아가기','← Back');
    }
    function warning(risk,state,isFree){
        const strong=risk>.45;
        strip.hidden=!(AlertSettings.allows('glare','visual')&&(strong||state.uncertain||state.cue));
        strip.classList.toggle('possible',!strong);
        const text=strip.hidden?'':strong?t('전방 눈부심 예상','Glare predicted')
            :state.cue==='turn-left'?t('좌회전 중 정면 햇빛 가능','Possible glare during left turn')
            :state.cue==='turn-right'?t('우회전 중 정면 햇빛 가능','Possible glare during right turn')
            :state.cue==='side-left'?t('왼쪽 낮은 해 · 눈부심 가능','Left · possible side glare')
            :state.cue==='side-right'?t('오른쪽 낮은 해 · 눈부심 가능','Right · possible side glare')
            :state.cue==='recent-left'?t('감속 중 · 왼쪽 햇빛 가능','Slowing · possible glare on left')
            :state.cue==='recent-right'?t('감속 중 · 오른쪽 햇빛 가능','Slowing · possible glare on right')
            :state.cue==='shade-exit'?t('그늘 끝 · 전방 햇빛 주의','Leaving shade · sun ahead')
            :state.cue==='linger'?t('낮은 해 · 눈부심 가능','Low sun · possible glare')
            :state.side?t('낮은 해 · 측면 눈부심 가능','Low sun · possible side glare')
            :state.edge?t('그늘 경계 · 눈부심 가능','Shade boundary · possible glare')
            :t('눈부심 가능 · 차폐/기상 미확인','Possible glare · shade/weather unverified');
        if(strip.textContent!==text)strip.textContent=text;
        window.FieldJournal?.displayed?.(state,!strip.hidden,strong);
        if(isFree)free.setAttribute('aria-label',free.textContent);
    }
    function explain(route,data,mode,budget){
        if(!route?.analyzed?.segments?.length) return null;
        const timeline=RoutePresentation.glareTimeline(route.analyzed.segments);
        if(!(timeline.total>0))return null;
        const base=data?.routes?.fastest;
        const gained=base?.analyzed?.segments?.length ?
            ShadowRouter.glareMetrics(base.analyzed).strongSeconds-timeline.strongSeconds : null;
        const same=base && DriveExperience.same(route,base);
        let why='';
        if (data?.enrichmentPending) why=t('기상·차폐 분석 중','Checking weather and shade');
        else if(same&&['glareFree','shade'].includes(mode)&&ShadowRouter.sensitivity?.(route)?.overcast)
            why=t('직사광이 약해 최단시간 경로 유지','Weak direct sun · keeping fastest route');
        else if(same&&mode==='shade')why=RoutePresentation.shadeFallbackText(data,I18n.getLanguage());
        else if(!same&&mode==='shade'&&route.tradeoff?.weightedSunSaved>=30)
            why=t('가림을 반영한 환산 노출 −','Weighted sun exposure −')+elapsed(route.tradeoff.weightedSunSaved);
        else if(!same&&mode==='shade'&&route.tradeoff?.sunlitTimeReductionSec>0)
            why=t('직사광 예상 시간 −','Direct sun −')+elapsed(route.tradeoff.sunlitTimeReductionSec);
        else if(mode==='glareFree' && same) why=RoutePresentation.fallbackText(
            ShadowRouter.glareAlternativeReason(data.routes,base,budget), I18n.getLanguage());
        else if(gained!==null && Math.abs(gained)>=1) why=t('최단시간 대비 ','vs fastest ')+(gained>0?'−':'+')+elapsed(Math.abs(gained));
        else if(same) why=t('최단시간과 같은 경로','Same as fastest');
        if(!same&&!data?.enrichmentPending){
            const note=mode==='glareFree'?RoutePresentation.glareCheckText(route.tradeoff?.glareCheck,I18n.getLanguage()):
                mode==='shade'&&route.tradeoff?.shadeCheck?RoutePresentation.shadeCheckText(route.tradeoff.shadeCheck,I18n.getLanguage()):'';
            if(note)why=[why,note].filter(Boolean).join(' · ');
        }
        const uncertain=timeline.uncertainSeconds>0?t('가능성만 추정 ','Possible only ')+elapsed(timeline.uncertainSeconds):'';
        return {duration:elapsed(timeline.strongSeconds),why,uncertain};
    }
    function trip(route,data,mode,budget){
        const estimate=explain(route,data,mode,budget);
        if(data?.routes?.[mode] && !DriveExperience.same(route,data.routes[mode]))
            $('arrival-val-mode').textContent=route.isNight?t('선택한 경로','Selected route'):t('직접 선택한 경로','Selected alternative');
        const value=$('arrival-val-score');
        value.dataset.hasEstimate='1';
        value.textContent=estimate?.duration||t('자료 없음','Unavailable');
        reason.textContent=[estimate?.why,estimate?.uncertain,t('마지막 안내 경로의 예측값입니다. 실제 눈부심은 측정하지 않았습니다.','Last route estimate. Actual glare was not measured.')].filter(Boolean).join(' · ');
    }
    function preview(route,data,mode,budget,quote){
        const show=!!(route && data?.routes?.fastest);
        document.body.classList.toggle('route-ready',show);
        choices.replaceChildren();
        if(!show)return;
        const labels={fastest:t('최단','Fastest'),glareFree:t('역광 회피','Less glare'),shade:t('그늘','Shade'),simple:t('편한 길','Easier driving')};
        const modes=['fastest','glareFree',mode==='simple'?'simple':'shade'];
        const shared=modes.every(k=>data.routes[k]&&DriveExperience.same(data.routes[k],route));
        choices.classList.toggle('shared',shared);
        const estimate=explain(route,data,mode,budget);
        const quoted=quote?.(route);
        const eta=q=>q?.scenario||(q?.personal&&q.low<q.high?q:null);
        if(shared){
            const toggle=make('button','quick-shared',choices);
            toggle.type='button';
            const etaBand=eta(quoted);
            const name=route.raw?.device?t('기기에서 계산','On device'):t('같은 경로','Same route');
            const span=etaBand?Math.round(etaBand.low/60)+'–'+Math.round(etaBand.high/60):
                Math.max(1,Math.round((quoted?.seconds??route.durationSec)/60));
            toggle.textContent=name+' · '+span+t('분',' min')+' · '+NavigationUnits.distance(route.distanceMeters,{long:true});
            const sub=make('small','quick-mode-toggle',toggle);
            sub.textContent=t('세 가지 기준 모두 같은 길 · 기준 변경','All three use this route · Change preference');
            toggle.setAttribute('aria-expanded','false');
            toggle.onclick=()=>{
                const open=choices.classList.toggle('expanded');
                toggle.setAttribute('aria-expanded',String(open));
                sub.textContent=open?t('접기','Collapse'):t('세 가지 기준 모두 같은 길 · 기준 변경','All three use this route · Change preference');
            };
        }
        for(const key of modes){
            const item=data.routes[key];
            if(!item)continue;
            const b=make('button','quick-'+key,choices);
            b.type='button';
            b.setAttribute('aria-pressed',String(mode===key && DriveExperience.same(item,route)));
            const q=quote?.(item);
            b.textContent=labels[key]+' · '+Math.max(1,Math.round((q?.seconds??item.durationSec)/60))+t('분',' min');
            const metric=document.createElement('small');
            metric.textContent=key!=='fastest'&&DriveExperience.same(item,data.routes.fastest)
                ?t('최단과 동일','Same as fastest'):NavigationUnits.distance(item.distanceMeters,{long:true});
            if(q?.scenario&&!(key!=='fastest'&&DriveExperience.same(item,data.routes.fastest))){
                const span=Math.round(q.scenario.low/60)+'–'+Math.round(q.scenario.high/60);
                metric.textContent+=' · '+span+t('분',' min');
            }
            b.append(metric);
            b.onclick=()=>{
                const select=$('route-preference');
                select.value=key;
                select.dispatchEvent(new Event('change',{bubbles:true}));
            };
        }
        const trade=route.tradeoff;
        const timing=mode==='glareFree'?trade?.timingGlare:mode==='shade'?trade?.timingShade:null;
        const extra=(quoted?.seconds??route.durationSec)-(quote?.(data.routes.fastest)?.seconds??data.routes.fastest.durationSec);
        const speed=extra>0?t('우회 +','Detour +')+elapsed(extra):'';
        const stability=extra>0&&timing&&!data.enrichmentPending&&!(mode==='glareFree'&&trade?.glareCheck)?
            (timing.stable?t('통과 시각이 달라도 이득 예상','Benefit holds at both tested times'):
                t('통과 시각에 따라 이득 변동','Benefit varies with timing')):'';
        const origin=route.raw?.device&&!shared?t('기기에서 계산','On device'):'';
        info.textContent=estimate?[speed,estimate.why,t('눈부심 예상 ','Predicted glare ')+estimate.duration,stability,
            estimate.uncertain,origin].filter(Boolean).join(' · '):t('눈부심 분석 대기 중','Awaiting glare estimate');
        if(route.isNight&&route!==data.routes.fastest&&
            window.JourneyUpgrades?.preference?.(data.routes,mode,budget)===route&&route!==data.routes[mode]){
            const saved=data.routes.fastest.distanceMeters-route.distanceMeters;
            const benefit=saved>=500?NavigationUnits.distance(saved,{long:true})+t(' 단축',' shorter'):t('진출입 감소','Fewer ramps');
            info.textContent=[t('야간 추천','Night pick'),benefit,
                extra>0?t('최단시간 대비 +','vs fastest +')+elapsed(extra):'',origin].filter(Boolean).join(' · ');
        }
        info.setAttribute('aria-expanded','false');
        info.title=info.textContent;
    }
    translate();
    preferences();
    return {translate,warning,preview,trip,preferences,bindPull};
})();
