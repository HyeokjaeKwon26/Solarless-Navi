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
    proxy('quick-rest','btn-find-shaded-rest',links);
    summary.prepend(choices);
    $('btn-map-start-nav').before(info,links);
    const banner=$('mobile-turn-banner');
    const free=proxy('free-destination','btn-header-home',banner);
    const strip=make('div','sun-warning',banner);
    strip.hidden=true;
    const reason=make('p','arrival-reason');
    $('arrival-val-score').parentElement.parentElement.after(reason);
    const home=proxy('home-rest','btn-find-shaded-rest');
    $('recent-history-group').before(home);
    const panel=$('sidebar-panel');
    panel.prepend($('settings-navigation'));
    const switcher=panel.querySelector('.settings-view-switch');
    const title=make('strong','settings-title');
    switcher.prepend(title);
    switcher.append($('btn-close-drawer'));
    const alerts=make('button','settings-go-alerts');
    alerts.className='settings-shortcut';
    $('settings-go-display').after(alerts);
    alerts.onclick=()=>$('alert-settings-title')?.scrollIntoView({block:'start'});
    panel.querySelector('.settings-shortcuts').addEventListener('click',event=>{
        for(const tab of panel.querySelectorAll('.settings-shortcut'))
            tab.setAttribute('aria-pressed',String(event.target===tab));
    });
    const back=make('button','search-return');
    back.type='button';
    $('search-modal-title').before(back);
    back.onclick=()=>{
        for(const id of ['origin-results','destination-results']) $(id).classList.remove('active');
        $('start-search-modal').classList.remove('editing-address');
    };
    const search=$('start-search-modal');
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
        banner.dataset.freeLabel=t('자유 주행 · 현재 위치','Free drive · Current location');
        title.textContent=t('설정','Settings');
        $('settings-basic').textContent=t('자주 쓰는 설정','Basic');
        $('settings-all').textContent=t('전체','All');
        $('settings-go-display').textContent=t('화면·지도','Display');
        alerts.textContent=t('알림','Alerts');
        $('settings-go-update').textContent=t('앱','App');
        $('btn-close-drawer').setAttribute('aria-label',t('설정 닫기','Close settings'));
        $('quick-compare').textContent=t('경로 비교','Compare');
        $('quick-time').textContent=t('출발 시각','Departure');
        $('quick-rest').textContent=t('그늘 쉼터','Shaded rest');
        home.textContent=t('그늘 쉼터 찾기','Find a shaded rest stop');
        free.textContent=t('목적지 설정','Set destination');
        if ($('search-model-heading')) $('search-model-heading').textContent=t('계산 방식','How it works');
        back.textContent=t('← 돌아가기','← Back');
    }
    function warning(risk,state,isFree){
        const strong=risk>.45;
        strip.hidden=!(AlertSettings.allows('glare','visual')&&(strong||state.uncertain));
        strip.classList.toggle('possible',!strong);
        const text=strip.hidden?'':strong?t('전방 눈부심 예상','Glare predicted')
            :state.side?t('낮은 해 · 측면 눈부심 가능','Low sun · possible side glare')
            :state.edge?t('그늘 경계 · 눈부심 가능','Shade boundary · possible glare')
            :t('눈부심 가능 · 차폐/기상 미확인','Possible glare · shade/weather unverified');
        if(strip.textContent!==text)strip.textContent=text;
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
        else if(mode==='glareFree' && same) why=RoutePresentation.fallbackText(
            ShadowRouter.glareAlternativeReason(data.routes,base,budget), I18n.getLanguage());
        else if(gained!==null && Math.abs(gained)>=1) why=t('최단시간 대비 ','vs fastest ')+(gained>0?'−':'+')+elapsed(Math.abs(gained));
        else if(same) why=t('최단시간과 같은 경로','Same as fastest');
        const uncertain=timeline.uncertainSeconds>0?t('가능성만 추정 ','Possible only ')+elapsed(timeline.uncertainSeconds):'';
        return {duration:elapsed(timeline.strongSeconds),why,uncertain};
    }
    function trip(route,data,mode,budget){
        const estimate=explain(route,data,mode,budget);
        if(data?.routes?.[mode] && !DriveExperience.same(route,data.routes[mode]))
            $('arrival-val-mode').textContent=t('직접 선택한 경로','Selected alternative');
        const value=$('arrival-val-score');
        value.dataset.hasEstimate='1';
        value.textContent=estimate?.duration||t('자료 없음','Unavailable');
        reason.textContent=[estimate?.why,estimate?.uncertain,t('마지막 안내 경로의 예측값입니다. 실제 눈부심은 측정하지 않았습니다.','Last route estimate. Actual glare was not measured.')].filter(Boolean).join(' · ');
    }
    function preview(route,data,mode,budget){
        const show=!!(route && data?.routes?.fastest);
        document.body.classList.toggle('route-ready',show);
        choices.replaceChildren();
        if(!show)return;
        const labels={fastest:t('최단','Fastest'),glareFree:t('역광 회피','Less glare'),shade:t('그늘','Shade'),simple:t('편한 길','Fewer turns')};
        for(const key of ['fastest','glareFree',mode==='simple'?'simple':'shade']){
            const item=data.routes[key];
            if(!item)continue;
            const b=make('button','quick-'+key,choices);
            b.type='button';
            b.setAttribute('aria-pressed',String(mode===key && DriveExperience.same(item,route)));
            b.textContent=labels[key]+' · '+Math.max(1,Math.round(item.durationSec/60))+t('분',' min');
            const metric=document.createElement('small');
            metric.textContent=key!=='fastest'&&DriveExperience.same(item,data.routes.fastest)
                ?t('최단과 동일','Same as fastest'):NavigationUnits.distance(item.distanceMeters,{long:true});
            b.append(metric);
            b.onclick=()=>{
                const select=$('route-preference');
                select.value=key;
                select.dispatchEvent(new Event('change',{bubbles:true}));
            };
        }
        const estimate=explain(route,data,mode,budget);
        info.textContent=estimate?[t('눈부심 예상 ','Predicted glare ')+estimate.duration,estimate.why,estimate.uncertain].filter(Boolean).join(' · '):t('눈부심 분석 대기 중','Awaiting glare estimate');
        info.setAttribute('aria-expanded','false');
        info.title=info.textContent;
    }
    translate();
    preferences();
    return {translate,warning,preview,trip,preferences};
})();
