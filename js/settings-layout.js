/* Mount once after the feature modules bind their controls. Moving a wrapper
 * preserves the IDs, form state and native listeners used by those modules. */
window.SettingsLayout = (() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const panel = $('sidebar-panel');
    const links = [
        ['route','경로','Route'], ['display','화면','Display'], ['alerts','알림','Alerts'],
        ['voice','음성','Voice'], ['update','업데이트','Updates'],
        ['data','오프라인','Offline'], ['tools','도구','Tools']
    ];
    let view = 'basic', current = 'route';
    try { if (localStorage.getItem('solarless_settings_view') === 'all') view = 'all'; } catch {}
    const element = (tag, id, cls = '') => {
        const node = document.createElement(tag);
        node.id = id; node.className = cls;
        return node;
    };
    const card = id => element('section', 'settings-' + id, 'card settings-common-card');
    const nav = element('nav', 'settings-navigation', 'settings-navigation');
    const target = id => $('settings-' + (id === 'data' ? 'offline' : id));
    const chip = id => $('settings-go-' + id);
    const voice = element('details', 'settings-voice', 'card settings-common-card');
    const advanced = node => { node.classList.add('settings-advanced'); return node; };
    const row = id => $(id).closest('.option-row');
    const block = id => $(id).closest('section');

    function mark(id) {
        current = id;
        for (const [key] of links) {
            if (key === id) chip(key).setAttribute('aria-current','location');
            else chip(key).removeAttribute('aria-current');
        }
        const bar = chip(id).parentElement, item = chip(id);
        const a = item.getBoundingClientRect(), b = bar.getBoundingClientRect();
        if (a.left < b.left || a.right > b.right) bar.scrollLeft += a.left - b.left - (b.width - a.width)/2;
    }
    function jump(id) {
        if (id === 'voice') voice.open = true;
        const node = target(id);
        node.focus({preventScroll:true});
        node.scrollIntoView({block:'start'});
        mark(id);
    }
    function render() {
        if (!nav.isConnected) return;
        const ko = I18n.getLanguage().startsWith('ko');
        nav.setAttribute('aria-label',ko?'설정 바로가기':'Settings navigation');
        $('settings-title').textContent = ko?'설정':'Settings';
        $('settings-basic').textContent = ko?'기본':'Basic';
        $('settings-all').textContent = ko?'전체':'All';
        $('btn-close-drawer').setAttribute('aria-label',ko?'설정 닫기':'Close settings');
        $('settings-voice-summary').textContent = ko?'안내 음성':'Guidance voice';
        $('settings-voice-caption').textContent = ko?'한국어 · 영어 · 미리 듣기':'Korean, English and previews';
        $('drive-options-title').textContent = ko?'화면과 지도':'Display and map';
        $('settings-version').textContent = (ko?'설치 버전 ':'Installed version ') + window.BuildInfo.versionName;
        $('settings-data-title').textContent = ko?'오프라인 및 저장 공간':'Offline and storage';
        $('settings-tools-title').textContent = ko?'주행 도구':'Driving tools';
        if (!window.RoadPack?.pack && ['No offline road pack','저장된 도로 없음'].includes($('road-pack-status').textContent)) window.RoadPack?.show();
        for (const [id,kr,en] of links) chip(id).textContent = ko?kr:en;
        panel.dataset.settingsView = view;
        for (const key of ['basic','all']) $('settings-'+key).setAttribute('aria-pressed',String(view===key));
        window.NaviUI?.translate();
    }
    function select(next) {
        view = next;
        try { localStorage.setItem('solarless_settings_view',view); } catch {}
        voice.open = true;
        render();
        panel.scrollTop = 0;
        mark('route');
        $('settings-'+view).focus({preventScroll:true});
    }
    function mount() {
        if (nav.isConnected) return;
        nav.innerHTML = '<div class="settings-view-switch"><strong id="settings-title"></strong><div class="settings-segment"><button type="button" id="settings-basic" class="nav-btn"></button><button type="button" id="settings-all" class="nav-btn"></button></div></div><div class="settings-shortcuts"></div>';
        nav.firstElementChild.append($('btn-close-drawer'));
        panel.prepend(nav);
        for (const key of ['basic','all']) $('settings-'+key).onclick = () => select(key);

        const route = card('route'), alerts = card('alerts'), update = card('update');
        const display = $('navigation-units').closest('.card');
        display.id = 'settings-display';
        const offline = advanced(element('section','settings-offline','settings-group'));
        const tools = advanced(element('section','settings-tools','settings-group'));
        const satellite = $('toggle-satellite-view').closest('.card');
        const pip = advanced(panel.querySelector('.pip-settings-card'));
        const hud = advanced(panel.querySelector('.hud-card'));
        const time = panel.querySelector('.time-card'), mode = panel.querySelector('.mode-card');
        panel.append(route,display,pip,hud,alerts,voice,update,offline,tools);
        route.append(block('route-preference'),row('toggle-toll-free'),row('toggle-auto-free-drive'),row('toggle-auto-route'),
            row('toggle-driving-focus'),$('btn-compare-routes'),$('btn-arrival-preview'),$('parking-memory'),
            advanced($('journey-preparation')),advanced(block('trip-tools-title')),advanced($('btn-more-routes')));
        const body = display.querySelector('.card-body');
        body.append(row('toggle-satellite-view'),row('junction-auto-zoom'),advanced($('experience-settings')),
            advanced($('map-detail-settings')));
        satellite.hidden = true;
        alerts.append($('alert-settings-title'),$('alert-settings-options'),$('alert-settings-note'));
        voice.innerHTML = '<summary><span id="settings-voice-summary"></span><small id="settings-voice-caption"></small></summary>';
        voice.append(block('speech-settings-title'),$('btn-preview-voice'));
        for (const id of ['speech-mode-label','speech-mode','speech-mode-help','speech-note-label-ko','speech-note-ko',
            'speech-note-label-en','speech-note-en','speech-comparison','speech-pitch-label','speech-pitch-value',
            'speech-pitch','btn-reset-voices','speech-settings-help','speech-playback-diagnostics']) if ($(id)) advanced($(id));
        for (const lang of ['ko','en']) advanced($('speech-original-'+lang).closest('details'));
        voice.open = true;
        update.append(block('app-update-section-title'),$('btn-about-app').closest('.about-menu-wrapper'));
        $('app-update-section-title').after(element('small','settings-version'));
        offline.append(element('h3','settings-data-title'),block('offline-section-title'),$('storage-settings'),
            block('eta-learning-title'));
        $('storage-settings').append($('btn-clear-entrances'),$('experience-status'));
        const diagnostics = element('details','settings-diagnostics','card');
        const summary = document.createElement('summary');
        const diagnosticBody = block('diagnostics-section-title');
        summary.append($('diagnostics-section-title'),$('road-rule-status'));
        diagnostics.append(summary,diagnosticBody);
        tools.append(element('h3','settings-tools-title'),time,mode,diagnostics);
        const debug = $('solarless-debug-panel');
        if (debug) tools.append(debug);
        for (const [id] of links) {
            const button = element('button','settings-go-'+id,'settings-shortcut');
            button.type = 'button';
            button.setAttribute('aria-controls',target(id).id);
            target(id).tabIndex = -1;
            target(id).setAttribute('aria-labelledby',button.id);
            if (['data','tools'].includes(id)) advanced(button);
            button.onclick = () => jump(id);
            nav.lastElementChild.append(button);
        }
        render();
        mark('route');
        if (window.IntersectionObserver) {
            const observer = new IntersectionObserver(() => {
                if (!panel.clientHeight || !panel.scrollTop) return mark('route');
                const edge = nav.getBoundingClientRect().bottom + 24;
                const active = links.filter(([key]) => target(key).offsetHeight && target(key).getBoundingClientRect().top <= edge).at(-1);
                if (active && active[0] !== current && panel.scrollTop + panel.clientHeight < panel.scrollHeight - 2) mark(active[0]);
            }, {root:panel, rootMargin:'-122px 0px 0px 0px', threshold:[0,0.01,1]});
            for (const [id] of links) observer.observe(target(id));
        }
    }
    return {mount, render};
})();
