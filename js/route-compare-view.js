(function (root) {
    'use strict';
    let modal, map, trigger, refresh;
    const t = (ko, en) => root.I18n.getLanguage().startsWith('ko') ? ko : en;
    const duration = seconds => root.RoutePresentation.elapsedLabel(seconds, root.I18n.getLanguage());

    function close() {
        if (!modal) return;
        map.remove();
        modal.remove();
        map = modal = refresh = null;
        trigger?.focus();
    }

    function paintTimeline(canvas, timeline) {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (const sample of timeline.samples) {
            if (!sample.high) continue;
            const start = sample.start / timeline.total * canvas.width;
            const width = (sample.end - sample.start) / timeline.total * canvas.width;
            ctx.fillStyle = sample.uncertain ? root.RoutePresentation.colors.uncertain : root.RoutePresentation.colors.glare;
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

    function show(routes, baseline, selected) {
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
                    <h3 id="route-compare-title">${t('경로별 눈부심 비교','Compare route glare')}</h3>
                    <button id="route-compare-close" aria-label="${t('닫기','Close')}">×</button>
                </header>
                <select id="route-compare-select" aria-labelledby="route-compare-title"></select>
                <p id="route-compare-summary"></p>
                <div id="route-compare-map"></div>
                <section id="glare-review">
                    <div id="glare-total"></div>
                    <div class="glare-track">
                        <canvas width="1000" height="16" aria-hidden="true"></canvas>
                        <input id="glare-scrubber" type="range" min="0" step="any" aria-label="${t('출발 후 경과 시간','Time after departure')}">
                    </div>
                    <output id="glare-position" for="glare-scrubber"></output>
                    <div class="glare-actions">
                        <button id="glare-longest"></button>
                        <button id="glare-overview">${t('경로 전체','Full route')}</button>
                    </div>
                </section>
                <div class="compare-key">
                    <span class="key-glare">${t('강한 눈부심 예상','Strong glare predicted')}</span>
                    <span class="key-possible">${t('눈부심 가능 · 기상 또는 차폐 자료 부족','Possible glare · limited weather or shade data')}</span>
                    <span class="key-base">${t('최단시간','Fastest')}</span>
                    <span class="key-other">${t('다른 구간','Different')}</span>
                    <span class="key-shared">${t('겹치는 구간','Shared')}</span>
                </div>
                <p id="compare-details"></p>
            </section>`;
        document.body.append(modal);
        const el = id => modal.querySelector('#' + id);
        const select = el('route-compare-select'), slider = el('glare-scrubber');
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
        let groups, route, timeline, marker, manualChoice = false;
        const points = coords => coords.map(p => [p[1],p[0]]);
        const fit = bounds => map.fitBounds(bounds, {padding:[20,20],maxZoom:17,animate:false});

        function seek(seconds, follow) {
            const sample = root.RoutePresentation.sampleAt(timeline, seconds);
            if (!sample) return;
            const {p1,p2} = route.analyzed.segments[sample.index];
            const location = p1.map((n,i) => n + (p2[i] - n) * sample.fraction);
            const road = root.NavigationGuidance.roadAt(route, {isSnapped:true,segmentIndex:sample.index});
            const condition = sample.uncertain ? t('눈부심 가능 · 자료 제한','Possible glare · limited data')
                : sample.high ? t('강한 눈부심 예상','Strong glare predicted') : t('강한 눈부심 예측 없음','No strong glare predicted');
            const label = [t('출발 후 ','After ') + duration(seconds), road?.name || road?.ref, condition].filter(Boolean).join(' · ');
            el('glare-position').textContent = label;
            slider.value = seconds;
            slider.setAttribute('aria-valuetext', label);
            if (!marker) {
                marker = root.L.circleMarker(location, {radius:7,color:'#fff',weight:3,fillOpacity:1,interactive:false}).addTo(layer);
            }
            marker.setLatLng(location).setStyle({fillColor:sample.high ? (sample.uncertain ? '#eab308' : '#f59e0b') : '#0284c7'});
            if (follow && !map.getBounds().pad(-.12).contains(location)) map.panTo(location,{animate:false});
        }
        slider.oninput = () => seek(Number(slider.value), true);
        overview.onclick = () => fit(layer.getBounds());
        longest.onclick = () => {
            const run = timeline.longest;
            if (!run) return;
            const segments = route.analyzed.segments.slice(run.first, run.last + 1);
            fit(root.L.latLngBounds([segments[0].p1, ...segments.map(s => s.p2)]));
            seek(run.start, false);
        };

        function draw(keepPosition = false) {
            const previousId = route?.id;
            const elapsed = Number(slider.value);
            route = groups[Number(select.value)]?.route;
            if (!route) return;
            const keep = keepPosition && previousId === route.id;
            layer.clearLayers();
            marker = null;
            const segments = route.analyzed.segments || [];
            timeline = root.RoutePresentation.glareTimeline(segments);
            root.L.polyline(points(baseline.analyzed.coordinates), {color:'#64748b',weight:7,opacity:.8}).addTo(layer);
            const sections = route.id === baseline.id ? [{shared:true,coordinates:route.analyzed.coordinates}]
                : root.RouteComparison.differences(route,baseline);
            for (const section of sections) {
                root.L.polyline(points(section.coordinates), {color:section.shared?'#a855f7':'#0284c7',weight:5}).addTo(layer);
            }
            const runs = root.RoutePresentation.segmentRuns(segments);
            for (const color of [root.RoutePresentation.colors.glare,root.RoutePresentation.colors.uncertain]) {
                const hot = runs.filter(run => run.style.color === color);
                if (hot.length) root.L.polyline(hot.map(run=>run.points), {...hot[0].style,weight:7,lineCap:'butt',interactive:false}).addTo(layer);
            }

            const value = root.JourneyPolicy.solarTradeoff(baseline,route);
            const delta = route.durationSec - baseline.durationSec;
            const time = (delta > 0 ? '+' : delta < 0 ? '−' : '') + duration(Math.abs(delta));
            el('route-compare-summary').textContent = t('최단시간 대비 ','Time vs baseline ') + time;
            const ease = root.JourneyUpgrades.complexity(route);
            const details = [];
            if (route.id === baseline.id && Number.isFinite(route.analyzed.sunlitTimeSeconds)) {
                details.push(t('직사광 노출 예상 시간 ','Predicted direct sun ') + duration(route.analyzed.sunlitTimeSeconds));
            } else if (value?.comparable) {
                const saved = value.sunlitSecondsSaved;
                details.push(t('직사광 노출 시간 예상 ','Predicted direct sun ') + (saved > 0 ? '−' : saved < 0 ? '+' : '') + duration(Math.abs(saved)));
            } else details.push(t('분석 조건이 달라 햇빛 비교 불가','Sun estimates use different data'));
            if (ease.known) details.push(t(`회전 ${ease.turns}회 · 연속 회전 ${ease.rapidTurns}회 · 급회전 ${ease.sharpTurns}회`,
                `${ease.turns} turn${ease.turns === 1 ? '' : 's'} · ${ease.rapidTurns} close · ${ease.sharpTurns} sharp`));
            el('compare-details').textContent = details.join(' · ');

            panel.hidden = !timeline.total;
            if (timeline.total) {
                let total = t('강한 눈부심 예상 ','Strong glare potential ') + duration(timeline.strongSeconds);
                if (value?.comparable && route.id !== baseline.id) {
                    const saved = root.ShadowRouter.glareMetrics(baseline.analyzed).strongSeconds - timeline.strongSeconds;
                    if (Math.abs(saved) >= .5) total += ' · ' + (saved > 0 ? '−' : '+') + duration(Math.abs(saved));
                }
                if (timeline.uncertainSeconds > 0) total += '\n' + t('이 중 자료 제한 ', 'Limited data for ') + duration(timeline.uncertainSeconds);
                el('glare-total').textContent = total;
                longest.hidden = !timeline.longest;
                if (timeline.longest) longest.textContent = t('최장 구간 ','Longest stretch ') + duration(timeline.longest.seconds);
                slider.max = timeline.total;
                paintTimeline(track,timeline);
                seek(keep ? Math.min(elapsed, timeline.total) : 0, false);
            }
            map.invalidateSize();
            if (!keep) fit(layer.getBounds());
        }
        refresh = (list, fastest, chosen) => {
            const id = manualChoice ? route?.id : chosen?.id;
            baseline = fastest;
            groups = root.RouteComparison.groups(list);
            select.replaceChildren();
            for (const [i, group] of groups.entries()) {
                const option = document.createElement('option');
                option.value = i;
                const isSelected = group.members.some(r => r.id === chosen?.id);
                const isFastest = group.members.some(r => r.id === fastest.id);
                const label = isSelected && isFastest ? t('✓ 최단시간','✓ Fastest')
                    : isSelected ? t('선택 경로','Selected') : isFastest ? t('최단시간','Fastest') : t('경로 ','Route ') + (i+1);
                option.textContent = [label, Math.round(group.route.durationSec/60) + t('분',' min'),
                    root.NavigationUnits.distance(group.route.distanceMeters,{long:true})].join(' · ');
                select.append(option);
            }
            select.value = Math.max(0,groups.findIndex(g => g.members.some(r => r.id === id)));
            draw(true);
        };
        select.onchange = () => { manualChoice = true; draw(); };
        refresh(routes,baseline,selected);
        select.focus();
    }
    root.RouteCompareView = { show,close,refresh:(...args)=>refresh?.(...args) };
})(window);
