(function (root) {
    'use strict';
    let modal, map, trigger, refresh, cancelComparison, observer;
    const t = (ko, en) => root.I18n.getLanguage().startsWith('ko') ? ko : en;
    const duration = seconds => root.RoutePresentation.elapsedLabel(seconds, root.I18n.getLanguage());
    const travel = route => root.JourneyUpgrades.seconds(route);

    const timeLabel=date=>date.toLocaleTimeString(t('ko-KR','en-US'),{hour:'numeric',minute:'2-digit',hour12:true});
    function close() {
        if (!modal) return;
        cancelComparison?.();
        cancelComparison = null;
        observer?.disconnect();
        observer = null;
        map.remove();
        modal.remove();
        map = modal = refresh = null;
        trigger?.focus();
    }

    function paintTimeline(canvas, timeline) {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (const sample of timeline.samples) {
            if (!sample.high && !sample.source) continue;
            const start = sample.start / timeline.total * canvas.width;
            const width = (sample.end - sample.start) / timeline.total * canvas.width;
            const colors=root.RoutePresentation.colors;
            ctx.fillStyle = sample.source ? root.RoutePresentation.screenedColor : sample.uncertain ? colors.uncertain : colors.glare;
            ctx.fillRect(start, 0, Math.max(1, width), canvas.height);
        }
        // Match the dashed map legend for intervals missing weather or shade.
        for (const sample of timeline.samples) {
            if (!sample.uncertain) continue;
            const start = sample.start / timeline.total * canvas.width;
            const end = sample.end / timeline.total * canvas.width;
            for (let x = Math.ceil(start / 16) * 16; x < end; x += 16) {
                ctx.clearRect(x, 0, Math.min(6, end - x), canvas.height);
            }
        }
    }

    function planControls(el,dialog,planner,compute,cancel,resume) {
        const open=el('plan-open'),panel=el('trip-planner'),back=el('plan-back');
        const list=el('plan-list'),status=el('plan-status'),method=el('plan-method');
        const limits=el('plan-limits'), heading=el('route-compare-title'), originalTitle=heading.textContent;
        let allowance=15,entries=[],finished=false;
        const clock=(start,seconds)=>{
            const date=new Date(start+seconds*1000);
            const day=date.toDateString()===new Date(start).toDateString()?'':t(' 다음 날',' +1 day');
            return timeLabel(date)+day;
        };
        function leave(choice) {
            cancel();
            panel.hidden=true;
            heading.textContent=originalTitle;
            dialog.classList.remove('planning');
            dialog.scrollTop=0;
            if (choice) planner.preview(choice);
            else { resume(); open.focus({preventScroll:true}); }
        }
        function card(option,label,base,recommended) {
            const button=document.createElement('button');
            button.className='plan-card'+(recommended?' recommended':'');
            const add=(tag,cls,value)=>{
                const child=document.createElement(tag);
                child.className=cls;
                child.textContent=value;
                button.append(child);
                return child;
            };
            const {index,row,route,result}=option, start=result.startTimestamp;
            const from=clock(start,row.minutes*60), to=clock(start,row.minutes*60+travel(route));
            const routeName=option.base?t('최단시간','Fastest'):t('경로 ','Route ')+(index+1);
            add('strong','plan-label',label+' · '+routeName);
            add('span','plan-arrow','›').setAttribute('aria-hidden','true');
            const steps=r=>r.routeSteps?.length?r.routeSteps:(r.raw?.legs||[]).flatMap(leg=>leg.steps||[]);
            const shared=new Set(option.base?[]:steps(base.route).map(s=>s.name));
            const roads=new Map();
            for (const step of steps(route)) {
                if (step.name && step.distance>0 && !shared.has(step.name))
                    roads.set(step.name,(roads.get(step.name)||0)+step.distance);
            }
            const via=[...roads].sort((a,b)=>b[1]-a[1])[0]?.[0];
            if (via) add('span','plan-road',t(via+' 경유','Via '+via));
            add('span','plan-time',from+' → '+to);
            add('span','plan-glare',t('눈부심 ','Glare ')+duration(row.strong));
            const bar=add('span','plan-bar','');
            bar.style.setProperty('--exposure',(base.row.strong?100*row.strong/base.row.strong:0)+'%');
            bar.setAttribute('aria-hidden','true');
            const details=[t('주행 ','Drive ')+duration(travel(route)),t('최장 연속 ','Longest ')+duration(row.longest)];
            if (row.minutes) details.unshift(t('대기 ','Wait ')+duration(row.minutes*60));
            if (option!==base) details.push(t('도착 +','Arrival +')+duration(option.delay));
            add('span','plan-detail',details.join(' · '));
            button.onclick=()=>leave({...option,reference:base.row.strong,deadline:start+(travel(base.route)+allowance*60)*1000});
            list.append(button);
        }
        function render() {
            const {baseline,groups,detourMinutes}=planner.context();
            const capLabel=duration(detourMinutes*60);
            const deadline=clock(baseline.analyzed.startTimestamp,travel(baseline)+allowance*60);
            el('plan-deadline').textContent=t(deadline+'까지 도착 · 대기와 우회 포함 · 주행 우회 최대 '+capLabel,
                'Arrive by '+deadline+' including wait · Driving detour up to '+capLabel);
            if (!finished) return;
            list.replaceChildren();
            const plan=root.DepartureWindow.choices(entries,allowance);
            if (!plan || plan.routes<2) {
                status.textContent=t('같은 조건으로 비교할 수 있는 경로가 부족합니다.','Too few routes with comparable data.');
                method.textContent=t('우회 한도, 통제 도로, 분석 시각과 예보 조건을 확인했습니다. 각 경로는 지도에서 따로 볼 수 있습니다.',
                    'Detour limits, closures, time and forecast coverage are checked. Preview each route on the map.');
                return;
            }
            const {base,immediate,pick,count,routes,shaded}=plan;
            const saved=duration(base.row.strong-pick.row.strong);
            status.textContent=pick===base ? t('최단시간 경로보다 뚜렷하게 유리한 조합이 없습니다.','No clear gain over the fastest start.')
                : t('강한 눈부심 '+saved+' 감소 예상','Predicted strong glare down by '+saved);
            if (pick!==base) card(pick,pick.i?t('눈부심 우선','Less glare'):t('바로 출발 추천','Leave now'),base,true);
            if(plan.earlier)card(plan.earlier,t('더 일찍 도착','Earlier arrival'),base,false);
            if (immediate!==pick && immediate!==base) card(immediate,t('바로 출발','Leave now'),base,false);
            card(base,t('기준','Reference'),base,false);
            const scope=t(groups.length+'개 중 '+routes+'개 경로 · '+count+'개 조합',
                routes+' of '+groups.length+' routes · '+count+' combinations');
            const model=(base.result.forecast?t('예보 반영','Forecast'):t('맑은 하늘 가정','Clear sky'))+
                (shaded?t(' · 건물·지형 반영',' · Buildings and terrain'):t(' · 건물·지형 미반영',' · No building or terrain shade'));
            method.textContent=scope+' · '+model+t(' · 주행 시간 고정. 카드를 누르면 지도에서 미리 봅니다. 안내 경로는 바뀌지 않습니다.',
                ' · Fixed driving time. Tap to preview on the map. Guidance stays unchanged.');
        }
        function run() {
            cancel();
            finished=false;
            list.replaceChildren();
            method.textContent='';
            const {groups,baseline,detourMinutes}=planner.context();
            entries=root.DepartureWindow.candidates(groups,baseline,detourMinutes);
            render();
            const started=Date.now();
            function next(i) {
                if (i>=entries.length || (i && !entries[0].result) || Date.now()-started>25000) {
                    finished=true;
                    render();
                    return;
                }
                const entry=entries[i], r=entry.route;
                status.textContent=t('경로별 출발 시각 계산 중 ','Comparing starts ')+(i+1)+' / '+entries.length;
                compute(r.analyzed,r.departureTiles,result=>{ entry.result=result; next(i+1); });
            }
            next(0);
        }
        limits.onclick=e=>{
            const button=e.target.closest('button');
            if (!button) return;
            allowance=Number(button.value);
            for (const b of limits.children) b.setAttribute('aria-pressed',String(b===button));
            render();
        };
        open.onclick=()=>{
            panel.hidden=false;
            heading.textContent=t('경로와 출발 시각','Routes and departures');
            dialog.classList.add('planning');
            dialog.scrollTop=0;
            back.focus();
            run();
        };
        back.onclick=()=>leave();
        return {refresh() {
            open.hidden=planner.context().groups.length<2;
            if (panel.hidden) return false;
            run();
            return true;
        }};
    }

    function departureControls(el, renderGlare, resize, planner) {
        const toggle=el('departure-toggle'), section=el('departure-window'), results=el('departure-results');
        const status=el('departure-status'), bars=el('departure-bars'), pick=el('departure-pick');
        const limit=el('departure-limit'), suggest=el('departure-suggest');
        const dialog=el('route-compare-select').closest('.map-review-card');
        const cache=new WeakMap();
        let analysis, worker, timeout, data, selected=0, frame, tripSeconds, tiles, preview, reference;
        const clock=ms=>timeLabel(new Date(ms));
        function cancel() {
            clearTimeout(timeout);
            cancelAnimationFrame(frame);
            worker?.terminate();
            worker=null;
        }
        function showSlot() {
            const row=data.rows[Number(pick.value)];
            selected=row.minutes;
            const at=data.startTimestamp+selected*60000;
            const time=clock(at);
            const arrival=at+tripSeconds*1000;
            const tomorrow=new Date(arrival).toDateString()!==new Date(data.startTimestamp).toDateString();
            el('departure-arrival').textContent=t('도착 예상 ','Arrive ')+clock(arrival)+(tomorrow?t(' (다음 날)',' (+1 day)'):'');
            const label=t(time+' 출발', 'Depart '+time)+(selected?' (+'+duration(selected*60)+')':'');
            const saved=(reference??data.rows[0].strong)-row.strong;
            el('departure-time').textContent=label;
            el('departure-benefit').textContent=Math.abs(saved)<.5 ? t('기준과 동일','Same as start')
                : (reference!=null?t('최단시간 대비 눈부심 ','Glare vs fastest '):t('눈부심 ','Glare '))+
                    (saved>0?'−':'+')+duration(Math.abs(saved));
            pick.setAttribute('aria-valuetext',label+' · '+t('눈부심 예상 ','Glare potential ')+duration(row.strong));
            [...bars.children].forEach((bar,i)=>bar.classList.toggle('current',i===Number(pick.value)));
            const removed=row.openStrong-row.strong;
            const note=el('departure-coverage');
            note.hidden=!row.checked && !(row.strong && data.rows.some(r=>r.checked));
            if (!note.hidden && !row.checked) note.textContent=t('이 시각은 차폐 자료 부족','No shade data for this time');
            if (row.checked) {
                note.textContent=removed<.01 ? t('확인한 구간에서 차폐 효과 없음','No shielding found in checked stretches')
                    : t('건물·지형 반영 전 ','Before shade ')+duration(row.openStrong)+' → '+duration(row.strong);
                if (row.checked<row.openStrong-.01) note.textContent+=t(' · 일부 구간만 분석',' · Partial coverage');
            }
            renderGlare(row.high,undefined,row.shield);
        }
        function updateSuggestion() {
            const best=root.DepartureWindow.recommend(data.rows,Number(limit.value));
            const row=data.rows[best], saved=data.rows[0].strong-row.strong;
            suggest.textContent=worker ? t('추천 계산 중…','Comparing…')
                : best ? t('추천 ','Try ')+clock(data.startTimestamp+row.minutes*60000)+' · −'+duration(saved)
                : t('범위 내 추천 없음','No later start suggested');
            suggest.disabled=!best || !!worker;
            suggest.onclick=()=>{ pick.value=best; showSlot(); };
        }
        function display(result, pending=false) {
            if (!pending) cancel();
            data=result;
            results.hidden=false;
            status.textContent=pending?t('저장된 지도에서 그림자 계산 중…','Checking shadows on saved maps…'):'';
            el('route-compare-summary').hidden=true;
            el('departure-arrival').hidden=false;
            const {rows,startTimestamp,forecast}=data;
            pick.max=rows.length-1;
            pick.value=Math.round(selected/rows[1].minutes);
            const max=Math.max(1,...rows.map(row=>row.openStrong??row.strong));
            bars.replaceChildren(...rows.map(row=>{
                const bar=document.createElement('span');
                bar.style.left=(row.minutes/60*100)+'%';
                const before=row.openStrong??row.strong;
                bar.style.height=Math.max(4,before/max*100)+'%';
                if (!before) bar.className='no-glare';
                if (before>row.strong) bar.style.setProperty('--unblocked',row.strong/before*100+'%');
                return bar;
            }));
            el('departure-start').textContent=clock(startTimestamp);
            const checked=rows.some(row=>row.checked);
            el('departure-method').textContent=(checked ? t('노랑은 눈부심 가능 · 청록은 건물·지형에 가릴 것으로 예상',
                'Yellow: possible glare · Teal: likely blocked by buildings or terrain')
                : t('막대는 눈부심 예상 시간 · 건물·지형 차폐 미반영','Glare duration · No building or terrain shade'))+
                (forecast?t(' · 예보 반영',' · Forecast'):t(' · 맑은 하늘 가정',' · Clear sky'))+
                t(' · 기기 시각 · 주행 시간 고정',' · Device time · Fixed trip time');
            updateSuggestion();
            showSlot();
        }
        function fail() {
            cancel();
            if (preview) { display(preview); return; }
            status.textContent=t('시간별 분석을 완료하지 못했습니다. 원래 경로를 표시합니다.',
                'Departure comparison unavailable. Showing original route.');
        }
        function start(choice) {
            cancel();
            preview=null;
            results.hidden=true;
            el('route-compare-summary').hidden=false;
            el('departure-arrival').hidden=true;
            data=null;
            reference=choice?.reference;
            dialog.classList.toggle('plan-preview',!!choice);
            if (choice) {
                selected=choice.row.minutes;
                display(choice.result);
                return;
            }
            status.textContent=t('출발 시각별 눈부심 계산 중','Comparing departure times');
            compute(analysis,tiles,result=>{
                if (!result) { fail(); return; }
                preview=null;
                display(result);
            },msg=>{
                if (msg.preview) {
                    preview=msg.preview;
                    display(preview,true);
                } else status.textContent=t('계산 중 ','Calculating ')+msg.done+'/'+msg.total;
            });
        }
        // A comparison shares the single-route cache and never starts concurrent
        // scene workers. Termination drops late messages from any earlier trip.
        function compute(target,references,done,progress) {
            const cached=cache.get(target);
            if (cached && cached.tiles===references) { done(cached.result); return; }
            const finish=result=>{
                cancel();
                if (result) cache.set(target,{tiles:references,result});
                done(result);
            };
            try {
                const input=root.DepartureWindow.prepare(target,references);
                if (!input) { finish(null); return; }
                const task=worker=new Worker('js/departure-window.js');
                const failed=()=>{ if (task===worker) finish(null); };
                task.onmessage=event=>{
                    if (task!==worker) return;
                    const msg=event.data;
                    if (msg.failed) { failed(); return; }
                    if (msg.result) { finish(msg.result); return; }
                    if (msg.preview) {
                        clearTimeout(timeout);
                        timeout=setTimeout(failed,6500);
                    }
                    progress?.(msg);
                };
                task.onerror=event=>{ event.preventDefault(); failed(); };
                timeout=setTimeout(failed,20000);
                task.postMessage(input);
            } catch { finish(null); }
        }
        toggle.onclick=()=>{
            const open=section.hidden;
            section.hidden=!open;
            toggle.setAttribute('aria-expanded',String(open));
            toggle.setAttribute('aria-pressed',String(open));
            el('route-tab').setAttribute('aria-pressed',String(!open));
            dialog.classList.toggle('comparing-departures',open);
            el('compare-details').hidden=open;
            if (open) start();
            else {
                cancel();
                dialog.classList.remove('plan-preview');
                el('route-compare-summary').hidden=false;
                el('departure-arrival').hidden=true;
                renderGlare(null);
            }
            resize();
        };
        pick.oninput=()=>{
            selected=data.rows[Number(pick.value)].minutes;
            cancelAnimationFrame(frame);
            frame=requestAnimationFrame(showSlot);
        };
        limit.onchange=updateSuggestion;
        const plans=planControls(el,dialog,planner,compute,cancel,()=>start());
        return {cancel,minutes:()=>section.hidden||!data?0:selected,update(next,keep,seconds,references,choice) {
            tiles=references;
            if (!keep || next.startTimestamp!==analysis?.startTimestamp) selected=0;
            tripSeconds=seconds;
            analysis=next;
            toggle.disabled=!Number.isFinite(next.startTimestamp) || !next.segments?.length;
            if (plans.refresh()) return;
            if (!section.hidden) { toggle.disabled=false; start(choice); }
        }};
    }

    function show(routes, baseline, selected, compareTimes=false, detourMinutes=5, actions=null) {
        close();
        if (!routes?.length || !baseline?.analyzed?.coordinates?.length) return;
        trigger = document.activeElement;
        modal = document.createElement('div');
        modal.id = 'route-compare-modal';
        modal.className = 'map-review-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'route-compare-title');
        modal.innerHTML = `
            <section class="map-review-card">
                <header class="compare-heading">
                    <h3 id="route-compare-title"><i class="fa-solid fa-route" aria-hidden="true"></i>${t('경로별 눈부심 비교','Compare route glare')}</h3>
                    <button id="route-compare-close" aria-label="${t('닫기','Close')}">×</button>
                </header>
                <section id="trip-planner" hidden>
                    <button id="plan-back">‹ ${t('지도로 돌아가기','Back to map')}</button>
                    <h4>${t('도착이 얼마나 늦어져도 될까요?','How much later could you arrive?')}</h4>
                    <div id="plan-limits" role="group" aria-label="${t('도착 여유','Arrival flexibility')}">
                        ${[5,10,15,30,60].map(n=>`<button value="${n}" aria-pressed="${n===15}">+${n}${t('분',' min')}</button>`).join('')}
                    </div>
                    <p id="plan-deadline"></p>
                    <p id="plan-status" role="status"></p>
                    <div id="plan-list"></div>
                    <p id="plan-method"></p>
                </section>
                <button id="flex-offer" type="button" hidden></button>
                <div id="compare-tabs" role="group" aria-labelledby="route-compare-title"><button id="route-tab" aria-pressed="true">${t('경로 비교','Routes')}</button></div>
                <div id="compare-cards" role="group" aria-labelledby="route-tab"></div>
                <select id="route-compare-select" aria-labelledby="route-compare-title"></select>
                <div class="compare-mode">
                    <p id="route-compare-summary" role="status"></p>
                    <span id="departure-arrival" hidden></span>
                    <button id="departure-toggle" aria-pressed="false" aria-expanded="false" aria-controls="departure-window">${t('출발 시각 비교','Compare departures')}</button>
                </div>
                <section id="departure-window" hidden>
                    <button id="plan-open" hidden>${t('경로와 출발 시각 함께 비교','Compare routes and departure times')} ›</button>
                    <div id="departure-status" role="status"></div>
                    <div id="departure-results" hidden>
                        <div class="departure-caption">
                            <output id="departure-time" for="departure-pick"></output>
                            <span id="departure-benefit"></span>
                        </div>
                        <div class="departure-chart">
                            <div id="departure-bars" aria-hidden="true"></div>
                            <input type="range" id="departure-pick" min="0" step="1" value="0" aria-label="${t('출발 시각별 강한 눈부심 예상 시간','Strong glare potential by departure time')}">
                        </div>
                        <div class="departure-axis" aria-hidden="true"><span id="departure-start"></span><span>+30${t('분',' min')}</span><span>+60${t('분',' min')}</span></div>
                        <div class="departure-options">
                            <select id="departure-limit" aria-label="${t('출발을 늦출 수 있는 시간','Maximum wait')}">
                                ${[15,30,60].map(n=>`<option value="${n}">${t('최대 '+n+'분','Up to '+n+' min')}</option>`).join('')}
                            </select>
                            <button id="departure-suggest"></button>
                        </div>
                        <p id="departure-method"></p>
                        <p id="departure-coverage" hidden></p>
                    </div>
                </section>
                <div id="route-compare-map"></div>
                <div id="comparison-action" hidden>
                    <button id="compare-start" type="button"></button>
                    <div id="compare-status" role="status"></div>
                </div>
                <section id="glare-review">
                    <div id="glare-total"></div>
                    <div class="glare-track">
                        <canvas width="1000" height="16" aria-hidden="true"></canvas>
                        <input id="glare-scrubber" type="range" min="0" step="any" aria-label="${t('출발 후 경과 시간','Time after departure')}">
                    </div>
                    <output id="glare-position" for="glare-scrubber"></output>
                    <div class="glare-actions">
                        <button id="glare-longest"></button>
                        <button id="glare-screened" hidden></button>
                        <button id="glare-overview">${t('경로 전체','Full route')}</button>
                    </div>
                </section>
                <div class="compare-key">
                    <span class="key-glare">${t('강한 눈부심 예상','Strong glare predicted')}</span>
                    <span class="key-possible">${t('눈부심 가능 · 기상 또는 차폐 자료 부족','Possible glare · limited weather or shade data')}</span>
                    <span class="key-base">${t('최단시간','Fastest')}</span>
                    <span class="key-other">${t('다른 경로','Alternative')}</span>
                </div>
                <p id="compare-details"></p>
            </section>`;
        document.body.append(modal);
        const el = id => modal.querySelector('#' + id);
        const select = el('route-compare-select'), slider = el('glare-scrubber');
        const tab=el('route-tab'), timeTab=el('departure-toggle');
        el('compare-tabs').append(timeTab);
        el('compare-tabs').after(el('flex-offer'));
        const overviewMap=el('route-compare-map');
        const overviewSlot=document.createComment('map during departure comparison');
        overviewMap.before(overviewSlot);
        el('compare-tabs').before(overviewMap);
        // The time scrubber stays adjacent to the same Leaflet instance when switching tabs.
        timeTab.addEventListener('click',()=>queueMicrotask(()=>{
            if(!modal)return;
            if(timeTab.getAttribute('aria-expanded')==='true')overviewSlot.after(overviewMap);
            else el('compare-tabs').before(overviewMap);
            resize();
        }));
        modal.querySelector('.map-review-card').append(el('comparison-action'));
        tab.onclick=()=>{if(!el('departure-window').hidden)timeTab.click();};
        const longest = el('glare-longest'), overview = el('glare-overview');
        const panel = el('glare-review'), track = panel.querySelector('canvas');
        el('route-compare-close').onclick = close;
        modal.addEventListener('keydown', event => {
            if (event.key === 'Escape') { close(); return; }
            if (event.key !== 'Tab') return;
            const all = [...modal.querySelectorAll('button,select,input,a[href]')].filter(item => item.offsetWidth && !item.disabled);
            const at = all.indexOf(document.activeElement);
            event.preventDefault();
            all[(at + (event.shiftKey ? -1 : 1) + all.length) % all.length].focus();
        });
        map = root.L.map(el('route-compare-map'), {zoomControl:false}).setView([0,0], 2);
        root.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom:19, attribution:'© OpenStreetMap contributors'
        }).addTo(map);
        const layer = root.L.featureGroup().addTo(map);
        const highlights = root.L.featureGroup().addTo(map);
        let groups, route, timeline, marker, manualChoice = false;
        const points = coords => coords.map(p => [p[1],p[0]]);
        let overviewActive=true;
        // Project a small sample after fitting. Never label two overlapping corridors as separate roads.
        const captions=root.L.layerGroup().addTo(map);
        let paths=[];
        function labelPaths(){
            captions.clearLayers();
            if(!overviewActive||!modal||timeTab.getAttribute('aria-expanded')==='true'||paths.length!==2)return;
            const size=map.getSize(),taken=[];
            const samples=paths.map(({latlngs})=>Array.from({length:25},(_,i)=>{
                const coord=latlngs[Math.round((latlngs.length-1)*i/24)];
                return {coord,...map.latLngToContainerPoint(coord)};
            }));
            paths.forEach(({r,color},i)=>{
                const minutes=Math.round((actions?.quote?.(r)?.seconds??travel(r))/60)+t('분',' min');
                const text=minutes+' · '+root.NavigationUnits.distance(r.distanceMeters,{long:true});
                const half=Math.max(57,text.length*4.8);
                const candidates=samples[i].slice(3,-3).filter(p=>p.x>=half&&p.x+half<=size.x&&p.y>41&&p.y<size.y-24&&
                    !taken.some(q=>Math.abs(q.x-p.x)<q.half+half&&Math.abs(q.y-p.y)<46));
                const score=p=>Math.min(...samples[1-i].map(q=>Math.hypot(q.x-p.x,q.y-p.y)));
                const best=candidates.sort((a,b)=>score(b)-score(a))[0];
                if(!best||score(best)<32)return;
                taken.push({...best,half});
                const label=document.createElement('span');
                label.style.backgroundColor=color;label.textContent=text;
                root.L.tooltip({permanent:true,direction:'top',className:'route-eta-flag',opacity:1,interactive:false})
                    .setLatLng(best.coord).setContent(label).addTo(captions);
            });
        }
        const fit = bounds => map.fitBounds(bounds, {padding:[24,24],maxZoom:17,animate:false});
        function resize() {
            if (!modal || !el('trip-planner').hidden) return;
            map.invalidateSize({animate:false});
            if (overviewActive && layer.getLayers().length) fit(layer.getBounds());
            labelPaths();
        }
        map.on('dragstart',()=>{overviewActive=false;captions.clearLayers();});
        map.on('zoomstart',event=>{if(event.originalEvent){overviewActive=false;captions.clearLayers();}});
        if (root.ResizeObserver) {
            observer=new ResizeObserver(resize);
            observer.observe(el('route-compare-map'));
        }

        function seek(seconds, follow) {
            const sample = root.RoutePresentation.sampleAt(timeline, seconds);
            if (!sample) return;
            const {p1,p2} = route.analyzed.segments[sample.index];
            const location = p1.map((n,i) => n + (p2[i] - n) * sample.fraction);
            const road = root.NavigationGuidance.roadAt(route, {isSnapped:true,
                segmentIndex:route.analyzed.segments[sample.index].geometryIndex ?? sample.index});
            const condition = sample.source===3 ? t('건물·지형 차폐 예상','Building and terrain shade likely')
                : sample.source===1 ? t('건물 차폐 예상','Building shade likely')
                : sample.source===2 ? t('지형 차폐 예상','Terrain shade likely')
                : sample.uncertain ? t('눈부심 가능 · 자료 제한','Possible glare · limited data')
                : sample.high ? t('강한 눈부심 예상','Strong glare predicted') : t('강한 눈부심 예측 없음','No strong glare predicted');
            const label = [t('출발 후 ','After ') + duration(seconds), road?.name || road?.ref, condition].filter(Boolean).join(' · ');
            el('glare-position').textContent = label;
            slider.value = seconds;
            slider.setAttribute('aria-valuetext', label);
            if (!marker) {
                marker = root.L.circleMarker(location, {radius:7,color:'#fff',weight:3,fillOpacity:1,interactive:false}).addTo(highlights);
            }
            marker.setLatLng(location).setStyle({fillColor:sample.source ? root.RoutePresentation.screenedColor
                : sample.high ? (sample.uncertain ? '#eab308' : '#f59e0b') : '#0284c7'});
            if (follow && !map.getBounds().pad(-.12).contains(location)) map.panTo(location,{animate:false});
        }
        slider.oninput = () => {captions.clearLayers();seek(Number(slider.value), true);};
        overview.onclick = () => { overviewActive=true; fit(layer.getBounds());labelPaths(); };
        function focusRun(run) {
            if (!run) return;
            overviewActive=false;
            captions.clearLayers();
            const segments = route.analyzed.segments.slice(run.first, run.last + 1);
            fit(root.L.latLngBounds([segments[0].p1, ...segments.map(s => s.p2)]));
            seek(run.start, false);
        }
        longest.onclick = () => focusRun(timeline.longest);
        const screened=el('glare-screened');
        let nextRun=0;
        screened.onclick=()=>{
            const runs=timeline.screenedRuns;
            if (!runs.length) return;
            const run=runs[nextRun];
            focusRun(run);
            el('glare-position').textContent+=' · '+duration(run.seconds);
            screened.textContent=t('차폐 ','Shade ')+(nextRun+1)+' / '+runs.length;
            nextRun=(nextRun+1)%runs.length;
        };

        let deadline,starting=false;
        const go=el('compare-start'),notice=el('compare-status');
        go.onclick=async()=>{
            if(starting||!actions)return;
            const snapshot=route, current=modal, time=route.analyzed.startTimestamp+departures.minutes()*60000;
            const active=()=>modal===current&&route===snapshot&&el('trip-planner').hidden&&time===route.analyzed.startTimestamp+departures.minutes()*60000;
            starting=true;
            go.disabled=true;
            notice.textContent=t('출발 위치와 경로 확인 중…','Checking origin and route…');
            try{
                const message=await actions.start(snapshot,baseline,time,deadline,active);
                if(active())notice.textContent=message;
            }catch{if(active())notice.textContent=t('경로를 확인할 수 없습니다. 다시 시도해 주세요.','Cannot verify route. Try again.');}
            finally{starting=false;if(modal===current)go.disabled=!root.JourneyUpgrades.canChoose(baseline,route,detourMinutes);}
        };
        function draw(keepPosition = false,choice) {
            const previousId = route?.id;
            const elapsed = Number(slider.value);
            route = groups[Number(select.value)]?.route;
            for(const b of el('compare-cards').children)b.setAttribute('aria-pressed',String(b.value===select.value));
            if (!route) return;
            deadline=choice?.deadline;
            const baselineEta=actions?.quote?.(baseline) || {seconds:travel(baseline)};
            const selectedEta=actions?.quote?.(route) || {seconds:travel(route)};
            const personal=baselineEta.personal || selectedEta.personal;
            const delta=selectedEta.seconds-baselineEta.seconds;
            el('comparison-action').hidden=!actions;
            if(actions){
                const extra=Math.max(travel(route)-travel(baseline),delta)-detourMinutes*60;
                const eligible=root.JourneyUpgrades.canChoose(baseline,route,detourMinutes,delta);
                go.disabled=starting||!eligible;
                go.textContent=t('이 경로로 지금 안내','Start this route now');
                notice.textContent=!eligible?t('우회 한도 밖의 경로입니다.','Outside your detour range.'):
                    extra>0?t('이번에만 한도 초과 +','One trip only · over limit +')+duration(extra):'';
            }
            const keep = keepPosition && previousId === route.id;
            layer.clearLayers();
            paths=[];
            const fastest=groups.find(g=>g.members.some(m=>m.id===baseline.id));
            const other=(fastest?.route===route?groups.find(g=>g.route!==route):fastest)?.route;
            const addPath=(r,selected)=>{
                const latlngs=points(r.analyzed.coordinates);
                const color=r===fastest?.route?'#124ee2':'#00796e';
                if(latlngs.length)paths.push({r,color,latlngs});
                root.L.polyline(latlngs,{color:'#fff',weight:selected?11:9,interactive:false}).addTo(layer);
                root.L.polyline(latlngs,{color,weight:selected?7:5,interactive:false}).addTo(layer);
            };
            if(other)addPath(other,false);
            addPath(route,true);
            const end=route.analyzed.coordinates.at(-1);
            if(end)root.L.circleMarker([end[1],end[0]],{radius:7,color:'white',weight:3,fillColor:'#102239',fillOpacity:1}).addTo(layer);
            for(const [i,b] of Array.from(el('compare-cards').children).entries()){
                b.classList.toggle('map-alternative',groups[i].route===other);
            }
            const value = root.JourneyPolicy.solarTradeoff(baseline,route);
            const time = (delta > 0 ? '+' : delta < 0 ? '−' : '') + duration(Math.abs(delta));
            el('route-compare-summary').textContent = (personal?t('내 기록 예상시간 · 기준 대비 ','Personal ETA vs baseline '):
                t('최단시간 대비 ','Time vs baseline ')) + time;
            if(other&&route===fastest?.route){
                const extra=(actions?.quote?.(other)?.seconds??travel(other))-selectedEta.seconds;
                el('route-compare-summary').textContent=(personal?t('내 기록 기준 · ','Personal ETA · '):'')+
                    (extra===0?t('두 경로의 예상 시간이 같습니다.','Both routes have the same ETA.'):
                    t('다른 경로는 ','Other route · ')+duration(Math.abs(extra))+
                    (extra>0?t(' 더 걸려요.',' longer'):t(' 짧아요.',' faster')));
            }
            const ease = root.JourneyUpgrades.complexity(route);
            const details = [];
            const saved=baseline?.distanceMeters-route.distanceMeters;
            if(Math.abs(saved)>=50){
                const d=root.NavigationUnits.distance(Math.abs(saved));
                details.push(saved>0?t('최단시간 경로보다 '+d+' 짧음',d+' shorter than fastest'):t('최단시간 경로보다 '+d+' 김',d+' longer than fastest'));
            }
            if(ease.weaves)details.push(t('짧은 거리에서 반대편 차로로 이동할 수 있는 구간 '+ease.weaves+'곳',
                ease.weaves+' short cross-lane transition(s) possible'));
            if(ease.exposed)details.push(t('지도에 표시된 비보호 회전 '+ease.exposed+'곳',ease.exposed+' mapped unprotected turn(s)'));
            if(ease.avoided)details.push(t('여러 번 직진했던 회전 '+ease.avoided+'곳',ease.avoided+' turn(s) previously bypassed'));
            if(route!==baseline&&root.JourneyUpgrades.complexity(baseline).weaves>ease.weaves)
                details.push(t('급한 차로 변경 구간이 더 적음','Fewer short lane transitions'));
            if(route.raw?.device)details.push(t('저장된 도로망에서 기기가 계산한 경로','Calculated on this device from local roads'));
            if(route.raw?.device&&!route.isNight){
                if(route.raw.searchScene==='early')details.push(t('후보를 찾을 때부터 저장된 차폐 자료를 반영했습니다.','Saved shade data was used to find routes.'));
                if(route.raw.searchScene==='limited')details.push(t('경로 탐색 시 차폐 자료가 제한적이었습니다.','Limited shade data during route search.'));
                if(route.raw.searchScene==='cloudy')details.push(t('흐린 날씨로 일조 우회 탐색을 줄였습니다.','Reduced sun detour search under cloud cover.'));
            }
            const clock=route.timeBreakdown;
            if(selectedEta.scenario){
                const span=Math.round(selectedEta.scenario.low/60)+'–'+Math.round(selectedEta.scenario.high/60);
                details.push(t('예상 범위 '+span+'분 · 실시간 교통 미반영','Est. range '+span+' min · No live traffic'));
            }
            if(clock?.priorSec>=1){
                const added=duration(Math.round(clock.priorSec));
                details.push(clock.volumeCoverage>0?
                    t('교통량·교차로 보정 '+added+' 포함','Includes '+added+' for road demand and junctions'):
                    t('도로·교차로 보정 '+added+' 포함','Includes '+added+' for roads and junctions'));
            }
            if(clock?.typicalCoverage>0)details.push(t('시간대별 통행 자료','Historical travel times')+' (MassDOT / NYC DOT)');
            const test=root.ShadowRouter?.sensitivity?.(route);
            if(test){
                const evidence=test.overcast?t('예보상 직사광 약함','Weak direct sun forecast'):test.weather?t('기상 예보 반영','Forecast available'):t('기상 자료 제한','Limited weather data');
                details.push(evidence+' · '+t('차폐 불확실 ','Uncertain shade ')+Math.round(test.uncertain*100)+'%');
                const check=route.tradeoff?.glareCheck;
                const paired=value?.comparable&&(!check||check.status==='stable')&&route.tradeoff?.timingGlare;
                if(paired) details.push(t('통과 시각 ±','Passage ±')+duration(test.shiftSec)+' · '+
                    (paired.stable?t('두 경우 모두 역광 감소','Less glare in both scenarios'):t('역광 감소 불확실','Glare benefit uncertain')));
            }
            if (personal) {
                const etaLabel=q=>duration(q.seconds)+(q.personal?t(' (내 기록)',' (personal)'):t(' (기본)',' (model)'));
                details.push(t('예상 주행시간 ','Estimated drive ')+etaLabel(baselineEta)+' → '+etaLabel(selectedEta));
            }
            if (route.id !== baseline.id && value?.comparable && root.ShadowRouter?.glareMetrics) {
                const previous = root.ShadowRouter.glareMetrics(baseline.analyzed);
                const alternative = root.ShadowRouter.glareMetrics(route.analyzed);
                const net=(a,b)=>{
                    const change=Math.round(b)-Math.round(a);
                    return change?' ('+(change>0?'+':'−')+duration(Math.abs(change))+')':'';
                };
                details.push(t('강한 역광 예상 ', 'Predicted strong glare ') +
                    duration(previous.strongSeconds) + ' → ' + duration(alternative.strongSeconds) + net(previous.strongSeconds,alternative.strongSeconds));
                details.push(t('최장 연속 역광 ', 'Longest stretch of glare ') +
                    duration(previous.longestSeconds) + ' → ' + duration(alternative.longestSeconds) + net(previous.longestSeconds,alternative.longestSeconds));
                if(personal&&route.passage?.durationSec!==selectedEta.seconds)
                    details.push(t('역광은 경로 계산 시점 기준','Glare uses the original passage estimate'));
                const trade=route.tradeoff;
                const margin=trade?.timingGlare;
                if(trade?.glareCheck){
                    details.push(root.RoutePresentation.glareCheckText(trade.glareCheck,root.I18n.getLanguage(),true));
                }else if(margin&&!margin.overcast&&Number.isFinite(margin.worstDelta)){
                    details.push(margin.stable?t('빠르게 도착해도 늦게 도착해도 역광 감소 예상',
                        'Less glare in both early and late scenarios'):
                        t('통과 시각에 따라 역광 감소 효과가 달라져요','Glare benefit varies with crossing time'));
                }
            }
            if (route.id === baseline.id && Number.isFinite(route.analyzed.sunlitTimeSeconds)) {
                details.push(t('직사광 노출 예상 시간 ','Predicted direct sun ') + duration(route.analyzed.sunlitTimeSeconds));
            } else if (value?.comparable) {
                const saved = value.sunlitSecondsSaved;
                details.push(t('직사광 노출 시간 예상 ','Predicted direct sun ') + (saved > 0 ? '−' : saved < 0 ? '+' : '') + duration(Math.abs(saved)));
            } else details.push(t('분석 조건이 달라 햇빛 비교 불가','Sun estimates use different data'));
            const shade=route.analyzed.shadeEstimate;
            if(route.id!==baseline.id&&value?.comparable&&route.tradeoff?.shadeCheck){
                const {shadeCheck:check,timingShade:timing}=route.tradeoff;
                const note=root.RoutePresentation.shadeCheckText(check,root.I18n.getLanguage());
                if(note)details.push(note);
                if(check.savedSec>=30){
                    details.push(t('가림 반영 환산 노출 예상 −','Estimated weighted exposure −')+duration(check.savedSec));
                    if(check.uncertaintySec>=.5)details.push(t('차로 차이·미확인 구간 합계 ','Lane variation and unclassified areas ')+duration(check.uncertaintySec));
                    if(timing?.queueDelta< -5)details.push(t('신호 대기가 길어지면 노출이 늘 수 있음','A signal delay could increase exposure'));
                    else if(timing?.cloudDelta< -5)details.push(t('구름 변화로 노출이 늘 수 있음','Changing cloud cover could increase exposure'));
                }
            }else if(!shade&&route.analyzed.sunlitTimeSeconds>0){
                details.push(t('수목·지붕 자료 없음 · 직사광 추정치만 표시','Tree and roof data unavailable · direct sun estimate only'));
            }
            if(shade){
                if(shade.covered>0)details.push(t('수목·지붕 자료 범위 ','Tree and roof coverage ')+
                    Math.round(shade.coverage*100)+t('% · 예상 직사광 시간 기준','% of predicted sun time'));
                if(shade.seat)details.push(t('운전석 기준 추정 · ','Seat estimate · ')+
                    (shade.seat==='left'?t('왼쪽','Left'):t('오른쪽','Right')));
                if(shade.citySec>0)details.push(t('보스턴시 수목 자료 · 2024','City of Boston trees · 2024'));
                if(shade.unknownSec>0)details.push(t('종류가 불분명한 물체는 그늘 계산에서 제외','Unclassified objects do not count as shade'));
                if(shade.updatedSec>shade.citySec)details.push(t('케임브리지시 수목 자료 · 2024','City of Cambridge trees · 2024'));
                if(shade.spread>=1)details.push(t('교차로 접근 차로에 따라 그늘이 달라질 수 있음',
                    'Shade may vary by approach lane'));
                if(Number.isFinite(shade.weighted)&&(shade.seat||shade.tree+shade.roof>0))details.push(
                    t('가림을 반영한 환산 노출 ','Weighted sun exposure ')+duration(shade.weighted)+
                    t(' · 실제 그늘은 다를 수 있음',' · actual shade may vary'));
            }
            if (ease.known) details.push(t(`회전 ${ease.turns}회 · 연속 회전 ${ease.rapidTurns}회 · 급회전 ${ease.sharpTurns}회`,
                `${ease.turns} turn${ease.turns === 1 ? '' : 's'} · ${ease.rapidTurns} close · ${ease.sharpTurns} sharp`));
            const bumps=route.controls?.filter(h=>h.kind==='bump').length;
            if(bumps){
                const sec=Math.round(route.timeBreakdown?.humpSec||0);
                details.push(t('방지턱·고원식 횡단보도 '+bumps+'곳',bumps+' mapped bumps or raised crossings')+
                    (sec?t(' (예상시간에 약 '+sec+'초 포함)',' (~'+sec+' s included in ETA)'):''));
            }
            el('compare-details').textContent = details.join(' · ');

            renderGlare(null,keep ? elapsed : 0);
            departures.update(route.analyzed,keep,travel(route),route.departureTiles,choice);
            if (!keep) overviewActive=true;
            resize();
        }

        function renderGlare(mask, elapsed = Number(slider.value), shield=null) {
            const segments = route.analyzed.segments || [];
            highlights.clearLayers();
            marker = null;
            timeline = root.RoutePresentation.glareTimeline(segments,mask,shield);
            timeline.screenedRuns.sort((a,b)=>b.seconds-a.seconds);
            nextRun=0;
            screened.hidden=!timeline.screenedRuns.length;
            screened.textContent=t('차폐 구간','View shade');
            const runs = root.RoutePresentation.segmentRuns(segments,0,Infinity,mask,shield);
            for (const color of [root.RoutePresentation.colors.glare,root.RoutePresentation.colors.uncertain,root.RoutePresentation.screenedColor]) {
                const hot = runs.filter(run => run.style.color === color);
                if (hot.length) root.L.polyline(hot.map(run=>run.points), {...hot[0].style,weight:7,lineCap:'butt',interactive:false}).addTo(highlights);
            }
            const value = root.JourneyPolicy.solarTradeoff(baseline,route);
            panel.hidden = !timeline.total;
            if (timeline.total) {
                let total = t('강한 눈부심 예상 ','Strong glare potential ') + duration(timeline.strongSeconds);
                if (!mask && value?.comparable && route.id !== baseline.id) {
                    // Match the difference between the two whole-second readouts above.
                    const saved = Math.round(root.ShadowRouter.glareMetrics(baseline.analyzed).strongSeconds) - Math.round(timeline.strongSeconds);
                    if (Math.abs(saved) >= .5) total += ' · ' + (saved > 0 ? '−' : '+') + duration(Math.abs(saved));
                    const skipped=saved>0&&root.RouteComparison.avoidedPoint(baseline,route,root.RoutePresentation);
                    if(skipped)total+='\n'+t('우회한 역광 예상 지점 · 최단 경로 출발 후 ','Bypasses a glare forecast point · fastest route at ')+
                        duration(skipped.seconds)+(skipped.name?' · '+skipped.name:'');
                }
                if (!mask && timeline.uncertainSeconds > 0) total += '\n' + t('이 중 자료 제한 ', 'Limited data for ') + duration(timeline.uncertainSeconds);
                const turns=!mask&&root.ShadowRouter.glareMetrics(route.analyzed).turnCount;
                if(turns)total+='\n'+t('회전 중 정면 햇빛 가능 '+turns+'곳','Possible glare on turns · '+turns);
                if(!mask&&root.GlareContext){
                    const context=root.GlareContext.describe(root.GlareContext.inspect(route.analyzed),t(true,false));
                    if(context)total+='\n'+context;
                }
                el('glare-total').textContent = total;
                longest.hidden = !timeline.longest;
                if (timeline.longest) longest.textContent = t('최장 구간 ','Longest stretch ') + duration(timeline.longest.seconds);
                slider.max = timeline.total;
                paintTimeline(track,timeline);
                seek(Math.min(elapsed, timeline.total), false);
            }
        }
        const departures = departureControls(el,renderGlare,resize,{
            context:()=>({groups,baseline,detourMinutes}),
            preview(choice) {
                manualChoice=true;
                select.value=choice.index;
                draw(false,choice);
                el('departure-pick').focus({preventScroll:true});
            }
        });
        cancelComparison = departures.cancel;
        refresh = (list, fastest, chosen, budget=detourMinutes) => {
            detourMinutes=budget;
            const id = manualChoice ? route?.id : chosen?.id;
            baseline = fastest;
            groups = root.RouteComparison.groups(list);
            const flex=el('flex-offer');
            flex.hidden=true;
            if(actions){
                const initial=root.ShadowRouter.glareMetrics(baseline.analyzed);
                const offer=groups.map(({route:r},index)=>{
                    const quoted=(actions.quote?.(r)?.seconds??travel(r))-(actions.quote?.(baseline)?.seconds??travel(baseline));
                    if(!root.JourneyUpgrades.canChoose(baseline,r,detourMinutes,quoted)||r.analysisMode!==baseline.analysisMode||
                        r.analyzed.startTimestamp!==baseline.analyzed.startTimestamp||r.weatherMode!==baseline.weatherMode)return null;
                    if(r.tradeoff?.glareCheck&&r.tradeoff.glareCheck.status!=='stable')return null;
                    const extra=Math.max(quoted,travel(r)-travel(baseline))-detourMinutes*60;
                    const grade=root.ShadowRouter.glareMetrics(r.analyzed), gain=initial.strongSeconds-grade.strongSeconds;
                    return extra>0&&gain>=30&&grade.longestSeconds<=initial.longestSeconds&&grade.burden<initial.burden?
                        {index,extra,gain}:null;
                }).filter(Boolean).sort((a,b)=>b.gain-a.gain)[0];
                if(offer){
                    flex.hidden=false;
                    flex.textContent=t('우회 한도 +','Over limit +')+duration(offer.extra)+t(' · 눈부심 예상 −',' · Predicted glare −')+duration(offer.gain)+t(' 보기',' · Preview');
                    flex.onclick=()=>{select.value=offer.index;select.onchange();};
                }
            }
            select.replaceChildren();
            el('compare-cards').replaceChildren();
            for (const [i, group] of groups.entries()) {
                const option = document.createElement('option');
                option.value = i;
                const isFastest = group.members.some(r => r.id === fastest.id);
                const recommended=!isFastest&&chosen&&group.members.includes(chosen)&&
                    root.JourneyUpgrades?.preference?.({fastest,all:list},'fastest',budget)===chosen;
                const label=recommended?(chosen.distanceMeters<=fastest.distanceMeters-500?
                    t('추천 · 단거리','Shorter route'):t('추천 · 본선','Fewer ramps')):isFastest?t('최단시간','Fastest'):groups.length===2?t('다른 경로','Alternative'):t('경로 ','Route ')+(i+1);
                const eta=actions?.quote?.(group.route);
                const minutes=Math.round((eta?.seconds??travel(group.route))/60)+t('분',' min');
                option.textContent = [label, minutes,
                    root.NavigationUnits.distance(group.route.distanceMeters,{long:true})].join(' · ');
                select.append(option);
                const b=document.createElement('button');
                b.type='button'; b.value=i;
                b.classList.toggle('fastest-card',isFastest);
                const name=document.createElement('span'),time=document.createElement('strong'),distance=document.createElement('span'),risk=document.createElement('span');
                name.className='route-name';name.textContent=label;
                time.textContent=minutes;
                if(eta?.scenario){
                    const range=document.createElement('small');
                    range.className='route-eta-span';
                    range.textContent=t('예상 범위 ','Est. range ')+Math.round(eta.scenario.low/60)+'–'+
                        Math.round(eta.scenario.high/60)+t('분',' min');
                    time.append(range);
                }
                distance.textContent=' '+root.NavigationUnits.distance(group.route.distanceMeters,{long:true});
                const metrics=root.RoutePresentation.glareTimeline(group.route.analyzed.segments||[]);
                risk.className='route-glare';
                risk.textContent=t('강한 역광 ','Strong glare ')+(metrics.total?duration(metrics.strongSeconds):t('정보 없음','N/A'));
                if(metrics.uncertainSeconds){
                    const flag=document.createElement('small');
                    flag.textContent=t('자료 제한 ','Limited data ')+duration(metrics.uncertainSeconds);
                    risk.append(flag);
                }
                const metricsLine=document.createElement('span');
                metricsLine.className='route-metrics';metricsLine.append(time,distance);
                b.append(name,metricsLine,risk);
                b.onclick=()=>{select.value=b.value;select.onchange();};
                el('compare-cards').append(b);
            }
            select.value = Math.max(0,groups.findIndex(g => g.members.some(r => r.id === id)));
            draw(true);
        };
        select.onchange = () => { manualChoice = true; draw(); };
        refresh(routes,baseline,selected);
        if (compareTimes) el('departure-toggle').click();
        (compareTimes ? timeTab : el('compare-cards').querySelector('[aria-pressed=true]') || tab).focus({preventScroll:true});
    }
    root.RouteCompareView = { show,close,refresh:(...args)=>refresh?.(...args) };
})(window);
