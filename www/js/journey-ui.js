/* Small recovery/measurement surfaces. All location choices require confirmation. */
(function(root){
    'use strict';
    const $=id=>document.getElementById(id),ko=()=>root.I18n.getLanguage().startsWith('ko'),t=(a,b)=>ko()?a:b;
    let schematic, heading, eta, status, statusTimer, cached, canDraw = false, fitText;
    const portrait = '(min-width:360px) and (max-width:900px) and (min-height:541px) and (orientation:portrait)';
    function init(){
        heading = document.createElement('div');
        heading.id = 'junction-heading';
        const distance = $('banner-dist');
        distance.before(heading);
        heading.append(distance, $('banner-desc'), $('banner-road'));
        schematic = document.createElement('div');
        schematic.id = 'junction-schematic';
        schematic.hidden = true;
        heading.append(schematic);
        if (root.ResizeObserver) new ResizeObserver(fitDiagram).observe(heading);
        root.matchMedia(portrait).addEventListener('change', fitDiagram);
        eta=document.createElement('p');eta.id='eta-evidence';eta.hidden=true;$('route-summary-box').append(eta);
        status=document.createElement('p');status.id='journey-request-status';status.hidden=true;status.setAttribute('role','status');$('drive-status-layer').append(status);
    }
    // Use the spare space on the right. The road name and turn distance keep their full natural layout.
    function fitDiagram() {
        schematic.hidden = true;
        if (!canDraw || !root.matchMedia(portrait).matches) return;
        const box = heading.getBoundingClientRect();
        if (box.height < 54) return;
        const range = document.createRange();
        for (const child of heading.children) {
            if (child === schematic || child.hidden || !child.textContent) continue;
            range.selectNodeContents(child);
            if (Array.from(range.getClientRects()).some(r => r.top < box.top + 80 && r.right > box.right - 104)) return;
        }
        schematic.hidden = false;
    }
    function svgNode(name, attributes) {
        const node = document.createElementNS('http://www.w3.org/2000/svg', name);
        for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
        return node;
    }
    function drawPath(svg, points, style, arrow = false) {
        svg.append(svgNode('polyline', {points: points.map(p => p.join(',')).join(' '), class: style}));
        if (!arrow) return;
        const end = points.at(-1);
        const from = points.slice(0, -1).reverse().find(p => Math.hypot(p[0]-end[0], p[1]-end[1]) >= 3);
        if (!from) return;
        const angle = Math.atan2(end[1]-from[1], end[0]-from[0]) * 180 / Math.PI;
        svg.append(svgNode('polyline', {points:'-5,-4 0,0 -5,4',class:style,transform:'translate('+end.join(' ')+') rotate('+angle+')'}));
    }
    function junction(route, turn, visible) {
        if (!schematic) return;
        if (!visible || !turn || !route?.analyzed?.coordinates?.length ||
            !(root.NavigationGuidance.complexTurn(turn) || turn.junction?.bearings?.length >= 3)) {
            canDraw = false;
            heading.classList.remove('with-diagram');
            schematic.hidden = true;
            fitText = null;
            return;
        }
        const model = root.NavigationGuidance.model(route), graph = root.RoadPack?.graph, language = root.I18n.getLanguage();
        const pass=!!(turn.ordinalReliable&&turn.distanceFromCar>turn.cue?.passGap+6&&turn.distanceFromCar<turn.cue?.passGap+45);
        if (!cached || cached.pass!==pass || cached.model !== model || cached.sequence !== turn.sequence || cached.at !== turn.progressMeters ||
            cached.graph !== graph || cached.language !== language) {
            const layout = root.JunctionPreview.layout(model, turn, graph);
            cached = {model, sequence:turn.sequence, at:turn.progressMeters, graph, language, pass, layout, kind:layout?.kind};
            schematic.replaceChildren();
            if (layout?.kind) {
                const label = layout.kind === 'chain' ? t('연속 회전 경로','Two successive turns') : t('교차로에서 선택한 경로','Selected route through the junction');
                const svg = svgNode('svg', {viewBox:'0 0 96 80',role:'img','aria-label':label + t(' · 실제 차로 위치를 표시하지 않습니다',' · schematic, not lane position')});
                if (layout.fork) svg.classList.add('simple-fork');
                for (const branch of layout.branches) drawPath(svg, branch, 'junction-arm');
                if (layout.successor.length) drawPath(svg, layout.successor, 'junction-next', true);
                drawPath(svg, layout.points, 'junction-outline', true);
                drawPath(svg, layout.points, 'junction-primary', true);
                cached.label=label;
                cached.dot=svgNode('circle',{r:5.4,class:'junction-vehicle'});
                svg.append(cached.dot);
                schematic.append(svg);
            }
            fitText = null;
        }
        // Move the dot even when geometry and text were reused from the last GPS fix.
        const pos=root.JunctionPreview.vehicle(cached.layout,turn.distanceFromCar);
        if(cached.dot){
            cached.dot.style.display=pos?'':'none';
            if(pos){
                cached.dot.setAttribute('cx',pos.x);
                cached.dot.setAttribute('cy',pos.y);
                cached.dot.classList.toggle('approaching',pos.approaching);
                cached.dot.parentNode.setAttribute('aria-label',cached.label+' · '+(pos.approaching?
                    t('교차로 개요 진입 전','Approaching diagram entry'):
                    t('흰 점은 경로상 현재 위치 · 차로 위치 아님','White dot shows route progress, not lane position')));
            }
        }
        canDraw = !!cached.kind;
        // Reserve space before measuring. Leave the full width for long street names.
        heading.classList.toggle('with-diagram',canDraw&&$('banner-road').textContent.length<=20);
        const signature = heading.textContent;
        if (signature !== fitText) {
            fitText = signature;
            fitDiagram();
        }
    }
    function etaEvidence(base,estimate,delay,active,scenario){
        if(!eta)return;const range=estimate?.range;eta.hidden=!active||(!range&&!scenario&&Math.abs(delay)<10);
        if(!range&&scenario){
            const minutes=Math.round(scenario.low/60)+'–'+Math.round(scenario.high/60);
            const pace=Math.abs(delay)<10?'':t(' · 최근 흐름 ',' · Pace ')+(delay>0?'+':'−')+
                Math.round(Math.abs(delay))+t('초',' s');
            eta.textContent=t('예상 범위 '+minutes+'분','Est. range '+minutes+' min')+pace+
                t(' · 실시간 교통 미반영',' · No live traffic');
            return;
        }
        const parts=[];
        if(range){const low=Math.max(1,Math.floor(base*range.lowFactor/60)),high=Math.max(low,Math.ceil(base*range.highFactor/60));parts.push(estimate.basis==='weekdays'?t(`평일 기록 예상 ${low}–${high}분`,`Weekday estimate ${low}–${high} min`):
            t(`같은 시간대 기록 ${range.count}회: ${low}–${high}분`,`Same-time history (${range.count} trips): ${low}–${high} min`));}
        if(delay<=-10)parts.push(t(`최근 진행 속도 반영 −${Math.round(-delay)}초`,`Recent pace −${Math.round(-delay)} s`));
        if(delay>=10)parts.push(t(`최근 지연 약 +${Math.round(delay)}초`,`Recent slowdown about +${Math.round(delay)} s`));
        eta.textContent=parts.join(' · ')+(parts.length?t(' · 실시간 교통 예측 아님',' · not a live traffic forecast'):'');
    }
    function requestState(value,reason){
        if(!status)return;clearTimeout(statusTimer);status.hidden=!value;
        status.textContent=value==='pending'?t('현재 위치에서 새 경로 확인 중…','Checking a new route from your position…'):value==='failed'?t('새 경로 확인 실패 · 연결 복구 후 다시 시도합니다','New route unavailable · retry after connectivity recovers'):value==='ready'?(reason==='forward-recovery'?t('초기 유턴을 피하는 경로로 갱신했습니다','Updated to a route avoiding an early U-turn'):t('새 경로로 안내합니다','Guidance updated')):'';
        if(value==='ready')statusTimer=setTimeout(()=>{status.hidden=true;},7000);
    }
    function searchRecovery(dropdown,input,options){
        const actions=document.createElement('div');actions.className='search-recovery-actions';
        const city=document.createElement('label');city.textContent=t('도시·주 또는 우편번호','City, state or postal code');const field=document.createElement('input');field.type='text';field.maxLength=100;field.placeholder=t('예: Brookline, MA','e.g. Brookline, MA');city.append(field);
        const submit=document.createElement('button');submit.type='button';submit.className='nav-btn secondary';submit.textContent=t('지역 추가해 검색','Search with area');submit.onclick=e=>{e.stopPropagation();if(!field.value.trim()){field.focus();return;}input.value=input.value.trim()+', '+field.value.trim();options.submit();};
        actions.append(city,submit);
        if(options.pin){const pin=document.createElement('button');pin.type='button';pin.className='nav-btn secondary';pin.textContent=t('지도에서 도착점 지정','Choose arrival pin on map');pin.onclick=e=>{e.stopPropagation();options.pin();};actions.append(pin);}
        if(options.recent){const recent=document.createElement('button');recent.type='button';recent.className='nav-btn secondary';recent.textContent=t('최근 선택한 주소 보기','Show recently selected addresses');recent.onclick=e=>{e.stopPropagation();options.recent();};actions.append(recent);}
        // Keep the existing listbox for results; action controls belong beside it.
        const previous=dropdown.parentElement.querySelector('.search-recovery-actions');previous?.remove();dropdown.after(actions);dropdown.parentElement.classList.add('search-recovery-active');
        return actions;
    }
    root.JourneyUI={init,junction,etaEvidence,requestState,searchRecovery};
})(window);
