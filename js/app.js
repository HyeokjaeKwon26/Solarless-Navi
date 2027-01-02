/**
 * SOLARIS NAV - Main Application Controller
 * 2D planning and pitched MapLibre driving camera,
 * Dynamic Specific Route Voice Announcements ("최단 시간 경로로 안내를 시작합니다", "눈부심 방지 역광 회피 경로로 안내를 시작합니다", "그늘 우선 경로로 안내를 시작합니다"),
 * GPS Solar Sunrise/Sunset & Elevation Dark Mode Synchronization,
 * Toll-Free Route Avoidance Option, High-Res Satellite Imagery Layer.
 */

document.addEventListener('DOMContentLoaded', () => {

    const DEFAULT_FAVORITES = [
        { id: "home", name: "Home", coords: null, icon: "fa-house" },
        { id: "work", name: "Work", coords: null, icon: "fa-briefcase" },
        { id: "mart", name: "Supermarket", coords: null, icon: "fa-cart-shopping" }
    ];

    let map = null;
    let creditedTerrain = false;
    let drivingView = null, drivingViewWanted = true, drivingSceneSegments = null, drivingFixRejected = false;
    try { drivingViewWanted = localStorage.getItem('solarless_driving_3d') !== 'false'; } catch {}
    let lightTileLayer = null;
    let darkTileLayer = null;
    let satelliteTileLayer = null;
    let currentTileLayer = null;
    let roadLayerSet = null;
    let isRasterMapFallbackActive = false;
    const VECTOR_MAP_LOAD_TIMEOUT_MS = 12000;

    let currentStart = null;
    let currentHeading = 0;
    let gpsPermissionState = 'unknown'; // prompt | coarse-granted | fine-granted | denied | denied-permanently
    let gpsFixState = 'idle'; // idle | pending | ready | error | unavailable
    let gpsFixPromise = null;
    let gpsLastFixSource = 'none';
    let gpsLastFixAt = 0;
    let gpsLastError = null;
    let gpsAccuracyCircle = null;
    const mapHints=StartupLocation.cache(()=>window.localStorage);
    let waitingForMap=true, startupFollow=true, mapHint=null, hintDot=null, hintRadius=null;
    let locatingState='waiting';
    let navigationStartPending = null;
    let navigationTransitionPending = false;
    let navigationTransitionGeneration = 0;
    let liveDestinationBackup = null;
    let currentEnd = null;
    let destinationName = "";
    let pendingFavoriteRequest = null;
    let searchReturnsToPreview = false;
    const unsavedFavorites = new Map();
    let cachedPreview = null, cachedPreviewLayer = null;
    let driveBand='road';
    let drivingFocus = true;
    try { drivingFocus = localStorage.getItem('solarless_driving_focus') !== 'false'; } catch (e) {}
    const SAVED_ROUTE_MODE_KEY = 'solarless_last_route_mode';
    const ACTIVE_NAVIGATION_SESSION_KEY = 'solarless_active_navigation_session';
    const ACTIVE_NAVIGATION_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
    let currentMode = 'glareFree';
    let budgetSetting='auto',journeyControls=null,undoLeg=null;
    const detours=DetourPolicy.ledger();
    try {budgetSetting=DetourPolicy.parse(localStorage.getItem('solarless_route_budget'));}catch{}
    let routeBudget=DetourPolicy.recommend(budgetSetting,0)/60;
    function tripSeconds(seconds){
        const trip=window.TripTools?.get();
        if(!trip?.pending.length||!TripTools.same(trip.current.coords,currentEnd))return seconds;
        if(remainingItinerary?.plan===JSON.stringify(trip))return seconds+Math.max(0,remainingItinerary.drive||0);
        // Before a complete preview, estimate only the outstanding driving legs.
        let prev=trip.current.coords,rest=0;
        for(const {coords:p} of trip.pending){
            rest+=RoadGraph.distance([prev.lng,prev.lat],[p.lng,p.lat])/11;
            prev=p;
        }
        return seconds+rest;
    }
    const searchFor=seconds=>detours.available(budgetSetting,seconds,tripSeconds(seconds));
    const limitFor=seconds=>detours.recommended(budgetSetting,seconds,tripSeconds(seconds));
    function rankJourney(data){
        if(data?.routes?.fastest)routeBudget=limitFor(JourneyUpgrades.seconds(data.routes.fastest))/60;
        return JourneyUpgrades.apply(data,routeBudget,{policy:budgetSetting,
            manualSec:data?.routes?.fastest?searchFor(JourneyUpgrades.seconds(data.routes.fastest)):0});
    }
    try {
        const savedMode = localStorage.getItem(SAVED_ROUTE_MODE_KEY);
        if (savedMode && ['glareFree', 'fastest', 'shade', 'simple'].includes(savedMode)) {
            currentMode = savedMode;
        }
    } catch (e) {
        console.warn('localStorage read error:', e);
    }

    let isRealTimeMode = true;
    const nowD = new Date();
    let selectedTimeMinutes = nowD.getHours() * 60 + nowD.getMinutes();

    let compassMode = 'north-up'; // Planning starts north-up; valid movement heading enables heading-up at navigation start.
    let compassModeUserOverride = false;
    const PREVIEW_MAX_ZOOM = 16;
    const NAVIGATION_ZOOM = 17.5;
    let isAutoDarkModeEnabled = LocalPreferences.read('solarless_auto_dark') !== 'false';
    let isTollFreeOnly = false;
    let isSatelliteViewActive = false;
    let isBatterySaverActive = false;
    let manualBatterySaver = false;
    let powerState = null;
    // A manual return to normal wins for this app run, including subsequent
    // device-health polls. A fresh launch can apply automatic protection again.
    let automaticBatterySaverSuppressed = false;
    let runtimeHealth = null;
    let lastRuntimeHealthAt = 0;
    let runtimeHealthPending = false;
    let runtimeHealthRefreshQueued = false;
    let runtimeHealthListener = null;
    let runtimeHealthDisposed = false;
    try { manualBatterySaver = localStorage.getItem('solarless_battery_saver') === 'true'; } catch (e) {}
    isBatterySaverActive = manualBatterySaver;
    // The destination object is specific to a confirmed preview. Never persist departure intent across launches.
    let departureEnd = null, departureExpires = 0, countdown = null, departureTimer = null;
    let departureForeground = true;
    let routeData = null;
    let selectedRouteObj = null;
    let framedPreviewBounds = null;
    let pendingStopRequest = false;
    let activeRoutePolylineGroup = null;
    let dynamicRemainingPolylineGroup = null;
    let dynamicRemainingLayers = new Map();
    let dynamicSegments = null,flatRouteFrame=null;
    function traceFlatMap(){
        if(!FieldJournal.running()||!isLiveNavActive||drivingView?.active()||document.hidden||!map)return;
        FieldJournal.trace('render','2d',flatRouteFrame?.segments,flatRouteFrame?.index,map.getZoom(),0,
            !!document.getElementById('mobile-turn-banner')?.dataset.hold,alternativePoints);
    }
    let dynamicRunStart = null;
    // Route progress is monotonic during one guidance session.  GPS can
    // briefly snap to a previously passed vertex (especially on parallel
    // roads/loops); retaining the last accepted progress prevents the
    // already-travelled purple path from being painted again.
    let navigationRouteProgress = {
        routeId: null,
        value: 0,
        segmentIndex: 0,
        t: 0,
        snap: null
    };
    let startMarker = null;
    let endMarker = null;

    let isLiveNavActive = false;
    let isFreeDriveMode = false;
    // Only for the optional summary, parking save and next leg. Never route to it.
    let completedStop = null;
    let isPipMode = false;
    const etaLearning = EtaLearning.create(LocalPreferences.storage);
    const recentDelay = EtaProgress.tracker();
    const corridorDelay = EtaProgress.corridor();
    const signalPressure=EtaProgress.signalPressure(),junctionTraffic=EtaProgress.congestion();
    const temporaryStop=DriveContinuity.create();
    function localStopPlace(fix){
        const saved=DriveContinuity.place(window.RoadPack?.catalog,fix);
        if(saved)return saved;
        try{
            const map=Object.values(roadLayerSet?.primary||{}).find(layer=>layer?._glMap)?._glMap;
            if(map?.getSource('openmaptiles'))return DriveContinuity.place(
                map.querySourceFeatures('openmaptiles',{sourceLayer:'poi'}),fix);
        }catch{ /* A style swap can discard a tile between the two calls. */ }
        return null;
    }
    let liveTimeFactor=1,recentDelaySeconds=0,alternativeLine=null,alternativePoints=null;
    let alternativeSplit=null,bubbleTimer;
    function previewAlternative(route,split=null){
        clearInterval(bubbleTimer);
        alternativeLine?.remove();
        alternativeLine=null;
        alternativePoints=route?.analyzed?.coordinates||null;
        alternativeSplit=split;
        const bubble=document.getElementById('alternative-bubble');
        bubble.hidden=true;
        if(alternativePoints){
            const parts=(split?.lines||[alternativePoints]).map(line=>line.map(([x,y])=>[y,x]));
            const outline=L.polyline(parts,{color:'#254e78',opacity:.85,weight:9,interactive:false});
            const line=L.polyline(parts,{className:'live-alternative-line',color:'#87daff',weight:6,interactive:false});
            alternativeLine=L.featureGroup([outline,line]).addTo(map);
            line.bringToBack();outline.bringToBack();
        }
        traceFlatMap();
        invalidateDrivingHud();
        syncDrivingView();
        if(!split)return;
        const start=split.progress??navigationRouteProgress.snap?.progressMeters??0;
        const update=()=>{
            if(document.hidden||isPipMode||!isLiveNavActive||isUserMapPanning){bubble.hidden=true;return;}
            const frame=document.getElementById('map-perspective-wrapper').getBoundingClientRect();
            const rect=id=>document.getElementById(id)?.getBoundingClientRect();
            const heading=rect('mobile-turn-banner'),credits=rect('launch-map-sources');
            const top=Math.max(frame.top,heading?.bottom||0,credits?.bottom||0)+12;
            const bottom=Math.min(frame.bottom,rect('live-alternative').top)-16;
            if(bottom-top<100||frame.width<280){bubble.hidden=true;return;}
            const rotation=-(lastAppliedMapRotation||0)*Math.PI/180,cos=Math.cos(rotation),sin=Math.sin(rotation);
            const size=map.getSize();
            const obstacles=[rect('speedometer-bottom-left'),document.querySelector('.map-controls-group')?.getBoundingClientRect(),
                rect('field-actions'),rect('arrival-pin-note'),rect('route-summary-box')].filter(r=>r?.width&&r.height);
            const tilted=drivingView?.active(),screen=tilted?rect('driving-map'):frame;
            // Keep the turn, exit number, destination and vehicle unobstructed even when zooming out.
            const markers=tilted?'#driving-map .driving-road-label:not([hidden]),#driving-map .driving-end,#driving-map .driving-vehicle':
                '#map .custom-vehicle-marker,#map .custom-map-marker.end';
            for(const el of document.querySelectorAll(markers)){
                const b=el.getBoundingClientRect();
                if(b.width&&b.height)obstacles.push(b);
            }
            const clearance=Math.max(84,bubble.offsetHeight+16);
            const blocked=(x,from,to)=>obstacles.some(r=>x+88>r.left&&x-88<r.right&&to+6>r.top&&from-6<r.bottom);
            let anchor;
            for(const p of split.anchors){
                let x,y;
                if(tilted){
                    const pt=drivingView.project(p);
                    if(!pt)continue;
                    x=screen.left+pt.x;y=screen.top+pt.y;
                }else{
                    const pt=map.latLngToContainerPoint([p[1],p[0]]),dx=pt.x-size.x/2,dy=pt.y-size.y/2;
                    x=screen.left+screen.width/2+cos*dx-sin*dy;
                    y=screen.top+screen.height/2+sin*dx+cos*dy;
                }
                if(x<frame.left+86||x>frame.right-86||y<top+clearance||y>bottom||blocked(x,y-clearance,y))continue;
                const lateral=Math.abs(x-frame.left-frame.width/2);
                if(!anchor||lateral>anchor.lateral)anchor={x,y,lateral};
                if(lateral>=90)break;
            }
            const left=Math.max(0,split.at+start-(navigationRouteProgress.snap?.progressMeters||0));
            const label=anchor?bubble.dataset.detail:(I18n.getLanguage().startsWith('ko')?'분기까지 ':'Fork in ')+NavigationUnits.distance(left);
            if(bubble.lastElementChild.textContent!==label)bubble.lastElementChild.textContent=label;
            bubble.classList.toggle('on-route',!!anchor);
            const fallbackX=[94,frame.width-94,frame.width/2].find(x=>!blocked(frame.left+x,top,top+clearance));
            if(!anchor&&fallbackX==null){bubble.hidden=true;return;}
            bubble.style.left=(anchor?anchor.x-frame.left:fallbackX)+'px';
            bubble.style.top=((anchor?anchor.y:top)-frame.top)+'px';
            bubble.hidden=false;
        };
        update();
        bubbleTimer=setInterval(update,160);
    }
    let lastPerformanceRecordAt=0;
    const evidenceSunCache=new WeakMap();
    function evidenceSunAltitude(segment,lat,lng){
        const at=+new Date(segment.passTime||0),old=evidenceSunCache.get(segment);
        if(old&&old.at===at)return old.altitude;
        const altitude=at>0?SunCalc.getPosition(new Date(at),lat,lng).altitude:null;
        evidenceSunCache.set(segment,{at,altitude});return altitude;
    }
    let tripEta = null;
    function etaEstimate(route) {
        if (!etaLearning.enabled || !isRealTimeMode || route?.remainingForecast?.traffic?.coverage > 0 || route?.traffic?.coverage > 0) return {factor:1,applied:false,count:0};
        if (isLiveNavActive) return tripEta?.key === EtaLearning.routeKey(route) ? tripEta : {factor:1,applied:false,count:0};
        return etaLearning.estimate(route);
    }
    function etaQuote(route, estimate, progress=0) {
        const base=route.durationSec;
        const factor=estimate?.applied ? estimate.remainingFactor?.(progress,base)??estimate.factor : 1;
        const signalSec=estimate?.applied?0:EtaProgress.departureReserve(route,progress);
        const seconds=Math.round(base*factor+signalSec);
        const range=estimate?.applied ? estimate.remainingRange?.(progress,base)??estimate.range : null;
        const scenario=!estimate?.applied?EtaProgress.scenario(route,seconds):null;
        return {seconds,scenario,signalSec,stepDurations:estimate?.stepDurations,personal:Number.isFinite(factor)&&Math.abs(factor-1)>.0001,
            low:range?Math.min(seconds,Math.round(base*range.lowFactor)):seconds,
            high:range?Math.max(seconds,Math.round(base*range.highFactor)):seconds};
    }
    function validationQuote(route){
        return etaQuote(route,isRealTimeMode?etaLearning.estimate(route):null);
    }
    function startRouteEta(route) {
        tripEta=null;
        if(!route||!isRealTimeMode||isFreeDriveMode){etaLearning.cancel();return;}
        tripEta={...etaLearning.estimate(route),key:EtaLearning.routeKey(route)};
        etaLearning.start(route,navigationSessionStartedAt);
    }
    function renderEtaSettings(error = false) {
        const ko=I18n.getLanguage().startsWith('ko');
        document.getElementById('eta-learning-title').textContent=ko?'내 주행 기반 도착시간':'Personal arrival estimates';
        document.getElementById('eta-learning-label').textContent=ko?'기기에 주행 이력을 저장하고 ETA 보정':'Save local trip history to adjust ETA';
        document.getElementById('eta-learning-enabled').checked=etaLearning.enabled;
        document.getElementById('eta-learning-help').textContent=ko?'같은 방향·시간대의 구간 또는 경로를 5회 이상 달리면 최근 기록으로 보정을 검증합니다. 같은 요일 기록이 적으면 평일 6일 이상을 비교합니다. 긴 정차·GPS 공백을 제외하고 주행 100회·구간 600건과 교차로 통과 기록 600건을 최대 90일간 기기에 저장합니다.':'Uses recent trips to check estimates for the same directed road or route and two-hour window. Uses 5 same-weekday trips, or at least 6 separate weekdays when exact history is sparse. Excludes long stops and GPS gaps. Stores up to 100 trips, 600 section observations and 600 junction crossings on this device for 90 days.';
        document.getElementById('eta-learning-help').textContent+=ko?' 회전 대신 직진한 기록도 기기에 최대 45일간 보관합니다. 서로 다른 3일 이상 반복하면 편한 경로 선택에 반영합니다.':'Straight-through bypasses are stored on this device for up to 45 days. Three separate days influence Easier driving.';
        document.getElementById('btn-eta-clear').textContent=ko?'ETA 이력 삭제':'Delete ETA history';
        document.getElementById('eta-learning-status').textContent=error?(ko?'저장 실패 · 설정을 변경하지 못했습니다.':'Could not save the change.'):(ko?`저장 ${etaLearning.count}회 · 구간 ${etaLearning.segmentCount}건 · ${etaLearning.enabled?'학습 켜짐':'학습 꺼짐'}`:`${etaLearning.count} saved trips · ${etaLearning.segmentCount} section observations · ${etaLearning.enabled?'Learning on':'Learning off'}`);
    }
    document.getElementById('eta-learning-enabled').addEventListener('change',event=>{
        journeyControls?.alternatives.clear();
        try{etaLearning.enable(event.target.checked);tripEta=null;renderEtaSettings();}catch{renderEtaSettings(true);}
        document.getElementById('eta-learning-badge').hidden=true;
        if(routeData)updateRouteOptionButtons(routeData);
        if(selectedRouteObj&&!isLiveNavActive)updateRemainingSummary(selectedRouteObj.durationSec,selectedRouteObj.distanceMeters);
    });
    document.getElementById('btn-eta-clear').addEventListener('click',()=>{
        journeyControls?.alternatives.clear();
        try{etaLearning.clear();tripEta=null;renderEtaSettings();}catch{renderEtaSettings(true);}
        document.getElementById('eta-learning-badge').hidden=true;
        if(routeData)updateRouteOptionButtons(routeData);
        if(selectedRouteObj&&!isLiveNavActive)updateRemainingSummary(selectedRouteObj.durationSec,selectedRouteObj.distanceMeters);
    });
    let gpsWatchId = null;
    let passiveGpsWatchId = null;
    let passiveGpsRestartTimer = null;
    let autoFreeDriveMotionState = {};
    let autoFreeDriveStartPending = false;
    let autoFreeDriveSuppressedUntil = 0;
    let lastDestinationEditingAt = 0;
    // Focus can remain on a WebView input after the keyboard closes.  Treat
    // only recent typing/tapping as active editing so a stale focus does not
    // disable automatic free-drive detection for the rest of the session.
    const AUTO_FREE_DRIVE_EDITING_GRACE_MS = 8 * 1000;
    const AUTO_FREE_DRIVE_MANUAL_STOP_COOLDOWN_MS = 10 * 1000;
    let lastGpsWatchRestartAt = 0;
    let navigationResumePromise = null;
    let lastNavigationResumeAt = 0;
    let lastGpsPosition = null;
    let lastGpsTimestamp = null;
    let lastNavigationSpeedKmh = 0;
    // A running service can represent a parked car. Reuse accepted fixes and
    // keep an unknown speed distinct from a reported zero.
    let updateFixAt = 0, stoppedSince = 0, lastUpdateMotionAt = 0;
    function observeUpdateMotion(position) {
        const { speed, accuracy } = position.coords;
        const at = Number(position.timestamp);
        if (!Number.isFinite(at) || at <= updateFixAt || at > Date.now() + 1000 ||
            !Number.isFinite(speed) || speed < 0 || accuracy > 50) return;
        if (speed > 0.5) { stoppedSince = 0; lastUpdateMotionAt = at; }
        else if (!stoppedSince || at - updateFixAt > 15000) stoppedSince = at;
        updateFixAt = at;
    }
    function updateMotionBlocked() {
        if (navigationTransitionPending || liveDestinationBackup) return true;
        const now = Date.now();
        if (isLiveNavActive && (drivingFixRejected || !lastReliableFixAt)) return true;
        if (!updateFixAt || now - updateFixAt > 15000) return isLiveNavActive;
        if (!isLiveNavActive && now - lastUpdateMotionAt >= 15000) return false;
        return !stoppedSince || now - stoppedSince < 10000;
    }
    let lastRerouteTime = 0;
    let navigationSessionRouteId = null;
    let navigationSessionRouteGeometry = null;
    let verifiedRouteOriginProvisional = false;
    let navigationRouteNeedsReliableOrigin = false;
    let gpsOriginReroutePending = false;
    // Set when a scene-refined glare/shade route has replaced the initial
    // heuristic route during an active navigation session.  This prevents a
    // repeated progress callback from announcing the same switch twice.
    let lastPrecisionSwitchRouteId = null;
    let precisionReroutePending = false;
    let precisionRerouteCooldownUntil = 0;
    const PRECISION_REROUTE_COOLDOWN_MS = 60000;
    let navigationSessionStartedAt = 0;
    let navigationSessionStartDistanceMeters = 0;
    let navigationSessionArrived = false;
    let navigationConsecutiveOffRouteCount = 0;
    let offRouteEvidence = {};
    const movingRecovery=MovingRecovery.create();
    // A route generation, never a coordinate string or a trip identifier.
    const branchSchedule=BranchSchedule.create();
    let recoveryWindow;
    let branchLine=null,branchSerial=0;
    function forgetBranches(){
        if(!branchLine)return;
        branchLine=null;branchSchedule.reset();window.RoadPack?.clearBranches?.();
    }
    function prepareRecovery(now,line,progress,gap,turnMeters){
        if(!isLiveNavActive||!isRealTimeMode||isFreeDriveMode||isPipMode||document.hidden||isBatterySaverActive||
            navigator.connection?.saveData||drivingFixRejected||RouteWatch.constrained(runtimeHealth)>0||
            !currentEnd||navigationRouteNeedsReliableOrigin||temporaryStop.status().held||arrivalZone.near(now)){
            forgetBranches();return;
        }
        if(branchLine!==line){
            forgetBranches();branchLine=line;branchSerial++;
        }
        if(pendingRouteRequestKey||offRouteEvidence.confirmed||offRouteEvidence.shouldReroute)return;
        const state=movingRecovery.request(now),fix=state?.origin;
        if(state?.track&&fix&&(gap>Math.max(8,1.5*fix.accuracy)||turnMeters>0&&turnMeters<200))
            RoadPack.auto?.ahead?.(state.track);
        if(!state?.track||!RoadPack.prepareBranches||!RoadPack.warmCoverage?.(fix,currentEnd))return;
        const key=String(branchSerial);
        const batch=branchSchedule.sample({enabled:true,now,key,line,progress,gap,turnMeters,fix});
        if(!batch)return;
        const finish=result=>{
            if(key!==String(branchSerial)||branchLine!==line)return;
            branchSchedule.complete(result,Date.now());
            if(result&&FieldJournal.running())FieldJournal.trace('add','branch-prepare',{
                trigger:batch.trigger,budgetMs:batch.budgetMs,reason:result.reason,attempts:result.attempts,
                count:result.count,elapsedMs:result.elapsedMs,retained:!!result.retained,reused:result.reused||0});
        };
        RoadPack.prepareBranches(fix,currentEnd,{line:batch.line,budgetMs:batch.budgetMs,branchKey:key,track:state.track,
            heading:fix.heading,speed:fix.speed,accuracy:fix.accuracy,tollFree:isTollFreeOnly,
            mode:currentMode,dateMs:now,detour:budgetSetting}).then(finish,()=>finish(null));
    }

    // Reuse the passive driving fixes. This short course never changes
    // a typed origin, enters the online request, or starts another watch.
    const planningCourse=MovingRecovery.create();
    let lastMatchedProgress=null,departureChecked=false;
    const arrivalZone=RouteState.arrivalZone();
    let offRouteRecoveryController = null;
    let routingUnavailable = false;
    let lastReliableFixAt = 0;
    const driveRecorder = DriveQuality.createRecorder();
    DriveLab.init({live:()=>isLiveNavActive,notice:message=>showApiNotice(message),
        recording:async()=>JSON.parse(await DriveArchive.exportRecording(driveRecorder.export())),
        point:()=>{const c=map.getCenter();return [c.lng,c.lat];}});
    let lastProcessedNavigationTimestamp = 0;
    let lastProcessedNavigationPosition = null;
    let lastProcessedNavigationAccuracy = Infinity;
    const NAVIGATION_LOCATION_DEDUPE_WINDOW_MS = 1500;
    const LIVE_DESTINATION_ROUTE_TIMEOUT_MS = 15000;
    let routeAbortController = null;
    let sceneRefinementAbortController = null;
    let pendingRouteRequestKey = null;
    // A usable OSRM route can be exposed before optional scene refinement
    // completes. Keep the full request identity separately so a later GPS fix
    // does not mistake "road route ready" for "all background work finished"
    // and repeatedly abort a healthy long-route refinement.
    let activeRouteRequestKey = null;
    let routeRefinementPending = false;
    let verifiedRouteRequestKey = null;
    let routeCandidateCacheKey = null;
    let routeAnalysisGeneration = 0;
    let previewRequest = null;
    let scheduleTimeRouteUpdate = null;
    let lastTimeAnalysisCommitAt = 0;
    let wakeLockSentinel = null;
    let apiNoticeTimer = null;
    let solarRefreshTimer = null;
    let lastJourneyRefresh = 0, journeyRefreshBusy = false, lastJunctionZoom = 0;
    const autoZoomToggle = document.getElementById('junction-auto-zoom');
    function preferenceFailed(){
        showApiNotice(I18n.getLanguage().startsWith('ko')?'설정을 저장하지 못해 이전 값으로 복원했습니다.':'Could not save this setting. Previous value restored.');
    }
    autoZoomToggle.checked = LocalPreferences.read('solarless_junction_zoom') !== 'false';
    LocalPreferences.bind(autoZoomToggle,'solarless_junction_zoom',preferenceFailed);
    function placeSettings(note=''){
        const ko=I18n.getLanguage().startsWith('ko'),stats=PlaceLibrary.stats();
        const label=(id,a,b)=>{document.getElementById(id).textContent=ko?a:b;};
        label('local-place-title','주소와 장소 빠른 검색','Quick address and place search');
        label('place-side-label','지도 중심 주변 · 이전 검색 지역 교체','Around map center · replaces previous search area');
        for(const option of document.getElementById('place-side').options){
            if(option.value==='loaded'){option.textContent=ko?'지도에 불러온 장소명만 · 추가 통신 없음':'Loaded map names only · no download';continue;}
            const side=NavigationUnits.distance(Number(option.value)*1000,{long:true});option.textContent=side+' × '+side;
        }
        label('save-places','검색 지역 저장','Save search area');
        label('delete-places','검색 지역 삭제','Remove search area');
        label('place-help','최대 2 MiB · 7일 유효 · 첫 다운로드 실패 시 불러온 지도에서 장소명만 저장','Up to 2 MiB for 7 days. If the first download fails, only names from the loaded map are saved.');
        label('remember-places-label','직접 검색한 결과 기기에 보관 · 최대 40개, 7일','Keep submitted results on this device · up to 40 for 7 days');
        label('clear-place-cache','검색 캐시 비우기','Clear search cache');
        document.getElementById('remember-places').checked=PlaceLibrary.enabled();
        let report=document.getElementById('service-report');
        if(!report){
            report=document.createElement('details');report.id='service-report';
            report.append(document.createElement('summary'),document.createElement('div'));
            document.getElementById('place-status').after(report);
            report.ontoggle=()=>{
                if(!report.open)return;
                const ko=I18n.getLanguage().startsWith('ko');
                report.lastChild.textContent=[['Photon','geocode:photon.komoot.io'],['Nominatim','geocode:nominatim.openstreetmap.org'],
                    [ko?'길 찾기':'Directions','routing'],[ko?'주변 장소':'Nearby places','place-area'],
                    [ko?'경로 주변':'Along route','along-route'],[ko?'첫 장소 표시':'First stop','stop-first'],
                    [ko?'우회 비교 완료':'Detours ready','stop-quoted']].map(([name,key])=>{
                    const s=ServiceHealth.shared.status(key);
                    const perf=s.samples?s.successes+'/'+s.samples:ko?'기록 없음':'No requests';
                    const distribution=s.windowSamples?' · p50 '+s.p50+' ms · p95 '+s.p95+' ms (n='+s.windowSamples+')':'';
                    const counts=[s.timeouts&&(ko?'시간 초과 ':'Timeouts ')+s.timeouts,
                        s.cancelled&&(ko?'취소 ':'Cancelled ')+s.cancelled,s.blocked&&(ko?'제한 ':'Blocked ')+s.blocked].filter(Boolean);
                    return name+' · '+perf+distribution+(counts.length?' · '+counts.join(' · '):'')+
                        (s.remainingMs?' · '+Math.ceil(s.remainingMs/1000)+(ko?'초 대기':' s cooldown'):'');
                }).join('\n');
            };
        }
        report.firstChild.textContent=ko?'이번 실행의 서비스 상태 · 성공/요청 및 응답 시간':'This session · successes/requests and latency';
        document.getElementById('place-status').textContent=note || (stats.expired?(ko?'검색 지역 만료 · 다시 저장하세요':'Search area expired. Save again.')
            :stats.partial?(ko?'지도 장소명만 저장 · '+stats.count+'개 · 주소 미확인':'Map names only · '+stats.count+' · addresses unverified')
            :ko?'저장한 주소·장소 '+stats.count+'개':'Saved addresses and places · '+stats.count);
    }
    RoadPack.init().then(()=>{placeSettings();if(navigator.onLine===false)RoadPack.draw(map);}).catch(() => { document.getElementById('road-pack-status').textContent = '오프라인 저장소 사용 불가 / Offline storage unavailable'; });
    document.getElementById('remember-places').addEventListener('change',e=>{PlaceLibrary.setEnabled(e.target.checked);placeSettings();});
    document.getElementById('clear-place-cache').addEventListener('click',()=>{
        PlaceLibrary.clear();placeSettings(I18n.getLanguage().startsWith('ko')?'검색 캐시를 비웠습니다.':'Search cache cleared.');
    });
    for(const id of ['save-places','delete-places'])document.getElementById(id).addEventListener('click',async event=>{
        const ko=I18n.getLanguage().startsWith('ko'),button=event.currentTarget;
        if(isLiveNavActive||StorageBudget.protected())return placeSettings(ko?'안내를 종료한 뒤 시도하세요.':'End guidance before changing the search area.');
        button.disabled=true;
        try{
            if(id==='save-places'){
                placeSettings(ko?'주소와 장소를 저장하는 중…':'Saving addresses and places…');
                await RoadPack.savePlaces(map.getCenter(),document.getElementById('place-side').value,()=>{
                    const gl=Object.values(roadLayerSet?.primary||{}).find(layer=>layer?._glMap)?._glMap;
                    return gl?.getSource('openmaptiles')?gl.querySourceFeatures('openmaptiles',{sourceLayer:'poi'}):[];
                });
            }else await RoadPack.clearPlaces();
            placeSettings();
        }catch(e){
            if(e.message==='DOWNLOAD_CANCELLED')placeSettings();
            else if(e.message==='ROAD_PROVIDER_BUSY')placeSettings(ko?'지역 서버가 응답하지 않습니다. 지도에 불러온 장소명만 저장할 수 있습니다.':'Area service unavailable. Try saving loaded map names only.');
            else if(e.message==='DOWNLOAD_COOLDOWN')placeSettings(ko?'1분 후 다시 시도하세요.':'Wait a minute before retrying.');
            else if(e.message==='ROAD_PACK_TOO_LARGE')placeSettings(ko?'저장 한도 초과 · 더 작은 영역을 선택하세요.':'Storage limit reached. Select a smaller area.');
            else placeSettings(ko?'검색 지역을 변경하지 못했습니다. 기존 자료를 유지합니다.':'Could not update the search area. Previous data kept.');
        }finally{button.disabled=false;}
    });
    window.addEventListener('offline',()=>RoadPack.draw(map));
    const autoRoadSwitch=document.getElementById('auto-route-roads');
    autoRoadSwitch.checked=!!RoadPack.auto?.enabled;
    autoRoadSwitch.addEventListener('change',async()=>{
        autoRoadSwitch.disabled=true;
        try{await RoadPack.setAuto(autoRoadSwitch.checked);}
        catch{showApiNotice(I18n.getLanguage().startsWith('ko')?'자동 저장 설정을 확인하세요.':'Check automatic road storage.');}
        finally{autoRoadSwitch.checked=!!RoadPack.auto?.enabled;autoRoadSwitch.disabled=false;}
    });
    document.getElementById('offline-simpler').checked=LocalPreferences.read('solarless_offline_simpler')==='true';
    LocalPreferences.bind(document.getElementById('offline-simpler'),'solarless_offline_simpler',preferenceFailed);
    const savedVoiceLanguage=LocalPreferences.read('solarless_voice_input_language');
    if(['en-US','ko-KR'].includes(savedVoiceLanguage))document.getElementById('voice-search-language').value=savedVoiceLanguage;
    LocalPreferences.bind(document.getElementById('voice-search-language'),'solarless_voice_input_language',preferenceFailed);
    document.getElementById('btn-road-pack').addEventListener('click', async event => {
        if (isLiveNavActive) { showApiNotice('주행을 종료한 뒤 저장하세요 / Stop navigation before downloading roads'); return; }
        event.currentTarget.disabled = true;
        try { await RoadPack.save(map.getCenter(),Number(document.getElementById('offline-area-size').value)); RoadPack.draw(map); }
        catch (e) {
            if(e.message==='DOWNLOAD_CANCELLED')RoadPack.show();
            else {
                const ko=I18n.getLanguage().startsWith('ko');
                const messages={
                    ROAD_PACK_TOO_LARGE:ko?'12 MiB 상한 초과 · 작은 영역을 선택하세요':'Over 12 MiB. Choose a smaller area.',
                    DOWNLOAD_COOLDOWN:ko?'1분 뒤 다시 저장하세요':'Wait one minute before downloading again.',
                    ROAD_PROVIDER_BUSY:ko?'무료 지도 서버 요청 제한 · 기존 자료는 유지됩니다. 나중에 다시 시도하세요.':'Free map server rate limit. Existing data is kept; try again later.'
                };
                document.getElementById('road-pack-status').textContent=messages[e.message]||(ko?'도로 저장 실패 · 기존 자료 유지':'Download failed; existing pack kept');
            }
        }
        finally { document.getElementById('btn-road-pack').disabled = false; }
    });
    document.getElementById('btn-road-pack-clear').addEventListener('click', () => RoadPack.clear(false).then(ok=>{if(ok===false)showApiNotice('안내 종료 후 삭제하세요 / End guidance before deleting');}).catch(() => showApiNotice('삭제 실패 / Delete failed')));
    let lastSolarStaleNotice = 0;

    DriveArchive.init().then(active => { if (active) { driveRecorder.start(); setDriveRecordLabel(true); } }).catch(() => {});
    document.getElementById('btn-drive-clear').addEventListener('click', async () => {
        try { if(await DriveArchive.clear()===false){showApiNotice('안내 종료 후 삭제하세요 / End guidance before deleting');return;} } catch (e) { showApiNotice('삭제하지 못했습니다 / Could not delete recording'); return; }
        DriveLab.clear();
        driveRecorder.stop();
        setDriveRecordLabel(false);
    });
    function setDriveRecordLabel(active) {
        const button = document.getElementById('btn-drive-record');
        button.dataset.recording = String(active);
        document.getElementById('drive-record-label').textContent = I18n.getText(active ? 'recordStop' : 'recordStart');
    }
    window.addEventListener('solarless:recordings-cleared',()=>{DriveLab.clear();driveRecorder.stop();setDriveRecordLabel(false);});
    document.getElementById('btn-drive-record').addEventListener('click', async () => {
        try { await DriveArchive.setActive(!driveRecorder.active); } catch (e) { showApiNotice('기록을 시작하지 못했습니다 / Recording unavailable'); return; }
        if (driveRecorder.active) driveRecorder.stop();
        else {
            driveRecorder.start();
            if (selectedRouteObj) DriveArchive.record('route', { id: selectedRouteObj.id, coordinates: selectedRouteObj.analyzed?.coordinates, maneuvers: selectedRouteObj.maneuvers, distanceMeters: selectedRouteObj.distanceMeters });
        }
        setDriveRecordLabel(driveRecorder.active);
    });
    document.getElementById('btn-drive-export').addEventListener('click', async () => {
        let json;
        try { json = await DriveArchive.exportRecording(driveRecorder.export()); } catch (e) { showApiNotice('기록 읽기 실패 / Could not read recording'); return; }
        const recording = JSON.parse(json);
        recording.review = DriveQuality.review(recording);
        recording.glareObservations = DriveLab.feedback();
        recording.glareReview = GlareFeedback.summarize(recording.glareObservations);
        recording.glareConditions=GlareFeedback.stratify(recording.glareObservations);
        recording.glareThresholdEvaluation=GlareFeedback.evaluateThreshold(recording.glareObservations);
        recording.performance=JourneyEvidence.performanceReport(recording);
        json = JSON.stringify(recording);
        const nativePlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Pip;
        if (window.Capacitor && window.Capacitor.isNativePlatform() && nativePlugin) {
            try { await nativePlugin.saveDriveRecording({ json }); }
            catch (error) { showApiNotice(I18n.getLanguage().startsWith('ko') ? '기록을 저장하지 못했습니다.' : 'Could not save recording.'); }
            return;
        }
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `solarless-drive-${Date.now()}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    // A route reference is tied to the matched geometry, never to a raw GPS fix.
    function routeReference() {
        if(!isLiveNavActive || isFreeDriveMode || navigationSessionArrived || !selectedRouteObj ||
            navigationRouteNeedsReliableOrigin || liveDestinationBackup || offRouteRecoveryController ||
            offRouteEvidence.confirmed) return null;
        return navigationRouteProgress.reference || null;
    }
    function signalUncertain() {
        const ref=routeReference();
        return drivingFixRejected || !lastReliableFixAt || navigationRouteNeedsReliableOrigin ||
            Date.now()-lastReliableFixAt>(ref?NavigationGuidance.SIGNAL_GAP_MS:NavigationGuidance.EXPIRED_FIX_MS) ||
            !!(ref&&!navigationRouteProgress.result?.isSnapped&&!temporaryStop.status().held);
    }

    function holdingPosition(snap) {
        return ['ambiguous','nearby-road-conflict','reacquiring','motion-conflict','inaccurate'].includes(snap?.reason);
    }
    function canReportGuidance() {
        return isLiveNavActive && !isFreeDriveMode && !navigationSessionArrived && !liveDestinationBackup &&
            !offRouteEvidence.confirmed && !offRouteRecoveryController && !signalUncertain() &&
            !!navigationRouteProgress.result?.isSnapped;
    }

    // Recenter owns the GPS warning. Keep the existing banner for an established route.
    let gpsControlPresentation = null;
    function syncGpsControl() {
        const unavailable = !!(isLiveNavActive && !navigationSessionArrived && signalUncertain());
        const hideBanner=unavailable && !routeReference() && !offRouteRecoveryController && !offRouteEvidence.confirmed && !liveDestinationBackup;
        const button = document.getElementById('btn-recenter-gps');
        const ko = I18n.getLanguage().startsWith('ko');
        const checking=unavailable&&!drivingFixRejected&&Date.now()-lastReliableFixAt<=NavigationGuidance.SIGNAL_GAP_MS&&
            navigationRouteProgress.result?.reason==='unmatched';
        const key = unavailable + ':' + hideBanner + ':' + ko + ':' + checking;
        if (gpsControlPresentation === key) return unavailable;
        gpsControlPresentation = key;
        if (unavailable) { holdRoadRules(); holdLiveGlare(); }
        button.classList.toggle('gps-unavailable', unavailable);
        button.querySelector('i').className = checking ? 'fa-solid fa-road' : unavailable ? 'fa-solid fa-satellite-dish' : 'fa-solid fa-location-crosshairs';
        button.querySelector('i').setAttribute('aria-hidden', 'true');
        const label = checking ? (ko?'도로 확인 중 · 내 위치로 이동':'Checking road position · Recenter') : unavailable
            ? (ko ? 'GPS 수신 불안정 · 내 위치로 이동' : 'GPS signal weak · Recenter on my location')
            : (ko ? '내 위치로 이동' : 'Recenter on my location');
        button.title = label;
        button.setAttribute('aria-label', label);
        document.getElementById('mobile-turn-banner').classList.toggle('gps-unavailable', hideBanner);
        document.body.classList.toggle('position-uncertain',unavailable);
        if (routeReference()) renderSpeedDisplay();
        invalidateDrivingHud();
        return unavailable;
    }

    function refreshGuidanceHealth() {
        if (document.visibilityState !== 'hidden') refreshRuntimeHealth();
        let status = document.getElementById('guidance-health');
        if (!status) {
            status = document.createElement('div');
            status.id = 'guidance-health';
            status.setAttribute('role', 'status');
            document.getElementById('drive-status-layer').appendChild(status);
        }
        const isKo = I18n.getLanguage().startsWith('ko');
        const gpsUnavailable = syncGpsControl();
        let message = '';
        if (isLiveNavActive && !navigationSessionArrived) {
            if (navigator.onLine === false) message = RoadPack.hasRoads ? (isKo ? '오프라인 · 저장 지역 안에서 도로 재탐색 가능' : 'Offline · rerouting within saved roads') : isKo ? '오프라인 · 기존 경로 유지, 새 경로 탐색 대기' : 'Offline · keeping existing route; rerouting unavailable';
            else if (routingUnavailable) message = isKo ? '경로 서버 연결 대기 · 기존 경로 유지' : 'Routing service unavailable · keeping existing route';
            else if (offRouteEvidence.confirmed&&!arrivalZone.holding(Date.now())) message = isKo ? '경로 이탈 · 새 경로 확인 중' : 'Off route · waiting for a verified route';
            if (gpsUnavailable && !temporaryStop.status().held && !isFreeDriveMode && !liveDestinationBackup && !offRouteRecoveryController && !offRouteEvidence.confirmed) {
                if(routeReference()) retainGuidance();
                else {
                    TTSVoice.pauseGuidance();
                    renderProvisionalGuidanceBanner();
                }
            }
        }
        status.hidden = !message;
        if (status.textContent !== message) status.textContent = message;
        if (selectedRouteObj?.traffic?.coverage > 0 && !selectedRouteObj.traffic.sources.some(source => source.source === 'NYC DOT' && PublicTraffic.fresh(source.updatedAt, Date.now()))) {
            selectedRouteObj.durationSec = selectedRouteObj.baseDurationSec;
            selectedRouteObj.routeSteps = selectedRouteObj.raw.legs?.flatMap(leg => leg.steps || []) || null;
            selectedRouteObj.traffic = { ...selectedRouteObj.traffic, duration: selectedRouteObj.baseDurationSec, coverage: 0 };
            selectedRouteObj.passage=EtaProgress.passage(selectedRouteObj,validationQuote(selectedRouteObj));
            selectedRouteObj.glareSnapshot=null;
            document.getElementById('traffic-status').textContent = PublicTraffic.label(selectedRouteObj.traffic, isKo);
        }
        // Retry only a still-confirmed deviation with a fresh accepted GPS fix.
        // An online event alone does not prove the routing service recovered.
        if (isLiveNavActive && !navigationSessionArrived && (offRouteEvidence.confirmed || navigationRouteNeedsReliableOrigin) &&
            (navigator.onLine !== false || RoadPack.hasRoads) && Date.now() - lastReliableFixAt <= 10000 &&
            !drivingFixRejected && !pendingRouteRequestKey && !arrivalZone.holding(Date.now()) && Date.now() - lastRerouteTime >= 8000) {
            lastRerouteTime = Date.now();
            offRouteEvidence.lastAttempt = lastRerouteTime;
            updateRoute(true, { reason: navigationRouteNeedsReliableOrigin ? 'gps-origin-refinement' : 'connection-recovery',
                decisionAt:offRouteEvidence.decisionAt });
        }
    }
    const guidanceHealthTimer = setInterval(refreshGuidanceHealth, 1000);
    window.addEventListener('online', refreshGuidanceHealth);
    window.addEventListener('offline', refreshGuidanceHealth);
    window.addEventListener('pagehide', event => { if (!event.persisted) clearInterval(guidanceHealthTimer); });

    function getRouteGeometryIdentity(route) {
        const coords = route && route.analyzed && Array.isArray(route.analyzed.coordinates)
            ? route.analyzed.coordinates : [];
        if (!coords.length) return route && route.id ? String(route.id) : null;
        const first = coords[0] || [];
        const last = coords[coords.length - 1] || [];
        return `${route && route.id ? route.id : 'route'}|${coords.length}|${first[0]},${first[1]}|${last[0]},${last[1]}`;
    }

    let lastSessionCheckpointAt = 0;
    function refreshDrivingFocus() {
        DriveExperience.closeTools();
        DriveExperience.moving(false);
        document.body.classList.toggle('driving-focus', drivingFocus && isLiveNavActive && !isFreeDriveMode);
        document.getElementById('toggle-driving-focus').checked = drivingFocus;
    }
    function clearCachedPreview() {
        if (cachedPreviewLayer && map) map.removeLayer(cachedPreviewLayer);
        cachedPreviewLayer = null;
        document.getElementById('cached-preview-status').hidden = true;
    }
    function showCachedPreview() {
        clearCachedPreview();
        if (isLiveNavActive || !map || !JourneyPolicy.validPreview(cachedPreview, currentEnd, Date.now())) return;
        cachedPreviewLayer = L.polyline(cachedPreview.coordinates.map(p => [p[1],p[0]]), {color:'#94a3b8',weight:6,dashArray:'8,8'}).addTo(map);
        map.invalidateSize(); map.fitBounds(cachedPreviewLayer.getBounds(), {padding:[60,130],maxZoom:16,animate:false});
        const notice = document.getElementById('cached-preview-status');
        notice.hidden = false;
        notice.textContent = I18n.getLanguage().startsWith('ko') ? '저장된 경로 미리보기 · 새 경로 확인 전 안내 시작 불가 · 지도 타일은 저장되지 않습니다' : 'Saved route preview · guidance waits for a new verified route · map tiles not saved';
        setNavigationButtonsEnabled(false);
    }
    let journeyDetailTrigger = null;
    function showJourneyDetail(title, body) {
        journeyDetailTrigger = document.activeElement;
        document.getElementById('journey-detail-title').textContent = title;
        document.getElementById('journey-detail-body').textContent = body;
        document.getElementById('journey-detail-modal').classList.remove('hidden');
        document.getElementById('btn-close-journey-detail').focus();
    }
    document.getElementById('btn-close-journey-detail').addEventListener('click', () => {
        document.getElementById('journey-detail-modal').classList.add('hidden');
        journeyDetailTrigger?.focus();
    });
    document.getElementById('journey-detail-modal').addEventListener('keydown', event => {
        if (event.key === 'Tab') { event.preventDefault(); document.getElementById('btn-close-journey-detail').focus(); }
    });
    document.getElementById('btn-departures').addEventListener('click', () => {
        if (isLiveNavActive) return;
        if (!routeData?.routes?.fastest || !selectedRouteObj) {
            showApiNotice(I18n.getLanguage().startsWith('ko')?'경로를 먼저 계산해 주세요.':'Calculate a route first.');
            return;
        }
        RouteCompareView.show(routeData.routes.all,routeData.routes.fastest,selectedRouteObj,true,routeBudget,comparisonActions);
    });
    document.getElementById('btn-route-analysis').addEventListener('click', () => {
        const ko = I18n.getLanguage().startsWith('ko');
        const comparison = JourneyPolicy.solarTradeoff(routeData?.routes?.fastest, selectedRouteObj);
        const details = currentMode === 'simple'
            ? (ko ? '허용 우회 시간 안의 후보를 회전·유턴·분기·짧은 차로 변경 구간으로 비교합니다. 실제 도로 폭과 운전 난이도는 미확인입니다.' : 'Candidates within your time limit are compared by turns, U-turns, branches and short lane transitions. Road width and actual driving difficulty are unverified.')
            : selectedRouteObj && document.getElementById(currentMode === 'shade' ? 'desc-shade' : currentMode === 'fastest' ? 'desc-fastest' : 'desc-glare').textContent;
        let text = details || (ko ? '경로를 먼저 계산해 주세요.' : 'Calculate a route first.');
        if (comparison) {
            text += '\n\n' + (ko ? `기준 경로 대비 시간 차이: ${(comparison.extraSeconds/60).toFixed(1)}분` : `Travel time difference: ${(comparison.extraSeconds/60).toFixed(1)} min`);
            text += '\n' + (comparison.comparable ? (ko ? `직사광선 노출 추정 감소: ${(comparison.sunlitSecondsSaved/60).toFixed(1)}분` : `Predicted direct-sun time saved: ${(comparison.sunlitSecondsSaved/60).toFixed(1)} min`) : (ko ? '분석 조건이 달라 햇빛 감소량을 비교하지 않습니다.' : 'Analysis conditions differ; sun reduction is not compared.'));
            if (comparison.uncertainRatio !== null) text += '\n' + (ko ? `차광 판단 불확실 비율: ${Math.round(comparison.uncertainRatio*100)}%` : `Uncertain occlusion: ${Math.round(comparison.uncertainRatio*100)}%`);
            text += '\n' + (ko ? '계산상 예상값입니다. 실제 주행 중 햇빛 감소 효과는 측정되지 않았습니다.' : 'Model prediction. Actual sunlight reduction during driving has not been measured.');
        }
        showJourneyDetail(ko ? '경로 분석' : 'Route analysis', text);
    });
    document.getElementById('btn-drive-report').addEventListener('click', async () => {
        const ko = I18n.getLanguage().startsWith('ko');
        try {
            const report = DriveQuality.review(JSON.parse(await DriveArchive.exportRecording(driveRecorder.export())));
            const latency = report.rerouteLatencySec.length ? (report.rerouteLatencySec.reduce((a,b)=>a+b,0)/report.rerouteLatencySec.length).toFixed(1) : '—';
            const eta = report.meanAbsoluteEtaErrorSec === null ? '—' : (report.meanAbsoluteEtaErrorSec/60).toFixed(1);
            showJourneyDetail(ko ? '주행 품질 요약' : 'Drive quality summary', ko
                ? `화면 위치 기록 ${report.samples}개\n도로 매칭 ${report.matched} · 불확실 ${report.uncertain} · 미분류 ${report.unlabelled}\n화면 GPS 최대 간격 ${report.maxGpsGapSec.toFixed(1)}초\nAndroid 위치 기록 ${report.nativeSamples}개 · 최대 간격 ${report.maxNativeGpsGapSec.toFixed(1)}초\n재탐색 성공 ${report.rerouteLatencySec.length}회 · 평균 ${latency}초 · 실패 ${report.failedReroutes}회\n완료 주행 ${report.etaErrorsSec.length}회 · 도착시간 평균 절대 오차 ${eta}분\n\n기록을 켠 구간만 집계합니다. 정답 도로 라벨이 없어 도로 선택 정확도를 뜻하지 않습니다. 햇빛 회피는 예상값이며 실제 효과는 미측정입니다.`
                : `Foreground GPS samples: ${report.samples}\nRoad matches: ${report.matched} · uncertain: ${report.uncertain} · unclassified: ${report.unlabelled}\nLongest foreground GPS gap: ${report.maxGpsGapSec.toFixed(1)} s\nAndroid GPS samples: ${report.nativeSamples} · longest gap: ${report.maxNativeGpsGapSec.toFixed(1)} s\nSuccessful reroutes: ${report.rerouteLatencySec.length} · average: ${latency} s · failed: ${report.failedReroutes}\nCompleted trips: ${report.etaErrorsSec.length} · mean absolute ETA error: ${eta} min\n\nOnly recorded periods are counted. Without labelled road truth, this is not road-selection accuracy. Sun avoidance is predicted; actual benefit is unmeasured.`);
        } catch (e) { showJourneyDetail(ko ? '기록 읽기 실패' : 'Recording unavailable', ko ? '다시 시도해 주세요.' : 'Please try again.'); }
    });
    document.getElementById('btn-compare-routes').addEventListener('click',()=>{
        const ko=I18n.getLanguage().startsWith('ko'),baseline=routeData?.routes?.fastest;
        if(!baseline){showApiNotice(ko?'경로를 먼저 계산해 주세요.':'Calculate a route first.');return;}
        if(!isLiveNavActive){RouteCompareView.show(routeData.routes.all,baseline,selectedRouteObj,false,routeBudget,comparisonActions);return;}
        const rows=RouteComparison.rows(routeData.routes.all,baseline,ShadowRouter.routeDrivingQuality);
        const text=rows.map((row,i)=>{
            const selected=row.id===selectedRouteObj?.id;
            const duration=`${Math.round(row.durationSec/60)} ${ko?'분':'min'}`;
            const time=row.solar?`${row.solar.extraSeconds>=0?'+':''}${(row.solar.extraSeconds/60).toFixed(1)} ${ko?'분':'min'}`:'—';
            const sun=row.solar?.comparable?`${(row.solar.sunlitSecondsSaved/60).toFixed(1)} ${ko?'분':'min'}`:(ko?'비교 불가':'not comparable');
            return `${i+1}. ${selected?(ko?'선택됨 · ':'Selected · '):''}${duration} · ${NavigationUnits.distance(row.distanceMeters,{long:true})}\n`+
                (ko?`기준 대비 ${time} · 유턴 ${row.uturns}회 · 복잡한 분기 ${row.complexTurns}회 · 이름 없는 도로 ${NavigationUnits.distance(row.unnamedMeters)}\n경로 중복 추정 ${Math.round((row.shared||0)*100)}% · 햇빛 시간 감소 추정 ${sun}`:
                    `Vs baseline ${time} · ${row.uturns} U-turns · ${row.complexTurns} complex junctions · ${NavigationUnits.distance(row.unnamedMeters)} unnamed roads\nEstimated route overlap ${Math.round((row.shared||0)*100)}% · predicted sun time saved ${sun}`);
        }).join('\n\n');
        showJourneyDetail(ko?'대안 경로 비교':'Compare alternatives',text+'\n\n'+(ko?'실제 찾은 후보만 비교합니다. 이름 없는 도로가 좁거나 불법이라는 뜻은 아닙니다. 도로 폭 자료는 없습니다. 햇빛 감소는 예측입니다.':'Only returned candidates are compared. Unnamed roads are not necessarily narrow or prohibited. Road width is unavailable. Sun reduction is a prediction.'));
    });
    let lastExtraRouteSearch=0;
    document.getElementById('btn-more-routes').addEventListener('click',async event=>{
        const ko=I18n.getLanguage().startsWith('ko');
        if(isLiveNavActive||!currentEnd||navigator.onLine===false||Date.now()-lastExtraRouteSearch<60000){showApiNotice(ko?'주행 전 온라인 상태에서 목적지를 선택하세요. 추가 검색은 1분 간격입니다.':'Select a destination online before driving. Extra searches are limited to once a minute.');return;}
        lastExtraRouteSearch=Date.now();const button=event.currentTarget;button.disabled=true;
        try{await updateRoute(false,{moreAlternatives:true});}finally{button.disabled=false;}
    });
    function saveActiveNavigationSession() {
        if (!currentEnd) return;
        try {
            localStorage.setItem(ACTIVE_NAVIGATION_SESSION_KEY, JSON.stringify({
                end: { lat: Number(currentEnd.lat), lng: Number(currentEnd.lng), source: currentEnd.source, entranceConfirmed: currentEnd.entranceConfirmed === true },
                preview: JourneyPolicy.previewSnapshot(selectedRouteObj, currentEnd, Date.now()),
                name: destinationName,
                mode: currentMode,
                tollFree: isTollFreeOnly,
                savedAt: Date.now()
            }));
            lastSessionCheckpointAt = Date.now();
            return true;
        } catch (e) { return false; }
    }

    function captureLiveDestinationBackup() {
        if (!isLiveNavActive) return null;
        // If the user changes the destination again while a replacement is
        // pending, keep the last actually guided destination as the rollback
        // target rather than treating the uncommitted destination as active.
        if (liveDestinationBackup) {
            return {
                freeDrive: !!liveDestinationBackup.freeDrive,
                end: liveDestinationBackup.end
                    ? { lat: Number(liveDestinationBackup.end.lat), lng: Number(liveDestinationBackup.end.lng) }
                    : null,
                name: liveDestinationBackup.name,
                verifiedRouteRequestKey: liveDestinationBackup.verifiedRouteRequestKey,
                verifiedRouteOriginProvisional: !!liveDestinationBackup.verifiedRouteOriginProvisional
            };
        }
        if (isFreeDriveMode) {
            return {
                freeDrive: true,
                end: null,
                name: '',
                verifiedRouteRequestKey: null,
                verifiedRouteOriginProvisional: false
            };
        }
        if (!currentEnd) return null;
        return {
            freeDrive: false,
            end: { lat: Number(currentEnd.lat), lng: Number(currentEnd.lng), source: currentEnd.source, entranceConfirmed: currentEnd.entranceConfirmed === true },
            name: destinationName,
            verifiedRouteRequestKey,
            verifiedRouteOriginProvisional
        };
    }

    function destinationChangedFromBackup(backup, nextEnd) {
        if (!backup || backup.freeDrive || !backup.end || !nextEnd) return true;
        return ShadowRouter.calculateDistanceMeters(
            backup.end.lat, backup.end.lng,
            Number(nextEnd.lat), Number(nextEnd.lng)
        ) > 5;
    }

    function restoreLiveDestinationBackup(backup) {
        if (!backup) return;
        liveDestinationBackup = null;
        if (backup.freeDrive) {
            currentEnd = null;
            destinationName = '';
            verifiedRouteRequestKey = null;
            verifiedRouteOriginProvisional = false;
            isFreeDriveMode = true;
            setFreeDriveUi(true);
            const input = document.getElementById('destination-input');
            if (input) input.value = '';
            return;
        }
        currentEnd = backup.end;
        destinationName = backup.name;
        verifiedRouteRequestKey = backup.verifiedRouteRequestKey;
        verifiedRouteOriginProvisional = !!backup.verifiedRouteOriginProvisional;
        const input = document.getElementById('destination-input');
        const bar = document.getElementById('bar-dest-text');
        if (input) input.value = destinationName;
        if (bar) bar.innerText = destinationName;
    }

    function clearActiveNavigationSession() {
        arrivalZone.reset();
        corridorDelay.reset();
        JourneyUI.requestState(null);JourneyUI.junction(null,null,false);recentDelay.reset();
        cachedPreview = null; clearCachedPreview();
        try { localStorage.removeItem(ACTIVE_NAVIGATION_SESSION_KEY); } catch (e) {}
    }

    function offerActiveNavigationSessionRestore(confirmed = false) {
        if (isLiveNavActive || currentEnd) return;
        if (!document.getElementById('update-modal').classList.contains('hidden')) { setTimeout(offerActiveNavigationSessionRestore, 1000); return; }
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(ACTIVE_NAVIGATION_SESSION_KEY) || 'null'); } catch (e) {}
        const valid = NavigationGuidance.validSession(saved, Date.now(), ACTIVE_NAVIGATION_SESSION_TTL_MS);
        if (!valid) {
            clearActiveNavigationSession();
            return;
        }
        const isKo = I18n.getLanguage().startsWith('ko');
        const resume = confirmed || confirm(isKo
            ? `이전에 안내하던 ${saved.name || '목적지'} 경로를 다시 계산하시겠습니까?`
            : `Recalculate guidance to ${saved.name || 'the previous destination'}?`);
        if (!resume) {
            clearActiveNavigationSession();
            return;
        }
        currentEnd = { lat: Number(saved.end.lat), lng: Number(saved.end.lng) };
        if (saved.end.source === 'user-pin') currentEnd.source = 'user-pin';
        currentEnd.entranceConfirmed = saved.end.entranceConfirmed === true;
        cachedPreview = saved.preview;
        destinationName = String(saved.name || (isKo ? '이전 목적지' : 'Previous destination'));
        if (['glareFree', 'fastest', 'shade', 'simple'].includes(saved.mode)) currentMode = saved.mode;
        isTollFreeOnly = saved.tollFree === true;
        const tollToggle = document.getElementById('toggle-toll-free');
        if (tollToggle) tollToggle.checked = isTollFreeOnly;
        updateModeButtonsHighlight();
        const destinationInput = document.getElementById('destination-input');
        if (destinationInput) destinationInput.value = destinationName;
        showCachedPreview();
        startNavigationFlow();
    }

    function resetNavigationRouteProgress(route = null) {
        temporaryStop.reset();
        showRoadCue(null);sectionRoad=null;nearbyControls=[];spokenControls.clear();lastControlAt=0;lastHumpAt=0;recentDelay.reset();recentDelaySeconds=0;liveTimeFactor=1;displayedLegSeconds=null;
        const banner=document.getElementById('mobile-turn-banner');
        if (banner) delete banner.dataset.hold;
        resumeTripTotals();
        if (window.TTSVoice) TTSVoice.resetGuidance();
        if (route) DriveArchive.record('route', { id: route.id, coordinates: route.analyzed?.coordinates, maneuvers: route.maneuvers, distanceMeters: route.distanceMeters });
        const priorAttempt=route&&isLiveNavActive&&lastRerouteTime&&lastRerouteTime===offRouteEvidence.lastAttempt?
            {attemptLat:offRouteEvidence.attemptLat,attemptLng:offRouteEvidence.attemptLng,repeats:offRouteEvidence.repeats}:{};
        offRouteEvidence = { lastAttempt: lastRerouteTime || undefined,...priorAttempt };
        lastMatchedProgress=null;
        navigationRouteProgress = {
            routeId: getRouteGeometryIdentity(route), coordinates: route?.analyzed?.coordinates, value: 0,
            segmentIndex: 0, t: 0, snap: null
        };
    }

    function snapNavigationPosition(lat, lng, heading, route) {
        const identity = getRouteGeometryIdentity(route);
        if (navigationRouteProgress.routeId !== identity) resetNavigationRouteProgress(route);
        const previous = navigationRouteProgress;
        const key = `${lastGpsTimestamp}|${lat}|${lng}|${heading}`;
        if (previous.fixKey === key) return previous.result;
        const fix = { lat, lng, heading,
            speedKmh: lastNavigationSpeedKmh, accuracy: lastProcessedNavigationAccuracy,
            timestamp: lastGpsTimestamp || Date.now() };
        // Marker redraws can replay the request origin after a route swap.
        // A redraw must never supply one of the two recovery measurements.
        if (previous.recovering && (drivingFixRejected || !lastGpsTimestamp ||
            Date.now()-lastGpsTimestamp>NavigationGuidance.SIGNAL_GAP_MS)) {
            return {lat,lng,timestamp:fix.timestamp,isSnapped:false,reason:'reacquiring',remainingMeters:Infinity};
        }
        fix.diagnostics=FieldJournal.running();
        let candidate = NavigationGuidance.match(route, fix, previous.snap);
        const nearby = NearbyRoads.assess(window.RoadPack?.graph, fix, candidate, previous.nearby);
        if (candidate.isSnapped && nearby.hold) {
            Object.assign(candidate, { isSnapped: false, lat, lng, reason: 'nearby-road-conflict' });
        }
        const confirmed = NavigationGuidance.confirmMatch(candidate, fix, previous, route);
        if(confirmed.result.throughRejoin)FieldJournal.trace('add','through-rejoin',{progress:confirmed.result.progressMeters});
        candidate = confirmed.result;
        candidate.marker=NearbyRoads.marker(route,candidate,nearby,NavigationGuidance.next);
        // Keep raw route distance independent of continuity/heading rejection.
        candidate.rawDistanceMeters = candidate.isSnapped ? candidate.distMeters :
            ShadowRouter.distanceToRoute(lat, lng, route.analyzed.coordinates);
        if(isLiveNavActive&&!isFreeDriveMode&&!liveDestinationBackup&&!navigationRouteNeedsReliableOrigin&&!offRouteRecoveryController){
            const end=getActiveRoadDestination();
            const stop=temporaryStop.observe(fix,candidate,{
                controls:fix.speedKmh<=4.5?RoadControls.onRoute(route):null,progress:previous.snap?.progressMeters,
                service:nearby.service,queue:recentDelay.congested(),lookup:localStopPlace,
                nearEnd:end&&ShadowRouter.calculateDistanceMeters(lat,lng,end.lat,end.lng)<75
            });
            if(stop.enter||stop.exit){
                offRouteEvidence={};previous.fork=null;previous.reference=null;
                recentDelay.reset();corridorDelay.reset();signalPressure.reset();junctionTraffic.reset();recentDelaySeconds=0;
                etaLearning.cancel();movingRecovery.reset();departureChecked=true;
                if(stop.enter){
                    TTSVoice.pauseGuidance(true);holdRoadRules();holdLiveGlare();
                    showGuidanceHold('stop');
                }
                FieldJournal.trace('add','temporary-stop',{held:stop.held,source:stop.reason,
                    dwellSec:Math.round((fix.timestamp-stop.since)/1000)});
            }
            if(stop.held){
                candidate={lat,lng,heading,timestamp:fix.timestamp,isSnapped:false,reason:'temporary-stop',
                    rawDistanceMeters:candidate.rawDistanceMeters,evidence:candidate.evidence,remainingMeters:Infinity};
                confirmed.pending=null;confirmed.recovering=true;
            }else if(isRealTimeMode)etaLearning.sample(route,{...candidate,accuracy:fix.accuracy,speedKmh:fix.speedKmh});
            else etaLearning.cancel();
            if(fix.diagnostics){
                const label=[candidate.reason,nearby.status,candidate.stationary,nearby.resolved,
                    nearby.motion?.active,!!candidate.marker,nearby.preferred!==nearby.way].join('|');
                if(label!==previous.contextKey||candidate.skipTo!==previous.snap?.skipTo||
                   (!candidate.isSnapped&&!stop.held&&fix.timestamp-previous.contextAt>=15000)){
                    FieldJournal.trace('add','match-context',DriveContinuity.context(candidate,nearby,stop));
                    previous.contextKey=label;previous.contextAt=fix.timestamp;
                }
            }
        }
        navigationRouteProgress = { ...previous, nearby, fixKey: key, result: candidate, pending: confirmed.pending, recovering: confirmed.recovering };
        if (candidate.isSnapped) Object.assign(navigationRouteProgress, {
            value: candidate.segmentIndex + candidate.t, segmentIndex: candidate.segmentIndex,
            t: candidate.t, snap: candidate
        });
        return candidate;
    }

    function precisionRouteStartsAtVehicle(route) {
        if (!isLiveNavActive) return true;
        if (!route || !currentStart || !route.analyzed || !Array.isArray(route.analyzed.coordinates)) return false;
        const coords = route.analyzed.coordinates;
        if (coords.length < 2) return false;
        // A precision candidate was calculated from the trip origin. Once
        // the vehicle has moved, swapping to that old geometry can send the
        // driver backwards. Only adopt it when its corridor still starts at
        // the current vehicle position; otherwise a later explicit reroute
        // must calculate a fresh forward route first.
        const distance = ShadowRouter.distanceToRoute(currentStart.lat, currentStart.lng, coords);
        if (!Number.isFinite(distance) || distance > 120) return false;
        const snap = ShadowRouter.snapPositionAndHeadingToRoad(currentStart.lat, currentStart.lng, currentHeading, coords);
        const segmentIndex = Math.max(0, Math.min(coords.length - 2, Number(snap && snap.segmentIndex) || 0));
        const localBearing = ShadowRouter.calculateBearing(
            coords[segmentIndex][1], coords[segmentIndex][0],
            coords[segmentIndex + 1][1], coords[segmentIndex + 1][0]
        );
        let headingDiff = Math.abs(Number(currentHeading) - localBearing);
        if (headingDiff > 180) headingDiff = 360 - headingDiff;
        return !Number.isFinite(Number(currentHeading)) || headingDiff <= 120;
    }

    function setSidebarOpen(open) {
        if(!open)document.getElementById('sidebar-panel').classList.remove('trip-focus');
        const sidebar = document.getElementById('sidebar-panel');
        const mapWrapper = document.getElementById('map-perspective-wrapper');
        const toggle = document.getElementById('mobile-toggle-panel');
        const nextOpen = !!open;
        if (sidebar) {
            sidebar.classList.toggle('active', nextOpen);
            if (!nextOpen) sidebar.style.transform = '';
        }
        if (mapWrapper) mapWrapper.classList.toggle('bottom-sheet-open', nextOpen);
        if (toggle) toggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
        if (nextOpen) {
            resetDepartureCountdown();
            autoFreeDriveMotionState = {};
            clearTimeout(recenterWaitTimer);
            clearInterval(recenterCountdownInterval);
            hideRecenterToast();
        } else if (isUserMapPanning && isLiveNavActive) {
            resetRecenterInactivityTimer();
        }
    }

    /* Free Map Panning & 8-Second Auto Recenter Toast Variables */
    let isUserMapPanning = false;
    let recenterWaitTimer = null;
    let recenterCountdownInterval = null;
    let countdownSecLeft = 3;

    let currentCountry = 'KR';
    let currentCountryCode = null;
    let currentSpeedUnit = NavigationUnits.speedUnit();
    let lastDisplaySpeedKmh = 0;
    let lastTurnPresentation = { maneuver: null, glare: 0.05 };
    let deferredCity=null;
    let currentSpeedLimit = null; // null if no road speed limit data exists
    let lastSpeedLimitFetchTime = 0;
    let speedLimitRequestGeneration = 0;
    let speedLimitAbortController = null;
    let speedLimitRequestStartedAt = 0;
    let lastSpeedLimitQueryPosition = null;
    let lastSpeedLimitQuerySegment = null;
    let lastSpeedLimitQueryHeading = null;
    let lastSpeedLimitQueryRouteKey = null;
    const SPEED_LIMIT_MIN_REFRESH_MS = 6000;
    const SPEED_LIMIT_MAX_REFRESH_MS = 30000;
    const SPEED_LIMIT_MOVE_REFRESH_METERS = 65;
    const SPEED_LIMIT_HEADING_REFRESH_DEGREES = 25;
    let isSpeedingWarningActive = false;
    let lastSpeedingAnnounceTime = 0;
    let isAmbientLightDark = false;
    let isCurrentRoadTunnel = false;

    let gpsSunTimes = {
        sunriseMins: 360,
        noonMins: 750,
        sunsetMins: 1180
    };

    function updateDrawerPrimaryActionButton() {
        const button = document.getElementById('live-gps-nav-btn');
        if (!button) return;
        const isKo = I18n.getLanguage().startsWith('ko');
        if (isLiveNavActive) {
            button.classList.remove('free-drive-entry');
            if (!button.classList.contains('reroute-mode')) {
                button.innerHTML = `<i class="fa-solid fa-square"></i> ${isFreeDriveMode
                    ? (isKo ? '자유 주행 종료' : 'Stop free drive')
                    : I18n.getText('liveNavStop')}`;
            }
            return;
        }
        button.classList.remove('active', 'reroute-mode');
        if (!currentEnd) {
            button.classList.add('free-drive-entry');
            button.innerHTML = `<i class="fa-solid fa-gauge-high"></i> ${isKo
                ? '목적지 없이 자유 주행' : 'Free drive without destination'}`;
        } else {
            button.classList.remove('free-drive-entry');
            button.innerHTML = `<i class="fa-solid fa-location-arrow"></i> ${I18n.getText('liveNavStart')}`;
        }
    }

    function setNavigationButtonsEnabled(isEnabled) {
        ['live-gps-nav-btn', 'btn-map-start-nav'].forEach((id) => {
            const button = document.getElementById(id);
            if (!button) return;
            const isDestinationlessDrawerAction = id === 'live-gps-nav-btn' && !currentEnd && !isLiveNavActive;
            const shouldDisable = navigationTransitionPending || (!isEnabled && !isLiveNavActive && !isDestinationlessDrawerAction);
            button.disabled = shouldDisable;
            button.setAttribute('aria-disabled', shouldDisable ? 'true' : 'false');
        });
        updateDrawerPrimaryActionButton();
        if (isEnabled && !isLiveNavActive && departureEnd && passiveGpsWatchId===null) schedulePassiveDrivingDetection(0);
    }

    // An unverified preview cannot be started. Keep the recovery actions on
    // the card, independent of the short-lived notices used while driving.
    function renderPreviewRequest() {
        const panel = document.getElementById('preview-request');
        const retry = document.getElementById('preview-retry');
        const change = document.getElementById('preview-change');
        const label = document.getElementById('preview-request-status');
        panel.hidden = !previewRequest || isLiveNavActive;
        if (panel.hidden) return;
        const {reason, kept} = previewRequest;
        const t = (ko, en) => I18n.getLanguage().startsWith('ko') ? ko : en;
        let message;
        switch (reason) {
            case 'pending': message = t('경로 계산 중…', 'Finding a route…'); break;
            case 'offline': message = t('오프라인입니다. 저장된 도로로 이 경로를 찾을 수 없습니다.', 'Offline. Saved roads could not cover this route.'); break;
            case 'TIMEOUT': message = t('경로 서버 응답이 늦어졌습니다.', 'The route request timed out.'); break;
            case 'TOLL_FREE_UNAVAILABLE': message = t('통행료 없는 경로를 찾지 못했습니다.', 'No toll-free route found.'); break;
            case 'ROUTE_UNAVAILABLE': message = t('도로로 연결되는 경로를 찾지 못했습니다.', 'No connecting road route found.'); break;
            case 'CONFIRMED_CLOSURE': message = I18n.getText('routeClosureError'); break;
            default: message = t('경로 서버에 연결할 수 없습니다.', 'Could not reach the routing service.');
        }
        label.textContent = message + (kept ? ' ' + t('이전 경로가 표시됩니다.', 'The map shows the previous route.') : '');
        retry.hidden = change.hidden = reason === 'pending';
        retry.textContent = t('다시 시도', 'Try again');
        change.textContent = t('목적지 변경', 'Change destination');
    }

    function setPreviewRequest(reason, kept = false) {
        previewRequest = reason ? {reason, kept, generation:routeAnalysisGeneration, end:currentEnd} : null;
        renderPreviewRequest();
    }

    function showRouteFailureMessage(error, keptPreviousRoute = false) {
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (!isLiveNavActive) {
            setPreviewRequest(isOffline ? 'offline' : error?.code || 'error', keptPreviousRoute);
            return;
        }
        const messageKey = isOffline ? 'offlineRouteUnavailable' : (error && error.messageKey);
        const base = messageKey
            ? I18n.getText(messageKey)
            : I18n.getText('routeNetworkError');
        const suffix = keptPreviousRoute ? `\n\n${I18n.getText('existingRouteKept')}` : '';
        showApiNotice(`${base}${suffix}`);
    }

    function showApiNotice(message) {
        if (!message) return;
        let notice = document.getElementById('api-status-banner');
        if (!notice) {
            notice = document.createElement('div');
            notice.id = 'api-status-banner';
            notice.className = 'api-status-banner';
            notice.setAttribute('role', 'status');
            notice.setAttribute('aria-live', 'polite');
            document.getElementById('drive-status-layer').appendChild(notice);
        }
        notice.textContent = String(message);
        notice.classList.add('active');
        protectVehicleFromNotice();
        clearTimeout(apiNoticeTimer);
        apiNoticeTimer = setTimeout(() => notice.classList.remove('active'), isLiveNavActive ? 4000 : 5500);
    }

    function protectVehicleFromNotice() {
        const notice=document.getElementById('api-status-banner');
        if (!notice?.classList.contains('active')) return;
        notice.classList.remove('covers-vehicle');
        if (!isLiveNavActive || !window.matchMedia('(orientation:landscape) and (max-height:540px)').matches) return;
        const marker=document.querySelector('#driving-map.ready .driving-vehicle') ||
            document.querySelector('#map .vehicle-marker-core');
        if (!marker) return;
        const a=marker.getBoundingClientRect(), b=notice.getBoundingClientRect();
        notice.classList.toggle('covers-vehicle',a.width>0 && a.left<b.right+8 && a.right>b.left-8 &&
            a.top<b.bottom+8 && a.bottom>b.top-8);
    }

    function validateMapOverlayLayout() {
        const ids = [
            'map-attribution', 'route-summary-box', 'api-status-banner',
            'speedometer-bottom-left', 'map-controls-group', 'recenter-toast-banner'
        ];
        const rects = {};
        ids.forEach(id => {
            const element = document.getElementById(id);
            if (!element || element.classList.contains('hidden')) return;
            const rect = element.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) rects[id] = rect;
        });
        const overlaps = window.RouteState && typeof window.RouteState.findRectIntersections === 'function'
            ? window.RouteState.findRectIntersections(rects, 1)
            : [];
        if (overlaps.length && window.console && typeof console.warn === 'function') {
            console.warn('Map overlay intersection detected:', overlaps);
        }
        return { rects, overlaps };
    }

    // The map bottom controls share one measured clearance area. This avoids
    // device-specific bottom magic numbers and keeps attribution clickable.
    function setupMapOverlayLayout() {
        const wrapper = document.getElementById('map-perspective-wrapper');
        const stack = document.getElementById('map-bottom-overlay-stack');
        if (!wrapper || !stack) return;
        const summary = document.getElementById('route-summary-box');
        if (summary && summary.parentElement !== stack) stack.appendChild(summary);
        const update = entries => {
            const height = Math.ceil(stack.getBoundingClientRect().height || 0);
            wrapper.style.setProperty('--map-bottom-overlay-height', height+'px');
            const stop = document.getElementById('btn-map-start-nav').getBoundingClientRect();
            // Align the tool row with Stop even when a status notice is stacked under it.
            document.body.style.setProperty('--drive-tools-bottom', Math.max(0, window.innerHeight-stop.bottom)+'px');
            const banner=document.getElementById('mobile-turn-banner');
            const turn=banner.getBoundingClientRect(),bounds=wrapper.getBoundingClientRect();
            document.body.style.setProperty('--launch-credit-y',Math.max(0,turn.bottom)+5+'px');
            const distanceSize=parseFloat(getComputedStyle(document.getElementById('banner-dist')).fontSize);
            banner.classList.toggle('large-guidance',distanceSize>(window.innerHeight<=340?28:36));
            const button=document.getElementById('btn-recenter-gps').getBoundingClientRect();
            const logBar=document.getElementById('field-actions');
            const reserve=logBar?.offsetHeight?68:0;
            const available=bounds.bottom-height-28-Math.max(bounds.top,turn.bottom)-reserve;
            const landscape=window.matchMedia('(orientation:landscape) and (max-height:540px)').matches;
            // Preserve a usable map and full-size tap targets even with enlarged system text.
            if (isLiveNavActive && !isPipMode && window.innerHeight<=740) {
                const fit=(element,size,limit)=>{
                    const ratio=String(Math.min(1,limit/size));
                    if(element && element.style.getPropertyValue('--guidance-fit')!==ratio) element.style.setProperty('--guidance-fit',ratio);
                };
                fit(banner,distanceSize,landscape?29:36);
                const speed=document.getElementById('speed-val');
                if(speed)fit(speed.parentElement,parseFloat(getComputedStyle(speed).fontSize),landscape?35:44);
                for(const el of wrapper.querySelectorAll('#drive-status-layer > :not([hidden]),#arrival-pin-note:not([hidden]),#eta-evidence:not([hidden]),#map-credit-required:not([hidden])')) {
                    fit(el,parseFloat(getComputedStyle(el).fontSize),el.id==='map-credit-required'?13:landscape?15:17);
                }
            }
            wrapper.style.setProperty('--drive-notice-top',Math.max(0,turn.bottom-bounds.top)+8+'px');
            wrapper.style.setProperty('--map-tools-height', Math.max(112,available)+'px');
            // On narrow phones keep consecutive turns clear of the tool rail,
            // even when a transient notice disappears and frees vertical space.
            const narrowJunction = bounds.width <= 540 && document.getElementById('banner-following')?.offsetHeight > 0;
            DriveExperience.setConstrained(!!(isLiveNavActive && !isPipMode && (landscape ? bounds.width<700 && turn.height>0 && distanceSize>28 :
                (narrowJunction || available < 6 * (button.height || 48) + 30))));
            protectVehicleFromNotice();
            if (framedPreviewBounds && !isLiveNavActive && compassMode === 'north-up' &&
                Math.abs(manualMapRotation) < 0.1 && document.body.classList.contains('route-ready') &&
                Array.isArray(entries) && entries.some(e => e.target === wrapper || e.target === stack)) {
                fitPreviewBounds(framedPreviewBounds);
            }
            validateMapOverlayLayout();
        };
        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(update);
            observer.observe(stack);
            const logBar=document.getElementById('field-actions');
            if(logBar)observer.observe(logBar);
            observer.observe(wrapper);
            observer.observe(document.getElementById('mobile-turn-banner'));
            observer.observe(document.getElementById('drive-status-layer'));
            if (summary) observer.observe(summary);
            const apiNotice = document.getElementById('api-status-banner');
            if (apiNotice) observer.observe(apiNotice);
            // Keep the three equally sized columns legible at large system text sizes.
            // offsetWidth is the unzoomed intrinsic width. Only refit on a size change.
            const stats = Array.from(stack.querySelectorAll('.summary-stat > div'));
            const fitStats = new ResizeObserver(() => {
                if (!summary || !summary.offsetWidth || isPipMode) return;
                let scale = 1;
                for (const stat of stats) {
                    if (stat.offsetWidth) scale = Math.min(scale,(stat.parentElement.clientWidth - 4) / stat.offsetWidth);
                }
                if (scale > 0) summary.style.setProperty('--stats-zoom',String(Math.floor(scale * 100) / 100));
            });
            for (const stat of stats) {
                fitStats.observe(stat);
                fitStats.observe(stat.parentElement);
            }
        }
        window.addEventListener('resize', update, { passive: true });
        window.__solarlessValidateMapOverlays = validateMapOverlayLayout;
        update();
    }

    function getRouteAnnouncementText(mode, isReroute = false) {
        const isKo = I18n.getLanguage().startsWith('ko');
        if(!isReroute&&selectedRouteObj&&routeData?.routes&&selectedRouteObj!==routeData.routes[mode]&&selectedRouteObj!==routeData.routes.fastest&&
            selectedRouteObj===JourneyUpgrades.preference(routeData.routes,mode,routeBudget)){
            return isKo?'예상 시간이 비슷해 거리와 진출입 횟수를 고려했습니다.':'Similar travel time. Distance and ramp changes were considered.';
        }
        if (mode === 'simple') return isKo ? '회전과 차로 변경 부담을 고려한 경로입니다.' : 'Accounts for turns and short lane transitions.';
        let targetRoute = null;
        if (routeData && routeData.routes) {
            targetRoute = routeData.routes[mode];
        }
        if (!targetRoute && selectedRouteObj) {
            targetRoute = selectedRouteObj;
        }

        const uvCut = targetRoute && Number.isFinite(Number(targetRoute.solarExposureReductionPct))
            ? Number(targetRoute.solarExposureReductionPct)
            : ((targetRoute && typeof targetRoute.uvReductionPct === 'number') ? targetRoute.uvReductionPct : 0);
        const isNight = targetRoute && targetRoute.isNight;

        let modeNameKo = "역광 회피 경로";
        let modeNameEn = "glare-free route";

        if (mode === 'fastest') {
            modeNameKo = "최단 시간 경로";
            modeNameEn = "fastest route";
            if (isReroute) {
                return isKo ? "최단 시간 경로로 새로 탐색하여 안내를 시작합니다." : "Rerouting guidance to the fastest route.";
            } else {
                return isKo ? "최단 시간 경로로 안내를 시작합니다." : "Starting navigation on the fastest route.";
            }
        } else if (mode === 'shade') {
            modeNameKo = "그늘 우선 경로";
            modeNameEn = "shade-priority route";
        } else {
            modeNameKo = "역광 회피 경로";
            modeNameEn = "glare-free route";
        }

        if (uvCut > 0 && !isNight) {
            if (isReroute) {
                return isKo ?
                    `태양 노출 추정치를 ${uvCut}% 낮춘 ${modeNameKo}로 새로 탐색하여 안내를 시작합니다.` :
                    `Rerouting guidance to ${modeNameEn}, with an estimated ${uvCut}% lower solar exposure.`;
            } else {
                return isKo ?
                    `태양 노출 추정치를 ${uvCut}% 낮춘 ${modeNameKo}로 안내를 시작합니다.` :
                    `Starting guidance on ${modeNameEn}, with an estimated ${uvCut}% lower solar exposure.`;
            }
        } else {
            if (isReroute) {
                return isKo ?
                    `${modeNameKo}로 새로 탐색하여 안내를 시작합니다.` :
                    `Rerouting guidance to ${modeNameEn}.`;
            } else {
                return isKo ?
                    `${modeNameKo}로 안내를 시작합니다.` :
                    `Starting guidance on ${modeNameEn}.`;
            }
        }
    }

    function startupLabel(live){
        const ko=I18n.getLanguage().startsWith('ko');
        return live?(ko?'대략적인 위치':'Approximate location'):(ko?'최근 위치':'Last known location');
    }
    function locatingStatus(state){
        locatingState=state;
        if(!waitingForMap)return;
        const ko=I18n.getLanguage().startsWith('ko');
        map.getContainer().dataset.locating=state==='permission'
            ? (ko?'내 위치를 보려면 GPS를 눌러 주세요':'Tap GPS to show your location')
            : state==='error'?(ko?'위치를 찾지 못했습니다 · GPS로 재시도':'Location unavailable · Tap GPS to retry')
            : (ko?'위치 확인 중…':'Locating…');
    }
    function showBaseMap(){
        if(!waitingForMap)return;
        waitingForMap=false;
        map.getContainer().removeAttribute('data-locating');
        if(currentTileLayer&&!map.hasLayer(currentTileLayer))addBaseLayerSafely(currentTileLayer);
    }
    function removeMapHint(){
        hintDot?.remove();
        hintRadius?.remove();
        hintDot=hintRadius=mapHint=null;
    }
    function positionStartupMap(p,zoom){
        if(!startupFollow || isLiveNavActive || currentEnd || currentStart?.source==='selected-address')return;
        StartupMap.attach(map,p);
        const nearby=!waitingForMap && map.getBounds().contains([p.lat,p.lng]) &&
            map.getZoom()===zoom && !matchMedia('(prefers-reduced-motion: reduce)').matches;
        // A zoom animation in Leaflet can swallow a second setView. The live
        // fix must win even when it arrives in the same frame as a hint.
        map.setView([p.lat,p.lng],zoom,{animate:nearby,duration:.28});
        showBaseMap();
    }
    function previewLocation(p,source){
        if(!startupFollow || currentEnd || isLiveNavActive || document.hidden ||
            currentStart?.source==='selected-address' || !hasGrantedLocationPermission())return;
        const live=source==='estimate',now=Date.now();
        if(!StartupLocation.valid(p,now,live?5000:source==='system'?1800000:43200000))return;
        if(!live && (currentStart || mapHint?.live || mapHint?.timestamp>=p.timestamp))return;
        if(live && mapHint?.live && p.timestamp<=mapHint.timestamp && p.accuracy>=mapHint.accuracy)return;
        removeMapHint();
        mapHint={...p,live};
        const radius=live?p.accuracy:Math.max(160,p.accuracy);
        positionStartupMap(p,StartupMap.previewZoom(mapHint,StartupLocation.zoom(radius)));
        const ll=[p.lat,p.lng];
        if(!live||!gpsAccuracyCircle)hintRadius=L.circle(ll,{radius,interactive:false,weight:1,
            color:'#007fa0',opacity:.48,fillOpacity:.09,dashArray:'4 5'}).addTo(map);
        hintDot=L.circleMarker(ll,{radius:8,interactive:false,color:'#fff',weight:3,
            fillColor:'#047e95',fillOpacity:.65}).addTo(map);
        hintDot.bindTooltip(startupLabel(live),{permanent:true,direction:'top',offset:[0,-12],className:'startup-map-label'});
    }
    function initMap() {
        document.getElementById('time-slider').value = selectedTimeMinutes;

        const hasStartCoords = (currentStart && typeof currentStart.lat === 'number' && typeof currentStart.lng === 'number');
        const initialLat = hasStartCoords ? currentStart.lat : 0;
        const initialLng = hasStartCoords ? currentStart.lng : 0;
        const initialZoom = hasStartCoords ? 16 : 2;

        const early=StartupMap.claim();
        map = early?.map || L.map('map', {
            zoomControl: false,
            attributionControl: false
        }).setView([initialLat, initialLng], initialZoom);
        // Place all route edges below all colored runs, including at joins and hairpins.
        map.createPane('routeEdge').style.zIndex = '399';
        const arrowsPane=map.createPane('turnArrows');arrowsPane.style.zIndex='405';arrowsPane.style.pointerEvents='none';

        // Keep Leaflet as the navigation/map interaction engine. OpenFreeMap
        // supplies the primary vector road style; a regular OSM raster layer
        // remains ready so unsupported WebGL or a failed style request never
        // leaves the driver with a blank map.
        roadLayerSet = early?.layers || MapProvider.createRoadLayers(L, window.maplibregl);
        isRasterMapFallbackActive = !roadLayerSet.vectorSupported;
        lightTileLayer = MapProvider.layerForTheme(roadLayerSet, 'light', isRasterMapFallbackActive);
        darkTileLayer = MapProvider.layerForTheme(roadLayerSet, 'dark', isRasterMapFallbackActive);

        // High-Resolution Satellite Photo Tile Layer: ESRI World Imagery
        satelliteTileLayer = L.tileLayer(MapProvider.IMAGERY_URL, {
            maxNativeZoom: 18, maxZoom: 20, keepBuffer: 1, updateWhenIdle: true, updateWhenZooming: false
        });
        let imageryErrors=[];
        satelliteTileLayer.on('remove',()=>{imageryErrors=[];});
        satelliteTileLayer.on('tileerror',()=>{
            if(currentTileLayer!==satelliteTileLayer || !map.hasLayer(satelliteTileLayer) || !useImagery())return;
            const now=Date.now();
            imageryErrors=imageryErrors.filter(t=>now-t<10000);
            imageryErrors.push(now);
            if(imageryErrors.length>=6)fallbackFromImagery();
        });

        currentTileLayer = lightTileLayer;
        // Do not fetch a world map while waiting for permission, an on-device
        // hint or the first fix. Explicit browsing always remains available.
        locatingStatus('waiting');
        map.on('moveend',()=>{if(waitingForMap&&map.getZoom()>2)showBaseMap();});
        if(early){
            startupFollow=!early.panned;
            showBaseMap();
            monitorVectorMapLayer(currentTileLayer);
        }else if(hasStartCoords)showBaseMap();

        OfflineMap.registerOfflineTileCache(lightTileLayer);
        updateMapAttribution();

        activeRoutePolylineGroup = L.featureGroup().addTo(map);
        dynamicRemainingPolylineGroup = L.featureGroup().addTo(map);

        disableMapEventsOnUI();
        const attribution = document.getElementById('map-attribution');
        if (attribution) L.DomEvent.disableClickPropagation(attribution);
        setupMapOverlayLayout();

        setupHardwareBackButtonHandler();
        setupAppResumeListener();
        setupDrawerSwipeDownToDismiss();
        setupFeatureListeners();
        setupRouteLegend();
        setupMapPanTrackingListeners();
        setupDrivingView();
        initAmbientLightSensor();

        const currentLang = I18n.getLanguage();
        const flagSpan = document.getElementById('lang-flag');
        const textSpan = document.getElementById('lang-text');
        if (currentLang.startsWith('en')) {
            if (flagSpan) flagSpan.innerText = '🇺🇸';
            if (textSpan) textSpan.innerText = 'EN';
        } else {
            if (flagSpan) flagSpan.innerText = '🇰🇷';
            if (textSpan) textSpan.innerText = 'KO';
        }

        I18n.applyUiLanguage();
        refreshUnitPresentation();
        TTSVoice.setLanguage(I18n.getLanguage()); // Sync TTS voice language with detected UI language on startup
        updateSunInfo();
        setupSolarRefreshTimer();
        renderFavorites();
        renderRecentDestinationHistory();
        updateModeButtonsHighlight();
        setNavigationButtonsEnabled(false);
        setupNativeLocationPermissionState();
        setupPipUi();
        applyBatterySaverState();
        if (window.DebugLogger) window.DebugLogger.init();
        window.SettingsLayout.mount();

        setTimeout(offerActiveNavigationSessionRestore, 700);
    }

    /* MAP PANNING TRACKING & SHORT AUTO RECENTER COUNTDOWN TOAST */
    let routeLegendPreviousFocus = null;
    function updateRoutePreviewStatus() {
        const status = document.getElementById('route-preview-status');
        if (!status) return;
        const labels = RoutePresentation.labels(I18n.getLanguage());
        status.textContent = currentStart && currentStart.source === 'selected-address' ? labels.previewAddress : labels.previewGps;
        status.hidden = isLiveNavActive || !selectedRouteObj || !verifiedRouteOriginProvisional;
    }

    function refreshRouteLegend() {
        const labels = RoutePresentation.labels(I18n.getLanguage());
        const button = document.getElementById('btn-route-legend');
        button.title = labels.title;
        button.setAttribute('aria-label', labels.title);
        document.getElementById('route-legend-button-label').textContent = labels.button;
        document.getElementById('route-legend-title').textContent = labels.title;
        document.getElementById('route-legend-note').textContent = labels.note;
        document.getElementById('route-legend-saver').textContent = labels.saver;
        document.getElementById('route-legend-alternative').textContent=I18n.getLanguage().startsWith('ko')?
            '하늘색은 제안 경로입니다. 변경을 선택해야 안내가 바뀝니다.':'Light blue shows an alternative. Choose Switch to take it.';
        document.getElementById('btn-close-route-legend').textContent = labels.close;
        const list = document.getElementById('route-legend-items');
        list.replaceChildren();
        Object.entries(RoutePresentation.colors).forEach(([key, color], index) => {
            const item = document.createElement('li');
            const swatch = document.createElement('span');
            swatch.className = 'route-legend-swatch';
            swatch.style.borderColor = color;
            if (key === 'alternative' || key === 'uncertain') swatch.style.borderTopStyle = 'dashed';
            swatch.setAttribute('aria-hidden', 'true');
            const label = document.createElement('span');
            label.textContent = labels.items[index];
            item.append(swatch, label);
            list.appendChild(item);
        });
        updateRoutePreviewStatus();
    }

    function closeRouteLegend() {
        document.getElementById('route-legend-modal').classList.add('hidden');
        document.getElementById('btn-route-legend').setAttribute('aria-expanded', 'false');
        if (routeLegendPreviousFocus && routeLegendPreviousFocus.isConnected) routeLegendPreviousFocus.focus({ preventScroll: true });
    }

    function setupRouteLegend() {
        refreshRouteLegend();
        const modal = document.getElementById('route-legend-modal');
        const close = document.getElementById('btn-close-route-legend');
        document.getElementById('btn-route-legend').addEventListener('click', () => {
            routeLegendPreviousFocus = document.activeElement;
            refreshRouteLegend();
            modal.classList.remove('hidden');
            document.getElementById('btn-route-legend').setAttribute('aria-expanded', 'true');
            close.focus({ preventScroll: true });
        });
        close.addEventListener('click', closeRouteLegend);
        modal.addEventListener('click', event => { if (event.target === modal) closeRouteLegend(); });
        modal.addEventListener('keydown', event => {
            if (event.key === 'Tab') { event.preventDefault(); close.focus({ preventScroll: true }); }
        });
    }

    function resetRecenterInactivityTimer() {
        clearTimeout(recenterWaitTimer);
        clearInterval(recenterCountdownInterval);
        hideRecenterToast();

        if (!isLiveNavActive || !isUserMapPanning) return;

        // If sidebar drawer is active or modal is open, do NOT trigger countdown
        const sidebar = document.getElementById('sidebar-panel');
        if (sidebar && sidebar.classList.contains('active')) return;
        const hasOpenModal = document.querySelector('.modal.active, .start-search-overlay:not(.hidden)');
        if (hasOpenModal) return;

        // Return to active guidance after a short exploration pause. Eight
        // seconds is long enough to inspect nearby roads without leaving the
        // driver permanently detached from the vehicle marker.
        recenterWaitTimer = setTimeout(triggerRecenterCountdownToast, 8000);
    }

    function setupDrivingView() {
        drivingView = DrivingView.create({container:document.getElementById('driving-map'),library:window.maplibregl,
            onDetailStatus:status=>{
                MapDetailSettings.status(status);
                if(creditedTerrain!==status.terrain){creditedTerrain=status.terrain;updateMapAttribution();}
            },
            color:RoutePresentation.segmentColor,uncertain:s=>RoutePresentation.assessment(s).uncertain,
            onPan:markUserMapPanning,
            onActive:active=>{
                document.getElementById('map-perspective-wrapper').classList.toggle('driving-map-active',active);
                if(!active){creditedTerrain=false;MapDetailSettings.status({});traceFlatMap();}
                updateMapAttribution();
                if(active){if(currentTileLayer&&map.hasLayer(currentTileLayer))map.removeLayer(currentTileLayer);}
                else if(currentTileLayer&&!map.hasLayer(currentTileLayer))addBaseLayerSafely(currentTileLayer);
                if(!active&&currentSmoothLat!==null){map.panTo([currentSmoothLat,currentSmoothLng],{animate:false});applyMapRotation(currentSmoothHeading);
                    // Destroy finishes after onActive; restore the skipped 2D marker immediately after it.
                    queueMicrotask(()=>{if(!drivingView?.active())renderVehicleMarker(true);});
                }
                updateDrivingViewButton();
            },onFailure:satellite=>{
                if(satellite){fallbackFromImagery();return;}
                updateDrivingViewButton();
                showApiNotice(I18n.getLanguage().startsWith('ko')?'조감도 지도를 불러오지 못해 2D로 전환했습니다.':'Tilted map unavailable. Switched to 2D.');
            }});
        document.getElementById('btn-driving-view').addEventListener('click',()=>{
            drivingViewWanted=!drivingView.active();drivingView.retry();
            try{localStorage.setItem('solarless_driving_3d',String(drivingViewWanted));}catch{}
            syncDrivingView();
            if(drivingViewWanted&&(isBatterySaverActive||isPipMode||(!useImagery()&&isRasterMapFallbackActive)))showApiNotice(I18n.getLanguage().startsWith('ko')
                ?'현재는 2D입니다. 절전·PiP가 꺼지고 조감도를 사용할 수 있으면 복귀합니다.'
                :'Using 2D. Tilt resumes when supported and battery saver and PiP are off.');
        });
        document.addEventListener('visibilitychange',syncDrivingView);
        navigator.connection?.addEventListener?.('change',syncDrivingView);
        window.addEventListener('resize',()=>{syncDrivingView();drivingView.resize();},{passive:true});
        setInterval(()=>{if(isLiveNavActive){syncDrivingView();journeyControls?.alternatives.tick();}},1000);
        syncDrivingView();
    }
    let drivingButtonPresentation = null;
    function updateDrivingViewButton(){
        const button=document.getElementById('btn-driving-view');if(!button)return;
        const active=drivingView?.active()===true,ko=I18n.getLanguage().startsWith('ko');
        const key=active+':'+ko;if(drivingButtonPresentation===key)return;drivingButtonPresentation=key;
        button.textContent=active?'3D':'2D';button.setAttribute('aria-pressed',String(active));
        button.title=active?(ko?'조감도 · 눌러 2D 전환':'Tilted view · switch to 2D'):(ko?'2D · 눌러 조감도 전환':'2D · switch to tilted view');
        button.setAttribute('aria-label',button.title);
    }
    let drivingHudBounds = null, followFrame = null;
    let flatArrows=null,flatArrowModel=null,flatArrowKey=null;
    function updateFlatArrows(view){
        const turn=view.maneuver;
        const key=view.live&&view.visible&&view.reliable&&view.details?.arrows&&!drivingView.active()
            ? NavigationMap.arrowKey(turn) : null;
        if(flatArrowModel===view.model&&flatArrowKey===key)return;
        flatArrowModel=view.model;flatArrowKey=key;
        if(flatArrows){flatArrows.remove();flatArrows=null;}
        if(key===null||!view.model)return;
        const data=NavigationMap.arrowData(view.model,turn,true);
        flatArrows=L.layerGroup().addTo(map);
        for(const [color,width] of [['#09244a',12],['#ffffff',7]]){
            L.geoJSON(data,{interactive:false,style:f=>({color,weight:width-(f.properties.following?2:0),pane:'turnArrows'})}).addTo(flatArrows);
        }
    }
    function invalidateDrivingHud(){drivingHudBounds=null;}
    const drivingHudObserver=new ResizeObserver(invalidateDrivingHud);
    for(const id of ['map-perspective-wrapper','mobile-turn-banner','map-bottom-overlay-stack'])drivingHudObserver.observe(document.getElementById(id));
    window.addEventListener('resize',invalidateDrivingHud,{passive:true});
    function syncDrivingView(renderingFlat=false){
        syncGpsControl();
        if(isLiveNavActive&&!document.getElementById('drive-lab-modal').classList.contains('hidden'))DriveLab.close();
        if(isLiveNavActive&&document.getElementById('route-compare-modal'))RouteCompareView.close();
        if(!drivingView)return;
        const reliable=!!(!signalUncertain()&&!liveDestinationBackup&&!offRouteRecoveryController&&
            (isFreeDriveMode||navigationRouteProgress.result?.isSnapped)&&!offRouteEvidence.confirmed);
        const reference=reliable?null:routeReference();
        if(!drivingHudBounds)drivingHudBounds=['map-perspective-wrapper','mobile-turn-banner','map-bottom-overlay-stack'].map(id=>document.getElementById(id).getBoundingClientRect());
        const [wrapper,banner,bottom]=drivingHudBounds;
        const landscape=window.matchMedia('(orientation: landscape) and (max-height: 540px)').matches;
        if(!reliable){
            if(document.getElementById('banner-sign'))document.getElementById('banner-sign').hidden=true;
            JourneyUI.junction(null,null,false);
            if(!reference)document.getElementById('banner-road').hidden=true;
            document.getElementById('mobile-turn-banner').classList.remove('junction-close');
        }
        const satellite=useImagery();
        const tiltAvailable=!!roadLayerSet?.vectorSupported&&(satellite||!isRasterMapFallbackActive);
        // During a pitched photo session Leaflet stays on the road fallback.
        // Never attach the same imagery as both a rotating 2D grid and a GL source.
        if (satelliteTileLayer && (currentTileLayer===satelliteTileLayer)!==useFlatImagery())
            checkAndUpdateMapTileTheme();
        const view={live:isLiveNavActive,wanted:drivingViewWanted,saver:isBatterySaverActive,pip:isPipMode,
            headingUp:compassMode==='heading-up',
            visible:document.visibilityState!=='hidden',satellite,available:tiltAvailable,alternative:alternativePoints,alternativeParts:alternativeSplit?.lines,
            position:[currentSmoothLng,currentSmoothLat],heading:currentSmoothHeading,bearing:compassMode==='heading-up'?currentSmoothHeading:0,
            reliable,referencePoint:reference?.point,segments:drivingSceneSegments||selectedRouteObj?.analyzed?.segments,
            index:reference?.index??navigationRouteProgress.segmentIndex??0,
            model:selectedRouteObj?.analyzed?.coordinates&&!isFreeDriveMode?NavigationGuidance.model(selectedRouteObj):null,
            details:MapDetailSettings.get(),language:I18n.getLanguage(),
            progress:navigationRouteProgress.result?.progressMeters,
            remaining:navigationRouteProgress.result?.remainingMeters,
            destination:currentEnd&&!isFreeDriveMode?[currentEnd.lng,currentEnd.lat]:null,entranceConfirmed:currentEnd?.entranceConfirmed===true,
            end:selectedRouteObj&&!isFreeDriveMode?selectedRouteObj.analyzed?.coordinates?.at(-1):null,
            maneuver:!isFreeDriveMode&&reliable?lastTurnPresentation.maneuver:null,speed:lastNavigationSpeedKmh,
            band:drivingFocus&&reliable&&autoZoomToggle.checked?driveBand:null,
            thermalStatus:runtimeHealth?.thermalStatus,
            autoZoom:autoZoomToggle.checked,panning:isUserMapPanning,reducedMotion:prefersReducedMotion(),
            landscape,width:wrapper.width,turnBottom:banner.bottom-wrapper.top,
            flatZoom:drivingView.active()?null:map?.getZoom(),project:drivingView.active()?drivingView.project:null,
            atStop:!!completedStop&&isFreeDriveMode,
            top:landscape?62:banner.bottom-wrapper.top,left:landscape?banner.right-wrapper.left+12:32,
            bottom:Math.max(0,wrapper.bottom-bottom.top),
            theme:satellite?MapProvider.SATELLITE_STYLE:currentTileLayer===darkTileLayer?MapProvider.OPENFREEMAP_STYLES.dark:MapProvider.OPENFREEMAP_STYLES.light};
        const prior=followFrame;
        if(view.visible) followFrame=DrivingView.followFrame(view,wrapper.height,prior,performance.now());
        view.frame=followFrame;
        view.controls=reliable&&isLiveNavActive&&!isPipMode?roadPins:null;
        if(!view.controls&&(roadCue||sectionShown||roadPins.length))showRoadCue(null);
        drivingView.update(view);
        updateFlatArrows(view);
        if(FieldJournal.running()){
            const engine=view.visible&&view.live&&!view.pip&&!view.panning&&view.details?.arrows&&
                NavigationMap.arrowKey(view.maneuver)!==null ?
                (drivingView.active()?(view.satellite?'satellite':'3d'):'2d'):null;
            FieldJournal.trace('turnFrame',view.maneuver,navigationRouteProgress.result,engine,
                ()=>!!flatArrows&&!!document.querySelector('.leaflet-turnArrows-pane path'));
        }
        if(renderingFlat!==true && !drivingView.active() && !view.panning && view.visible && view.live && currentSmoothLat!==null &&
            (prior?.height!==followFrame?.height || prior?.shift!==followFrame?.shift ||
             Math.round(prior?.y)!==Math.round(followFrame?.y))) followFlatMap();
        updateDrivingViewButton();
    }

    function setupMapPanTrackingListeners() {
        if (!map) return;

        installManualMapRotationGesture();
        installHeadingUpInteractionCompensation();
        updateHeadingMapOverscan();

        const onUserPan = () => {
            markUserMapPanning();
        };

        map.on('dragstart', onUserPan);
        map.on('boxzoomstart',onUserPan);
        for(const event of ['wheel','dblclick']){
            map.getContainer().addEventListener(event,()=>{if(!isLiveNavActive)onUserPan();},{passive:true});
        }
        map.on('drag', () => {
            if (isUserMapPanning) resetRecenterInactivityTimer();
        });
        map.on('dragend', () => {
            if (isUserMapPanning) resetRecenterInactivityTimer();
        });
        map.on('zoomstart', event => {
            if (event && event.originalEvent) onUserPan();
        });
        map.on('zoomend', () => {
            if (isUserMapPanning) resetRecenterInactivityTimer();
        });
        map.on('movestart', (e) => {
            // A manual pan, zoom or GPS recenter relinquishes automatic preview fitting.
            framedPreviewBounds = null;
            if (e.originalEvent) onUserPan();
        });

        // Global touch/pointer listener to keep user uninterrupted when touching any menu, button, or drawer!
        const onAnyUserInteraction = event => {
            // Hiding this toast on pointer down prevents its matching click.
            if (event.target.closest?.('#btn-recenter-now-toast')) return;
            if (isLiveNavActive && isUserMapPanning) {
                resetRecenterInactivityTimer();
            }
        };
        document.addEventListener('touchstart', onAnyUserInteraction, { passive: true });
        document.addEventListener('mousedown', onAnyUserInteraction, { passive: true });
        window.addEventListener('resize', () => {
            headingMapOverscanKey = '';
            updateHeadingMapOverscan();
            if (map) map.invalidateSize({ pan: false, debounceMoveend: true });
            if (isLiveNavActive && !isUserMapPanning && !drivingView?.active()) renderVehicleMarker(true);
        }, { passive: true });

        const btnRecenterToast = document.getElementById('btn-recenter-now-toast');
        if (btnRecenterToast) {
            btnRecenterToast.addEventListener('click', recenterMapToVehicle);
        }
    }

    function markUserMapPanning() {
        if(!isLiveNavActive){
            StartupMap.close();
            startupFollow=false;
            showBaseMap();
        }
        if (!isLiveNavActive && departureEnd) dismissDeparture();
        if (!isLiveNavActive) return;
        isUserMapPanning = true;
        const btnGps = document.getElementById('btn-recenter-gps');
        if (btnGps) btnGps.classList.add('panned');

        // Keep heading-up rotation while the user explores the map. Automatic
        // recentering is paused, then resumed after the inactivity countdown.
        const wrapper = document.getElementById('map-perspective-wrapper');
        if (wrapper) wrapper.classList.add('user-map-panning');
        resetRecenterInactivityTimer();
    }

    /**
     * The heading-up view is a CSS rotation of Leaflet's container while
     * Leaflet itself keeps an unrotated coordinate system. Use one final
     * visual angle for every input: tap/pinch centers are inverse-mapped by
     * mouseEventToContainerPoint and drag vectors are inverse-rotated once at
     * the predrag seam. Native Android event objects are never mutated.
     */
    function installHeadingUpInteractionCompensation() {
        const container = map && map.getContainer ? map.getContainer() : null;
        if (!container || container.__headingUpInteractionCompensationInstalled) return;
        container.__headingUpInteractionCompensationInstalled = true;

        const rotatePointToMapCoordinates = (x, y, angleDeg) => {
            const rect = container.getBoundingClientRect();
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            // getBoundingClientRect() is the axis-aligned box *after* CSS
            // rotation. Leaflet, however, expects a point in the element's
            // original layout box. Use clientWidth/clientHeight for that
            // logical box, then add the transformed rect origin back so
            // Leaflet's own rect subtraction produces the right local point.
            const layoutWidth = container.clientWidth || rect.width;
            const layoutHeight = container.clientHeight || rect.height;
            const logicalPoint = window.RouteState && typeof window.RouteState.screenPointToRotatedLayout === 'function'
                ? window.RouteState.screenPointToRotatedLayout(x, y, cx, cy, layoutWidth, layoutHeight, angleDeg)
                : { x: x - rect.left, y: y - rect.top };
            return {
                clientX: rect.left + (container.clientLeft || 0) + logicalPoint.x,
                clientY: rect.top + (container.clientTop || 0) + logicalPoint.y
            };
        };

        // Android WebView can expose read-only native Touch/PointerEvent
        // properties. Keep a Leaflet-level fallback so pinch/zoom handlers
        // still receive logical container points even when event patching is
        // rejected by the platform.
        const originalMouseEventToContainerPoint = map && typeof map.mouseEventToContainerPoint === 'function'
            ? map.mouseEventToContainerPoint.bind(map) : null;
        const isRotationActive = () => lastAppliedMapRotation !== null &&
            (compassMode === 'heading-up' || Math.abs(manualMapRotation) >= 0.1);
        if (originalMouseEventToContainerPoint) {
            map.mouseEventToContainerPoint = event => {
                if (!isRotationActive()) {
                    return originalMouseEventToContainerPoint(event);
                }
                const source = event && event.touches && event.touches.length
                    ? event.touches[0]
                    : (event && event.changedTouches && event.changedTouches.length ? event.changedTouches[0] : event);
                if (!source || !Number.isFinite(source.clientX) || !Number.isFinite(source.clientY)) {
                    return originalMouseEventToContainerPoint(event);
                }
                const rect = container.getBoundingClientRect();
                const mapped = rotatePointToMapCoordinates(source.clientX, source.clientY, Number(lastAppliedMapRotation) || 0);
                return L.point(
                    mapped.clientX - rect.left - (container.clientLeft || 0),
                    mapped.clientY - rect.top - (container.clientTop || 0)
                );
            };
        }

        // Leaflet's Draggable computes map-pane deltas directly from pointer
        // coordinates, bypassing mouseEventToContainerPoint. Correct the
        // pending delta at the predrag seam so a screen-space drag follows the
        // finger after the map is visually rotated. This also works when the
        // WebView seals native event coordinates.
        const draggable = map && map.dragging && map.dragging._draggable;
        if (draggable && typeof draggable.on === 'function') {
            draggable.on('predrag', event => {
                if (!isRotationActive() || !draggable._startPos || !draggable._newPos) return;
                const dx = draggable._newPos.x - draggable._startPos.x;
                const dy = draggable._newPos.y - draggable._startPos.y;
                const logical = window.RouteState.inverseRotateScreenDelta(dx, dy, Number(lastAppliedMapRotation) || 0);
                draggable._newPos = draggable._startPos.add(L.point(logical.x, logical.y));
                if (draggable._absPos) draggable._absPos = draggable._startPos.add(L.point(logical.x, logical.y));
            });
        }
    }

    /**
     * Leaflet does not rotate its map on its own. Keep two-finger rotation as
     * a lightweight visual transform while leaving Leaflet's native pinch and
     * pan handlers active, so users can rotate, move, and zoom in one gesture.
     */
    function installManualMapRotationGesture() {
        const container = map && map.getContainer ? map.getContainer() : null;
        if (!container || container.__manualMapRotationGestureInstalled) return;
        container.__manualMapRotationGestureInstalled = true;
        let gesture = null;

        const readTouchPair = event => {
            const touches = event && event.touches;
            if (!touches || touches.length < 2) return null;
            return [touches[0], touches[1]];
        };
        const touchAngle = pair => Math.atan2(pair[1].clientY - pair[0].clientY, pair[1].clientX - pair[0].clientX) * 180 / Math.PI;
        const angleDelta = (next, previous) => ((next - previous + 540) % 360) - 180;

        container.addEventListener('touchstart', event => {
            const pair = readTouchPair(event);
            // TouchEvent.touches includes contacts on sibling controls. Leaflet
            // would start a zoom, but the first touchend would go to the panel.
            if(pair && Array.from(event.touches).some(t=>t.target && !container.contains(t.target))){
                event.stopImmediatePropagation();
                return;
            }
            if (!pair || gesture || event.touches.length!==2) return;
            markUserMapPanning();
            // Use the displayed bearing, not a new (possibly noisy) GPS course.
            gesture = { startAngle: touchAngle(pair), startOffset: manualMapRotation,
                heading: (lastAppliedMapRotation??0)-manualMapRotation, first:pair[0].identifier };
            const wrapper = document.getElementById('map-perspective-wrapper');
            if (wrapper) wrapper.classList.add('manual-rotation-gesture');
        }, { capture: true, passive: true });

        container.addEventListener('touchmove', event => {
            if (!gesture) return;
            const pair = readTouchPair(event);
            if (!pair || event.touches.length!==2) return;
            if (gesture.first!==pair[0].identifier) pair.reverse();
            const nextTouchAngle = touchAngle(pair);
            manualMapRotation = window.RouteState && typeof window.RouteState.manualMapRotationFromTouchAngles === 'function'
                ? window.RouteState.manualMapRotationFromTouchAngles(gesture.startOffset, nextTouchAngle, gesture.startAngle)
                : gesture.startOffset - angleDelta(nextTouchAngle, gesture.startAngle);
            applyMapRotation(gesture.heading);
            // The first twist expands the Leaflet canvas. Its touch handler
            // cached the old half-size on touchstart, before the resize.
            const pinch=map.touchZoom;
            if(pinch?._zooming && pinch._pinchStartLatLng){
                pinch._centerPoint=map.getSize().divideBy(2);
                gesture.offset=map.mouseEventToContainerPoint(pair[0])
                    .add(map.mouseEventToContainerPoint(pair[1])).divideBy(2).subtract(pinch._centerPoint);
            }
        }, { capture: true, passive: true });

        const finishGesture = event => {
            if (!gesture) return;
            if (event && event.touches && event.touches.length >= 2) return;
            // Leaflet 1.9 rounds zoom on release but keeps the fractional
            // center. Reproject the original anchor at that final scale
            // before Leaflet's document listener starts its animation.
            const pinch=map.touchZoom;
            if(gesture.offset && pinch?._zooming && pinch._moved && pinch._pinchStartLatLng &&
                Number.isFinite(pinch._zoom) && typeof map._limitZoom==='function'){
                const zoom=map._limitZoom(pinch._zoom);
                pinch._center=map.unproject(map.project(pinch._pinchStartLatLng,zoom).subtract(gesture.offset),zoom);
            }
            gesture = null;
            const wrapper = document.getElementById('map-perspective-wrapper');
            if (wrapper) wrapper.classList.remove('manual-rotation-gesture');
        };
        container.addEventListener('touchend', finishGesture, { capture: true, passive: true });
        container.addEventListener('touchcancel', finishGesture, { capture: true, passive: true });
    }

    function triggerRecenterCountdownToast() {
        if (!isUserMapPanning || !isLiveNavActive) return;

        // Do NOT trigger countdown if user is viewing sidebar drawer or modal!
        const sidebar = document.getElementById('sidebar-panel');
        if (sidebar && sidebar.classList.contains('active')) return;
        const hasOpenModal = document.querySelector('.modal.active, .start-search-overlay:not(.hidden)');
        if (hasOpenModal) return;

        const toast = document.getElementById('recenter-toast-banner');
        const numText = document.getElementById('recenter-timer-num');
        const titleText = document.getElementById('recenter-toast-title');
        const subText = document.getElementById('recenter-toast-sub');
        const nowBtnLbl = document.getElementById('recenter-now-lbl');
        const progressRing = document.getElementById('timer-ring-progress');

        const isKo = I18n.getLanguage().startsWith('ko');

        if (titleText) titleText.innerText = I18n.getText('recenterToastTitle');
        if (nowBtnLbl) nowBtnLbl.innerText = I18n.getText('recenterNow');

        countdownSecLeft = 3;
        if (numText) numText.innerText = countdownSecLeft;
        if (subText) subText.innerText = isKo ? `3초 후 차량 위치 중심으로 자동 복귀합니다.` : `Auto-recentering map in 3 seconds.`;

        if (progressRing) progressRing.style.strokeDasharray = '100, 100';
        if (toast) toast.classList.remove('hidden');

        clearInterval(recenterCountdownInterval);
        recenterCountdownInterval = setInterval(() => {
            // Cancel countdown if user opened sidebar drawer
            const curSidebar = document.getElementById('sidebar-panel');
            if (curSidebar && curSidebar.classList.contains('active')) {
                clearInterval(recenterCountdownInterval);
                hideRecenterToast();
                return;
            }

            countdownSecLeft--;

            if (numText) numText.innerText = Math.max(0, countdownSecLeft);
            if (subText) subText.innerText = isKo ? `${countdownSecLeft}초 후 차량 위치 중심으로 자동 복귀합니다.` : `Auto-recentering map in ${countdownSecLeft} seconds.`;

            if (progressRing) {
                const pct = (countdownSecLeft / 3) * 100;
                progressRing.style.strokeDasharray = `${pct}, 100`;
            }

            if (countdownSecLeft <= 0) {
                clearInterval(recenterCountdownInterval);
                recenterMapToVehicle();
            }
        }, 1000);
    }

    function recenterMapToVehicle() {
        if(!isLiveNavActive && !currentEnd){
            startupFollow=true;
            if(!currentStart){
                if(mapHint)positionStartupMap(mapHint,StartupLocation.zoom(mapHint.accuracy));
                requestUserGpsLocation(false).catch(()=>{});
            }
        }
        isUserMapPanning = false;
        clearTimeout(recenterWaitTimer);
        clearInterval(recenterCountdownInterval);
        hideRecenterToast();
        // Recenter is also the explicit way out of a manual two-finger
        // rotation: restore the automatic heading-up orientation exactly.
        manualMapRotation = 0;
        lastAppliedMapRotation = null;

        // Close sidebar drawer when recentering so driver returns to clear navigation view
        setSidebarOpen(false);

        const btnGps = document.getElementById('btn-recenter-gps');
        if (btnGps) btnGps.classList.remove('panned');
        const wrapper = document.getElementById('map-perspective-wrapper');
        if (wrapper) wrapper.classList.remove('user-map-panning', 'manual-rotation-gesture');

        if (map && currentStart) {
            const follow = isLiveNavActive && currentSmoothLat !== null && currentSmoothLng !== null;
            const center = follow ? [currentSmoothLat, currentSmoothLng] : [currentStart.lat, currentStart.lng];
            map.setView(center, isLiveNavActive ? NAVIGATION_ZOOM : 17, { animate: !isLiveNavActive });
            applyMapRotation(compassMode === 'heading-up' ? currentHeading : 0);
        }
        syncDrivingView();drivingView?.recenter();
        if(isLiveNavActive&&!drivingView?.active()&&currentSmoothLat!==null)followFlatMap();
    }

    function hideRecenterToast() {
        const toast = document.getElementById('recenter-toast-banner');
        if (toast) toast.classList.add('hidden');
    }

    // Do not replace text nodes on every GPS sample. Keep the last raw
    // measurement available for a synchronous change of distance units.
    function hudText(element,value) {
        if(element && element.textContent!==value)element.textContent=value;
    }
    function hudData(element,key,value) {
        if(element.dataset[key]!==value)element.dataset[key]=value;
    }
    function setDistanceLabel(element, meters, long = false, prefix = '') {
        if (!element) return;
        hudData(element,'distanceMeters',String(Math.max(0, Number(meters) || 0)));
        hudData(element,'distanceLong',String(long));
        hudData(element,'distancePrefix',prefix);
        hudText(element,prefix + NavigationUnits.distance(meters, { long }));
    }

    function renderSpeedDisplay() {
        // One synchronous render from the same raw sample and unit state.
        // An asynchronous country result never changes the label alone.
        currentSpeedUnit = NavigationUnits.speedUnit();
        const stale=routeReference() && (drivingFixRejected || navigationRouteProgress.pending ||
            Date.now()-lastReliableFixAt>NavigationGuidance.SIGNAL_GAP_MS);
        hudText(document.getElementById('speed-val'),stale?'—':String(NavigationUnits.speed(lastDisplaySpeedKmh)));
        hudText(document.getElementById('speed-unit-val'),currentSpeedUnit);
        if (currentSpeedLimit !== null) {
            for (const id of ['limit-val-us', 'limit-val-kr']) hudText(document.getElementById(id),String(NavigationUnits.speed(currentSpeedLimit)));
        }
    }

    function refreshUnitPresentation() {
        const ko = I18n.getLanguage().startsWith('ko');
        const selector = document.getElementById('navigation-units');
        selector.value = NavigationUnits.getPreference();
        document.getElementById('navigation-units-label').textContent = ko ? '거리·속도 단위' : 'Distance and speed units';
        document.getElementById('driving-focus-label').textContent = ko ? '주행 집중 화면' : 'Focused driving display';
        document.getElementById('btn-route-analysis').textContent = ko ? '경로 분석 보기' : 'View route analysis';
        document.getElementById('btn-departures').textContent = ko ? '출발 시각 비교' : 'Compare departures';
        document.getElementById('btn-drive-report').textContent = ko ? '주행 품질 요약' : 'Drive quality summary';
        document.getElementById('btn-drive-replay').textContent = ko ? '주행 재생·눈부심 평가' : 'Drive replay & glare review';
        document.getElementById('btn-scene-status').textContent = ko ? '정밀 자료 상태·복구' : 'Scene data & repair';
        document.getElementById('btn-arrival-preview').textContent = ko ? '도착 구간 미리보기' : 'Preview arrival approach';
        document.getElementById('voice-destination-label').textContent=ko?'음성으로 목적지 검색':'Search by voice';
        document.getElementById('voice-search-language').setAttribute('aria-label',ko?'음성 입력 언어':'Voice input language');
        document.getElementById('voice-search-status').textContent=ko?'시스템 음성 입력 · 제공자에 따라 인터넷 필요':'System voice input · may require internet';
        document.getElementById('trip-tools-title').textContent=ko?'경유 및 경로 주변':'Stops and places along route';
        document.getElementById('btn-add-stop').textContent=ko?'주행 전 경유지 추가':'Add a stop before driving';
        document.getElementById('btn-next-stop').textContent=ko?'다음 목적지로':'Go to next destination';
        document.getElementById('btn-clear-stops').textContent=ko?'남은 경유 취소':'Clear remaining stops';
        document.getElementById('btn-route-fuel').textContent=ko?'경로 주변 주유소':'Fuel along route';
        renderEtaSettings();
        document.getElementById('btn-route-parking').textContent=ko?'경로 주변 주차장':'Parking along route';
        document.getElementById('rest-glare-hint').textContent=ko?
            '출발 전 주차장·주유소를 검색하면 휴식으로 역광을 줄일 수 있는 곳을 함께 표시합니다.':
            'Before departure, fuel and parking results flag stops where a break could reduce glare.';
        renderTripPlan();
        journeyControls?.render();
        document.getElementById('btn-compare-routes').textContent=ko?'대안 경로 비교':'Compare alternatives';
        document.getElementById('btn-more-routes').textContent=ko?'대안 경로 더 찾기 · 주변 도로 최대 2 MB':'Find more routes · nearby roads up to 2 MB';
        document.getElementById('offline-area-label').textContent=ko?'선택 저장 영역 · APK에 미포함':'Optional saved area · not bundled in APK';
        document.getElementById('auto-road-label').textContent=ko?'경로 주변 도로 자동 저장':'Save roads along my route automatically';
        document.getElementById('auto-road-help').textContent=ko?
            '경로 주변 도로를 Overpass에서 받습니다. 충전 중 비종량제 Wi-Fi에서는 생활권 도로와 미국·대한민국 장거리 도로 색인(GitHub)을 추가로 준비합니다. 24시간 최대 16MB · 7일 보관 · 끄면 자동 저장분만 삭제합니다.':
            'Uses Overpass for nearby roads. On unmetered Wi-Fi while plugged in, adds local roads and a US or South Korea road index from GitHub. Up to 16 MB per 24 h, kept for 7 days. Switching off clears only automatic saves.';
        RoadPack.updateAutomatic?.();
        document.getElementById('offline-simpler-label').textContent=ko?'오프라인에서 회전·연결도로가 적은 경로 선호':'Prefer fewer turns and service roads offline';
        document.getElementById('btn-close-journey-detail').textContent = ko ? '닫기' : 'Close';
        document.getElementById('btn-preview-voice').textContent = ko ? '한영 혼합 안내 미리 듣기' : 'Preview mixed-language guidance';
        document.getElementById('btn-arrival-summary').textContent = ko ? '도착 요약' : 'Trip summary';
        VoiceSettings.render();
        DriveExperience.render();
        NaviUI.translate();
        MapDetailSettings.render();
        selector.querySelector('[value="auto"]').textContent = ko ? '현재 위치에 따라 자동' : 'Automatic by current location';
        renderSpeedDisplay();
        document.querySelectorAll('[data-distance-meters]').forEach(element => setDistanceLabel(element, Number(element.dataset.distanceMeters), element.dataset.distanceLong === 'true', element.dataset.distancePrefix));
        const summary = document.getElementById('sum-dist');
        if (summary.closest('[data-totals="paused"]')) summary.textContent='—';
        else if (!summary.dataset.distanceMeters) summary.textContent = `-- ${NavigationUnits.system() === 'imperial' ? 'mi' : 'km'}`;
        document.getElementById('road-save-label').textContent = ko ? '선택 영역 저장/갱신' : 'Save / update selected area';
        placeSettings();
        for(const option of document.getElementById('offline-area-size').options){const side=NavigationUnits.distance(Number(option.value)*1000,{long:true});option.textContent=`${side} × ${side}`;}
        if (routeData) updateRouteOptionButtons(routeData);
        if (isLiveNavActive) {
            updateTurnBannerText(lastTurnPresentation.maneuver, lastTurnPresentation.glare, true);
            NativeNavigation.invalidate();
            if (!isFreeDriveMode && selectedRouteObj && !navigationRouteNeedsReliableOrigin && !offRouteRecoveryController) syncNativeRoute();
        }
    }

    function updateFlatRoadStyle() {
        const enabled=NavigationMap.settings(LocalPreferences.storage).style;
        for(const [theme,layer] of Object.entries(roadLayerSet?.primary||{})){
            if(layer?._glMap?.isStyleLoaded())NavigationMap.style(layer._glMap,theme==='dark',enabled,isLiveNavActive);
        }
    }

    function setupFeatureListeners() {
        DriveExperience.init();
        JourneyUI.init();
        StorageBudget.init(()=>isLiveNavActive||!!routeAbortController);
        MapDetailSettings.init(()=>{
            updateFlatRoadStyle();
            syncDrivingView();updateMapAttribution();
        });
        window.addEventListener('solarless:alerts',()=>{isSpeedingWarningActive=false;document.getElementById('speeding-warning-overlay').classList.add('hidden');updateTurnBannerText(lastTurnPresentation.maneuver,lastTurnPresentation.glare,true);});
        refreshDrivingFocus();
        document.getElementById('toggle-driving-focus').addEventListener('change', event => {
            drivingFocus = event.target.checked;
            try { localStorage.setItem('solarless_driving_focus', String(drivingFocus)); } catch (e) {}
            refreshDrivingFocus();
        });
        NavigationUnits.onChange(() => {
            TTSVoice.refreshUnits();
            refreshUnitPresentation();
        });
        document.getElementById('navigation-units').addEventListener('change', event => NavigationUnits.setPreference(event.target.value));
        VoiceSettings.init({canPreview:()=>!isLiveNavActive});
        document.getElementById('btn-preview-voice').addEventListener('click', () => {
            if (isLiveNavActive) {
                alert(I18n.getLanguage().startsWith('ko') ? '주행 안내를 종료한 뒤 음성을 미리 들어보세요.' : 'End navigation before testing the voice.');
            } else if (TTSVoice.isMuted()) {
                alert(I18n.getLanguage().startsWith('ko') ? '상단 스피커 버튼으로 음성을 켜 주세요.' : 'Enable voice using the speaker button first.');
            } else TTSVoice.preview();
        });
        // Top Left Logo & Top Right Settings Button Listeners
        const btnHeaderHome = document.getElementById('btn-header-home');
        const btnMobileToggle = document.getElementById('mobile-toggle-panel');

        const toggleSidebar = (e) => {
            if (e) { e.preventDefault(); e.stopPropagation(); }
            const sidebar = document.getElementById('sidebar-panel');
            document.getElementById('start-search-modal').classList.add('hidden');
            // Closing settings without a trip must restore the same map as pulling down search.
            if (!isLiveNavActive && !currentEnd) document.body.classList.add('map-browsing');
            if (pendingStopRequest || pendingFavoriteRequest) clearSearchMode();
            setSidebarOpen(!(sidebar && sidebar.classList.contains('active')));
        };

        if (btnMobileToggle) {
            btnMobileToggle.addEventListener('click', toggleSidebar);
        }

        if (btnHeaderHome) {
            btnHeaderHome.addEventListener('click', () => openSearchModal());
        }

        // OLED Heat & Battery Saver Mode Toggle Button
        const btnSaver = document.getElementById('btn-toggle-battery-saver');
        if (btnSaver) {
            btnSaver.addEventListener('click', toggleBatterySaverMode);
        }

        // Auto Dark Mode Toggle Checkbox
        const chkAutoDark = document.getElementById('toggle-auto-dark');
        if (chkAutoDark) {
            chkAutoDark.checked = isAutoDarkModeEnabled;
            LocalPreferences.bind(chkAutoDark,'solarless_auto_dark',preferenceFailed);
            chkAutoDark.addEventListener('change', (e) => {
                isAutoDarkModeEnabled = e.target.checked;
                checkAndUpdateMapTileTheme();
            });
        }

        // Toll-Free Route Avoidance Toggle Checkbox
        const chkTollFree = document.getElementById('toggle-toll-free');
        if (chkTollFree) {
            chkTollFree.addEventListener('change', (e) => {
                isTollFreeOnly = e.target.checked;
                const isKo = I18n.getLanguage().startsWith('ko');
                TTSVoice.speak(isTollFreeOnly ?
                    (isKo ? "무료 도로 우선 탐색이 설정되었습니다." : "Toll-free route preference enabled.") :
                    (isKo ? "일반 도로 탐색으로 전환합니다." : "Standard routing enabled."));

                if (currentEnd) {
                    updateRoute();
                }
            });
        }

        // High-Res Satellite View Toggle Checkbox
        const chkSatellite = document.getElementById('toggle-satellite-view');
        if (chkSatellite) {
            chkSatellite.addEventListener('change', (e) => {
                isSatelliteViewActive = e.target.checked;
                drivingView?.retry();
                checkAndUpdateMapTileTheme();
                syncDrivingView();
                const isKo = I18n.getLanguage().startsWith('ko');
                if(isSatelliteViewActive&&!useImagery()){
                    showApiNotice(isKo?'절전·데이터 절약·PiP 중에는 일반 지도를 사용합니다.':'Road map in use during battery saver, data saver or PiP.');
                    return;
                }
                TTSVoice.speak(isSatelliteViewActive ?
                    (isKo ? "고화질 위성 사진 지도로 전환합니다." : "Switched to satellite photo view.") :
                    (isKo ? "일반 내비게이션 지도로 전환합니다." : "Switched to standard navigation map."));
            });
        }

        // About App Modal Listeners (Front-Most Z-Index 9000 Layer)
        const btnAbout = document.getElementById('btn-about-app');
        const modalAbout = document.getElementById('about-app-modal');
        const btnCloseAbout = document.getElementById('btn-close-about-modal');

        if (btnAbout && modalAbout) {
            btnAbout.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                modalAbout.classList.remove('hidden');
                btnCloseAbout.focus({preventScroll:true});
            });
        }
        if (btnCloseAbout && modalAbout) {
            btnCloseAbout.addEventListener('click', () => {
                modalAbout.classList.add('hidden');
                btnAbout.focus({preventScroll:true});
            });
        }

        const btnCloseUpdate = document.getElementById('btn-close-update-modal');
        const modalUpdate = document.getElementById('update-modal');
        if (btnCloseUpdate && modalUpdate) {
            btnCloseUpdate.addEventListener('click', () => {
                modalUpdate.classList.add('hidden');
            });
        }

        // 1-Tap Quick Language Toggle Button (KO <-> EN)
        const btnLang = document.getElementById('btn-toggle-lang');
        if (btnLang) {
            btnLang.addEventListener('click', () => {
                const current = I18n.getLanguage();
                const nextLang = current.startsWith('ko') ? 'en-US' : 'ko-KR';

                const flagSpan = document.getElementById('lang-flag');
                const textSpan = document.getElementById('lang-text');

                if (nextLang.startsWith('en')) {
                    if (flagSpan) flagSpan.innerText = '🇺🇸';
                    if (textSpan) textSpan.innerText = 'EN';
                } else {
                    if (flagSpan) flagSpan.innerText = '🇰🇷';
                    if (textSpan) textSpan.innerText = 'KO';
                }

                I18n.setLanguage(nextLang);
                locatingStatus(locatingState);
                if(hintDot)hintDot.setTooltipContent(startupLabel(mapHint.live));
                renderSearchTitle();
                renderPreviewRequest();
                journeyControls?.refreshOfferText();
                refreshRouteLegend();
                TTSVoice.setLanguage(nextLang);
                refreshUnitPresentation();

                // Dynamically update solar info and buttons in new language
                updateSunInfo();

                // Re-evaluate dark/satellite state. The normal road layer is
                // deliberately identical in Korean and English.
                checkAndUpdateMapTileTheme();

                // Refresh Compass Mode Tag Text
                const compassTag = document.getElementById('compass-mode-tag');
                if (compassTag) {
                    compassTag.innerText = compassMode === 'heading-up' ? I18n.getText('compassHeading') : I18n.getText('compassNorth');
                }

                // Update Mobile Turn Banner Language if Active
                updateTurnBannerText(lastTurnPresentation.maneuver, lastTurnPresentation.glare, true);

                // Refresh Active Route Cards & Summary Text if Routes Exist
                if (routeData) {
                    updateRouteOptionButtons(routeData);
                    if (selectedRouteObj) {
                        updateSummaryBox(selectedRouteObj);
                    }
                }

                // Update Start Nav Buttons Text
                const liveBtn = document.getElementById('live-gps-nav-btn');
                const directMapBtn = document.getElementById('btn-map-start-nav');
                if (liveBtn) {
                    liveBtn.innerHTML = isLiveNavActive ?
                        `<i class="fa-solid fa-square"></i> ${I18n.getText('liveNavStop')}` :
                        `<i class="fa-solid fa-location-arrow"></i> ${I18n.getText('liveNavStart')}`;
                }
                if (directMapBtn) {
                    directMapBtn.innerHTML = isLiveNavActive ?
                        `<i class="fa-solid fa-square"></i> ${I18n.getText(isFreeDriveMode ? 'freeDriveStop' : 'mapStopNav')}` :
                        `<i class="fa-solid fa-play"></i> ${I18n.getText('mapStartNav')}`;
                }
                updateDrawerPrimaryActionButton();

                renderFavorites();
                renderRecentDestinationHistory();

                const msg = nextLang.startsWith('ko') ?
                    "한국어 지도 및 음성 안내가 설정되었습니다." :
                    "English map and voice guidance activated.";
                TTSVoice.speak(msg, true);
            });
        }
    }

    /* FIND NEXT UPCOMING TURN MANEUVER FROM CURRENT VEHICLE POSITION */
    function findNextManeuver(carLat, carLng) {
        if (!selectedRouteObj || !selectedRouteObj.analyzed) return null;
        const snap = isLiveNavActive
            ? snapNavigationPosition(carLat, carLng, currentHeading, selectedRouteObj)
            : NavigationGuidance.match(selectedRouteObj, { lat: carLat, lng: carLng,
                heading: currentHeading, timestamp: Date.now(), speedKmh: 0 });
        const turn=NavigationGuidance.next(selectedRouteObj,snap);
        if(turn){
            turn.cue=JunctionPreview.cuesFor(NavigationGuidance.model(selectedRouteObj),turn,window.RoadPack?.graph);
            turn.ordinalReliable=hasValidGpsHeading&&lastProcessedNavigationAccuracy<=10&&lastNavigationSpeedKmh>=8;
        }
        return turn;
    }

    /* MANEUVER TYPE+MODIFIER → ICON MAPPING */
    function getTurnManeuverSvg(direction, label) {
        // Navigation arrows need a long approach stem so the driver can read
        // the road movement at a glance. Rotating Font Awesome's compact
        // arrow-turn-up glyph produced a very short stem on Android WebView.
        const paths = {
            left: 'M50 56V35C50 24.5 41.5 16 31 16H12 M22 6L12 16L22 26',
            right: 'M14 56V35C14 24.5 22.5 16 33 16H52 M42 6L52 16L42 26',
            uturn: 'M46 56V29C46 12 18 12 18 29V48 M8 38L18 48L28 38'
        };
        const path = paths[direction];
        if (!path) return '';
        return `<svg class="maneuver-icon maneuver-turn-svg" data-maneuver="${direction}" viewBox="0 0 64 64" role="img" aria-label="${label}" focusable="false"><path d="${path}"></path></svg>`;
    }

    function forkIcon(modifier,turn) {
        const direction=/^(?:(?:slight|sharp) )?(left|right)$/.exec(modifier)?.[1];
        const svg=paths=>'<svg class="maneuver-icon maneuver-turn-svg fork-icon" viewBox="0 0 64 64" aria-hidden="true" focusable="false">'+paths+'</svg>';
        if (direction) {
            const mirror=direction==='left'?'translate(64 0) scale(-1 1)':'';
            return svg('<g class="fork-'+direction+'" transform="'+mirror+'">'+
                '<path class="fork-inactive" d="M32 43Q32 35 27.5 28.5L17 13.5"/>'+
                '<path d="M32 54V43Q32 35 36.5 28.5L43.5 18.5"/>'+
                '<path class="fork-head" d="M50 9L49 25.5L35 15.5Z"/></g>');
        }
        if (modifier==='straight') {
            const choice=turn?.junction && selectedRouteObj && JunctionPreview.choice(NavigationGuidance.model(selectedRouteObj),turn);
            const sides=choice?choice.arms.map(a=>(a-choice.out+540)%360-180):[];
            const muted=(sides.some(a=>a<0)?'M32 50Q32 43 27 38L11 22':'')+
                (sides.some(a=>a>0)?'M32 50Q32 43 37 38L53 22':'');
            return svg((muted?'<path class="fork-inactive" d="'+muted+'"/>':'')+
                '<path d="M32 54V20"/><path class="fork-head" d="M32 8L23.5 22H40.5Z"/>');
        }
        return svg('<path class="fork-neutral" d="M32 54V43Q32 35 27.5 29L14 11M32 43Q32 35 36.5 29L50 11M12 23L14 11L26 12.5M52 23L50 11L38 12.5"/>');
    }

    function bannerAction(turn, ko) {
        if (/^exit (roundabout|rotary)$/.test(turn.type)) return ko?'회전교차로 진출':'Exit roundabout';
        if (!/roundabout|rotary/.test(turn.type)) return TTSVoice.getManeuverText(turn.type, turn.modifier);
        const n=Number(turn.exit);
        return Number.isInteger(n)&&n>0
            ? (ko?'회전교차로 '+n+'번째 출구':'Roundabout · exit '+n)
            : (ko?'회전교차로':'Roundabout');
    }

    function getManeuverIcon(type, modifier, turn) {
        if (type === 'arrive') return '<i class="fa-solid fa-flag-checkered"></i>';
        if (/^(roundabout|rotary|roundabout turn)$/.test(type)) {
            const cw=NavigationGuidance.clockwise(turn,currentCountryCode||currentCountry);
            // Enter from below. In screen coordinates a decreasing arc goes up the right side.
            return '<svg class="maneuver-icon circle-arrow" data-flow="'+(cw?'cw':'ccw')+
                '" viewBox="0 0 64 64" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+
                '<g transform="'+(cw?'translate(64 0) scale(-1 1)':'')+'"><path d="M32 59V48A19 19 0 1 0 13 29M5 21L13 30L22 21"/></g></svg>';
        }
        const normalizedModifier = String(modifier || '').trim().toLowerCase();
        // Provider merge steps can announce a left/right turn. Follow the spoken direction.
        if(type==='merge' && !/^(left|right|sharp left|sharp right|uturn)$/.test(normalizedModifier)){
            const flip=normalizedModifier.includes('right')?'translate(64 0) scale(-1 1)':'';
            return '<svg class="maneuver-icon maneuver-turn-svg merge-icon" viewBox="0 0 64 64" aria-hidden="true"><g transform="'+flip+'">'+
                '<path class="fork-inactive" d="M26 56V29"/><path d="M49 56Q49 44 37 39T26 24V8M13 20L26 7L39 20"/></g></svg>';
        }
        if (type === 'fork') return forkIcon(normalizedModifier,turn);
        // Left/right/U-turn use purpose-built road-shaped SVG paths. Slight
        // and sharp turns retain the long straight arrow with a deterministic
        // CSS rotation because their diagonal approach remains legible.
        switch (normalizedModifier) {
            case 'left': return getTurnManeuverSvg('left', 'left turn');
            case 'right': return getTurnManeuverSvg('right', 'right turn');
            case 'slight left': return '<i class="fa-solid fa-arrow-up maneuver-icon maneuver-slight-left" aria-label="slight left"></i>';
            case 'slight right': return '<i class="fa-solid fa-arrow-up maneuver-icon maneuver-slight-right" aria-label="slight right"></i>';
            case 'sharp left': return getTurnManeuverSvg('left', 'sharp left');
            case 'sharp right': return getTurnManeuverSvg('right', 'sharp right');
            case 'uturn': return getTurnManeuverSvg('uturn', 'U-turn');
            case 'straight': return '<i class="fa-solid fa-arrow-up maneuver-icon maneuver-straight" aria-label="straight"></i>';
            default: return '<i class="fa-solid fa-arrow-up maneuver-icon maneuver-straight" aria-label="straight"></i>';
        }
    }

    /* TURN BANNER WITH MANEUVER + ESTIMATED GLARE POSSIBILITY OVERLAY */
    function retainGuidance() {
        if(temporaryStop.status().held){showGuidanceHold('stop');return;}
        const ref=routeReference();
        if(!ref) {
            if(temporaryStop.status().resuming&&!drivingFixRejected&&Date.now()-lastGpsTimestamp<4000){
                showGuidanceHold('position');return;
            }
            TTSVoice.uncertainPosition();
            showGuidanceHold('position');
            return;
        }
        const now=Date.now();
        ref.holdSince??=Math.min(now,ref.at+NavigationGuidance.SIGNAL_GAP_MS);
        const reason=navigationRouteProgress.result?.reason;
        // Never restore a contradicted arrow after a weaker follow-up sample.
        if(reason==='opposite-direction' || reason==='reacquiring')ref.retired=true;
        const brief=now>=ref.at && now-ref.holdSince<6000 && now-ref.at<NavigationGuidance.EXPIRED_FIX_MS;
        const recent=brief && !ref.retired && ref.turn && ref.turn.type!=='arrive';
        TTSVoice.uncertainPosition(brief);
        showGuidanceHold(recent?'reference':'position',recent?ref.turn:null);
    }

    function resumeTripTotals() {
        const summary=document.getElementById('route-summary-box');
        if(summary?.dataset.totals)delete summary.dataset.totals;
    }

    function holdTripTotals(brief) {
        const summary=document.getElementById('route-summary-box');
        if(!summary || isFreeDriveMode)return;
        const state=brief?'last':'paused';
        if(summary.dataset.totals!==state)summary.dataset.totals=state;
        if(brief)return;
        for(const id of ['sum-time','sum-dist','sum-duration']){
            const el=document.getElementById(id);
            if(el.textContent!=='—')el.textContent='—';
            if(el.hasAttribute('title'))el.removeAttribute('title');
        }
        const dist=document.getElementById('sum-dist');
        if(dist.dataset.distanceMeters)delete dist.dataset.distanceMeters;
    }

    function showGuidanceHold(mode,turn=null) {
        const ko=I18n.getLanguage().startsWith('ko');
        const banner=document.getElementById('mobile-turn-banner');
        // A brief drop must not move the camera's top inset while the driver
        // is still approaching the same turn. A new fix or a long loss releases it.
        if(!banner.dataset.hold && (mode==='reference' || mode==='position')){
            banner.style.setProperty('--last-turn-height',banner.getBoundingClientRect().height+'px');
        }
        const acquiring=mode==='position' && !!navigationRouteProgress.pending && !drivingFixRejected &&
            Date.now()-navigationRouteProgress.pending.timestamp<=NavigationGuidance.SIGNAL_GAP_MS;
        const last=routeReference();
        const age=last?Date.now()-last.at:Infinity;
        holdTripTotals(mode==='reference'||mode==='stop'||(mode==='position'&&age>=0&&age<30000));
        banner.toggleAttribute('data-reacquiring',acquiring);
        lastTurnPresentation={maneuver:null,glare:0};
        document.body.classList.remove('near-turn');
        banner.classList.remove('hazard','junction-close');
        delete banner.dataset.junctionPhase;
        banner.dataset.hold=mode;
        JourneyUI.junction(null,null,false);
        for (const id of ['banner-sign','banner-road','banner-lanes','banner-following']) {
            const item=document.getElementById(id);
            if (item) item.hidden=true;
        }
        const [icon,headline,detail]=mode==='stop'
            ? ['fa-pause',ko?'일시 정차 중':'Temporary stop',ko?'출발하면 안내를 계속합니다':'Guidance resumes when you move']
            : mode==='reference'
            ? ['',ko?'직전 안내':'Last guidance',turn.name || turn.ref || (ko?'도로 위치 확인 중':'Checking road position')]
            : mode==='pending'
            ? ['fa-arrows-rotate',ko?'경로 재탐색':'Rerouting…',ko?'새 경로 계산 중':'Calculating new route']
            : mode==='near-end'
            ? ['fa-location-dot',ko?'목적지 부근':'Near destination',ko?'진입로와 현재 위치 확인 중':'Checking position near the entrance']
            : mode==='offline'
            ? ['fa-plug-circle-xmark',ko?'네트워크 없음':'No network',ko?'연결 시 자동 재탐색':'Will reroute when online']
            : mode==='retry'
            ? ['fa-route',ko?'경로 확인 대기':'Off route',ko?'새 경로 확인 후 안내합니다':'Waiting for a verified route']
            : ['fa-circle-dot',acquiring?(ko?'위치 다시 잡는 중':'Updating location'):(ko?'경로 유지 중':'Route retained'),
                ko?'도로 위치 확인 중':'Checking road position'];
        const html=turn?getManeuverIcon(turn.type,turn.modifier,turn):'<i class="fa-solid '+icon+'"></i>';
        const slot=document.getElementById('banner-turn-icon');
        if (turn || !slot.firstElementChild?.classList.contains(icon)) slot.innerHTML=html;
        document.getElementById('banner-dist').textContent=turn?'—':headline;
        document.getElementById('banner-desc').textContent=turn?headline:detail;
        if(turn){
            const road=document.getElementById('banner-road');
            if(road.textContent!==detail)road.textContent=detail;
            road.hidden=false;
        }
        updatePipHud(headline,'—','—',html,false,'—');
    }

    function renderProvisionalGuidanceBanner() {
        JourneyUI.junction(null,null,false);
        syncGpsControl();
        document.getElementById('banner-lanes').hidden = true;
                if(document.getElementById('banner-sign'))document.getElementById('banner-sign').hidden=true;
        const following = document.getElementById('banner-following');
        if (following) following.hidden = true;
        const ko = I18n.getLanguage().startsWith('ko');
        updatePipHud(ko ? 'GPS 수신 대기' : 'Waiting for GPS', document.getElementById('sum-time')?.innerText || '--',
            '—', '<i class="fa-solid fa-satellite-dish"></i>', false, document.getElementById('sum-dist')?.innerText || '--');
    }

    function updateTurnBannerText(nextManeuver, glareRisk, presentationOnly = false) {
        syncGpsControl();
        if(temporaryStop.status().held&&!liveDestinationBackup){showGuidanceHold('stop');return;}
        if (isLiveNavActive && !isFreeDriveMode && navigationRouteNeedsReliableOrigin) {
            lastTurnPresentation = { maneuver: null, glare: 0 };
            renderProvisionalGuidanceBanner();
            return;
        }
        // A preference refresh must not revive a previously paused turn.
        if (presentationOnly && isLiveNavActive && !isFreeDriveMode && offRouteRecoveryController) {
            showGuidanceHold('pending');
            return;
        }
        if(presentationOnly && routeReference() && signalUncertain()){
            retainGuidance();
            return;
        }
        if (presentationOnly && isLiveNavActive && !isFreeDriveMode &&
            (!lastReliableFixAt || Date.now() - lastReliableFixAt > 10000 || offRouteEvidence.confirmed ||
                (navigationRouteProgress.result && !navigationRouteProgress.result.isSnapped))) return;
        lastTurnPresentation = { maneuver: nextManeuver, glare: glareRisk };
        const matched=navigationRouteProgress.result;
        if(!presentationOnly && isLiveNavActive && !isFreeDriveMode && matched?.isSnapped && !signalUncertain() &&
            !liveDestinationBackup && !offRouteRecoveryController && !offRouteEvidence.confirmed) {
            if(nextManeuver){
                if(FieldJournal.running())nextManeuver.decisionAt=Date.now();
                FieldJournal.trace('lead',nextManeuver,lastNavigationSpeedKmh,matched.timestamp);
            }
            navigationRouteProgress.reference={turn:nextManeuver,at:matched.timestamp,
                point:[matched.lng,matched.lat],index:matched.segmentIndex};
        }
        document.body.classList.toggle('near-turn',!!nextManeuver&&nextManeuver.type!=='arrive'&&nextManeuver.distanceFromCar<=400);
        if(!AlertSettings.allows('glare','visual'))glareRisk=0;
        const banner = document.getElementById('mobile-turn-banner');
        if (!banner) return;

        const isKo = I18n.getLanguage().startsWith('ko');
        const bannerDist = document.getElementById('banner-dist');
        NaviUI.warning(glareRisk,liveGlareAssessment,isFreeDriveMode);
        const bannerDesc = document.getElementById('banner-desc');
        const bannerIcon = document.getElementById('banner-turn-icon');
        const laneElement = document.getElementById('banner-lanes');
        const camera = JourneyPolicy.camera(nextManeuver, lastNavigationSpeedKmh);
        if(!camera.close&&drivingFocus&&autoZoomToggle.checked)camera.zoom=driveBand==='fast'?15:driveBand==='city'?17:16;
        if(!camera.close&&matched?.isSnapped&&autoZoomToggle.checked&&lastNavigationSpeedKmh<55&&
            DrivingView.curve({segments:selectedRouteObj?.analyzed?.segments,index:matched.segmentIndex,speed:lastNavigationSpeedKmh}))
            camera.zoom=Math.max(camera.zoom,18);
        const approachingEnd=isLiveNavActive&&!isFreeDriveMode&&DrivingView.finalApproach({
            maneuver:nextManeuver,reliable:matched?.isSnapped&&!signalUncertain()&&!offRouteEvidence.confirmed,
            end:selectedRouteObj?.analyzed?.coordinates?.at(-1),remaining:matched?.remainingMeters,
            speed:lastNavigationSpeedKmh,autoZoom:true
        });
        if(approachingEnd)camera.zoom=matched.remainingMeters<=115?19:18;
        const junction=JunctionPresentation.present(nextManeuver,lastNavigationSpeedKmh,isKo);
        delete banner.dataset.hold;
        banner.removeAttribute('data-reacquiring');
        resumeTripTotals();
        hudData(banner,'junctionPhase',junction.phase);
        let sign=document.getElementById('banner-sign');
        if(!sign){sign=document.createElement('div');sign.id='banner-sign';sign.className='banner-sign';bannerDesc.before(sign);}
        hudText(sign,junction.sign||'');sign.hidden=!junction.sign||junction.compact;
        banner.classList.toggle('junction-close', camera.close);
        const roadElement=document.getElementById('banner-road');
        const showRoad=camera.close||(nextManeuver?.type!=='arrive'&&nextManeuver?.distanceFromCar<=500);
        hudText(roadElement,showRoad?JunctionPresentation.road(nextManeuver,!sign.hidden,isKo):'');
        roadElement.hidden=!roadElement.textContent;
        if (isLiveNavActive && !drivingView?.active() && !isUserMapPanning && !isPipMode && autoZoomToggle.checked && map && Date.now() - lastJunctionZoom >= (approachingEnd||camera.close?1000:5000)) {
            lastJunctionZoom = Date.now();
            if (map.getZoom() !== camera.zoom) map.setZoom(camera.zoom, { animate: false });
        }
        const lanes = junction.lanes;
        const laneHint=lanes&&DriveAssist.laneAdvice(nextManeuver);
        let followingElement = document.getElementById('banner-following');
        if (!followingElement) {
            followingElement = document.createElement('div');
            followingElement.id = 'banner-following';
            followingElement.className = 'banner-following';
            laneElement.after(followingElement);
        }
        const following = /roundabout|rotary/.test(nextManeuver?.type) && /^exit (roundabout|rotary)$/.test(junction.following?.type)
            ? null : junction.following;
        const pair=!!(following && nextManeuver.paired);
        banner.classList.toggle('turn-pair',pair);
        followingElement.hidden = !following || following.distanceAfter > 300;
        const followingText = followingElement.hidden ? '' : (isKo
            ? `이어서 ${NavigationUnits.distance(following.distanceAfter)} 후 ${bannerAction(following,isKo)} · ${NavigationGuidance.shortRoad(following, true)}`
            : `Then in ${NavigationUnits.distance(following.distanceAfter)}, ${bannerAction(following,isKo)} · ${NavigationGuidance.shortRoad(following, false)}`);
        if(followingElement.hidden)hudText(followingElement,'');
        else {
            const graphic=getManeuverIcon(following.type,following.modifier,following);
            const key=JSON.stringify([followingText,graphic,pair]);
            if(!followingElement.firstElementChild || followingElement._turnKey!==key){
                followingElement._turnKey=key;
                const words=document.createElement('span');words.textContent=followingText;
                const icon=document.createElement('span');icon.className='banner-following-icon';icon.setAttribute('aria-hidden','true');
                icon.innerHTML=graphic;const compact=document.createElement('span');
                compact.className='turn-short';compact.setAttribute('aria-hidden','true');
                compact.textContent=[NavigationUnits.distance(following.distanceAfter),NavigationGuidance.shortRoad(following,isKo)].filter(Boolean).join(' · ');
                words.className='turn-long';
                followingElement.replaceChildren(icon,words,compact);
                followingElement.dataset.then=pair?(isKo?'바로':'Then'):(isKo?'이어서':'Then');
            }
        }
        laneElement.hidden = !lanes;
        laneElement.textContent = lanes ? (isKo
            ? `왼쪽부터 ${lanes.valid.join(', ')}번 차로 이용 · 총 ${lanes.total}차로 · 지도 정보, 현재 차로 미감지`
            : `Use lane ${lanes.valid.join(', ')} from left · ${lanes.total} lanes · Map guidance, current lane not detected`) : '';

        if(laneHint?.preferred)laneElement.textContent+=isKo?' · 다음 회전은 '+laneHint.toward.replace('left','왼쪽').replace('right','오른쪽'):' · Then '+laneHint.toward;
        if (lanes && lanes.total <= 6) {
            const chips = document.createElement('div'); chips.className = 'lane-chips'; chips.setAttribute('aria-hidden', 'true');
            for (let i = 1; i <= lanes.total; i++) {
                const chip = document.createElement('span'); chip.className = lanes.valid.includes(i) ? 'lane-valid' : 'lane-other';
                const arrow = NavigationGuidance.laneArrows(lanes.indications?.[i-1]);
                if(i===laneHint?.preferred)chip.classList.add('lane-preferred');
                chip.textContent = arrow || String(i); chips.appendChild(chip);
            }
            const advice=document.createElement('span');
            advice.textContent=laneElement.textContent;
            advice.className='lane-detail';
            const label=document.createElement('strong');
            label.setAttribute('aria-hidden','true');
            const single=lanes.valid.length===1&&lanes.total>1?lanes.valid[0]:0;
            label.textContent=single===1?(isKo?'왼쪽 차로':'Left lane'):
                single===lanes.total?(isKo?'오른쪽 차로':'Right lane'):
                (isKo?'왼쪽부터 '+lanes.valid.join('·')+'차로':'From left · '+lanes.valid.join(', '));
            laneElement.replaceChildren(advice,chips,label);
        }
        if (nextManeuver && nextManeuver.type !== 'arrive') {
            const dist = nextManeuver.distanceFromCar || 0;
            const formattedDist = NavigationUnits.distance(dist);
            const distPrefix = isKo ? `${formattedDist} 앞` : `In ${formattedDist}`;

            hudText(bannerDist,distPrefix);

            // Turn instruction text
            const turnText = bannerAction(nextManeuver,isKo);
            const roadName = !sign.hidden?JunctionPresentation.road(nextManeuver,true,isKo):NavigationGuidance.roadLabel(nextManeuver, isKo);

            let descText;
            if (isKo) {
                descText = roadName
                    ? `${roadName} ${I18n.getText('turnToward')} ${turnText}`
                    : turnText;
            } else {
                descText = roadName
                    ? `${turnText} ${I18n.getText('turnToward')} ${roadName}`
                    : turnText;
            }

            // Glare overlay warning
            // Keep both actions in the main instruction before the first turn.
            // The distance above it always refers to the FIRST maneuver.
            const action=t=>{
                if(!/^(off ramp|fork)$/.test(t.type)||t.exits)return bannerAction(t,isKo);
                return /left/.test(t.modifier)?(isKo?'왼쪽 진입':'Keep left'):(isKo?'오른쪽 진입':'Keep right');
            };
            const instruction = pair ? action(nextManeuver)+(isKo?' 후 바로 '+action(following):', then '+action(following).toLowerCase()) :
                (showRoad&&roadElement.textContent)||junction.compact ? turnText : descText;
            // PiP has only one line for the instruction and no separate street label.
            if(pair||junction.compact||camera.close)descText=instruction;
            if (glareRisk > 0.45) {
                descText += isKo ? ' ☀️ 눈부심 예상' : ' ☀️ Glare predicted';
            }
            banner.classList.toggle('hazard',glareRisk > 0.45);

            if (liveGlareAssessment.uncertain&&AlertSettings.allows('glare','visual')) descText += isKo ? ' · 눈부심 가능 · 차폐/기상 미확인' : ' · Possible glare · shade/weather unverified';
            hudText(bannerDesc,instruction);
            const maneuverIcon=getManeuverIcon(nextManeuver.type,nextManeuver.modifier,nextManeuver);
            if (bannerIcon && (bannerIcon._html!==maneuverIcon || bannerIcon._node!==bannerIcon.firstChild)) {
                bannerIcon.innerHTML=maneuverIcon;
                bannerIcon._html=maneuverIcon;
                bannerIcon._node=bannerIcon.firstChild;
            }
            updatePipHud(
                descText,
                document.getElementById('sum-time')?.innerText || '--',
                formattedDist,
                maneuverIcon,
                glareRisk > 0.45,
                document.getElementById('sum-dist')?.innerText || '--'
            );
        } else {
            const formattedDist = approachingEnd ? NavigationUnits.distance(matched.remainingMeters) : '—';
            hudText(bannerDist,formattedDist);

            if (glareRisk > 0.45) {
                if (bannerDesc) bannerDesc.innerText = I18n.getText('turnBannerGlare');
                banner.classList.add('hazard');
                if (bannerIcon) bannerIcon.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i>';
            } else {
                if (bannerDesc) bannerDesc.innerText = liveGlareAssessment.uncertain&&AlertSettings.allows('glare','visual')
                    ? (isKo ? '눈부심 가능 · 차폐/기상 미확인' : 'Possible glare · shade/weather unverified')
                    : approachingEnd ? (isKo?'목적지 부근':'Near destination')
                    : (isKo ? '전방 도로를 확인하세요' : 'Observe the road ahead');
                banner.classList.remove('hazard');
                if (bannerIcon) bannerIcon.innerHTML = approachingEnd ? getManeuverIcon('arrive') : '<i class="fa-solid fa-arrow-up"></i>';
            }
            updatePipHud(
                bannerDesc ? bannerDesc.innerText : '--',
                document.getElementById('sum-time')?.innerText || '--',
                formattedDist,
                bannerIcon ? bannerIcon.innerHTML : '<i class="fa-solid fa-arrow-up"></i>',
                glareRisk > 0.45,
                document.getElementById('sum-dist')?.innerText || '--'
            );
        }
        JourneyUI.junction(selectedRouteObj,nextManeuver,(pair||junction.phase==='prepare')&&(camera.close||nextManeuver?.junction||nextManeuver?.following)&&isLiveNavActive&&!isFreeDriveMode&&!isPipMode);
    }

    /* HARDWARE AMBIENT LIGHT SENSOR & TUNNEL DETECTION FOR AUTO DARK THEME */
    function initAmbientLightSensor() {
        if ('AmbientLightSensor' in window) {
            try {
                const sensor = new AmbientLightSensor({ frequency: 1 });
                sensor.onreading = () => {
                    // Under 30 lux indicates tunnel/indoor/dark underground parking
                    if (sensor.illuminance < 30) {
                        if (!isAmbientLightDark) {
                            isAmbientLightDark = true;
                            checkAndUpdateMapTileTheme();
                        }
                    } else if (sensor.illuminance > 80) {
                        if (isAmbientLightDark) {
                            isAmbientLightDark = false;
                            checkAndUpdateMapTileTheme();
                        }
                    }
                };
                sensor.onerror = (e) => {
                    console.log("AmbientLightSensor notice:", e.error);
                };
                sensor.start();
            } catch (err) {
                console.log("AmbientLightSensor init notice:", err);
            }
        }

        // Fallback for devices supporting devicelight event
        window.addEventListener('devicelight', (e) => {
            if (e.value < 30) {
                if (!isAmbientLightDark) {
                    isAmbientLightDark = true;
                    checkAndUpdateMapTileTheme();
                }
            } else if (e.value > 80) {
                if (isAmbientLightDark) {
                    isAmbientLightDark = false;
                    checkAndUpdateMapTileTheme();
                }
            }
        });
    }

    function useImagery(){
        return isSatelliteViewActive && !isBatterySaverActive && !isPipMode &&
            !navigator.connection?.saveData && document.visibilityState!=='hidden';
    }
    function useFlatImagery(){
        return useImagery() && !(isLiveNavActive && drivingViewWanted && roadLayerSet?.vectorSupported);
    }
    function fallbackFromImagery(){
        if(!isSatelliteViewActive)return;
        isSatelliteViewActive=false;
        document.getElementById('toggle-satellite-view').checked=false;
        checkAndUpdateMapTileTheme();
        syncDrivingView();
        showApiNotice(I18n.getLanguage().startsWith('ko')?'위성 사진을 불러오지 못해 일반 지도로 전환했습니다.':'Imagery unavailable. Switched to the road map.');
    }
    let creditsStarted=false;
    function showLaunchCredits(){
        if(creditsStarted)return;
        creditsStarted=true;
        const el=document.getElementById('launch-map-sources');
        let left=5200,start=0,timer;
        function update(){
            clearTimeout(timer);
            const now=performance.now();
            if(!el.hidden)left-=now-start;
            el.hidden=document.hidden||left<=0;
            if(left<=0){document.removeEventListener('visibilitychange',update);return;}
            if(!el.hidden){start=now;timer=setTimeout(update,left+20);}
        }
        document.addEventListener('visibilitychange',update);
        requestAnimationFrame(update);
    }
    function updateMapAttribution() {
        const attribution = document.getElementById('map-attribution-text');
        if (!attribution || !window.MapProvider) return;
        const tilted = !!drivingView?.active();
        const satellite = tilted ? useImagery() : currentTileLayer === satelliteTileLayer;
        const raster = !tilted && (isRasterMapFallbackActive || !roadLayerSet?.vectorSupported);
        const html = MapProvider.attributionFor({ satellite, terrain: tilted && creditedTerrain, fallbackActive:raster, vectorSupported:!raster });
        if (attribution.dataset.source === html) return;
        attribution.dataset.source = html;
        attribution.innerHTML = html;
        document.getElementById('legend-map-sources').innerHTML=html;
        document.getElementById('home-map-sources').innerHTML=html;
        document.getElementById('launch-map-sources').innerHTML=html;
        showLaunchCredits();
        const required = document.getElementById('map-credit-required');
        required.innerHTML = satellite ? '<a href="https://www.esri.com/" target="_blank" rel="noopener noreferrer">Powered by Esri</a>' :
            raster ? MapProvider.ATTRIBUTION.osm : '';
        required.hidden = !required.textContent;
    }

    function activateRasterMapFallback(reason) {
        StartupMap.close();
        if (isRasterMapFallbackActive || !roadLayerSet || !map) return;
        isRasterMapFallbackActive = true;

        const failedLayer = currentTileLayer;
        if (failedLayer && map.hasLayer(failedLayer)) map.removeLayer(failedLayer);
        lightTileLayer = MapProvider.layerForTheme(roadLayerSet, 'light', true);
        darkTileLayer = MapProvider.layerForTheme(roadLayerSet, 'dark', true);
        currentTileLayer = null;

        // Do not expose coordinates or URLs in production logs. The short
        // reason only identifies the renderer/fetch stage for diagnostics.
        console.warn('Vector basemap unavailable; using OSM raster fallback:', reason || 'unknown');
        checkAndUpdateMapTileTheme();
        updateMapAttribution();
    }

    function monitorVectorMapLayer(layer) {
        if (isRasterMapFallbackActive || !layer || typeof layer.getMaplibreMap !== 'function') return;
        const glMap = layer.getMaplibreMap();
        if (!glMap || layer.__solarLessMonitoredGlMap === glMap) return;
        layer.__solarLessMonitoredGlMap = glMap;

        const active=()=>currentTileLayer===layer&&layer.getMaplibreMap()===glMap&&map.hasLayer(layer);
        LaunchRoads.monitor(glMap,{
            active,dark:layer===darkTileLayer,hint:()=>mapHints.read(),current:()=>currentStart,
            hasFix:()=>!currentEnd&&currentStart?.source!=='selected-address'&&gpsLastFixAt>0,
            canSave:()=>!isLiveNavActive&&!currentEnd&&startupFollow&&gpsPermissionState==='fine-granted'&&
                !isBatterySaverActive&&!document.body.classList.contains('thermal-reduced')&&Date.now()-gpsLastFixAt<30000
        });
        let loaded = glMap.loaded?.()===true;
        let recentErrors = [];
        const stillCurrent = () => !isRasterMapFallbackActive && currentTileLayer === layer &&
            typeof layer.getMaplibreMap === 'function' && layer.getMaplibreMap() === glMap;
        const loadTimer = setTimeout(() => {
            if (!loaded && stillCurrent()) activateRasterMapFallback('vector-load-timeout');
        }, VECTOR_MAP_LOAD_TIMEOUT_MS);

        glMap.once('load', () => {
            loaded = true;
            clearTimeout(loadTimer);
        });
        glMap.on('error', () => {
            if (!stillCurrent()) return;
            const now = Date.now();
            recentErrors = recentErrors.filter(time => now - time < 10000);
            recentErrors.push(now);
            // A single missing glyph/tile must not discard an otherwise usable
            // map. Repeated startup errors or a sustained runtime failure do.
            const threshold = loaded ? 6 : 2;
            if (recentErrors.length >= threshold) activateRasterMapFallback('repeated-vector-errors');
        });

        const canvas = typeof glMap.getCanvas === 'function' ? glMap.getCanvas() : null;
        if (canvas) {
            canvas.addEventListener('webglcontextlost', event => {
                if (event && typeof event.preventDefault === 'function') event.preventDefault();
                if (stillCurrent()) activateRasterMapFallback('webgl-context-lost');
            }, { once: true });
        }
    }

    function addBaseLayerSafely(layer) {
        if (!layer || !map || waitingForMap) return;
        if(drivingView?.active())return;
        try {
            if(isRasterMapFallbackActive||layer===satelliteTileLayer)StartupMap.close();
            layer.addTo(map);
            monitorVectorMapLayer(layer);
        } catch (error) {
            if (!isRasterMapFallbackActive && roadLayerSet && roadLayerSet.vectorSupported) {
                activateRasterMapFallback('vector-initialization-error');
                return;
            }
            console.warn('Basemap layer could not be added:', error && error.message ? error.message : 'unknown');
        }
    }

    /* REAL-TIME DYNAMIC GPS SUNCALC ASTRONOMICAL SUNRISE/SUNSET & TUNNEL/LIGHT DARK MODE SWITCHING */
    function checkAndUpdateMapTileTheme() {
        let targetTileLayer = null;

        if (useFlatImagery()) {
            targetTileLayer = satelliteTileLayer;
        } else {
            targetTileLayer = lightTileLayer;

            if (isAutoDarkModeEnabled) {
                const dateObj = isRealTimeMode ? new Date() : getDateFromMinutes(selectedTimeMinutes);
                let evalLat = null;
                let evalLng = null;
                if (currentStart && typeof currentStart.lat === 'number') {
                    evalLat = currentStart.lat;
                    evalLng = currentStart.lng;
                } else if (map && map.getCenter) {
                    const center = map.getCenter();
                    if (center && typeof center.lat === 'number') {
                        evalLat = center.lat;
                        evalLng = center.lng;
                    }
                }

                let isNight = false;
                if (evalLat !== null && evalLng !== null && (evalLat !== 0 || evalLng !== 0)) {
                    const sunPos = SunCalc.getPosition(dateObj, evalLat, evalLng);
                    // Auto Dark Mode triggers when sun altitude is below horizon (sunPos.altitude < -0.02)
                    isNight = (sunPos.altitude < -0.02);
                }

                // 3-Pillar Hybrid Dark Mode: Night Time OR OSM Road Tunnel Tag OR Hardware Ambient Light Sensor
                const isDarkTheme = isNight || isCurrentRoadTunnel || isAmbientLightDark;
                if (isDarkTheme) {
                    targetTileLayer = darkTileLayer;
                }
            }
        }

        document.body.classList.toggle('night-ui', !!darkTileLayer && targetTileLayer === darkTileLayer);
        if (currentTileLayer !== targetTileLayer) {
            const routeInk = RoutePresentation.guidanceInk(targetTileLayer === darkTileLayer, targetTileLayer === satelliteTileLayer);
            const mapStyle = map.getContainer().style;
            mapStyle.setProperty('--route-road-ink', routeInk.normal);
            mapStyle.setProperty('--route-edge-ink', routeInk.edge);
            if (currentTileLayer && map.hasLayer(currentTileLayer)) {
                map.removeLayer(currentTileLayer);
            }
            currentTileLayer = targetTileLayer;
            addBaseLayerSafely(currentTileLayer);
        }
        updateMapAttribution();
    }

    /* OLED HEAT & BATTERY SAVER MODE TOGGLE */
    function powerMessage(ko){
        const validation=window.FieldJournal?.status?.();
        const labels={
            'thermal-high':['발열 보호 · 2D 절전 중','High heat · 2D battery saver'],
            thermal:validation?.running&&validation.camera
                ?['발열 완화 · 지도 간소화, 검증 카메라 일시 중지','Cooling · Map simplified, validation camera paused']
                :['발열 완화 · 지도 효과 축소','Cooling · Map effects reduced'],
            system:['시스템 절전 · 2D 지도','System battery saver · 2D map'],
            battery:['배터리 부족 · 2D 절전 중','Low battery · 2D map']
        };
        return labels[powerState?.reason]?.[ko?0:1]||(ko?'일반 모드로 복귀':'Normal mode restored');
    }
    function applyBatterySaverState(source='health') {
        const before=powerState;
        powerState=NavigationGuidance.powerProfile(runtimeHealth,before?.low,manualBatterySaver,automaticBatterySaverSuppressed);
        isBatterySaverActive=powerState.mode==='saver';
        if(isBatterySaverActive)forgetBranches();
        window.FieldJournal?.power?.(runtimeHealth,powerState,source,manualBatterySaver,automaticBatterySaverSuppressed);
        document.body.classList.toggle('thermal-reduced',powerState.mode==='reduced');
        document.body.classList.toggle('battery-saver-active', isBatterySaverActive);
        if(before?.mode!==powerState.mode)window.RoadPack?.refreshGuidance?.();
        const button = document.getElementById('btn-toggle-battery-saver');
        if (button) {
            button.classList.toggle('active', isBatterySaverActive);
            button.setAttribute('aria-pressed', String(isBatterySaverActive));
            const ko = I18n.getLanguage().startsWith('ko');
            button.title = powerState.critical ? powerMessage(ko) : isBatterySaverActive
                ? (ko ? '절전 중 · 눌러 일반 모드로 전환' : 'Battery saver active · Switch to normal mode')
                : (ko ? '일반 모드 · 눌러 절전 모드로 전환' : 'Normal mode · Switch to battery saver');
        }
        if(before&&(before.mode!==powerState.mode||before.critical!==powerState.critical)&&
            isLiveNavActive&&!isPipMode&&source==='health'&&powerState.reason!=='manual')
            showApiNotice(powerMessage(I18n.getLanguage().startsWith('ko')));
        syncDrivingView();
    }
    function toggleBatterySaverMode() {
        if(powerState?.critical){
            window.FieldJournal?.trace('add','power-override-blocked',{reason:'thermal-high'});
            showApiNotice(powerMessage(I18n.getLanguage().startsWith('ko')));return;
        }
        manualBatterySaver = !isBatterySaverActive;
        automaticBatterySaverSuppressed = !manualBatterySaver;
        try { localStorage.setItem('solarless_battery_saver', String(manualBatterySaver)); } catch (e) {}
        applyBatterySaverState('button');
    }
    async function refreshRuntimeHealth(force = false) {
        if (runtimeHealthDisposed) return;
        if (runtimeHealthPending) {
            if (force) runtimeHealthRefreshQueued = true;
            return;
        }
        if (!force && Date.now() - lastRuntimeHealthAt < 30000) return;
        const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Pip;
        if (!plugin || typeof plugin.getRuntimeHealth !== 'function') return;
        runtimeHealthPending = true;
        lastRuntimeHealthAt = Date.now();
        try {
            const health = await plugin.getRuntimeHealth();
            // A charging event can arrive while the old reading is in flight.
            // Discard it and fetch the latest state before updating the screen.
            if (runtimeHealthDisposed || runtimeHealthRefreshQueued) return;
            runtimeHealth = health;
            window.RoadPack?.environment?.(health);
            if(driveRecorder.active&&Date.now()-lastPerformanceRecordAt>=30000){
                lastPerformanceRecordAt=Date.now();
                DriveArchive.record('performance-sample',{...health,...drivingView?.metrics(),version:BuildInfo.versionName,
                    visible:!document.hidden,pip:isPipMode,live:isLiveNavActive,saver:isBatterySaverActive,map3d:!!drivingView?.active()});
            }
            applyBatterySaverState();
        } catch (e) { /* Older bridge versions do not expose device health. */ }
        finally {
            runtimeHealthPending = false;
            if (runtimeHealthRefreshQueued && !runtimeHealthDisposed) {
                runtimeHealthRefreshQueued = false;
                refreshRuntimeHealth(true);
            }
        }
    }

    function setupRuntimeHealthListener() {
        const plugin = window.Capacitor?.Plugins?.Pip;
        if (plugin?.addListener) {
            Promise.resolve(plugin.addListener('runtimeHealthChanged', () => refreshRuntimeHealth(true)))
                .then(listener => {
                    if (runtimeHealthDisposed) listener?.remove().catch(() => {});
                    else runtimeHealthListener = listener;
                }).catch(() => {});
        }
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'hidden') refreshRuntimeHealth(true);
            else forgetBranches();
        });
        window.addEventListener('pageshow', event => { if (event.persisted) refreshRuntimeHealth(true); });
        window.addEventListener('pagehide', event => {
            if (event.persisted) return;
            runtimeHealthDisposed = true;
            runtimeHealthListener?.remove().catch(() => {});
        });
        refreshRuntimeHealth(true);
    }

    /* DYNAMIC FAVORITE DESTINATIONS MODULE (localStorage) */
    function getFavorites(forWrite = false) {
        try {
            const data = localStorage.getItem('solaris_favorites');
            if (data !== null) {
                const parsed = JSON.parse(data);
                if (!Array.isArray(parsed) || !parsed.every(f => f && typeof f.name === 'string')) throw Error('FAVORITES_INVALID');
                if (parsed.length) return parsed;
            }
        } catch (e) {
            // Defaults are safe for display, never to overwrite an unreadable list.
            if (forWrite) throw e;
        }
        return DEFAULT_FAVORITES.map(fav => ({ ...fav }));
    }

    function saveFavorite(favorite, matchAddress = false) {
        // Keep only the individual edit. A retry must merge with the latest list
        // without replaying routing, search or a previous snapshot of other edits.
        const key = favorite.id || JSON.stringify([favorite.name, favorite.address]);
        try {
            const list = getFavorites(true);
            const index = list.findIndex(f => favorite.id ? f.id === favorite.id :
                f.address === favorite.address && (matchAddress || f.name === favorite.name));
            if (index < 0) list.push(favorite);
            else list[index] = { ...list[index], address: favorite.address, coords: favorite.coords };
            localStorage.setItem('solaris_favorites', JSON.stringify(list));
        } catch {
            unsavedFavorites.set(key, {favorite, matchAddress});
            renderFavorites();
            showApiNotice(I18n.getLanguage().startsWith('ko') ?
                '즐겨찾기를 저장하지 못했어요. 검색 화면에서 다시 저장하세요.' :
                'Favorite not saved. Retry on the search screen.');
            return false;
        }
        unsavedFavorites.delete(key);
        renderFavorites();
        return true;
    }

    function renderFavoriteRecovery(container, ko) {
        document.getElementById('favorite-recovery')?.remove();
        if (!unsavedFavorites.size) return;
        const panel = document.createElement('div');
        panel.id = 'favorite-recovery';
        const notice = document.createElement('strong');
        notice.setAttribute('role', 'alert');
        notice.textContent = ko ? '즐겨찾기를 저장하지 못했어요. 앱을 닫기 전에 다시 저장하세요.' :
            'Favorite not saved. Retry before closing the app.';
        panel.append(notice);
        for (const [key, {favorite, matchAddress}] of unsavedFavorites) {
            const label = document.createElement('span');
            label.textContent = favorite.name === favorite.address ? favorite.address :
                getLocalizedFavName(favorite) + ' · ' + favorite.address;
            const retry = document.createElement('button'), discard = document.createElement('button');
            retry.type = discard.type = 'button';
            retry.className = 'retry-favorite';
            retry.textContent = ko ? '다시 저장' : 'Retry save';
            retry.onclick = () => {
                if (saveFavorite(favorite, matchAddress)) showApiNotice(ko ? '즐겨찾기에 저장했어요.' : 'Favorite saved.');
            };
            discard.textContent = ko ? '버리기' : 'Discard';
            discard.onclick = () => {
                unsavedFavorites.delete(key);
                renderFavorites();
                showApiNotice(ko ? '저장하지 않은 변경을 버렸어요.' : 'Unsaved change discarded.');
            };
            panel.append(label, retry, discard);
        }
        container.closest('.favorite-section').before(panel);
    }

    function getLocalizedFavName(fav) {
        const isKo = I18n.getLanguage().startsWith('ko');
        if (fav.id === 'home') return isKo ? '🏠 집' : '🏠 Home';
        if (fav.id === 'work') return isKo ? '🏢 회사' : '🏢 Work';
        if (fav.id === 'mart') return isKo ? '🛒 마트' : '🛒 Supermarket';
        return fav.name || '';
    }

    function beginFavoriteSearch(query, request) {
        openSearchModal();
        pendingFavoriteRequest = request;
        renderSearchTitle();
        document.getElementById('destination-input').value = query.trim();
        document.getElementById('btn-confirm-destination').disabled = false;
        destinationSearch.submit();
    }

    function renderFavorites() {
        const container = document.getElementById('favorite-chips-group');
        if (!container) return;

        const isKo = I18n.getLanguage().startsWith('ko');
        const favs = getFavorites();
        renderFavoriteRecovery(container, isKo);
        container.innerHTML = '';

        favs.forEach(fav => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'fav-chip-btn';
            const iconClass = String(fav.icon || 'fa-star').replace(/[^a-z0-9-]/gi, '');
            const displayName = getLocalizedFavName(fav);
            const icon = document.createElement('i');
            icon.className = `fa-solid ${iconClass || 'fa-star'}`;
            const label = document.createElement('span');
            label.textContent = displayName.replace(/^(?:🏠|🏢|🛒)\s*/u, '');
            chip.append(icon, document.createTextNode(' '), label);

            chip.addEventListener('click', async (event) => {
                event.stopPropagation();
                const targetName = getLocalizedFavName(fav);
                if (fav.coords) {
                    applyDestinationSelection(fav.coords, fav.address || targetName);
                } else {
                    const promptName = getLocalizedFavName(fav);
                    const place = prompt(isKo ? `'${promptName}'의 주소나 장소명을 입력하고 즐겨찾기로 등록하세요:` : `Enter address or place name to register '${promptName}':`);
                    if (place && place.trim()) {
                        beginFavoriteSearch(place, { id: fav.id, icon: fav.icon, name: fav.name, navigate: true });
                    }
                }
            });

            container.appendChild(chip);
        });

        // Add Quick Favorite Button
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'fav-chip-btn add-btn';
        addBtn.innerHTML = `<i class="fa-solid fa-plus"></i> <span>${I18n.getText('addFavBtn')}</span>`;
        addBtn.addEventListener('click', async (event) => {
            event.stopPropagation();
            const name = prompt(isKo ? "즐겨찾기 장소 별칭을 입력하세요 (예: 할머니댁, 자주가는 카페):" : "Enter a nickname for this favorite place (e.g. Grandma's, Favorite Cafe):");
            if (!name?.trim()) return;
            const addr = prompt(isKo ? `'${name}'의 주소 또는 건물명을 입력하세요:` : `Enter address or building name for '${name}':`);
            if (!addr?.trim()) return;

            beginFavoriteSearch(addr, { name: `⭐ ${name.trim()}`, navigate: false });
        });
        container.appendChild(addBtn);
    }

    /* MOBILE BOTTOM SHEET SWIPE DOWN TO DISMISS ONLY ON TOP DRAG HANDLE */
    function setupDrawerSwipeDownToDismiss() {
        const sidebar = document.getElementById('sidebar-panel');
        const dragHandle = document.getElementById('drawer-drag-handle');
        if (!sidebar || !dragHandle) return;

        let startY = 0;
        let currentY = 0;
        let isDragging = false;

        const handleTouchStart = (e) => {
            if (!sidebar.classList.contains('active')) return;
            const touch = e.touches[0];
            startY = touch.clientY;
            currentY = startY;
            isDragging = true;
            sidebar.style.transition = 'none';
        };

        const handleTouchMove = (e) => {
            if (!isDragging) return;
            const touch = e.touches[0];
            currentY = touch.clientY;
            const deltaY = currentY - startY;

            if (deltaY > 0) {
                sidebar.style.transform = `translateY(${deltaY}px)`;
            }
        };

        const handleTouchEnd = (e) => {
            if (!isDragging) return;
            isDragging = false;
            sidebar.style.transition = 'transform 0.3s cubic-bezier(0.16, 1, 0.3, 1)';

            const deltaY = currentY - startY;
            if (deltaY > 45) {
                setSidebarOpen(false);
            } else {
                sidebar.style.transform = '';
            }
        };

        dragHandle.addEventListener('touchstart', handleTouchStart, { passive: true });
        dragHandle.addEventListener('touchmove', handleTouchMove, { passive: true });
        dragHandle.addEventListener('touchend', handleTouchEnd, { passive: true });
    }

    /* RECENT DESTINATION SEARCH HISTORY (localStorage) */
    function getDestinationHistory() {
        try {
            const data = localStorage.getItem('solaris_dest_history');
            const rows=data?JSON.parse(data):[];
            if(!Array.isArray(rows))return [];
            // Some older or interrupted writes contain entries without a usable point.
            return rows.filter(row=>typeof row?.name==='string'&&row.name.trim()&&
                Number.isFinite(row.coords?.lat)&&Math.abs(row.coords.lat)<=90&&
                Number.isFinite(row.coords.lng)&&Math.abs(row.coords.lng)<=180).slice(0,8);
        } catch (e) {
            return [];
        }
    }

    function saveDestinationHistory(name, coords) {
        if (!name || !coords) return;
        let list = getDestinationHistory();
        list = list.filter(item => item.name !== name);
        list.unshift({
            name: name,
            coords: coords,
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        });
        if (list.length > 8) list = list.slice(0, 8);
        try {
            localStorage.setItem('solaris_dest_history', JSON.stringify(list));
        } catch (e) {}
        renderRecentDestinationHistory();
    }

    function removeDestinationHistoryItem(name) {
        let list = getDestinationHistory();
        list = list.filter(item => item.name !== name);
        try {
            localStorage.setItem('solaris_dest_history', JSON.stringify(list));
        } catch (e) {}
        renderRecentDestinationHistory();
    }

    function clearDestinationHistory() {
        PlaceLibrary.clear();
        try {
            localStorage.removeItem('solaris_dest_history');
        } catch (e) {}
        renderRecentDestinationHistory();
    }

    function renderRecentDestinationHistory() {
        const container = document.getElementById('recent-history-list');
        const section = document.getElementById('recent-history-group');
        if (!container || !section) return;

        const list = getDestinationHistory();
        if (list.length === 0) {
            section.style.display = 'none';
            return;
        }

        section.style.display = 'block';
        container.innerHTML = '';

        list.forEach(item => {
            const row = document.createElement('div');
            row.className = 'history-item';
            const isKo = I18n.getLanguage().startsWith('ko');
            const info = document.createElement('div');
            info.className = 'history-item-info';
            const historyIcon = document.createElement('i');
            historyIcon.className = 'fa-solid fa-clock-rotate-left';
            const historyName = document.createElement('span');
            historyName.className = 'history-item-name';
            const [name,...place]=String(item.name||'').split(/,\s*/);
            historyName.textContent=name;
            if(place.length){
                const area=document.createElement('small');
                area.textContent=place.join(', ');
                historyName.append(area);
            }
            info.append(historyIcon, historyName);
            const removeButton = document.createElement('button');
            removeButton.type = 'button';
            removeButton.className = 'remove-history-btn';
            removeButton.title = isKo ? '삭제' : 'Delete';
            const removeIcon = document.createElement('i');
            removeIcon.className = 'fa-solid fa-xmark';
            removeButton.appendChild(removeIcon);
            row.append(info, removeButton);

            info.addEventListener('click', () => {
                applyDestinationSelection(item.coords, item.name);
            });

            removeButton.addEventListener('click', (e) => {
                e.stopPropagation();
                removeDestinationHistoryItem(item.name);
            });

            container.appendChild(row);
        });
    }

    const gpsSources = GpsSourcePolicy.create();
    let nativeGpsWatchdog = null, webGpsSuspended = false;
    function resetGpsSources(){
        gpsSources.reset();clearTimeout(nativeGpsWatchdog);nativeGpsWatchdog=null;webGpsSuspended=false;
    }
    function syncGpsSources(){
        clearTimeout(nativeGpsWatchdog);nativeGpsWatchdog=null;
        if(!isLiveNavActive){resetGpsSources();return;}
        if(gpsSources.preferred(Date.now())){
            if(gpsWatchId!==null){navigator.geolocation.clearWatch(gpsWatchId);gpsWatchId=null;}
            webGpsSuspended=true;
            // Native guidance still receives every 250ms fix; no smoothing or speech is delayed.
            nativeGpsWatchdog=setTimeout(syncGpsSources,gpsSources.expiresIn(Date.now())+1);
        }else if(webGpsSuspended){
            webGpsSuspended=false;gpsSources.reset();restartWebGpsWatchAfterInterruption(true);
        }
    }
    function stopGpsWatch() {
        resetGpsSources();
        if (gpsWatchId !== null && navigator.geolocation) {
            navigator.geolocation.clearWatch(gpsWatchId);
        }
        gpsWatchId = null;
        stopVehicleMarkerAnimation();
        lastVehicleTargetTimestamp = 0;
        observedVehicleSampleIntervalMs = 250;
        lastVehicleRenderAt = 0;
        lastVehicleMapPanAt = 0;
    }

    function hasGrantedLocationPermission() {
        return ['granted', 'fine-granted', 'coarse-granted'].includes(gpsPermissionState);
    }

    function resetDepartureCountdown() {
        if (countdown) document.getElementById('departure-announcement').textContent = '';
        clearInterval(departureTimer);
        departureTimer = null;
        countdown = null;
        const row = document.getElementById('departure-countdown');
        if (row) row.hidden = true;
    }
    function dismissDeparture(announce = false) {
        const hadCountdown = !!countdown;
        if (departureEnd && currentEnd && passiveGpsWatchId !== null) stopPassiveDrivingDetection();
        departureEnd = null;
        resetDepartureCountdown();
        if (announce && hadCountdown) {
            document.getElementById('departure-announcement').textContent = I18n.getLanguage().startsWith('ko') ? '자동 시작을 취소했습니다.' : 'Automatic start canceled.';
            document.getElementById('btn-map-start-nav').focus({preventScroll:true});
        }
    }
    function routeDepartureReady() {
        return currentEnd && currentEnd === departureEnd && Date.now() < departureExpires &&
            isRealTimeMode && isCurrentRouteReady();
    }
    function departureUiBusy() {
        return !departureForeground || document.hidden || document.getElementById('sidebar-panel')?.classList.contains('active') ||
            !!document.querySelector('.start-search-overlay:not(.hidden,#start-search-modal), #route-compare-modal, #start-search-modal.editing-address:not(.hidden)') ||
            !!currentEnd && !document.getElementById('start-search-modal').classList.contains('hidden');
    }
    function updateDepartureCountdown() {
        if (!countdown) return;
        const now = Date.now();
        if (!routeDepartureReady() || isLiveNavActive || navigationTransitionPending || departureUiBusy() ||
            verifiedRouteRequestKey !== countdown.key || selectedRouteObj.id !== countdown.routeId ||
            !hasGrantedLocationPermission() || now - countdown.fixAt > 4000 || now - countdown.until > 1500) {
            resetDepartureCountdown();
            autoFreeDriveMotionState = {};
            return;
        }
        const seconds = Math.max(0, Math.ceil((countdown.until - now) / 1000));
        if (!seconds) {
            dismissDeparture();
            toggleLiveGpsNavigation({automatic:true});
            return;
        }
        const ko = I18n.getLanguage().startsWith('ko');
        const label = ko ? seconds+'초 후 안내 시작' : 'Starting in '+seconds+'s';
        document.getElementById('departure-seconds').textContent = label;
        document.querySelector('#departure-countdown progress').value = 5 - seconds;
    }
    function noteRouteDeparture(sample, coords, timestamp) {
        const origin = selectedRouteObj?.analyzed?.coordinates?.[0];
        if (!origin || coords.accuracy > 35) {
            resetDepartureCountdown();
            autoFreeDriveMotionState = {};
            return;
        }
        const first = sample.state.first;
        if (!first) {
            resetDepartureCountdown();
            return; // Retain the baseline for providers that report no speed.
        }
        const distance = ShadowRouter.calculateDistanceMeters;
        if (distance(first.lat,first.lng,origin[1],origin[0]) > (verifiedRouteOriginProvisional ? 60 : 100)) {
            resetDepartureCountdown();
            autoFreeDriveMotionState = {};
            return;
        }
        if (countdown) {
            countdown.fixAt = timestamp;
            updateDepartureCountdown();
            return;
        }
        if (!sample.shouldStart || distance(first.lat,first.lng,coords.latitude,coords.longitude) < 25) return;
        countdown = {until:Date.now()+5000,fixAt:timestamp,key:verifiedRouteRequestKey,routeId:selectedRouteObj.id};
        document.getElementById('departure-place').textContent = destinationName;
        document.getElementById('departure-countdown').hidden = false;
        updateDepartureCountdown();
        if (!countdown) return;
        document.getElementById('departure-announcement').textContent = document.getElementById('departure-seconds').textContent+' · '+destinationName;
        departureTimer = setInterval(updateDepartureCountdown,500);
    }

    function stopPassiveDrivingDetection() {
        planningCourse.reset();
        resetDepartureCountdown();
        clearTimeout(passiveGpsRestartTimer);
        passiveGpsRestartTimer = null;
        if (passiveGpsWatchId !== null && navigator.geolocation) {
            navigator.geolocation.clearWatch(passiveGpsWatchId);
        }
        passiveGpsWatchId = null;
        autoFreeDriveMotionState = {};
    }

    function schedulePassiveDrivingDetection(delayMs = 500) {
        clearTimeout(passiveGpsRestartTimer);
        passiveGpsRestartTimer = setTimeout(startPassiveDrivingDetection, Math.max(0, Number(delayMs) || 0));
    }

    function startPassiveDrivingDetection() {
        clearTimeout(passiveGpsRestartTimer);
        passiveGpsRestartTimer = null;
        if ((currentEnd && !routeDepartureReady()) || isLiveNavActive || navigationTransitionPending ||
            !departureForeground || document.visibilityState !== 'visible' || !hasGrantedLocationPermission() ||
            !navigator.geolocation || passiveGpsWatchId !== null || (!currentEnd && Date.now() < autoFreeDriveSuppressedUntil)) {
            if (!isLiveNavActive && !currentEnd && Date.now() < autoFreeDriveSuppressedUntil) {
                schedulePassiveDrivingDetection(autoFreeDriveSuppressedUntil - Date.now() + 250);
            }
            return;
        }
        if (gpsFixPromise) {
            schedulePassiveDrivingDetection(1000);
            return;
        }

        autoFreeDriveMotionState = {};
        const watcher = navigator.geolocation.watchPosition(position => {
            if (passiveGpsWatchId !== watcher) return;
            if (!departureForeground || document.hidden || isLiveNavActive || navigationTransitionPending || (currentEnd && !routeDepartureReady())) {
                stopPassiveDrivingDetection();
                return;
            }
            const coords = position && position.coords;
            if (!coords || !window.RouteState || typeof window.RouteState.evaluateAutoFreeDriveSample !== 'function') return;
            observeUpdateMotion(position);
            const userIsEditing = Date.now() - lastDestinationEditingAt < AUTO_FREE_DRIVE_EDITING_GRACE_MS;
            const sidebar = document.getElementById('sidebar-panel');
            const blockingModal = document.querySelector(
                '#about-app-modal:not(.hidden), #update-modal:not(.hidden), #arrival-modal:not(.hidden), #route-legend-modal:not(.hidden), #destination-review-modal:not(.hidden), #journey-detail-modal:not(.hidden), #trip-preview-modal:not(.hidden), #route-compare-modal'
            );
            if (userIsEditing || (sidebar && sidebar.classList.contains('active')) || blockingModal || departureUiBusy()) {
                resetDepartureCountdown();
                autoFreeDriveMotionState = {};
                return;
            }
            const timestamp = Number(position.timestamp) > 0 ? Number(position.timestamp) : Date.now();
            const lat = Number(coords.latitude);
            const lng = Number(coords.longitude);
            if (!Number.isFinite(position.timestamp) || timestamp > Date.now()+2000 || Date.now()-timestamp>4000) {
                resetDepartureCountdown();
                autoFreeDriveMotionState = {};
                return;
            }
            const previousPosition = lastGpsPosition;
            const displaySpeedKmh = getPositionSpeedKmh(position);
            const sample = window.RouteState.evaluateAutoFreeDriveSample(autoFreeDriveMotionState, {
                lat,
                lng,
                timestamp,
                accuracy: Number(coords.accuracy),
                reportedSpeedKmh: coords.speed !== null && coords.speed !== undefined &&
                    Number.isFinite(Number(coords.speed)) && Number(coords.speed) >= 0
                    ? Number(coords.speed) * 3.6 : NaN
            }, ShadowRouter.calculateDistanceMeters, {
                minimumSpeedKmh: 15,
                maximumAccuracyMeters: 50,
                minimumSamples: 3,
                minimumElapsedMs: 3000,
                minimumDistanceMeters: 25,
                maximumSampleGapMs: 15000
            });
            autoFreeDriveMotionState = sample.state;
            if (currentEnd) {
                // Moving fixes must not overwrite the planning origin and invalidate the verified route.
                noteRouteDeparture(sample,coords,timestamp);
                return;
            }
            // Ambient tracking still updates the vehicle marker and speed when
            // route guidance is inactive. Keep the camera under user control;
            // automatic follow begins only after free drive is confirmed.
            if (Number(coords.accuracy) > 0 && Number(coords.accuracy) <= 100) {
                let passiveHeading = Number(coords.heading);
                const hasProviderHeading = Number.isFinite(passiveHeading) && passiveHeading >= 0;
                if (!hasProviderHeading && previousPosition) {
                    const movedMeters = ShadowRouter.calculateDistanceMeters(
                        previousPosition.lat, previousPosition.lng, lat, lng
                    );
                    if (movedMeters >= 3) {
                        passiveHeading = ShadowRouter.calculateBearing(previousPosition.lat, previousPosition.lng, lat, lng);
                    }
                }
                if (!Number.isFinite(passiveHeading) || passiveHeading < 0) passiveHeading = currentHeading;
                // A stationary passenger can plan a trip from a different address.
                if (currentStart?.source !== 'selected-address') {
                    applyGpsFix(position, 'passive-driving-detection');
                    planningCourse.observe({lat,lng,at:timestamp,accuracy:coords.accuracy,
                        heading:coords.heading,speed:Number.isFinite(coords.speed)?coords.speed*3.6:NaN});
                } else planningCourse.reset();
                currentHeading = passiveHeading;
                stableGpsHeading = passiveHeading;
                lastStableMovingGps = { lat, lng };
                updateVehicleMarkerPosition(lat, lng, passiveHeading, displaySpeedKmh, { snapToRoute: false });
                updateGpsSpeedometer(position);
                lastGpsPosition = { lat, lng };
                lastGpsTimestamp = timestamp;
            }
            if (!sample.shouldStart || autoFreeDriveStartPending ||
                ShadowRouter.calculateDistanceMeters(sample.state.first.lat,sample.state.first.lng,lat,lng) < 25) return;

            autoFreeDriveStartPending = true;
            stopPassiveDrivingDetection();
            try {
                applyGpsFix(position, 'auto-driving-detection');
                updateGpsSpeedometer(position);
            } catch (error) {
                autoFreeDriveStartPending = false;
                schedulePassiveDrivingDetection(1000);
                return;
            }
            startFreeDriveMode({ automatic: true }).catch(() => {}).finally(() => {
                autoFreeDriveStartPending = false;
                if (!isLiveNavActive) schedulePassiveDrivingDetection(1000);
            });
        }, error => {
            if (passiveGpsWatchId !== watcher) return;
            gpsLastError = error && error.code;
            stopPassiveDrivingDetection();
            // Passive detection never opens a permission prompt or alert. It
            // resumes only after the foreground permission state is refreshed.
            if (Number(error && error.code) !== 1) schedulePassiveDrivingDetection(5000);
        }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
        passiveGpsWatchId = watcher;
    }

    const glareTracker=window.GlareMotion?.create();
    let liveGlareAssessment = { risk: 0, uncertain: false, warningRisk: 0 };
    function currentGlareSegments(route, snap, at = new Date()) {
        if (!route?.analyzed?.segments) return [];
        const old = route.glareSnapshot;
        const candidateProfile = route.remainingForecast ? route.remainingForecast.analyzed?.weatherProfile : route.analyzed.weatherProfile;
        const retrievedAt = Number(candidateProfile?.weatherRetrievedAt);
        const profile = Number.isFinite(retrievedAt) && at.getTime() >= retrievedAt && at.getTime() - retrievedAt <= 30 * 60 * 1000 ? candidateProfile : null;
        const startIndex = Math.max(0, snap?.segmentIndex || 0);
        const scale=isLiveNavActive&&selectedRouteObj===route&&snap?
            EtaProgress.passageScale(route.analyzed.segments,startIndex,snap.t,displayedLegSeconds):1;
        const shifted=old&&Math.abs(scale-(old.pace??1))>.12&&at.getTime()-old.at>=15000;
        if (!shifted&&ShadowRouter.canReuseGlareSnapshot(old,route,startIndex,at.getTime(),profile,snap?.t||0)) return old.segments;
        // Crossing a 2.5 m shadow edge invalidates only the current cell.
        // Keep the original forecast expiry so frequent movement cannot extend it.
        const here=route.analyzed.segments[startIndex];
        if(!shifted&&here?.lightSpan && old?.analyzed===route.analyzed && old.forecast===route.remainingForecast &&
            old.profile===profile && startIndex>=old.startIndex && at.getTime()>=old.at && at.getTime()-old.at<60000 &&
            Math.abs(at.getTime()-new Date(old.segments[startIndex]?.passTime).getTime())<60000){
            old.segments[startIndex]=ShadowRouter.refreshGlareSegments([here],0,snap?.t||0,at,profile)[0];
            old.startIndex=startIndex;
            return old.segments;
        }
        const segments = ShadowRouter.refreshGlareSegments(route.analyzed.segments,startIndex,snap?.t || 0,at,profile,scale);
        route.glareSnapshot = {pace:scale,at:at.getTime(),analyzed:route.analyzed,forecast:route.remainingForecast,startIndex,profile,segments};
        return segments;
    }

    // A verified reroute may arrive between GPS callbacks. Reuse only the last
    // accepted real fix to refresh guidance and road rules on the new geometry.
    function syncNativeRoute() {
        NativeNavigation.sync(selectedRouteObj,{stopped:temporaryStop.status().held,destination:currentEnd&&[currentEnd.lng,currentEnd.lat],
            avoidTolls:isTollFreeOnly,mode:currentMode,budget:routeBudget,analysisAt:routeData?.calculatedAt,candidates:routeData?.routes?.all});
    }

    function presentRouteAtLastFix(resuming=false) {
        if(temporaryStop.status().held&&!liveDestinationBackup){showGuidanceHold('stop');return;}
        if (!lastGpsPosition || !lastReliableFixAt || lastReliableFixAt !== lastGpsTimestamp ||
            Date.now()-lastReliableFixAt > (resuming?NavigationGuidance.SIGNAL_GAP_MS:NavigationGuidance.EXPIRED_FIX_MS) ||
            drivingFixRejected || navigationRouteNeedsReliableOrigin) {
            holdRoadRules();
            holdLiveGlare();
            if (resuming) {
                // The replacement route has no confirmed point yet. Its
                // request origin predates the gap and cannot count as a fix.
                navigationRouteProgress.recovering=true;
                showGuidanceHold('position');
            }
            else updateTurnBannerText(null,0);
            return;
        }
        const {lat,lng} = lastGpsPosition;
        const snap = snapNavigationPosition(lat,lng,currentHeading,selectedRouteObj);
        updateSpeedLimitDisplay(lat,lng,snap);
        if (resuming && !snap.isSnapped) {
            showGuidanceHold('position');
            return;
        }
        const turn=findNextManeuver(lat,lng);
        updateTurnBannerText(turn,calculateLiveGlareRisk(lat,lng,currentHeading,snap));
        // A replacement route may arrive between fixes, while the car is stationary.
        syncDrivingView();
        if (resuming) TTSVoice.announceTurnManeuver(turn,turn?.distanceFromCar,lastNavigationSpeedKmh);
    }

    function holdLiveGlare() {
        glareTracker?.reset();
        liveGlareAssessment = {risk:null,uncertain:false,warningRisk:0};
        NaviUI.warning(0,liveGlareAssessment,isFreeDriveMode);
        renderGlareStatus(null,false,true);
    }

    function calculateLiveGlareRisk(lat, lng, heading, snap, at = new Date(), fix = null) {
        const analyzed = selectedRouteObj?.analyzed;
        let segment,edges;
        if (!isFreeDriveMode) {
            if (!snap?.isSnapped || !(analyzed?.coordinates?.length > 1)) { holdLiveGlare(); return 0; }
            edges = currentGlareSegments(selectedRouteObj,snap,at);
            segment = edges[snap.segmentIndex];
            if (!segment) { holdLiveGlare(); return 0; }
        } else {
            const sun = SunCalc.getPosition(at, lat, lng);
            const irradiance = SolarPhysics.birdClearSky(sun, at, {});
            segment = { ...SolarPhysics.drivingGlare(heading, sun, irradiance, null), irradiance, occlusionRatio: null };
        }
        if(DriverProfile.get().on)segment=DriverProfile.adjust(segment,segment.sunAltitude??SunCalc.getPosition(at,lat,lng).altitude);
        if(edges&&fix&&glareTracker){
            const preview=GlareMotion.preview(edges,snap.segmentIndex,snap.t,fix.speed,heading);
            const observation={...fix,route:selectedRouteObj,heading,vehicle:DriverProfile.get(),
                snap:snap.distMeters,progress:snap.progressMeters};
            liveGlareAssessment=glareTracker.evaluate(segment,observation,preview);
            if(FieldJournal.running())liveGlareAssessment.motion.input=GlareMotion.inputs(segment,observation,preview);
        }else{
            glareTracker?.reset();
            liveGlareAssessment = {...RoutePresentation.assessment(segment), side:segment.peripheralGlare, edge:segment.shadeBoundary};
        }
        renderGlareStatus(liveGlareAssessment.risk, liveGlareAssessment.uncertain, true);
        if(edges&&fix?.accuracy<=25&&fix.speed>1&&GlareContext.exitAhead(edges,snap.segmentIndex,snap.t)){
            document.getElementById('hazard-advice-text').textContent=I18n.getLanguage().startsWith('ko')?
                '곧 그늘을 벗어나면 강한 역광이 예상됩니다.':'Strong glare possible just beyond the shade.';
        }
        if(DriverProfile.get().on)document.getElementById('hazard-advice-text').textContent+=' · '+(I18n.getLanguage().startsWith('ko')?'개인 설정 추정':'Personal estimate');
        return liveGlareAssessment.warningRisk;
    }

    function renderGlareStatus(risk, uncertain, current) {
        const ko = I18n.getLanguage().startsWith('ko');
        const score = Math.round(Math.max(0, Math.min(1, risk || 0)) * 100);
        document.getElementById('meter-label-text').textContent = current
            ? (ko ? '현재 구간 눈부심 추정 지수' : 'Current section glare estimate')
            : (ko ? '경로 평균 눈부심 추정 지수' : 'Route-average glare estimate');
        document.getElementById('glare-pct-val').textContent = risk === null ? '—' : `${score}/100`;
        document.getElementById('glare-meter-fill').style.width = `${score}%`;
        const badge = document.getElementById('glare-risk-badge');
        if (risk === null) {
            badge.textContent = ko ? '위치 확인 중' : 'CHECKING POSITION';
            badge.className = 'status-badge mod';
            document.getElementById('hazard-advice-text').textContent = ko ? '현재 위치가 확인되면 눈부심 추정치를 표시합니다.' : 'The glare estimate will resume when your position is confirmed.';
            return;
        }
        badge.textContent = uncertain ? (ko ? '자료 미확인' : 'UNVERIFIED')
            : score > 45 ? (ko ? '눈부심 예상' : 'GLARE PREDICTED') : (ko ? '낮은 추정값' : 'LOW ESTIMATE');
        badge.className = 'status-badge' + (uncertain ? ' mod' : score > 45 ? '' : ' low');
        document.getElementById('hazard-advice-text').textContent = uncertain
            ? (ko ? '차폐 또는 기상을 확인하지 못했습니다. 실제 눈부심과 다를 수 있습니다.' : 'Shade or weather is unverified. Actual glare may differ.')
            : (ko ? '지도·기상 기반 추정 지수이며 발생 확률이나 현장 측정값이 아닙니다.' : 'A map/weather estimate, not a probability or field measurement.');
    }

    function restartWebGpsWatchAfterInterruption(force = false) {
        if (!isLiveNavActive || !navigator.geolocation || typeof window.__solarlessProcessNavigationPosition !== 'function') return false;
        const now = Date.now();
        if (!force && now - lastGpsWatchRestartAt < 1500) return false;
        lastGpsWatchRestartAt = now;
        if (gpsWatchId !== null) navigator.geolocation.clearWatch(gpsWatchId);
        gpsWatchId = navigator.geolocation.watchPosition(
            position => window.__solarlessProcessNavigationPosition(position, 'web-watch-resumed'),
            error => {
                gpsLastError = error && error.code;
                setGpsStatusIndicator(false, false);
                if (window.DebugLogger) window.DebugLogger.log('gps-watch-resume-error', { code: error && error.code });
            },
            { enableHighAccuracy: true, timeout: 5000, maximumAge: 15000 }
        );
        return true;
    }

    async function enableKeepAwake() {
        if (!navigator.wakeLock || document.visibilityState === 'hidden' || !isLiveNavActive) return;
        if (wakeLockSentinel && !wakeLockSentinel.released) return;

        try {
            const sentinel = await navigator.wakeLock.request('screen');
            if (!isLiveNavActive || document.visibilityState === 'hidden') {
                await sentinel.release().catch(() => {});
                return;
            }
            wakeLockSentinel = sentinel;
            wakeLockSentinel.addEventListener('release', () => {
                wakeLockSentinel = null;
            }, { once: true });
        } catch (e) {
            wakeLockSentinel = null;
            console.warn("KeepAwake warning:", e);
        }
    }

    async function disableKeepAwake() {
        const sentinel = wakeLockSentinel;
        wakeLockSentinel = null;
        if (!sentinel || sentinel.released) return;
        try {
            await sentinel.release();
        } catch (e) {
            console.warn("KeepAwake release warning:", e);
        }
    }

    async function applyNativeLastLocationOnResume() {
        if (!isLiveNavActive || !window.PipController || typeof window.PipController.getLastNavigationLocation !== 'function') return;
        try {
            const last = await window.PipController.getLastNavigationLocation();
            if (!last || !last.available || !Number.isFinite(Number(last.lat)) || !Number.isFinite(Number(last.lng))) return;
            const process = window.__solarlessProcessNavigationPosition;
            if (typeof process === 'function') {
                process({
                    coords: {
                        latitude: Number(last.lat), longitude: Number(last.lng),
                        accuracy: Number(last.accuracy), speed: Number.isFinite(Number(last.speed)) ? Number(last.speed) : null,
                        heading: Number.isFinite(Number(last.heading)) ? Number(last.heading) : null,
                        accuracyConfidenceLevel: Number(last.accuracyConfidenceLevel),
                        accuracySource: String(last.accuracySource || 'android-location-horizontal-68')
                    },
                    timestamp: Number(last.timestamp)
                }, `native-resume-${last.provider || 'location'}`);
                if (window.DebugLogger) window.DebugLogger.log('native-last-location-applied', { ageMs: Number(last.ageMs) || 0 });
            }
        } catch (error) {
            if (window.DebugLogger) window.DebugLogger.log('native-last-location-error', { message: String(error && error.message || error) });
        }
    }

    async function resumeLiveNavigationAfterInterruption() {
        if (!isLiveNavActive) return;
        if (navigationResumePromise) return navigationResumePromise;
        if (Date.now() - lastNavigationResumeAt < 1000) return;
        lastNavigationResumeAt = Date.now();
        navigationResumePromise = (async () => {
            if (window.TTSVoice && typeof window.TTSVoice.handleInterruptionEnd === 'function') {
                window.TTSVoice.handleInterruptionEnd();
            }
            if (window.PipController && typeof window.PipController.setNavigationActive === 'function') {
                try {
                    const state = await window.PipController.setNavigationActive(true);
                    if (state && state.locationServiceStarted === false && window.DebugLogger) {
                        window.DebugLogger.log('navigation-service-resume-failed', { reason: state.reason || 'UNKNOWN' });
                    }
                } catch (error) {
                    if (window.DebugLogger) window.DebugLogger.log('navigation-service-resume-error', { message: String(error && error.message || error) });
                }
            }
            if (!isLiveNavActive) return;
            if (map) map.invalidateSize({pan:false});
            if (!isFreeDriveMode) {
                try {
                    const target=currentEnd, recovery=await NativeNavigation.recovery(target,selectedRouteObj);
                    if(recovery&&isLiveNavActive&&target===currentEnd) {
                        // Use the fresh native route as a candidate, then run the normal sun/scene analysis.
                        // A stale recovery is recalculated from a fresh location instead.
                        NativeNavigation.invalidate();
                        await applyNativeLastLocationOnResume();
                        const fresh=Date.now()-recovery.recoveredAt<=60000&&Date.now()>=recovery.recoveredAt&&
                            currentStart&&PublicTraffic.distance(recovery.route.geometry.coordinates[0],[currentStart.lng,currentStart.lat])<150;
                        if(isLiveNavActive&&target===currentEnd) {
                            showApiNotice(I18n.getLanguage().startsWith('ko')?'화면 꺼짐 중 복구한 경로를 확인하고 햇빛 분석을 갱신합니다.':'Checking the background recovery route and updating sunlight analysis.');
                            await updateRoute(true,{reason:'native-recovery',nativeCandidates:fresh?[recovery.route]:null});
                        }
                    }
                }catch(error){DebugLogger?.log('native-recovery-handoff-error',{message:String(error.message||error)});}
            }
            await applyNativeLastLocationOnResume();
            resetGpsSources();
            restartWebGpsWatchAfterInterruption(true);
            enableKeepAwake();
            if (targetSnapLat !== null) startVehicleMarkerAnimationLoop();
        })().finally(() => { navigationResumePromise = null; });
        return navigationResumePromise;
    }

    function setupAppResumeListener() {
        const speechPlugin = window.Capacitor?.Plugins?.Pip;
        if (speechPlugin?.addListener) speechPlugin.addListener('speechResume', () => { if (document.visibilityState !== 'hidden') TTSVoice.handleInterruptionEnd(); });
        if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
            window.Capacitor.Plugins.App.addListener('appStateChange', (state) => {
                departureForeground = !!state.isActive;
                if (!state.isActive) {
                    stopPassiveDrivingDetection();
                    // Android may revoke a screen WakeLock when the WebView is
                    // backgrounded. Release our sentinel explicitly as well.
                    disableKeepAwake();
                    stopVehicleMarkerAnimation();
                    if (isLiveNavActive && window.TTSVoice && typeof window.TTSVoice.handleInterruptionStart === 'function') {
                        window.TTSVoice.handleInterruptionStart();
                    }
                    return;
                }
                refreshRuntimeHealth(true);
                if (isLiveNavActive) {
                    resumeLiveNavigationAfterInterruption();
                } else if (currentEnd && !departureEnd) {
                    console.log("App resumed to foreground. Refreshing GPS position...");
                    requestUserGpsLocation(false).catch(() => {});
                } else {
                    schedulePassiveDrivingDetection(0);
                }
            });
        }

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                stopPassiveDrivingDetection();
                disableKeepAwake();
                stopVehicleMarkerAnimation();
                if (isLiveNavActive && window.TTSVoice && typeof window.TTSVoice.handleInterruptionStart === 'function') {
                    window.TTSVoice.handleInterruptionStart();
                }
            }
            else {
                if (isLiveNavActive) resumeLiveNavigationAfterInterruption();
                else schedulePassiveDrivingDetection(0);
                updateSunInfo();
            }
        });
        window.addEventListener('pagehide', () => {
            stopPassiveDrivingDetection();
            disableKeepAwake();
            stopVehicleMarkerAnimation();
        });
    }

    function setNavigationTransitionPending(pending) {
        navigationTransitionPending = !!pending;
        setNavigationButtonsEnabled(isLiveNavActive || isCurrentRouteReady());
    }

    async function setupNativeLocationPermissionState() {
        // Android/WebView owns the actual permission prompt. The app keeps no
        // duplicate onboarding dialog; it only reads the current state so an
        // already granted permission is not requested or explained twice.
        let request=0;
        const update = async () => {
            const id=++request;
            let state = 'prompt';
            let nativePermission = null;
            try {
                if (window.PipController && typeof window.PipController.getLocationPermissionState === 'function') {
                    nativePermission = await window.PipController.getLocationPermissionState();
                    if (nativePermission && nativePermission.granted) {
                        state = nativePermission.fine ? 'fine-granted' : 'coarse-granted';
                    } else if (nativePermission && nativePermission.denied) {
                        state = 'denied';
                    }
                }
                if ((typeof nativePermission?.granted!=='boolean') && navigator.permissions && navigator.permissions.query) {
                    state = (await navigator.permissions.query({ name: 'geolocation' })).state;
                }
            } catch (e) { /* Some Android WebViews do not expose Permissions API. */ }
            if(request!==id)return;
            gpsPermissionState = state;
            StartupMap.confirm(nativePermission);
            if (window.DebugLogger) window.DebugLogger.log('location-permission-state', { state });
            if (['granted', 'fine-granted', 'coarse-granted'].includes(state) && !currentStart && !gpsFixPromise) {
                if(state==='coarse-granted')mapHints.clear();
                else previewLocation(mapHints.read(),'saved');
                if(nativePermission?.granted)StartupMap.getSystem(()=>window.PipController.getMapHint?.()||Promise.resolve(null)).then(p=>{
                    // pageshow can repeat the same permission check while the
                    // single native lookup is still pending.
                    if(gpsPermissionState===state)previewLocation(p,'system');
                }).catch(()=>{});
                requestUserGpsLocation(true).catch(() => {});
            }
            if (['granted', 'fine-granted', 'coarse-granted'].includes(state)) schedulePassiveDrivingDetection(0);
            else {
                stopPassiveDrivingDetection();
                removeMapHint();
                if(state==='denied'||nativePermission?.granted===false)mapHints.clear();
                locatingStatus('permission');
            }
        };
        await update();
        window.addEventListener('pageshow', update);
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') update(); });
    }

    function setupPipUi() {
        if (!window.PipController) return;
        window.addEventListener('solarless:pipdebug', event => {
            const detail = event && event.detail ? event.detail : {};
            if (window.DebugLogger) window.DebugLogger.log('pip-debug', detail);
            const reason = String(detail.reason || '');
            if (isLiveNavActive && ['LOCATION_PERMISSION_MISSING', 'LOCATION_SERVICE_START_FAILED', 'LOCATION_SERVICE_NO_PROVIDER'].includes(reason)) {
                showApiNotice(I18n.getLanguage().startsWith('ko')
                    ? 'Android 백그라운드 위치 서비스를 사용할 수 없습니다. 앱을 열어 둔 상태에서 GPS 안내를 계속합니다.'
                    : 'Android background location is unavailable. GPS guidance will continue while the app remains open.');
            }
        });
        window.addEventListener('solarless:pipmode', event => {
            isPipMode = !!(event && event.detail && event.detail.inPip);
            document.body.classList.toggle('pip-mode',isPipMode);
            window.RoadPack?.refreshGuidance?.();
            if(!isPipMode)PipRoute.render(null);
            else drawMiniRoute();
            syncDrivingView();
            if (map) setTimeout(() => map.invalidateSize({ animate: false }), 80);
            if (isLiveNavActive && targetSnapLat !== null) startVehicleMarkerAnimationLoop();
        });
        const toggle = document.getElementById('toggle-pip-auto');
        const status = document.getElementById('pip-support-status');
        const settings = document.getElementById('btn-pip-settings');
        if (toggle) {
            toggle.checked = window.PipController.getAutoEnter();
            toggle.addEventListener('change', () => { window.PipController.setAutoEnter(toggle.checked); window.PipController.update(); });
        }
        if (settings) settings.addEventListener('click', () => window.PipController.openSettings());
        window.PipController.init().then(result => {
            if (status) status.textContent = result && result.supported
                ? (result.allowed === false ? `${I18n.getText('pipSupported')} (${result.reason || 'OS_PIP_BLOCKED'})` : I18n.getText('pipSupported'))
                : I18n.getText('pipUnsupported');
            if (window.DebugLogger) window.DebugLogger.log('pip-state', result || { reason: 'WEB_RUNTIME' });
        });
        if (typeof window.PipController.addListener === 'function') {
            window.PipController.addListener('pipDebug', event => {
                if (String(event?.reason || '').startsWith('LOCATION_')) { gpsSources.reset();syncGpsSources(); }
            });
            window.PipController.addListener('locationUpdate', event => {
                if (!isLiveNavActive || !event || !Number.isFinite(Number(event.lat)) || !Number.isFinite(Number(event.lng))) return;
                const nativePosition = {
                    coords: {
                        latitude: Number(event.lat), longitude: Number(event.lng),
                        accuracy: Number(event.accuracy),
                        speed: Number.isFinite(Number(event.speed)) ? Number(event.speed) : null,
                        heading: Number.isFinite(Number(event.heading)) ? Number(event.heading) : null,
                        accuracyConfidenceLevel: Number(event.accuracyConfidenceLevel),
                        accuracySource: String(event.accuracySource || 'android-location-horizontal-68')
                    },
                    timestamp: Number(event.timestamp) || Date.now()
                };
                const process = window.__solarlessProcessNavigationPosition;
                if (typeof process === 'function') process(nativePosition, `native-${event.source || 'location'}`);
                else applyGpsFix(nativePosition, `native-${event.source || 'location'}`);
            });
        }
    }

    function updatePipHud(nextText, etaText, distanceText, iconHtml, hazard = false, routeDistanceText) {
        const next = document.getElementById('pip-mini-next');
        const eta = document.getElementById('pip-mini-eta');
        const distance = document.getElementById('pip-mini-distance');
        const icon = document.getElementById('pip-mini-icon');
        const routeDistance = document.getElementById('pip-mini-route-distance');
        const nextLabel = document.getElementById('pip-mini-next-label');
        const hud = document.getElementById('pip-mini-hud');
        const isKo = I18n.getLanguage().startsWith('ko');
        if (next && nextText !== undefined) next.textContent = nextText;
        if (eta && etaText !== undefined) eta.textContent = `${isKo ? '도착' : 'ETA'} ${etaText}`;
        if (distance && distanceText !== undefined) distance.textContent = distanceText;
        if (routeDistance && routeDistanceText !== undefined) routeDistance.textContent = `${isKo ? '남은' : 'Remain'} ${routeDistanceText}`;
        if (nextLabel) nextLabel.textContent = isKo ? '다음 안내' : 'Next maneuver';
        // getManeuverIcon() only returns known SVG and FontAwesome markup; external
        // road/place names are always assigned through textContent above.
        if (icon && iconHtml !== undefined) icon.innerHTML = iconHtml;
        if (hud) hud.classList.toggle('hazard', !!hazard);
        if(isPipMode)drawMiniRoute();
    }

    // Late feeds belong to one search only. Evaluate the remaining geometry at
    // delivery, not the route origin where the request started.
    let recoveryTraffic=null;
    function applyRecoveryTraffic(){
        const job=recoveryTraffic;
        if(!job)return;
        if(job.generation!==routeAnalysisGeneration||!isLiveNavActive||isFreeDriveMode||job.signal.aborted){
            recoveryTraffic=null;return;
        }
        if(!job.committed()||!isRealTimeMode||pendingRouteRequestKey||routeAbortController||journeyRefreshBusy||
            navigationTransitionPending||liveDestinationBackup||drivingFixRejected||!(lastProcessedNavigationAccuracy<=35)||
            !navigationRouteProgress.result?.isSnapped||Date.now()-lastGpsTimestamp>10000)return;
        const route=selectedRouteObj,snap=navigationRouteProgress.snap;
        const remaining=route&&snap&&JourneyPolicy.remaining(route,snap);
        if(!remaining)return;
        recoveryTraffic=null;
        const traffic=PublicTraffic.evaluate({geometry:{coordinates:remaining.coordinates},
            duration:remaining.duration,legs:[{steps:remaining.steps||[]}]},job.feeds);
        if(traffic.blocked){
            FieldJournal.trace('add','closure-after-recovery',{count:traffic.closures.length});
            journeyControls?.considerClosure(traffic,remaining);
        }else if(traffic.coverage>0){
            refreshRemainingJourney(job.feeds);
        }
    }
    async function refreshRemainingJourney(recoveryFeeds=null) {
        const snap = navigationRouteProgress.snap, route = selectedRouteObj, now = Date.now();
        if (!route || journeyRefreshBusy || (!recoveryFeeds && !JourneyPolicy.shouldRefresh({ live: isLiveNavActive && !isFreeDriveMode, realtime: isRealTimeMode,
            visible: document.visibilityState !== 'hidden', snapped: navigationRouteProgress.result?.isSnapped,
            shifted:recentDelaySeconds>=60||recentDelay.congested(),
            reduced:isPipMode||isBatterySaverActive||navigator.connection?.saveData||RouteWatch.constrained(runtimeHealth)>0,
            busy: journeyRefreshBusy || !!liveDestinationBackup, now, fixAt: lastGpsTimestamp, lastAt: lastJourneyRefresh || routeData?.calculatedAt || now,
            remainingMeters: snap?.remainingMeters, next: NavigationGuidance.next(route, snap) }))) return;
        let remaining = JourneyPolicy.remaining(route, snap); if (!remaining) return;
        journeyRefreshBusy = true; lastJourneyRefresh = now;
        const ko = I18n.getLanguage().startsWith('ko');
        try {
            const feeds = recoveryFeeds || (navigator.onLine === false ? [] : await PublicTraffic.load(remaining.coordinates));
            const traffic = PublicTraffic.evaluate({ geometry: { coordinates: remaining.coordinates }, duration: remaining.duration, legs: [{ steps: remaining.steps || [] }] }, feeds);
            if (selectedRouteObj !== route || !isLiveNavActive) return;
            if (traffic.blocked) await journeyControls?.considerClosure(traffic, remaining);
            if(traffic.coverage>0&&traffic.coverage<1&&traffic.observedRanges?.length&&window.RoadTiming&&remaining.steps?.length){
                const mix=RoadTiming.plan(remaining.coordinates,remaining.steps,remaining.duration,new Date(now),true,traffic);
                if(mix?.extra){traffic.steps=mix.steps;traffic.duration+=mix.extra;}
            }
            if(!traffic.coverage&&(route.controlSeconds>0||route.timeBreakdown?.roadSec>0||route.timeBreakdown?.turnSec>0)){
                remaining=JourneyPolicy.remaining(route,snap,true)||remaining;
                traffic.duration=remaining.duration;
            }
            // Change sunlight passage times only. Keep the unadjusted lookup for the next HUD observation.
            const pace=traffic.coverage>0?0:traffic.duration*(liveTimeFactor-1);
            const forecastDuration=Math.max(1,traffic.duration+pace);
            const queueSec=Math.min(Math.max(0,pace),junctionTraffic.state().queueCost||0);
            const forecastSteps=traffic.coverage>0?traffic.steps:EtaProgress.queueClock(remaining.steps,
                RoadControls.onRoute(route),snap.progressMeters,forecastDuration,queueSec);
            const raw = { geometry: { coordinates: remaining.coordinates }, durationSec: forecastDuration };
            let weatherProfile = window.WeatherRadiation?.cachedForRoutes?.([raw],new Date(now))||null;
            if (!recoveryFeeds && navigator.onLine !== false && window.WeatherRadiation) {
                try { const forecast = await WeatherRadiation.fetchForecastForRoutes([raw], new Date(now), { timeoutMs: 5000 });
                    if (forecast?.available && forecast.coverage >= .999) weatherProfile = forecast; } catch (e) { /* Explicit clear-sky fallback below. */ }
            }
            const analyzed = await ShadowRouter.analyzeRouteSegmentsAsync(remaining.coordinates, new Date(now), forecastDuration, forecastSteps, null, null, { weatherProfile });
            if (selectedRouteObj !== route || !isLiveNavActive) return;
            const sunlight = Math.round(analyzed.sunlitTimeSeconds / 60);
            document.getElementById('remaining-solar-status').textContent = ko
                ? `남은 경로 재평가 ${new Date(now).toLocaleTimeString()} · 일광 약 ${sunlight}분 · ${weatherProfile ? '예보 반영' : '맑은 하늘 가정'} · 건물 차폐 미확인`
                : `Remaining route refreshed ${new Date(now).toLocaleTimeString()} · ~${sunlight} min sun · ${weatherProfile ? 'forecast' : 'clear-sky assumption'} · building shade unverified`;
            document.getElementById('traffic-status').textContent = PublicTraffic.label(traffic, ko);
            const steps = traffic.coverage > 0 ? traffic.steps : remaining.steps;
            route.remainingForecast = { at: now, progressMeters: snap.progressMeters, startIndex: snap.segmentIndex, startT: snap.t,
                analyzed, traffic, steps, lookup: ShadowRouter.buildStepTimeLookup(remaining.coordinates, steps, traffic.duration,false) };
            FieldJournal.trace('add','remaining-forecast',{weather:analyzed.weatherMode,weatherAt:weatherProfile?.weatherRetrievedAt,
                seconds:forecastDuration,path:FieldJournal.trace('path',route)});
            DriveArchive.record('remaining-forecast', { timestamp: now, sunlitSeconds: analyzed.sunlitTimeSeconds, weather: !!weatherProfile, trafficCoverage: traffic.coverage });
        } catch (e) {
            document.getElementById('remaining-solar-status').textContent = ko ? '남은 경로 갱신 실패 · 기존 추정 유지' : 'Refresh failed · previous estimate retained';
        } finally { journeyRefreshBusy = false; if(recoveryTraffic)applyRecoveryTraffic(); }
    }

    function setupSolarRefreshTimer() {
        clearInterval(solarRefreshTimer);
        solarRefreshTimer = setInterval(() => {
            if (document.visibilityState !== 'hidden') { updateSunInfo(); refreshRemainingJourney(); }
        }, 60000);
        window.addEventListener('pagehide', () => {
            clearInterval(solarRefreshTimer);
            solarRefreshTimer = null;
        }, { once: true });
        window.addEventListener('pageshow', () => {
            if (!solarRefreshTimer) setupSolarRefreshTimer();
        }, { once: true });
    }

    function setupHardwareBackButtonHandler() {
        window.Capacitor?.Plugins?.App?.addListener('backButton', handleHardwareBackButton);
        window.addEventListener('popstate', handleHardwareBackButton);
        // Capture before local Escape handlers. A single press must never close
        // both a dialog and the controls underneath it (e.g. legend and tools).
        window.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
            if (event.repeat || dismissBackLayer()) {
                event.preventDefault();
                event.stopPropagation();
            }
        }, true);
    }

    // Reuse each dialog's cleanup, including timers, pending promises and focus.
    const dismissModal = {
        'update-modal': () => document.getElementById('btn-close-update-modal').click(),
        'journey-detail-modal': () => document.getElementById('btn-close-journey-detail').click(),
        'destination-review-modal': () => DestinationReview.cancel(),
        'route-compare-modal': () => RouteCompareView.close(),
        'trip-preview-modal': () => journeyControls.closePreview(),
        'route-legend-modal': closeRouteLegend,
        'drive-lab-modal': () => DriveLab.close(),
        'about-app-modal': () => document.getElementById('btn-close-about-modal').click(),
        'arrival-modal': () => document.getElementById('btn-close-arrival-modal').click()
    };
    function dismissBackLayer() {
        if (journeyControls?.dismissStopChoice()) return true;
        // An update may arrive while another dialog is open. Equal z-indices
        // paint in document order, with the last dialog on top.
        const dialogs = document.querySelectorAll('.start-search-overlay:not(.hidden,#start-search-modal), #route-compare-modal');
        const top = [...dialogs].sort((a,b) => Number(getComputedStyle(a).zIndex) - Number(getComputedStyle(b).zIndex)).pop();
        if (top) {
            dismissModal[top.id]?.();
            return true;
        }
        const search = document.getElementById('start-search-modal');
        if (!search.classList.contains('hidden')) {
            if (destinationSearch.dismiss() || originSearch.dismiss()) {
                if (pendingFavoriteRequest && !search.classList.contains('editing-address')) clearSearchMode();
                return true;
            }
            if (search.classList.contains('editing-address') || pendingFavoriteRequest || pendingStopRequest) {
                if (search.contains(document.activeElement)) document.activeElement.blur();
                document.getElementById('search-return').click();
                document.getElementById('search-grip').focus({preventScroll:true});
                return true;
            }
            if (isLiveNavActive || (currentEnd && searchReturnsToPreview)) {
                if (sheetAction()) dismissSearchModal();
                return true;
            }
            return false;
        }
        if (document.getElementById('sidebar-panel').classList.contains('active')) {
            setSidebarOpen(false);
            document.getElementById('mobile-toggle-panel').focus({preventScroll:true});
            return true;
        }
        if (document.body.classList.contains('map-tools-open')) {
            DriveExperience.closeTools();
            document.getElementById('btn-map-tools').focus({preventScroll:true});
            return true;
        }
        if (stopQuoteCancel) { stopQuoteCancel(); return true; }
        if (!document.getElementById('closure-offer').classList.contains('hidden')) {
            document.getElementById('btn-closure-dismiss').click();
            return true;
        }
        if (!document.getElementById('live-alternative').hidden) {
            document.getElementById('alternative-keep').click();
            return true;
        }
        if (countdown) { dismissDeparture(true); return true; }
        return false;
    }

    function handleHardwareBackButton() {
        if (dismissBackLayer() || navigationTransitionPending) return;
        const isKo = I18n.getLanguage().startsWith('ko');
        if (isLiveNavActive) {
            if(journeyControls?.chooseStop())return;
            const confirmExit = confirm(isKo ? "경로 안내를 종료하시겠습니까?" : "Exit route navigation?");
            if (confirmExit) {
                toggleLiveGpsNavigation();
                openSearchModal();
            }
            return;
        }

        const startModal = document.getElementById('start-search-modal');
        if (startModal && startModal.classList.contains('hidden')) {
            openSearchModal({home:true});
            return;
        }

        const app = window.Capacitor?.Plugins?.App;
        // A second Back during a sheet's exit animation must not quit the app.
        const closing = document.querySelectorAll('.start-search-overlay.hidden:not(#start-search-modal)');
        if ([...closing].some(layer => getComputedStyle(layer).visibility === 'visible')) return;
        if (app?.exitApp && confirm(isKo ? "SolarLess Navi 앱을 종료하시겠습니까?" : "Exit SolarLess Navi app?")) {
            app.exitApp();
        }
    }

    /* DISABLE LEAFLET MAP EVENT PROPAGATION WITHOUT BLOCKING NATIVE TOUCH SCROLL */
    function disableMapEventsOnUI() {
        const clickOnlyUis = [
            'sidebar-panel',
            'map-top-bar',
            'route-summary-box',
            'speedometer-bottom-left',
            'btn-recenter-gps',
            'btn-toggle-compass',
            'btn-toggle-battery-saver',
            'btn-route-legend',
            'mobile-toggle-panel'
        ];

        clickOnlyUis.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                L.DomEvent.disableClickPropagation(el);
            }
        });

        const fullDisableUis = [
            'trip-preview-modal',
            'closure-offer',
            'journey-detail-modal',
            'destination-review-modal',
            'start-search-modal',
            'about-app-modal',
            'route-legend-modal'
        ];
        fullDisableUis.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                L.DomEvent.disableClickPropagation(el);
                L.DomEvent.disableScrollPropagation(el);
            }
        });
    }

    /* GPS LOCATION REQUEST & DISCONNECT WARNING INDICATOR */
    function setGpsStatusIndicator(isLocating, isConnected) {
        const dot = document.getElementById('gps-dot');
        const warnIcon = document.getElementById('gps-warning-icon');

        if (isLocating) {
            if (dot) dot.style.display = 'none';
            if (warnIcon) warnIcon.classList.remove('hidden');
        } else if (isConnected) {
            if (dot) {
                dot.style.display = 'block';
                dot.classList.add('active');
            }
            if (warnIcon) warnIcon.classList.add('hidden');
        } else {
            if (dot) dot.style.display = 'none';
            if (warnIcon) warnIcon.classList.remove('hidden');
        }
    }

    function updateGpsAccuracyCircle(lat, lng, accuracy) {
        if (!map || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return;
        const radius = Number.isFinite(Number(accuracy)) && Number(accuracy) > 0 ? Math.min(5000, Number(accuracy)) : 0;
        if (!gpsAccuracyCircle) {
            gpsAccuracyCircle = L.circle([lat, lng], {
                radius,
                color: '#38bdf8',
                weight: 1,
                fillColor: '#38bdf8',
                fillOpacity: 0.12,
                opacity: radius > 0 ? 0.75 : 0
            }).addTo(map);
        } else {
            gpsAccuracyCircle.setLatLng([lat, lng]);
            gpsAccuracyCircle.setRadius(radius);
            gpsAccuracyCircle.setStyle({ opacity: radius > 0 ? 0.75 : 0, fillOpacity: radius > 0 ? 0.12 : 0 });
        }
        const status = document.getElementById('header-gps-status');
        if (status) {
            const ageSec = Math.max(0, Math.round((Date.now() - gpsLastFixAt) / 1000));
            status.title = radius > 0
                ? `${gpsLastFixSource} · ±${NavigationUnits.distance(radius)} · ${ageSec}s`
                : `${gpsLastFixSource} · ${ageSec}s`;
        }
    }

    function getGpsAccuracyMetadata(coords, source = 'web') {
        const explicitConfidence = Number(coords && coords.accuracyConfidenceLevel);
        const explicitSource = String(coords && coords.accuracySource || '').trim();
        const nativeSource = String(source || '').startsWith('native-');
        return {
            confidenceLevel: Number.isFinite(explicitConfidence) && explicitConfidence > 0 && explicitConfidence < 1
                ? explicitConfidence : (nativeSource ? 0.68 : 0.95),
            accuracySource: explicitSource || (nativeSource
                ? 'android-location-horizontal-68'
                : 'w3c-geolocation-horizontal-95')
        };
    }

    function measuredCourse(position) {
        const {latitude:lat,longitude:lng,heading,speed,accuracy} = position.coords;
        return {lat,lng,heading,speed,accuracy,at:position.timestamp};
    }
    function applyGpsFix(pos, source = 'web') {
        const coords = pos && pos.coords;
        const lat = Number(coords && coords.latitude);
        const lng = Number(coords && coords.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error('Invalid GPS fix');
        NavigationUnits.setCountry(Geocoder.detectCountry(lat, lng, Geocoder.getCachedCountryCode(lat, lng)));
        const accuracy = Number(coords.accuracy);
        if (coords.heading !== null && coords.heading !== undefined && Number.isFinite(Number(coords.heading)) && Number(coords.heading) >= 0) {
            currentHeading = Number(coords.heading);
            hasValidGpsHeading = true;
        }
        const timestamp = Number(pos && pos.timestamp) > 0 ? Number(pos.timestamp) : Date.now();
        const accuracyMetadata = getGpsAccuracyMetadata(coords, source);
        currentStart = {
            lat, lng, accuracy: Number.isFinite(accuracy) ? accuracy : null, timestamp, courseFix:measuredCourse(pos),
            accuracyConfidenceLevel: accuracyMetadata.confidenceLevel,
            accuracySource: accuracyMetadata.accuracySource
        };
        if(accuracy>0&&accuracy<=100&&Math.abs(Date.now()-timestamp)<30000){
            if(isLiveNavActive||currentEnd||StartupMap.stats.map!=null)SpeedHumps.ensureCities([[[lng,lat]]]);
            else if(!deferredCity){
                deferredCity=setTimeout(()=>{
                    deferredCity=null;
                    if(!document.hidden&&currentStart&&StartupLocation.valid(currentStart,Date.now(),30000)&&currentStart.accuracy<=100)
                        SpeedHumps.ensureCities([[[currentStart.lng,currentStart.lat]]]);
                },3000);
            }
        }
        gpsLastFixSource = source || 'web';
        gpsLastFixAt = timestamp;
        if(StartupLocation.valid(currentStart,Date.now(),5000))StartupMap.mark('fix');
        if(hasGrantedLocationPermission() && gpsPermissionState!=='coarse-granted'){mapHints.remember(currentStart);StartupMap.moved(currentStart);}
        if(!hasGrantedLocationPermission())gpsPermissionState='coarse-granted';
        gpsFixState = 'ready';
        gpsLastError = null;
        setGpsStatusIndicator(false, true);
        updateGpsAccuracyCircle(lat, lng, accuracy);
        if(!isLiveNavActive && !currentEnd && (waitingForMap||mapHint) &&
            source==='passive-driving-detection' && (accuracy<=50||!mapHint?.live)){
            removeMapHint();
            positionStartupMap(currentStart,StartupLocation.zoom(accuracy));
        }
        if (window.DebugLogger) window.DebugLogger.log('gps-fix', {
            source: gpsLastFixSource,
            position: { lat, lng },
            accuracy: Number.isFinite(accuracy) ? accuracy : null,
            ageMs: 0
        });
        return currentStart;
    }

    function requestUserGpsLocation(isInitial = false) {
        if (!navigator.geolocation) {
            gpsFixState = 'unavailable';
            locatingStatus('error');
            setGpsStatusIndicator(false, false);
            const unavailable = new Error('Geolocation is not supported on this device.');
            unavailable.code = 'UNAVAILABLE';
            return Promise.reject(unavailable);
        }

        if (gpsFixPromise) return gpsFixPromise;
        locatingStatus('waiting');
        gpsFixState = 'pending';
        const startAtRequest = currentStart;
        const originInput = document.getElementById('origin-input');
        const originText = originInput.value;
        const choseAddress = () => currentStart?.source === 'selected-address' && currentStart !== startAtRequest;

        setGpsStatusIndicator(true, false);

        const parallel=isInitial && hasGrantedLocationPermission();
        const acquirePosition = parallel
            ? StartupMap.acquire(p=>previewLocation(p,'estimate'))
            : window.RouteState && typeof window.RouteState.acquireInitialPosition === 'function'
            ? window.RouteState.acquireInitialPosition(navigator.geolocation)
            : new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
                resolve, reject, { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 }
            ));

        gpsFixPromise = acquirePosition.then((pos) => {
                // The permission prompt may have outlived a manual origin selection.
                if(parallel&&!hasGrantedLocationPermission())throw Object.assign(new Error('Permission changed'),{code:1});
                if (choseAddress() || (isInitial && (isLiveNavActive || currentStart?.source==='selected-address'))) {
                    gpsFixState = 'ready';
                    setGpsStatusIndicator(false, true);
                    return currentStart;
                }
                const previousTimestamp = gpsLastFixAt;
                const initialTimestamp = Number(pos && pos.timestamp) > 0 ? Number(pos.timestamp) : Date.now();
                const source = pos && pos.coords && Number.isFinite(Number(pos.coords.accuracy)) && Number(pos.coords.accuracy) < 100
                    ? 'high-accuracy' : 'last-known/network';
                applyGpsFix(pos, source);
                if(!currentEnd && !isLiveNavActive){
                    const point=StartupLocation.fromPosition(pos);
                    removeMapHint();
                    if(StartupLocation.valid(point,Date.now(),5000) && point.accuracy>50){
                        previewLocation(point,'estimate');
                    }else{
                        positionStartupMap(currentStart,StartupLocation.zoom(currentStart.accuracy));
                        updateVehicleMarkerPosition(currentStart.lat,currentStart.lng,currentHeading,0,{snapToRoute:false});
                        StartupMap.handoff(true);
                    }
                }

                const lat = currentStart.lat;
                const lng = currentStart.lng;
                // If a destination was already selected by a resume/GPS
                // refresh flow, preserve the previous behavior of starting a
                // route as soon as the first valid fix arrives. A normal
                // startNavigationFlow() call sets navigationStartPending and
                // owns that first request, so this guard cannot duplicate it.
                const shouldRefreshExistingRoute = !!currentEnd && !navigationStartPending;
                if (shouldRefreshExistingRoute) updateRoute();

                // Reverse geocoding is UI enrichment and must not block route
                // readiness or the caller waiting for the first valid fix.
                Promise.resolve().then(async () => {
                    let addr = '';
                    try { addr = await Geocoder.reverseGeocode(lat, lng); } catch (e) { /* GPS fix remains valid if address lookup fails. */ }
                    if (choseAddress() || currentStart?.lat !== lat || currentStart.lng !== lng) return;
                    NavigationUnits.setCountry(Geocoder.detectCountry(lat, lng, Geocoder.getCachedCountryCode(lat, lng)));
                    const myLocLabel = I18n.getLanguage().startsWith('ko') ? "🎯 내 위치" : "🎯 My Location";
                    if (originInput.value === originText) originInput.value = `${myLocLabel}: ${addr}`;

                    updateSunInfo();
                    checkAndUpdateMapTileTheme();

                });

                // A quick network/last-known fix makes the first screen
                // responsive. Follow it with one high-accuracy fix without
                // delaying route preparation or opening another permission UI.
                if (!parallel && source !== 'high-accuracy' && navigator.geolocation) {
                    navigator.geolocation.getCurrentPosition(refined => {
                        if (choseAddress()) return;
                        const refinedAccuracy = Number(refined && refined.coords && refined.coords.accuracy);
                        const refinedTimestamp = Number(refined && refined.timestamp) || 0;
                        const currentAccuracy = currentStart && Number(currentStart.accuracy);
                        const baselineTimestamp = Math.max(previousTimestamp || 0, initialTimestamp || 0);
                        const isNewer = !refinedTimestamp || refinedTimestamp >= baselineTimestamp;
                        if (isNewer && (!Number.isFinite(currentAccuracy) || !Number.isFinite(refinedAccuracy) || refinedAccuracy <= currentAccuracy)) {
                            applyGpsFix(refined, 'high-accuracy');
                            if(!isLiveNavActive&&!currentEnd && refinedAccuracy<=50){
                                removeMapHint();
                                positionStartupMap(currentStart,StartupLocation.zoom(refinedAccuracy));
                                updateVehicleMarkerPosition(currentStart.lat,currentStart.lng,currentHeading,0,{snapToRoute:false});
                            }
                            const dateObj = isRealTimeMode ? new Date() : getDateFromMinutes(selectedTimeMinutes);
                            const refinedKey = getCurrentRouteRequestKey(dateObj);
                            const routeIdentityInFlight = activeRouteRequestKey || verifiedRouteRequestKey;
                            const restartPendingRoute = window.RouteState &&
                                typeof window.RouteState.shouldRestartRouteForGpsFix === 'function' &&
                                window.RouteState.shouldRestartRouteForGpsFix(
                                    routeIdentityInFlight, refinedKey, !!currentEnd, isLiveNavActive
                                );
                            // A refined fix changes the request identity. Do
                            // not let the old-origin result render while the
                            // start button compares against the new origin.
                            // updateRoute() aborts that request and replaces it
                            // exactly once with the refined position.
                            if (restartPendingRoute) updateRoute();
                        }
                    }, () => {}, { enableHighAccuracy: true, timeout: 6000, maximumAge: 15000 });
                }
                return currentStart;
            }).catch((err) => {
                if(err?.code===1){StartupMap.clear();mapHints.clear();removeMapHint();}
                locatingStatus('error');
                gpsFixState = 'error';
                gpsLastError = err && err.code;
                // Do not infer a permanent permission denial from a single
                // WebView code-1 callback. Android can emit it while the
                // permission result is settling; the Permissions API state
                // (when available) is the source of truth for the alert.
                setGpsStatusIndicator(false, false);
                if (isInitial && !choseAddress() && originInput.value === originText) {
                    originInput.value = I18n.getLanguage().startsWith('ko') ? "🎯 내 위치 (현재 GPS)" : "🎯 My Location (Current GPS)";
                }
                updateSunInfo();
                checkAndUpdateMapTileTheme();
                if (window.DebugLogger) window.DebugLogger.log('gps-error', { code: err && err.code, source: isInitial ? 'initial' : 'request' });
                const gpsError = new Error(err && err.code === 1 ? 'Location permission was denied.' : 'Current GPS position is not available yet.');
                gpsError.code = err && err.code;
                throw gpsError;
            }).finally(() => { gpsFixPromise = null; });
        return gpsFixPromise;
    }

    let currentSmoothLat = null;
    let currentSmoothLng = null;
    let currentSmoothHeading = 0;
    let targetSnapLat = null;
    let targetSnapLng = null;
    let targetSnapHeading = 0;
    let targetSnapSpeedKmh = 0;
    let vehicleAnimFrameId = null;
    let vehicleAnimationStartedAt = 0;
    let vehicleAnimationFrom = null;
    let vehicleAnimationDurationMs = 240;
    let lastVehicleMapPanAt = 0;
    let lastVehicleRenderAt = 0;
    let lastVehicleTargetTimestamp = 0;
    let observedVehicleSampleIntervalMs = 250;
    let lastAppliedMapRotation = null;
    let manualMapRotation = 0;
    let headingMapOverscanKey = '';
    let stableGpsHeading = 0;
    let lastStableMovingGps = null;
    let hasValidGpsHeading = false;

    function stopVehicleMarkerAnimation() {
        if (vehicleAnimFrameId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(vehicleAnimFrameId);
        }
        vehicleAnimFrameId = null;
        vehicleAnimationStartedAt = 0;
        vehicleAnimationFrom = null;
    }

    function prefersReducedMotion() {
        // Respect the operating-system accessibility preference. Battery
        // saver keeps interpolation at a lower frame rate instead of making
        // the vehicle jump at raw GPS cadence.
        return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function followFlatMap() {
        if(!map || !isLiveNavActive || isUserMapPanning || currentSmoothLat===null || currentSmoothLng===null)return;
        applyMapRotation(currentSmoothHeading);
        const offset=followFrame ? Math.round(followFrame.y-followFrame.height/2) : 0;
        const shift=followFrame?.shift||0;
        if((!offset&&!shift) || compassMode!=='heading-up'){
            map.panTo([currentSmoothLat, currentSmoothLng], { animate: false, noMoveStart: true });
            return;
        }
        // Convert screen-down to Leaflet's unrotated pixel space before panning.
        // The tile canvas, gesture origin and marker coordinates stay untouched.
        const delta=RouteState.inverseRotateScreenDelta(shift,offset,lastAppliedMapRotation||0);
        const target=map.project([currentSmoothLat,currentSmoothLng]).subtract(L.point(delta.x,delta.y));
        map.panTo(map.unproject(target),{animate:false,noMoveStart:true});
    }

    function drawMiniRoute(){
        const snap=navigationRouteProgress.snap;
        PipRoute.render({point:[currentSmoothLng,currentSmoothLat],heading:currentSmoothHeading,
            speed:lastNavigationSpeedKmh,route:isFreeDriveMode?null:selectedRouteObj,
            valid:!signalUncertain()&&(isFreeDriveMode||!!snap?.isSnapped),index:snap?.segmentIndex??0});
    }
    function renderVehicleMarker(finalFrame = false) {
        if(isPipMode){drawMiniRoute();return;}
        if(drivingView?.active()){syncDrivingView();if(drivingView?.active())return;}
        if (!map || currentSmoothLat === null || currentSmoothLng === null) return;
        const now = Date.now();
        const cameraFrameInterval = window.RouteState && typeof window.RouteState.navigationCameraFrameIntervalMs === 'function'
            ? window.RouteState.navigationCameraFrameIntervalMs(!isRasterMapFallbackActive, isBatterySaverActive)
            : (isBatterySaverActive ? 50 : (isRasterMapFallbackActive ? 16 : 33));
        // On a throttled 2D frame, move the marker and camera together.
        // Always flush the last sample, even if no more GPS fixes follow.
        const following = isLiveNavActive && !isUserMapPanning;
        if (following && !finalFrame && now - lastVehicleMapPanAt < cameraFrameInterval) return;
        if (!startMarker) {
            const vehicleIcon = L.divIcon({
                className: 'custom-vehicle-marker',
                html: `<div class="vehicle-marker-wrapper"><div class="vehicle-radar-cone"></div><div class="vehicle-marker-core"><svg class="vehicle-svg-arrow" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 2L4 21L12 17L20 21L12 2Z" fill="#ffffff" stroke="#0369a1" stroke-width="1.5" stroke-linejoin="round"/></svg></div></div>`,
                iconSize: [48, 48],
                iconAnchor: [24, 24]
            });
            startMarker = L.marker([currentSmoothLat, currentSmoothLng], { icon: vehicleIcon }).addTo(map);
        } else {
            startMarker.setLatLng([currentSmoothLat, currentSmoothLng]);
        }
        const markerElement = startMarker.getElement && startMarker.getElement();
        if (markerElement) {
            const cone = markerElement.querySelector('.vehicle-radar-cone');
            const core = markerElement.querySelector('.vehicle-marker-core');
            if (cone) cone.style.transform = `rotate(${currentSmoothHeading}deg)`;
            if (core) core.style.transform = `rotate(${currentSmoothHeading}deg)`;
        }
        const carArrow = document.getElementById('car-heading-arrow');
        if (carArrow) carArrow.style.transform = `translate(-50%, -50%) rotate(${currentSmoothHeading}deg)`;
        syncDrivingView(true);
        if (following && !drivingView?.active()) {
            lastVehicleMapPanAt = now;
            followFlatMap();
        }
    }

    function startVehicleMarkerAnimationLoop() {
        if (targetSnapLat === null || targetSnapLng === null) return;
        if (!isLiveNavActive || prefersReducedMotion() || isPipMode) {
            currentSmoothLat = targetSnapLat;
            currentSmoothLng = targetSnapLng;
            currentSmoothHeading = targetSnapHeading;
            renderVehicleMarker(true);
            stopVehicleMarkerAnimation();
            return;
        }
        if (vehicleAnimFrameId !== null) return;
        const targetGapMeters = currentSmoothLat === null || currentSmoothLng === null
            ? 0
            : ShadowRouter.calculateDistanceMeters(currentSmoothLat, currentSmoothLng, targetSnapLat, targetSnapLng);
        vehicleAnimationDurationMs = window.RouteState && typeof window.RouteState.vehicleMarkerAnimationDurationMs === 'function'
            ? window.RouteState.vehicleMarkerAnimationDurationMs(targetSnapSpeedKmh, targetGapMeters, observedVehicleSampleIntervalMs)
            : Math.max(120, Math.min(1150, observedVehicleSampleIntervalMs * 1.15));
        vehicleAnimationFrom = {
            lat: currentSmoothLat === null ? targetSnapLat : currentSmoothLat,
            lng: currentSmoothLng === null ? targetSnapLng : currentSmoothLng,
            heading: currentSmoothLat === null ? targetSnapHeading : currentSmoothHeading
        };
        vehicleAnimationStartedAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const animateFrame = (timestamp) => {
            if (!isLiveNavActive || (document.visibilityState === 'hidden' && !isPipMode) || targetSnapLat === null || targetSnapLng === null) {
                stopVehicleMarkerAnimation();
                return;
            }
            const now = Number(timestamp) || Date.now();
            const progress = Math.min(1, Math.max(0, (now - vehicleAnimationStartedAt) / vehicleAnimationDurationMs));
            // Linear movement matches the near-constant velocity between GPS
            // samples. An ease-out curve visibly slowed and stopped before
            // the next native 4 Hz fix arrived.
            const easedProgress = progress;
            const from = vehicleAnimationFrom || { lat: targetSnapLat, lng: targetSnapLng, heading: targetSnapHeading };
            let headingDelta = ((targetSnapHeading - from.heading + 540) % 360) - 180;
            const renderInterval = isBatterySaverActive ? 33 : 0;
            if (renderInterval === 0 || now - lastVehicleRenderAt >= renderInterval || progress >= 1) {
                lastVehicleRenderAt = now;
                currentSmoothLat = from.lat + (targetSnapLat - from.lat) * easedProgress;
                currentSmoothLng = from.lng + (targetSnapLng - from.lng) * easedProgress;
                currentSmoothHeading = (from.heading + headingDelta * easedProgress + 360) % 360;
                if (progress < 1) renderVehicleMarker();
            }
            if (progress >= 1 || (Math.abs(targetSnapLat - currentSmoothLat) < 0.0000001 && Math.abs(targetSnapLng - currentSmoothLng) < 0.0000001 && Math.abs(headingDelta) < 0.5)) {
                currentSmoothLat = targetSnapLat;
                currentSmoothLng = targetSnapLng;
                currentSmoothHeading = targetSnapHeading;
                renderVehicleMarker(true);
                stopVehicleMarkerAnimation();
                return;
            }
            vehicleAnimFrameId = requestAnimationFrame(animateFrame);
        };
        vehicleAnimFrameId = requestAnimationFrame(animateFrame);
    }

    function clearRemainingPath() {
        dynamicRemainingPolylineGroup?.clearLayers();
        dynamicRemainingLayers.clear();
        dynamicSegments = null;flatRouteFrame=null;
        dynamicRunStart = null;
    }

    function drawRouteRun(run, group) {
        const common = {lineCap:'round', lineJoin:'round', smoothFactor:0, interactive:false};
        const edge = L.polyline(run.points, {...common, pane:'routeEdge', color:'var(--route-edge-ink, #FFFFFF)', weight:11});
        const color = run.style.color === RoutePresentation.colors.normal ? 'var(--route-road-ink, #0B57D0)' : run.style.color;
        const line = L.polyline(run.points, {...common, ...run.style, color, weight:8});
        return L.layerGroup([edge,line]).addTo(group);
    }

    function renderDynamicRemainingPath(carLat, carLng, carHeading, knownSnap = null) {
        if (isLiveNavActive && navigationRouteNeedsReliableOrigin) {
            clearRemainingPath();
            if(!drivingView?.active())FieldJournal.trace('render','2d',null,null,map.getZoom(),0,true);
            return;
        }
        if (!selectedRouteObj || !selectedRouteObj.analyzed || !selectedRouteObj.analyzed.segments || !dynamicRemainingPolylineGroup) {
            return;
        }

        const coords = selectedRouteObj.analyzed.coordinates;
        const routeIdentity = getRouteGeometryIdentity(selectedRouteObj);
        const snap = knownSnap || ShadowRouter.snapPositionAndHeadingToRoad(carLat, carLng, carHeading, coords);
        if (!snap.isSnapped) return;
        if (selectedRouteObj.analyzed.segments.length === 0) return;
        const progressFloor = navigationRouteProgress.routeId === routeIdentity
            ? navigationRouteProgress.segmentIndex : 0;
        const snappedSegmentIndex = Math.max(0, Math.min(
            selectedRouteObj.analyzed.segments.length - 1,
            Number.isFinite(Number(snap.segmentIndex)) ? Math.floor(Number(snap.segmentIndex)) : 0
        ));
        const segIdx = Math.max(progressFloor, snappedSegmentIndex);
        // An unsnapped/noisy fix can geometrically match an older segment.
        // The monotonic progress floor keeps guidance from moving backwards;
        // when it does, start at the floor's segment boundary rather than
        // applying the older segment's interpolation fraction to a new one.
        const progressWasClamped = segIdx > snappedSegmentIndex;
        const effectiveLat = progressWasClamped ? Number(coords[segIdx][1]) : Number(snap.lat);
        const effectiveLng = progressWasClamped ? Number(coords[segIdx][0]) : Number(snap.lng);
        const effectiveSegmentT = progressWasClamped ? 0 : snap.t;
        if (!selectedRouteObj._remainingTimeLookup ||
            selectedRouteObj._remainingTimeLookupCoordinates !== coords ||
            selectedRouteObj._remainingTimeLookupSteps !== selectedRouteObj.routeSteps ||
            selectedRouteObj._remainingTimeLookupDuration !== selectedRouteObj.durationSec) {
            // The rolling pace tracker needs smooth progress through a signal. A step
            // change for predicted red time is not an observed acceleration.
            selectedRouteObj._remainingTimeLookup = ShadowRouter.buildStepTimeLookup(
                coords, selectedRouteObj.routeSteps, selectedRouteObj.durationSec,false
            );
            selectedRouteObj._remainingTimeLookupCoordinates = coords;
            selectedRouteObj._remainingTimeLookupSteps = selectedRouteObj.routeSteps;
            selectedRouteObj._remainingTimeLookupDuration = selectedRouteObj.durationSec;
        }
        if (!selectedRouteObj._remainingDistanceLookup ||
            selectedRouteObj._remainingDistanceLookupCoordinates !== coords) {
            selectedRouteObj._remainingDistanceLookup = ShadowRouter.buildRemainingDistanceLookup(coords);
            selectedRouteObj._remainingDistanceLookupCoordinates = coords;
        }
        const segments = currentGlareSegments(selectedRouteObj, snap);
        FieldJournal.trace('bind',segments,selectedRouteObj);
        drivingSceneSegments=segments;
        syncDrivingView();
        // Rebuild on a new analysis or a backward jump. With a stable forecast
        // each fix edits just the leading chunk, even across segment boundaries.
        if (dynamicSegments !== segments || segIdx < dynamicRunStart) {
            if (!dynamicSegments) activeRoutePolylineGroup?.clearLayers();
            clearRemainingPath();
            dynamicSegments = segments;
            dynamicRunStart = segIdx;
            for (const run of RoutePresentation.segmentRuns(segments, segIdx, 32)) {
                const layer = drawRouteRun(run, dynamicRemainingPolylineGroup);
                dynamicRemainingLayers.set(run.start, { layer, points: run.points });
            }
        }
        let active = dynamicRemainingLayers.get(dynamicRunStart);
        while (segIdx >= dynamicRunStart + active.points.length - 1) {
            dynamicRemainingPolylineGroup.removeLayer(active.layer);
            dynamicRemainingLayers.delete(dynamicRunStart);
            dynamicRunStart += active.points.length - 1;
            active = dynamicRemainingLayers.get(dynamicRunStart);
        }
        const ahead = active.points.slice(segIdx - dynamicRunStart + 1);
        const remainingPoints = [[effectiveLat, effectiveLng], ...ahead];
        active.layer.eachLayer(line => line.setLatLngs(remainingPoints));
        flatRouteFrame={segments,index:segIdx};traceFlatMap();

        // 3. Dynamic remaining distance and ETA calculation
        const remDistMeters = ShadowRouter.calculateRemainingRouteDistance(
            effectiveLat, effectiveLng, coords, segIdx, selectedRouteObj._remainingDistanceLookup
        );
        const remSec = Math.max(30, Math.round(ShadowRouter.calculateRemainingRouteDuration(
            coords, selectedRouteObj.routeSteps, selectedRouteObj.durationSec, segIdx, effectiveSegmentT,
            selectedRouteObj._remainingTimeLookup
        )));
        updateRemainingSummary(remSec, remDistMeters);
    }

    function updateVehicleMarkerPosition(lat, lng, heading = 0, speedKmh = 0, options = {}) {
        const awaitingOrigin = isLiveNavActive && navigationRouteNeedsReliableOrigin;
        let snapResult = (!awaitingOrigin && options.knownSnap) || { lat, lng, heading, isSnapped: false, segmentIndex: 0 };

        if (!awaitingOrigin && !options.knownSnap && options.snapToRoute !== false && selectedRouteObj && selectedRouteObj.analyzed && selectedRouteObj.analyzed.coordinates) {
            snapResult = isLiveNavActive
                ? snapNavigationPosition(lat, lng, heading, selectedRouteObj)
                : ShadowRouter.snapPositionAndHeadingToRoad(lat, lng, heading, selectedRouteObj.analyzed.coordinates);
        }

        const sampleTimestamp = Number(options.sampleTimestampMs);
        if (Number.isFinite(sampleTimestamp) && sampleTimestamp > 0) {
            if (lastVehicleTargetTimestamp > 0) {
                const interval = sampleTimestamp - lastVehicleTargetTimestamp;
                if (interval >= 80 && interval <= 2000) {
                    observedVehicleSampleIntervalMs = observedVehicleSampleIntervalMs * 0.7 + interval * 0.3;
                }
            }
            if (sampleTimestamp >= lastVehicleTargetTimestamp) lastVehicleTargetTimestamp = sampleTimestamp;
        }

        targetSnapLat = snapResult.marker?.lat ?? snapResult.lat;
        targetSnapLng = snapResult.marker?.lng ?? snapResult.lng;
        targetSnapHeading = snapResult.heading;
        targetSnapSpeedKmh = Math.max(0, Number(speedKmh) || 0);

        // Rebase every new fix from the marker's currently rendered position.
        // Continuing an old 400 ms interpolation toward a moving target made
        // the marker repeatedly lag, catch up, and fall behind at high speed.
        if (vehicleAnimFrameId !== null) stopVehicleMarkerAnimation();
        startVehicleMarkerAnimationLoop();

        if (isLiveNavActive && selectedRouteObj) {
            renderDynamicRemainingPath(snapResult.lat, snapResult.lng, snapResult.heading, snapResult);
        }
    }

    function toggleCompassMode() {
        const next = compassMode === 'heading-up' ? 'north-up' : 'heading-up';
        const isKo = I18n.getLanguage().startsWith('ko');
        compassModeUserOverride = true;
        setCompassMode(next);
        TTSVoice.speak(next === 'heading-up'
            ? (isKo ? '주행 방향 모드입니다.' : 'Heading-up mode activated.')
            : (isKo ? '북쪽 고정 모드입니다.' : 'North-up mode activated.'));
    }

    function updateHeadingMapOverscan() {
        const mapWrapper = document.getElementById('map-perspective-wrapper');
        const mapElement = document.getElementById('map');
        if (!mapWrapper || !mapElement) return;
        const width = mapWrapper.clientWidth;
        const height = mapWrapper.clientHeight;
        const size = window.RouteState && typeof window.RouteState.headingMapOverscanPixels === 'function'
            ? window.RouteState.headingMapOverscanPixels(width, height, 192)
            : Math.ceil(Math.hypot(width, height) + 192);
        if (!Number.isFinite(size) || size <= 0) return;
        const key = `${width}x${height}:${size}`;
        if (headingMapOverscanKey === key) return;
        headingMapOverscanKey = key;
        mapElement.style.setProperty('--map-overscan-size', `${size}px`);
        mapElement.style.setProperty('--map-overscan-half', `${-size / 2}px`);
    }

    function applyMapRotation(heading) {
        const mapWrapper = document.getElementById('map-perspective-wrapper');
        const mapElement = document.getElementById('map');
        if (!mapElement || !mapWrapper) return;

        const baseRotation = compassMode === 'heading-up' ? (Number(heading) || 0) : 0;
        const visualRotation = ((baseRotation + manualMapRotation) % 360 + 360) % 360;
        const hasManualRotation = Math.abs(manualMapRotation) >= 0.1;
        if ((compassMode === 'heading-up' && heading !== undefined) || hasManualRotation) {
            if (!mapWrapper.classList.contains('heading-up-active')) {
                updateHeadingMapOverscan();
                mapWrapper.classList.add('heading-up-active');
                if (map) map.invalidateSize();
            }
            // A small deadband removes compass noise without making the map
            // visibly rotate in one-degree steps at motorway speed.
            if (lastAppliedMapRotation === null || Math.abs(((visualRotation - lastAppliedMapRotation + 540) % 360) - 180) >= 0.15) {
                lastAppliedMapRotation = visualRotation;
                mapElement.style.transform = `rotate(${-visualRotation}deg)`;
                mapWrapper.style.setProperty('--map-counter-rotation', `${visualRotation}deg`);
            }
        } else {
            if (mapWrapper.classList.contains('heading-up-active')) {
                mapWrapper.classList.remove('heading-up-active');
                if (map) map.invalidateSize();
            }
            mapElement.style.transform = 'none';
            mapWrapper.style.setProperty('--map-counter-rotation', '0deg');
            lastAppliedMapRotation = null;
        }
    }

    function setCompassMode(mode) {
        const next = mode === 'heading-up' ? 'heading-up' : 'north-up';
        compassMode = next;
        manualMapRotation = 0;
        const btn = document.getElementById('btn-toggle-compass');
        const tag = document.getElementById('compass-mode-tag');
        if (btn) btn.classList.toggle('heading-up', next === 'heading-up');
        if (tag) tag.innerText = next === 'heading-up' ? I18n.getText('compassHeading') : I18n.getText('compassNorth');
        applyMapRotation(next === 'heading-up' ? currentHeading : 0);
        syncDrivingView();
    }

    function setLiveNavigationMapMode(active) {
        if(active){StartupMap.close();removeMapHint();showBaseMap();}
        if (active) framedPreviewBounds = null;

        const wrapper = document.getElementById('map-perspective-wrapper');
        if (!wrapper) return;
        const wasActive = wrapper.classList.contains('live-navigation');
        wrapper.classList.toggle('live-navigation', !!active);
        document.body.classList.toggle('live-driving',!!active);
        const statusParent=active?wrapper:document.getElementById('map-bottom-overlay-stack');
        statusParent.appendChild(document.getElementById('drive-status-layer'));
        if(wasActive!==!!active)updateFlatRoadStyle();
        if(!active){drivingFixRejected=false;forgetBranches();}
        syncDrivingView();
        if (active) updateHeadingMapOverscan();
        if (map && wasActive !== !!active) {
            // The live view uses an oversized rotated map so tile corners stay
            // covered. Preview remains normal-sized for reliable fitBounds().
            map.invalidateSize({ pan: false, debounceMoveend: true });
        }
    }

    function setFreeDriveUi(active) {
        const enabled = !!active;
        if(enabled){forgetBranches();RoadPack.auto?.reset();}
        const isKo = I18n.getLanguage().startsWith('ko');
        document.body.classList.toggle('free-drive-active', enabled);
        window.RoadPack?.guidance?.(isLiveNavActive&&!enabled?currentStart:null,currentEnd);
        if (!enabled) {
            completedStop = null;
            document.getElementById('arrival-modal').classList.add('hidden');
        }
        document.getElementById('btn-arrival-summary').hidden = !enabled || !completedStop;
        if (isLiveNavActive) {
            const direct = document.getElementById('btn-map-start-nav');
            direct.classList.remove('reroute-mode');
            direct.innerHTML = '<i class="fa-solid fa-square"></i> ' + I18n.getText(enabled ? 'freeDriveStop' : 'mapStopNav');
            document.getElementById('live-gps-nav-btn').classList.remove('reroute-mode');
        }
        const destinationBar = document.getElementById('bar-dest-text');
        const originChip = document.getElementById('orig-chip-text');
        if (enabled) {
            if (originChip) originChip.innerText = isKo ? '🚘 현재 위치' : '🚘 Current location';
            if (destinationBar) destinationBar.innerText = isKo ? '자유 주행' : 'Free drive';
            const banner = document.getElementById('mobile-turn-banner');
            const bannerIcon = document.getElementById('banner-turn-icon');
            const bannerDistance = document.getElementById('banner-dist');
            const bannerDescription = document.getElementById('banner-desc');
            if (banner) banner.classList.add('active');
            if (bannerIcon) bannerIcon.innerHTML = '<i class="fa-solid fa-gauge-high"></i>';
            if (bannerDistance) bannerDistance.textContent = isKo ? '자유 주행' : 'Free drive';
            if (bannerDescription) bannerDescription.textContent = isKo
                ? '목적지 없이 현재 위치와 주행 정보를 표시합니다.'
                : 'Showing your live position and driving information without a destination.';
        } else {
            if (originChip) originChip.innerText = I18n.getText('origChip');
            if (destinationBar && !currentEnd) destinationBar.innerText = I18n.getText('barDestDefault');
        }
        const freeButtons = [
            document.getElementById('btn-start-free-drive')
        ];
        freeButtons.forEach(button => {
            if (!button) return;
            button.classList.toggle('active', enabled);
            button.innerHTML = enabled
                ? `<i class="fa-solid fa-square"></i> ${isKo ? '자유 주행 종료' : 'Stop free drive'}`
                : `<i class="fa-solid fa-gauge-high"></i> ${isKo ? '목적지 없이 자유 주행' : 'Free drive without destination'}`;
        });
        updateDrawerPrimaryActionButton();
    }

    function sheetAction() {
        return autoFreeDriveStartPending || navigationTransitionPending ? null : 'return';
    }
    async function startFreeDriveMode(options = {}) {
        if (isLiveNavActive) {
            if (isFreeDriveMode) await toggleLiveGpsNavigation();
            else {
                const isKo = I18n.getLanguage().startsWith('ko');
                const confirmed = confirm(isKo
                    ? '현재 목적지 안내를 종료하고 자유 주행으로 전환하시겠습니까?'
                    : 'Stop the current route guidance and switch to free drive?');
                if (confirmed) {
                    await toggleLiveGpsNavigation();
                    await startFreeDriveMode();
                }
            }
            return;
        }
        const isKo = I18n.getLanguage().startsWith('ko');
        if (!currentStart) {
            try {
                await requestUserGpsLocation(false);
            } catch (error) {
                alert(isKo
                    ? '현재 GPS 위치를 아직 받지 못했습니다. 잠시 후 다시 시도해 주세요.'
                    : 'The current GPS fix is not ready yet. Please try again shortly.');
                return;
            }
        }
        // A GPS permission dialog can outlive the sheet or a manual destination choice.
        if (isLiveNavActive || navigationTransitionPending) return;
        if (options.automatic && (currentEnd || document.hidden)) return;
        if (routeAbortController) routeAbortController.abort();
        if (sceneRefinementAbortController) sceneRefinementAbortController.abort();
        clearActiveNavigationSession();
        clearRouteFromMap();
        document.getElementById('start-search-modal').classList.add('hidden');
        await toggleLiveGpsNavigation({ freeDrive: true, automatic: options.automatic === true });
    }

    async function applyDestinationSelection(coords, name, options = {}) {
        const lat = Number(coords?.lat);
        const lng = Number(coords?.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;

        // Suggestions, recent places and map pins share the same search intent.
        // Back to search must leave that intent intact until a pin is confirmed.
        if (!options.keepTrip && !options.reviewed) {
            if (pendingStopRequest) return addTripStop(coords, name);
            if (pendingFavoriteRequest) {
                const request = pendingFavoriteRequest;
                const reviewed = await DestinationReview.show(coords, name, currentStart, {
                    favorite: true, navigate: request.navigate
                });
                if (!reviewed || request !== pendingFavoriteRequest) return false;
                pendingFavoriteRequest = null;
                renderSearchTitle();
                const {lat, lng, source, entranceConfirmed} = reviewed;
                const point = {lat, lng, source, entranceConfirmed};
                const saved = saveFavorite({id: request.id, icon: request.icon || 'fa-location-dot',
                    name: request.name, coords: point, address: name});
                if (!request.navigate) return saved;
                return applyDestinationSelection(point, name, {reviewed: true, armDeparture: true});
            }
        }

        if (!isLiveNavActive && !options.reviewed) {
            const review = DestinationReview.show({ ...coords, lat, lng }, name, currentStart);
            const preflight=setTimeout(()=>{
                if(isLiveNavActive||!currentStart||currentStart.courseFix||isBatterySaverActive||
                    isPipMode||document.hidden||TripTools.get()||(!isRealTimeMode&&selectedTimeMinutes==null)||
                    document.getElementById('destination-review-modal')?.classList.contains('hidden')||
                    (currentStart.source!=='selected-address'&&!StartupLocation.valid(currentStart,Date.now(),15000)))return;
                window.RoadPack?.prepareReview?.(currentStart,{...coords,lat,lng},{
                    mode:currentMode,tollFree:isTollFreeOnly,detour:budgetSetting,weight:window.GlareContext?.weight,
                    dateMs:isRealTimeMode?Date.now():+getDateFromMinutes(selectedTimeMinutes),
                    endpointAccess:true,streetExpansion:true
                });
            },160);
            const reviewed = await review.finally(()=>clearTimeout(preflight));
            if (!reviewed) {window.RoadPack?.discardReview?.();return false;}
            return applyDestinationSelection(reviewed, name, { ...options, reviewed: true, armDeparture:true });
        }

        const previousLiveDestination = captureLiveDestinationBackup();
        const nextEnd = { lat, lng, source: coords.source || 'search', entranceConfirmed: coords.entranceConfirmed === true };
        if (coords.saveFavorite) {
            saveFavorite({ icon: 'fa-car', name, address: name, coords: nextEnd }, true);
        }
        const nextName = String(name || '').trim() || (I18n.getLanguage().startsWith('ko') ? '선택한 목적지' : 'Selected destination');
        if (isLiveNavActive && previousLiveDestination) {
            const changed = destinationChangedFromBackup(previousLiveDestination, nextEnd);
            if (!changed) {
                document.getElementById('start-search-modal').classList.add('hidden');
                return false;
            }
            const needsConfirmation = options.confirmLive !== false;
            if (needsConfirmation) {
                const isKo = I18n.getLanguage().startsWith('ko');
                const confirmed = confirm(isKo
                    ? '주행 중 목적지를 변경하고 현재 위치에서 새 경로를 계산하시겠습니까?'
                    : 'Change the destination and calculate a new route from the current position?');
                if (!confirmed) return false;
            }
        }

        if(!options.keepTrip&&!previousLiveDestination){
            // An unavailable optional store must not block an ordinary destination.
            if(TripTools.get()){
                try{TripTools.clear();}
                catch{showApiNotice(I18n.getLanguage().startsWith('ko')?
                    '기존 경유지를 지우지 못해 경로를 유지합니다.':'Could not clear the existing stops. Route unchanged.');return false;}
            }
            pendingStopRequest=false;renderTripPlan();
        }
        currentEnd = nextEnd;
        dismissDeparture();
        if (!isLiveNavActive && options.armDeparture) {
            departureEnd = nextEnd;
            lastDestinationEditingAt = 0;
            departureExpires = Date.now()+15*60*1000;
            autoFreeDriveMotionState = {};
        }
        document.body.classList.remove('map-browsing');
        destinationName = nextName;
        const input = document.getElementById('destination-input');
        const confirmButton = document.getElementById('btn-confirm-destination');
        const destinationBar = document.getElementById('bar-dest-text');
        if (input) input.value = destinationName;
        if (confirmButton) confirmButton.disabled = false;
        if (destinationBar) destinationBar.innerText = destinationName;

        if (isLiveNavActive && previousLiveDestination) {
            previousLiveDestination.nextPlan=options.nextPlan??null;
            liveDestinationBackup = previousLiveDestination;
            showLiveDestinationReroutePending();
            document.getElementById('start-search-modal').classList.add('hidden');
            if(options.legSignal){
                return new Promise(resolve=>{
                    updateRoute(true,{reason:'destination-change',legSignal:options.legSignal,onLegCommit:()=>resolve(true)})
                        .then(()=>resolve(false),()=>resolve(false));
                });
            }
            updateRoute(true, { reason: 'destination-change' });
            return true;
        }
        startNavigationFlow();
        return true;
    }

    async function resolveAndStartNavigation() {
        const destInput = document.getElementById('destination-input');
        const typedText = destInput ? destInput.value.trim() : "";
        const isKo = I18n.getLanguage().startsWith('ko');
        const previousLiveDestination = captureLiveDestinationBackup();

        if (!typedText) {
            alert(isKo ? "목적지 장소나 주소를 입력해 주세요." : "Please enter a destination place or address.");
            return;
        }

        if (pendingStopRequest || pendingFavoriteRequest || !currentEnd || destinationName !== typedText) {
            // A typed query is not a selected destination. Show candidates
            // with their full address instead of navigating to the first hit.
            await destinationSearch.submit();
            return;
        }

        if (isLiveNavActive) {
            const changed = destinationChangedFromBackup(previousLiveDestination, currentEnd);
            if (!changed) {
                document.getElementById('start-search-modal').classList.add('hidden');
                return;
            }
            const confirmed = confirm(isKo
                ? '주행 중 목적지를 변경하고 현재 위치에서 새 경로를 계산하시겠습니까?'
                : 'Change the destination and calculate a new route from the current position?');
            if (!confirmed) {
                restoreLiveDestinationBackup(previousLiveDestination);
                return;
            }
            liveDestinationBackup = previousLiveDestination;
            showLiveDestinationReroutePending();
            document.getElementById('start-search-modal').classList.add('hidden');
            document.getElementById('bar-dest-text').innerText = destinationName;
            updateRoute(true, { reason: 'destination-change' });
            return;
        }

        startNavigationFlow();
    }

    async function startNavigationFlow() {
        if (!currentEnd) return;
        if (currentStart) {
            navigationStartPending = null;
            startNavigationFlowAfterGps();
            return;
        }
        // A newer selection can reuse the same GPS fix. Only its confirmation
        // may close search, write history and start the preview.
        if (navigationStartPending?.end === currentEnd) return;
        const request = {end: currentEnd};
        navigationStartPending = request;
        const current = () => navigationStartPending === request && request.end && request.end === currentEnd;
        const isKo = I18n.getLanguage().startsWith('ko');
        try {
            await requestUserGpsLocation(false);
            if (!current()) return;
        } catch (e) {
            if (!current()) return;
            // Some Android WebViews report a transient code-1 geolocation
            // failure even after the native permission dialog was accepted.
            // Show the settings message only when the permission state is
            // explicitly denied; otherwise explain that a GPS fix is pending.
            if (e && e.code === 1 && gpsPermissionState === 'denied') {
                alert(isKo ? '위치 권한이 거부되었습니다. Android 설정에서 위치 권한을 허용해 주세요.' : 'Location permission was denied. Allow it in Android settings.');
            } else if (e && e.code === 'UNAVAILABLE') {
                alert(isKo ? '이 기기에서는 위치 정보를 사용할 수 없습니다.' : 'Location is not available on this device.');
            } else {
                alert(isKo ? 'GPS 위치를 아직 받지 못했습니다. 잠시 후 다시 시도해 주세요.' : 'The current GPS fix is not ready yet. Please try again shortly.');
            }
            return;
        } finally {
            if (navigationStartPending === request) navigationStartPending = null;
        }
        if (currentStart) startNavigationFlowAfterGps();
    }

    function startNavigationFlowAfterGps() {
        if (!currentEnd) return;
        if (!currentStart) {
            const isKo = I18n.getLanguage().startsWith('ko');
            alert(isKo ? '출발지 GPS 위치를 먼저 확인할 수 있어야 실제 경로를 계산할 수 있습니다.' : 'A GPS origin is required before a real road route can be calculated.');
            requestUserGpsLocation(false).catch(() => {});
            return;
        }

        saveDestinationHistory(destinationName, currentEnd);

        try {
            history.pushState({ navActive: true }, "SolarLess Navi", "#nav");
        } catch (e) {}

        document.getElementById('start-search-modal').classList.add('hidden');
        document.getElementById('bar-dest-text').innerText = destinationName || "Destination Set";

        // Do not allow navigation to start while a first real route is still pending.
        setNavigationButtonsEnabled(isCurrentRouteReady());
        updateRoute();
    }

    function renderSearchTitle() {
        const ko=I18n.getLanguage().startsWith('ko');
        document.getElementById('search-modal-title').textContent = pendingStopRequest
            ? (ko?'경유지 검색':'Find a stop')
            : pendingFavoriteRequest ? (ko?'즐겨찾기 등록':'Add a favorite') : I18n.getText('searchTitle');
    }

    function clearSearchMode() {
        pendingStopRequest = false;
        pendingFavoriteRequest = null;
        renderSearchTitle();
        journeyControls?.render();
    }

    function openSearchModal({home=false} = {}) {
        // Back from preview goes home. Only a manually opened search should
        // return to preview, otherwise repeated Back would cycle forever.
        searchReturnsToPreview = !home && !!currentEnd;
        dismissDeparture();
        document.body.classList.remove('map-browsing');
        stopQuoteCancel?.();
        clearSearchMode();
        renderFavorites();
        renderRecentDestinationHistory();
        document.getElementById('start-search-modal').classList.remove('hidden');
        document.querySelector('#start-search-modal .start-search-card').scrollTop=0;
        setSidebarOpen(false);
    }

    function getDateFromMinutes(mins) {
        const d = new Date();
        d.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
        return d;
    }

    function formatTime(mins) {
        const hrs = Math.floor(mins / 60);
        const m = mins % 60;
        return `${hrs < 10 ? '0'+hrs : hrs}:${m < 10 ? '0'+m : m}`;
    }

    /* REAL-TIME DYNAMIC GPS SUNCALC ASTRONOMICAL SUNRISE/SUNSET & ELEVATION */
    function updateSunInfo() {
        let dateObj;
        const isKo = I18n.getLanguage().startsWith('ko');

        if (isRealTimeMode) {
            dateObj = new Date();
            selectedTimeMinutes = dateObj.getHours() * 60 + dateObj.getMinutes();
            document.getElementById('time-slider').value = selectedTimeMinutes;
            document.getElementById('time-display-text').innerText = `${isKo ? '실시간' : 'Live'} (${formatTime(selectedTimeMinutes)})`;
        } else {
            dateObj = getDateFromMinutes(selectedTimeMinutes);
            document.getElementById('time-display-text').innerText = `${isKo ? '설정 시각' : 'Set'} (${formatTime(selectedTimeMinutes)})`;
        }

        let centerLat = 0;
        let centerLng = 0;

        if (currentStart) {
            centerLat = currentStart.lat;
            centerLng = currentStart.lng;
        } else if (map) {
            const center = map.getCenter();
            centerLat = center.lat;
            centerLng = center.lng;
        } else {
            return;
        }

        let sunsetAvailable=false;
        try {
            const times = SunCalc.getTimes(dateObj, centerLat, centerLng);
            sunsetAvailable=Number.isFinite(times.sunset?.getTime());
            if (times.sunrise && times.solarNoon && times.sunset) {
                gpsSunTimes.sunriseMins = times.sunrise.getHours() * 60 + times.sunrise.getMinutes();
                gpsSunTimes.noonMins = times.solarNoon.getHours() * 60 + times.solarNoon.getMinutes();
                gpsSunTimes.sunsetMins = times.sunset.getHours() * 60 + times.sunset.getMinutes();

                const btnSunrise = document.getElementById('btn-sunrise-time');
                const btnNoon = document.getElementById('btn-noon-time');
                const btnSunset = document.getElementById('btn-sunset-time');

                const labelSunrise = I18n.getText('sunrise');
                const labelNoon = I18n.getText('solarNoon');
                const labelSunset = I18n.getText('sunset');

                if (btnSunrise) btnSunrise.innerHTML = `<i class="fa-solid fa-sun-plant-wilt"></i> <span>${labelSunrise}</span><br><strong>${formatTime(gpsSunTimes.sunriseMins)}</strong>`;
                if (btnNoon) btnNoon.innerHTML = `<i class="fa-solid fa-sun"></i> <span>${labelNoon}</span><br><strong>${formatTime(gpsSunTimes.noonMins)}</strong>`;
                if (btnSunset) btnSunset.innerHTML = `<i class="fa-solid fa-cloud-sun"></i> <span>${labelSunset}</span><br><strong>${formatTime(gpsSunTimes.sunsetMins)}</strong>`;
            }
        } catch (e) {
            console.warn("SunCalc getTimes calculation warning:", e);
        }

        const sunPos = SunCalc.getPosition(dateObj, centerLat, centerLng);

        const az = Math.round(sunPos.azimuth);
        let cardinal = "N";
        if (az >= 22.5 && az < 67.5) cardinal = "NE";
        else if (az >= 67.5 && az < 112.5) cardinal = "E";
        else if (az >= 112.5 && az < 157.5) cardinal = "SE";
        else if (az >= 157.5 && az < 202.5) cardinal = "S";
        else if (az >= 202.5 && az < 247.5) cardinal = "SW";
        else if (az >= 247.5 && az < 292.5) cardinal = "W";
        else if (az >= 292.5 && az < 337.5) cardinal = "NW";

        const solar=document.getElementById('home-solar');
        solar.hidden=!(currentStart&&isRealTimeMode&&sunsetAvailable&&sunPos.altitude>0&&Number.isFinite(gpsSunTimes.sunsetMins));
        if(!solar.hidden){
            const direction=isKo?({N:'북',NE:'북동',E:'동',SE:'남동',S:'남',SW:'남서',W:'서',NW:'북서'})[cardinal]+'쪽':cardinal;
            solar.querySelector('strong').textContent=direction+' '+Math.round(sunPos.altitude)+'°';
            solar.querySelector('small').textContent=(isKo?'일몰 ':'Sunset ')+formatTime(gpsSunTimes.sunsetMins);
        }

        document.getElementById('sun-azimuth-val').innerText = `${az}° (${cardinal})`;
        document.getElementById('sun-elevation-val').innerText = `${sunPos.altitude.toFixed(1)}°`;

        const sunPointer = document.getElementById('sun-vector-pointer');
        if (sunPointer) sunPointer.style.transform = `rotate(${az}deg)`;

        checkAndUpdateMapTileTheme();
        if (isRealTimeMode && routeData && Number.isFinite(Number(routeData.calculatedAt))) {
            const routeAgeMs = Date.now() - Math.max(Number(routeData.calculatedAt), Number(selectedRouteObj?.remainingForecast?.at) || 0);
            if (routeAgeMs >= 5 * 60 * 1000 && Date.now() - lastSolarStaleNotice >= 5 * 60 * 1000) {
                lastSolarStaleNotice = Date.now();
                showApiNotice(I18n.getLanguage().startsWith('ko')
                    ? '햇빛 추정 갱신 필요 · 경로를 다시 계산하세요.'
                    : 'Sun estimate out of date · recalculate the route.');
            }
        }
        return sunPos;
    }

    function getRouteCandidateCacheKey(start = currentStart, end = currentEnd, tollFree = isTollFreeOnly) {
        if (!start || !end) return null;
        return [
            Number(start.lat).toFixed(6), Number(start.lng).toFixed(6),
            Number(end.lat).toFixed(6), Number(end.lng).toFixed(6),
            tollFree ? 'toll-free' : 'standard'
        ].join('|');
    }

    function formatArrivalTime(remainingSec) {
        if (window.RouteState && typeof RouteState.formatArrivalDateTime === 'function') {
            return RouteState.formatArrivalDateTime(Date.now(), remainingSec, I18n.getLanguage());
        }
        const arrival = new Date(Date.now() + Math.max(0, Number(remainingSec) || 0) * 1000);
        return arrival.toLocaleString(I18n.getLanguage(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }

    let routeClockSeconds=null,displayedLegSeconds=null;
    function updateRemainingSummary(remainingSec, remainingMeters) {
        // Forecast refreshes and display-unit changes cannot turn an old ETA into a live one.
        if(isLiveNavActive && !isFreeDriveMode && document.getElementById('route-summary-box').dataset.totals &&
            !canReportGuidance())return;
        DriveExperience.arrival(isLiveNavActive&&!isFreeDriveMode,remainingMeters,currentEnd,selectedRouteObj);
        const isKo = I18n.getLanguage().startsWith('ko');
        const forecast = selectedRouteObj?.remainingForecast, snap = navigationRouteProgress.snap;
        if (forecast && snap?.isSnapped && snap.progressMeters >= forecast.progressMeters && Date.now() - forecast.at <= 10 * 60000) {
            const index = snap.segmentIndex - forecast.startIndex;
            const fraction = index === 0 ? (snap.t - forecast.startT) / Math.max(.0001, 1 - forecast.startT) : snap.t;
            remainingSec = ShadowRouter.calculateRemainingRouteDuration(forecast.analyzed.coordinates, forecast.steps, forecast.traffic.duration, index, fraction, forecast.lookup);
        }
        routeClockSeconds=Number(remainingSec);
        const savedEstimate=etaEstimate(selectedRouteObj);
        const estimate=savedEstimate.remainingFactor?{...savedEstimate,factor:savedEstimate.remainingFactor(snap?.progressMeters||0,Number(remainingSec))}:savedEstimate;
        if(estimate.remainingRange) {
            estimate.range=estimate.remainingRange(snap?.progressMeters||0,Number(remainingSec));
            if(!estimate.range)estimate.applied=false;
        }
        const at=Date.now(),route=selectedRouteObj?.analyzed?.coordinates,base=Number(remainingSec)*estimate.factor;
        const eligible=isLiveNavActive&&!isFreeDriveMode&&isRealTimeMode&&snap?.isSnapped&&at-snap.timestamp<=10000&&
            !estimate.applied&&!(forecast?.traffic?.coverage>0)&&!(selectedRouteObj?.traffic?.coverage>0);
        const context={progress:snap?.progressMeters,accuracy:lastProcessedNavigationAccuracy,speed:lastNavigationSpeedKmh,
            controls:selectedRouteObj&&isLiveNavActive&&!isFreeDriveMode?RoadControls.onRoute(selectedRouteObj):null};
        const inputs={progress:context.progress,accuracy:context.accuracy,speed:context.speed,wall:at,
            at:snap?.timestamp||at,base,nearControl:roadCue?.distance<55,snap:snap?.distMeters,
            interrupted:temporaryStop.status().held||temporaryStop.status().resuming};
        const {pace,corridor,original,reserve,delay,observed,prior,late}=EtaProgress.estimateFix(
            {recent:recentDelay,queue:corridorDelay,pressure:signalPressure,traffic:junctionTraffic},
            {...inputs,controls:context.controls,route,sourceRoute:selectedRouteObj,meters:remainingMeters,eligible,steps:selectedRouteObj?.routeSteps});
        recentDelaySeconds=observed;
        if(FieldJournal.running()&&context.controls&&selectedRouteObj){
            const plan=EtaProgress.approachPlan(selectedRouteObj,context.controls);
            FieldJournal.trace('change','signal-coverage',{...RoadControls.coverage(selectedRouteObj),
                quoted:plan?.initial,availableSignals:plan?.available,unpriced:plan?.charges.length});
        }
        if(isLiveNavActive&&!isFreeDriveMode)FieldJournal.trace('change','queue',{sustained:recentDelay.congested()});
        const seconds = !isLiveNavActive && selectedRouteObj ? etaQuote(selectedRouteObj,savedEstimate).seconds
            : Math.max(30, (Number(remainingSec) || 0)*estimate.factor+delay);

        const band=!estimate.applied&&!estimate.range&&!remainingItinerary?
            EtaProgress.scenario(selectedRouteObj,seconds,Number(remainingSec)):null;
        JourneyUI.etaEvidence(Number(remainingSec)||0,estimate,observed,!isFreeDriveMode&&!!selectedRouteObj,band);
        const badge=document.getElementById('eta-learning-badge');
        badge.hidden=!estimate.applied;
        badge.textContent=estimate.basis==='weekdays'?(isKo?'평일 같은 시간대 기록 반영':'Based on weekday history'):estimate.segmentCount?(isKo?`공유 구간 ${estimate.segmentCount}개 · 기록 ${estimate.count}회`:`${estimate.segmentCount} shared sections · ${estimate.count} trips`):(isKo?`내 기록 ${estimate.count}회 보정`:`Adjusted · ${estimate.count} trips`);
        const arrivalEl = document.getElementById('sum-time');
        const durationEl = document.getElementById('sum-duration');
        const distanceEl = document.getElementById('sum-dist');
        const destinationEl = document.getElementById('sum-destination');
        const itinerary=remainingItinerary&&JSON.stringify(TripTools.get())===remainingItinerary.plan?remainingItinerary:null;
        const extra=itinerary?.extra||0;
        if(isLiveNavActive&&!isFreeDriveMode)liveTimeFactor=remainingSec>=30?seconds/remainingSec:1;
        if(isLiveNavActive&&!isFreeDriveMode)FieldJournal.etaUpdate(selectedRouteObj,remainingSec,seconds+extra,delay,pace,remainingMeters,eligible,
            {...corridorDelay.state(),...signalPressure.state(),reserve,traffic:junctionTraffic.state(),
                inputs,corridor,original,prior,late,personal:base-remainingSec},extra);
        displayedLegSeconds=seconds;
        hudText(arrivalEl,formatArrivalTime(seconds+extra));
        if(arrivalEl)hudText(document.getElementById('sum-time-lbl'),extra?(isKo?'최종 도착':'Final ETA'):(isKo?'도착 예정':'Arrival'));
        const tripMeters=remainingMeters+(itinerary?.meters||0);
        setDistanceLabel(distanceEl,tripMeters,tripMeters>=161);
        // Avoid the ambiguous single-letter "m", which is normally read as
        // metres in a driving HUD. Korean uses its full minute unit as well.
        let durationText = window.RouteState && typeof RouteState.formatRemainingDuration === 'function'
            ? RouteState.formatRemainingDuration(seconds+extra, isKo)
            : `${Math.max(1, Math.round((seconds+extra) / 60))}${isKo ? '분' : ' min'}`;
        if(durationEl&&estimate.range){
            const low=Math.floor((remainingSec*estimate.range.lowFactor+extra)/60),high=Math.ceil((remainingSec*estimate.range.highFactor+extra)/60);
            if(high-low>=2)durationText=Math.max(1,low)+'–'+high+(isKo?'분':' min');
        }
        hudText(durationEl,durationText);
        if(badge&&!badge.hidden){
            badge.setAttribute('role','button');badge.tabIndex=0;
            badge.onclick=()=>showJourneyDetail(isKo?'예상 시간 근거':'Arrival estimate',
                badge.textContent+' · '+(isKo?'같은 요일과 시간대의 기기 내 기록입니다. 최근 두 번의 주행에서 오차가 감소한 경우에만 보정합니다.':'Device history for this weekday and time. Applied only when it reduced error on the last two trips.'));
            badge.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();badge.click();}};
        }
        const etaUncertainty = window.RouteState && typeof RouteState.estimateGpsEtaUncertainty === 'function'
            ? RouteState.estimateGpsEtaUncertainty(currentStart && currentStart.accuracy, remainingMeters, seconds, {
                confidenceLevel: currentStart && currentStart.accuracyConfidenceLevel,
                accuracySource: currentStart && currentStart.accuracySource
            })
            : { seconds: null };
        if (durationEl && Number.isFinite(Number(etaUncertainty.seconds))) {
            const uncertaintySeconds = Math.max(1, Math.round(Number(etaUncertainty.seconds)));
            const confidencePct = Number.isFinite(Number(etaUncertainty.confidenceLevel))
                ? `${Math.round(Number(etaUncertainty.confidenceLevel) * 100)}% ` : '';
            hudData(durationEl,'gpsEtaUncertaintySec',String(uncertaintySeconds));
            const uncertaintyTitle = isKo
                ? `GPS 위치 정확도에 따른 ETA 영향 약 ±${uncertaintySeconds}초(${confidencePct}위치 반경만 반영; 교통 오차 제외)`
                : `Approx. ±${uncertaintySeconds}s ETA effect from the ${confidencePct}GPS position radius only; traffic error excluded`;
            if(durationEl.title!==uncertaintyTitle)durationEl.title=uncertaintyTitle;
        } else if (durationEl) {
            delete durationEl.dataset.gpsEtaUncertaintySec;
            durationEl.title = '';
        }
        if (destinationEl) {
            hudText(destinationEl,destinationName || (isKo ? '목적지' : 'Destination'));
            if(destinationEl.title!==(destinationName||''))destinationEl.title = destinationName || '';
        }
    }

    function getActiveRoadDestination() {
        return (selectedRouteObj && ShadowRouter.getRouteEndpoint(selectedRouteObj)) || currentEnd;
    }

    function markRouteCalculationPending(isPending) {
        const summary = document.getElementById('route-summary-box');
        if (summary) {
            summary.classList.toggle('calculating', !!isPending);
            summary.setAttribute('aria-busy', isPending ? 'true' : 'false');
        }
        document.querySelectorAll('.route-option-card').forEach(card => {
            card.classList.toggle('calculating', !!isPending);
            card.setAttribute('aria-busy', isPending ? 'true' : 'false');
        });
    }

    function showLiveDestinationReroutePending() {
        NativeNavigation.clear();
        const isKo = I18n.getLanguage().startsWith('ko');
        const banner = document.getElementById('mobile-turn-banner');
        const icon = document.getElementById('banner-turn-icon');
        const distance = document.getElementById('banner-dist');
        const description = document.getElementById('banner-desc');
        if (banner) banner.classList.add('active');
        if (icon) icon.innerHTML = '<i class="fa-solid fa-route fa-pulse"></i>';
        if (distance) distance.textContent = isKo ? '새 경로 계산 중' : 'Calculating new route';
        if (description) description.textContent = isKo
            ? '새 목적지의 실제 도로 경로가 확인될 때까지 이전 회전 안내를 중지합니다.'
            : 'Old turn prompts are paused until the new road route is verified.';
    }

    async function updateRoute(isMidDrive = false, routeOptions = {}) {
        stopQuoteCancel?.();
        if(routeOptions.reason!=='precision-refresh')cancelPlaceSearch();
        journeyControls?.invalidate();
        if (!currentEnd || !currentStart) {
            setPreviewRequest(null);
            pendingRouteRequestKey = null;
            verifiedRouteRequestKey = null;
            setNavigationButtonsEnabled(false);
            return;
        }

        const rerouteReason = String(routeOptions.reason || (isMidDrive ? 'off-route' : 'planning'));
        const recovering=isMidDrive && ['off-route','connection-recovery'].includes(rerouteReason);
        const precision=isMidDrive&&rerouteReason==='precision-refresh';
        const guarded=recovering||precision;
        let moving=guarded?movingRecovery.request(Date.now()):null;
        if(precision&&!moving){
            // Leave current guidance alone until we have a reliable course.
            precisionReroutePending=false;return;
        }
        const recoverySelection=data=>{
            if(routeOptions.acceptedId){
                const chosen=data.routes.all.find(r=>r.id===routeOptions.acceptedId);
                if(!chosen)throw new Error('Expired alternative');
                return chosen;
            }
            const preferred=data.routes[currentMode]||data.routes.fastest;
            if(!guarded)return isMidDrive?preferred:JourneyUpgrades.preference(data.routes,currentMode,routeBudget);
            const choice=RecoveryPolicy.choose(data,currentMode,routeBudget,ShadowRouter.glareMetrics,
                route=>currentMode!=='simple'||JourneyUpgrades.comfort(data.routes.fastest,route,routeBudget).eligible,
                moving?r=>moving.check(r,Date.now()):null);data.recovery=choice;
            if(precision&&choice.reason==='preferred'){
                const alt=JourneyUpgrades.preference(data.routes,currentMode,routeBudget);
                if(alt!==preferred&&moving.check(alt,Date.now()).allowed)return alt;
            }
            return choice.route||preferred;
        };
        const destinationBackup = isMidDrive && rerouteReason === 'destination-change' ? liveDestinationBackup : null;
        if (isMidDrive && navigator.onLine === false && !RoadPack.hasRoads) {
            if(precision){precisionReroutePending=false;return;}
            FieldJournal.trace('add','reroute-unavailable',{reason:rerouteReason,offline:true});
            JourneyUI.requestState('failed');
            if (destinationBackup) restoreLiveDestinationBackup(destinationBackup);
            gpsOriginReroutePending = false;
            refreshGuidanceHealth();
            return;
        }
        let liveRerouteCommitted = false;
        let liveDestinationWatchdog = null;

        // A mid-drive request is an explicit reroute. It is the only path
        // allowed to replace the route frozen at navigation start.
        if (isMidDrive && isLiveNavActive) {
            // A GPS fix may arrive through the native provider between route
            // ticks. Always anchor a reroute to the latest accepted vehicle
            // position, never the original trip origin.
            if (lastGpsPosition && Number.isFinite(Number(lastGpsPosition.lat)) && Number.isFinite(Number(lastGpsPosition.lng))) {
                currentStart = {
                    lat: Number(lastGpsPosition.lat),
                    lng: Number(lastGpsPosition.lng),
                    courseFix:currentStart?.courseFix,
                    accuracy: currentStart && currentStart.accuracy,
                    accuracyConfidenceLevel: currentStart && currentStart.accuracyConfidenceLevel,
                    accuracySource: currentStart && currentStart.accuracySource,
                    timestamp: lastGpsTimestamp || Date.now()
                };
            }
            // Keep the verified guidance and its remaining polyline until a
            // replacement OSRM route actually arrives. A network failure must
            // not blank the map or discard the route used by active guidance.
            if (window.DebugLogger) window.DebugLogger.log('route-reroute-start', { reason: rerouteReason });
        }

        // Freeze request coordinates/options after the live reroute origin is
        // anchored. GPS continues updating currentStart while OSRM is in
        // flight; the response must retain the exact request identity.
        const requestStart = { ...currentStart, lat: Number(currentStart.lat), lng: Number(currentStart.lng) };
        const requestEnd = { ...currentEnd, lat: Number(currentEnd.lat), lng: Number(currentEnd.lng) };
        const requestMode = currentMode;
        const requestTollFree = isTollFreeOnly;
        const started=performance.now();
        const times={};
        const routeTiming=key=>{
            if(isMidDrive||document.hidden||times[key]!=null)return;
            times[key]=Math.round(performance.now()-started);
            StartupMap.stats.route=times;
            window.dispatchEvent(new Event('solarless:startup'));
        };
        const requestOriginProvisional = window.RouteState && typeof window.RouteState.isProvisionalRouteOrigin === 'function'
            ? window.RouteState.isProvisionalRouteOrigin(requestStart, Date.now())
            : Number(requestStart.accuracy) > 50;

        const requestGeneration = ++routeAnalysisGeneration;
        recoveryWindow?.stop();recoveryWindow=null;
        const candidateCacheKey = getRouteCandidateCacheKey(requestStart, requestEnd, requestTollFree);
        const reusableCandidates = !isMidDrive && routeOptions.reuseCachedCandidates && routeData &&
            routeData.routeCandidateKey === candidateCacheKey && Array.isArray(routeData.routeCandidates)
            ? routeData.routeCandidates : null;

        // Cancel an older route request before starting a new one.  This avoids
        // a slow response overwriting a newer destination or route selection.
        if (routeAbortController) {
            routeAbortController.abort();
        }
        if (sceneRefinementAbortController) sceneRefinementAbortController.abort();
        const requestController = new AbortController();
        offRouteRecoveryController = recovering ? requestController : null;
        const sceneController = new AbortController();
        routeAbortController = requestController;
        sceneRefinementAbortController = sceneController;

        const dateObj = isRealTimeMode ? new Date() : getDateFromMinutes(selectedTimeMinutes);
        const requestKey = getRouteRequestKeyFor(requestStart, requestEnd, requestMode, requestTollFree, dateObj);
        pendingRouteRequestKey = requestKey;
        activeRouteRequestKey = requestKey;
        routeRefinementPending = true;
        // Keep the previously rendered route visible as context, but never
        // allow it to start navigation while a different request is pending.
        setNavigationButtonsEnabled(false);
        if(!precision)markRouteCalculationPending(true);
        if (!isLiveNavActive) setPreviewRequest('pending', !!selectedRouteObj);
        const sunPos = updateSunInfo();

        function abandonDestination(timedOut) {
            if (routeAbortController !== requestController || liveRerouteCommitted || liveDestinationBackup!==destinationBackup) return;
            requestController.abort();
            restoreLiveDestinationBackup(destinationBackup);
            pendingRouteRequestKey = null;
            activeRouteRequestKey = null;
            routeRefinementPending = false;
            markRouteCalculationPending(false);
            const isKo = I18n.getLanguage().startsWith('ko');
            if(timedOut)showApiNotice(isKo
                ? '새 목적지의 도로 경로를 제시간에 받지 못해 이전 주행 상태로 돌아왔습니다. 다른 목적지를 다시 선택할 수 있습니다.'
                : 'The new road route timed out, so the previous driving state was restored. You can choose another destination now.');
            if (destinationBackup.freeDrive) {
                setFreeDriveUi(true);
            } else if (selectedRouteObj) {
                presentRouteAtLastFix();
            }
            setNavigationButtonsEnabled(true);
            journeyControls?.render();
        }
        const cancelLeg=()=>abandonDestination(false);
        if(destinationBackup && isLiveNavActive){
            liveDestinationWatchdog=setTimeout(()=>abandonDestination(true),LIVE_DESTINATION_ROUTE_TIMEOUT_MS);
            routeOptions.legSignal?.addEventListener('abort',cancelLeg,{once:true});
        }

        const routeStartedAt = Date.now(),priorEta=displayedLegSeconds;
        const rerouteRecordId = `${routeStartedAt}-${requestGeneration}`;
        const localTrace=(reason,trace,ms,attempt=0)=>{
            if(FieldJournal.running())FieldJournal.trace('add','device-recovery',{
                request:rerouteRecordId,attempt,...RecoveryWindow.summary(reason,trace,ms)});
        };
        // Only re-evaluate unresolved diversions on measured positions.
        const follow=recovering&&!routeOptions.localFollowup&&window.RecoveryWindow?
            RecoveryWindow.create({
                initialAt:moving?.origin.at??requestStart.timestamp??routeStartedAt,signal:requestController.signal,
                allowed:()=>requestGeneration===routeAnalysisGeneration&&!requestController.signal.aborted&&
                    !liveRerouteCommitted&&isLiveNavActive&&!isFreeDriveMode&&isRealTimeMode&&
                    currentEnd?.lat===requestEnd.lat&&currentEnd.lng===requestEnd.lng&&
                    currentMode===requestMode&&isTollFreeOnly===requestTollFree&&
                    !drivingFixRejected&&!isPipMode&&!document.hidden&&!isBatterySaverActive&&
                    !navigator.connection?.saveData&&!temporaryStop.status().held&&!arrivalZone.near(Date.now())&&
                    !(RouteWatch.constrained(runtimeHealth)>0)&&offRouteEvidence.confirmed,
                observe:t=>movingRecovery.request(t),
                valid:p=>RoadPack.warmCoverage?.(p,requestEnd),
                attempt:(motion,n)=>{
                    const p=motion.origin,at=Date.now();
                    return RoadPack.devicePlan(p,requestEnd,{signal:requestController.signal,heading:p.heading,
                        tollFree:requestTollFree,mode:requestMode,dateMs:at,weight:window.GlareContext?.weight,
                        minLead:{...p,previous:motion.previous},track:motion.track,recovery:true,
                        detour:budgetSetting,endpointAccess:true,timeoutMs:210,followup:true,
                        onDecision:(reason,trace)=>localTrace(reason,trace,Date.now()-at,n)});
                },
                trace:e=>FieldJournal.trace('add','device-recheck',{request:rerouteRecordId,...e})
            }):null;
        recoveryWindow=follow;
        let rerouteRecorded = false;
        let cancelRerouteVoice;
        if(isMidDrive&&rerouteReason==='off-route'&&!arrivalZone.near(routeStartedAt)){
            cancelRerouteVoice=RouteState.deferRerouteVoice(requestController.signal,()=>{
                if(offRouteRecoveryController!==requestController||!isLiveNavActive||isFreeDriveMode||
                    navigationSessionArrived||liveDestinationBackup||!offRouteEvidence.confirmed)return;
                TTSVoice.speak(I18n.getLanguage().startsWith('ko')?'새 경로를 찾고 있습니다.':'Rerouting.',true,null,2);
                FieldJournal.trace('add','reroute-voice',{request:rerouteRecordId});
            });
        }
        if (isMidDrive&&!precision) {
            FieldJournal.trace('add','reroute-start',{request:rerouteRecordId,reason:rerouteReason,
                elapsedMs:Date.now()-routeStartedAt,decisionAt:routeOptions.decisionAt??routeStartedAt});
            DriveArchive.record('reroute-start', {id:rerouteRecordId,reason:rerouteReason});
            if (recovering) showGuidanceHold('pending');
            else JourneyUI.requestState('pending');
        }
        try {
            const fetchRouteData = routeOptions.precomputed ? async (_start, _end, _date, _toll, options) => {
                const prepared = { ...routeOptions.precomputed, analysisPhase: 'heuristic-initial', enrichmentPending: false };
                await options.onProgress(prepared);
                return prepared;
            } : ShadowRouter.fetchAndAnalyzeRoutes;
            const nextRouteData = await fetchRouteData(
                requestStart,
                requestEnd,
                dateObj,
                requestTollFree,
                {
                    signal: requestController.signal,
                    // Scene enrichment has its own cancellation lifecycle.
                    // A completed OSRM route can remain usable while optional
                    // building/terrain downloads finish in the background.
                    sceneSignal: sceneController.signal,
                    // During a live reroute OSRM should start in the vehicle's
                    // current travel direction. It may still return a U-turn
                    // when that is the only connected option.
                    startHeading: isMidDrive && rerouteReason==='gps-origin-refinement'
                        ? DriveContinuity.departure(navigationSessionRouteGeometry,{...lastGpsPosition,heading:currentHeading,
                            speedKmh:lastNavigationSpeedKmh,accuracy:lastProcessedNavigationAccuracy})
                        : isMidDrive && (hasValidGpsHeading || !!lastStableMovingGps) &&
                            Number.isFinite(Number(currentHeading)) ? currentHeading : null,
                    candidates: routeOptions.nativeCandidates || (routeOptions.moreAlternatives ? null : reusableCandidates),
                    localWaypoints:routeOptions.localWaypoints,
                    moving,
                    onLocalDecision:guarded?localTrace:undefined,
                    follow,adoptFix:state=>{moving=state;},
                    recovery: guarded,precisionRefresh:precision,
                    branchKey: moving&&rerouteReason==='off-route'&&branchLine&&
                        selectedRouteObj?.analyzed?.coordinates===branchLine?String(branchSerial):undefined,
                    rejoinLine: moving&&rerouteReason==='off-route'&&branchLine&&
                        selectedRouteObj?.analyzed?.coordinates===branchLine?
                        branchSchedule.remainder(branchLine,lastMatchedProgress):undefined,
                    minLead: moving&&rerouteReason==='off-route'?{...moving.origin,previous:moving.previous}:undefined,
                    onTrafficRefresh:feeds=>{
                        if(requestGeneration!==routeAnalysisGeneration||requestController.signal.aborted)return;
                        recoveryTraffic={feeds,generation:requestGeneration,signal:requestController.signal,committed:()=>liveRerouteCommitted||precision};
                        applyRecoveryTraffic();
                    },
                    track: isMidDrive ? (moving || movingRecovery.request(Date.now()))?.track :
                        requestStart.courseFix && requestStart.source!=='selected-address' ? planningCourse.request(Date.now())?.track : undefined,
                    onMoving:(e,raw)=>FieldJournal.trace('add','recovery-check',{request:rerouteRecordId,...e,
                        path:raw?FieldJournal.trace('path',raw):null}),
                    reuseOsrmCache: !guarded&&!routeOptions.moreAlternatives,
                    deviceFirst: !routeOptions.moreAlternatives,
                    deviceDetour: budgetSetting,
                    passageQuote: validationQuote,
                    viaRequestBudget: guarded ? 0 : routeOptions.moreAlternatives ? 4 : 2,
                    allowCorridor: !!routeOptions.moreAlternatives&&!recovering&&!isPipMode&&!isLiveNavActive&&!isBatterySaverActive,
                    reuseSceneCache: true,
                    // Refine the role the user is actually viewing/driving
                    // before lower-value alternatives. ShadowRouter still
                    // includes the fastest baseline for same-tier comparison.
                    preferredRouteRole: currentMode,
                    detourLimit:isMidDrive?limitFor:searchFor,
                    recommendLimit:limitFor,
                    reviewExtra: !isMidDrive && !isBatterySaverActive,
                    onExcluded: items=>FieldJournal.trace('rejected',items,rerouteRecordId),
                    onRoadPreview: coordinates => {
                        if (isMidDrive || isLiveNavActive || selectedRouteObj || !map || coordinates.length < 2 ||
                            requestGeneration !== routeAnalysisGeneration || requestController.signal.aborted ||
                            routeAbortController !== requestController) return;
                        clearCachedPreview();
                        const layer = L.polyline(coordinates.map(p => [p[1], p[0]]), {
                            color: '#38bdf8', weight: 6, dashArray: '10 9', interactive: false
                        }).addTo(map);
                        cachedPreviewLayer = layer;
                        requestController.signal.addEventListener('abort', () => {
                            if (cachedPreviewLayer === layer) clearCachedPreview();
                        }, {once: true});
                        const notice = document.getElementById('cached-preview-status');
                        notice.textContent = I18n.getLanguage().startsWith('ko')
                            ? '예상 경로 · 눈부심과 그늘을 분석하고 있습니다'
                            : 'Route preview · Checking glare and shade';
                        notice.hidden = false;
                        frameRoutePreview(coordinates);
                    },
                    onProgress: async progress => {
                        if (requestGeneration !== routeAnalysisGeneration || requestController.signal.aborted || routeAbortController !== requestController) return;
                        routeTiming('first');
                        const progressRequestKey = requestKey;
                        // Enrichment can finish after another junction. Keep the
                        // committed path, but don't switch onto a missed turn.
                        if(precision && !liveRerouteCommitted && progress.analysisPhase!=='precision-final')return;
                        if(isLiveNavActive && progress.analysisPhase === 'precision-partial' && drivingFixRejected)return;
                        const ranked=rankJourney(progress);
                        let enrichedSelection=recoverySelection(ranked);
                        if(moving&&isLiveNavActive&&enrichedSelection&&
                            (!liveRerouteCommitted||getRouteGeometryIdentity(enrichedSelection)!==navigationSessionRouteId)){
                            const score=moving.check(enrichedSelection,Date.now());
                            FieldJournal.trace('add','recovery-check',{request:rerouteRecordId,phase:'commit',
                                path:FieldJournal.trace('path',enrichedSelection),...score});
                            if(precision&&(!score.allowed||score.positionOnly||drivingFixRejected)){
                                if(liveRerouteCommitted)return;
                                throw Object.assign(new Error('Precision target passed'),{movingHold:true});
                            }
                            if(!score.allowed||drivingFixRejected){
                                if(liveRerouteCommitted)return;
                                const fallback=ranked.routes.all.filter(r=>!r.traffic?.blocked&&moving.check(r,Date.now()).allowed)
                                    .sort((a,b)=>JourneyUpgrades.seconds(a)-JourneyUpgrades.seconds(b))[0];
                                if(!fallback||drivingFixRejected)throw Object.assign(new Error('Stale recovery'),{movingHold:true});
                                enrichedSelection=fallback;
                                ranked.recovery={route:fallback,reason:'forward-recovery'};
                            }
                        }
                        // Check the final candidate, including replacements for missed first turns.
                        if(guarded&&enrichedSelection?.raw&&recoveryTraffic?.generation===requestGeneration&&
                            PublicTraffic.evaluate(enrichedSelection.raw,recoveryTraffic.feeds).blocked){
                            if(liveRerouteCommitted)return;
                            throw Object.assign(new Error('Late closure'),{movingHold:true});
                        }
                        const roleKey = currentMode === 'shade' ? 'shade' : (currentMode === 'glareFree' ? 'glareFree' : 'fastest');
                        const roleMeta = ranked.roleAnalysis && ranked.roleAnalysis[roleKey];
                        // Partial callbacks are display-only enrichment. Wait
                        // for the common weather/scene tier to be finalized
                        // before replacing active guidance.
                        const refinedAnalysisTier = enrichedSelection &&
                            (enrichedSelection.analysisTier || (enrichedSelection.analyzed && enrichedSelection.analyzed.analysisTier));
                        const precisionReadyForRole = progress.analysisPhase === 'precision-final' && roleKey !== 'fastest' && roleMeta &&
                            enrichedSelection?.id !== ranked.routes.fastest?.id &&
                            roleMeta.refinementReady === true && (roleMeta.sceneReady === true || roleMeta.weatherReady === true) &&
                            enrichedSelection && (['scene', 'hybrid-scene'].includes(enrichedSelection.analysisMode) ||
                                String(refinedAnalysisTier || '').startsWith('weather-'));
                        const preciseFix=precisionReadyForRole&&isLiveNavActive&&!guarded&&
                            getRouteGeometryIdentity(enrichedSelection)!==navigationSessionRouteId?
                            movingRecovery.request(Date.now())?.check(enrichedSelection,Date.now()):null;
                        const precisionStartsAtVehicle = precisionRouteStartsAtVehicle(enrichedSelection)&&
                            (!preciseFix||preciseFix.allowed&&!preciseFix.positionOnly)&&!drivingFixRejected;
                        if (isLiveNavActive && precisionReadyForRole && !precisionStartsAtVehicle &&
                            !precisionReroutePending && Date.now() >= precisionRerouteCooldownUntil) {
                            // Scene refinement can finish after the vehicle has
                            // moved far from the original route origin. Do
                            // not swap to that stale geometry; request a fresh
                            // forward route from the current GPS position.
                            FieldJournal.trace('applied',rerouteRecordId,progress.analysisPhase,selectedRouteObj,enrichedSelection,'origin-moved');
                            precisionReroutePending = true;
                            precisionRerouteCooldownUntil = Date.now() + PRECISION_REROUTE_COOLDOWN_MS;
                            updateRoute(true, { reason: 'precision-refresh', reuseCachedCandidates: true })
                                .catch(() => { precisionReroutePending = false; });
                            return;
                        }
                        const currentAnalysisTier = selectedRouteObj &&
                            (selectedRouteObj.analysisTier || (selectedRouteObj.analyzed && selectedRouteObj.analyzed.analysisTier));
                        const canSwitchActiveGuidance = isLiveNavActive && precisionReadyForRole &&
                            precisionStartsAtVehicle &&
                            (!selectedRouteObj || currentAnalysisTier !== refinedAnalysisTier ||
                                selectedRouteObj.id !== enrichedSelection.id);
                        if(precision&&!liveRerouteCommitted&&!canSwitchActiveGuidance)return;
                        routeData = ranked;
                        routingUnavailable = false;
                        routeData.calculatedAt = Date.now();
                        routeData.requestKey = progressRequestKey;
                        routeData.routeCandidateKey = candidateCacheKey;
                        routeRefinementPending = progress.enrichmentPending === true;
                        pendingRouteRequestKey = null;
                        verifiedRouteRequestKey = progressRequestKey;
                        if (previewRequest) setPreviewRequest(null);
                        verifiedRouteOriginProvisional = requestOriginProvisional;
                        updateRouteOptionButtons(routeData);
                        FieldJournal.trace('candidates',routeData,currentMode,routeBudget,enrichedSelection,rerouteRecordId,validationQuote,!!routeOptions.acceptedId);
                        if (canSwitchActiveGuidance) {
                            precisionReroutePending = false;
                            selectedRouteObj = enrichedSelection;
                            navigationSessionRouteId = getRouteGeometryIdentity(selectedRouteObj);
                            navigationSessionRouteGeometry = selectedRouteObj.analyzed && Array.isArray(selectedRouteObj.analyzed.coordinates)
                                ? selectedRouteObj.analyzed.coordinates.map(point => [Number(point[0]), Number(point[1])])
                                : navigationSessionRouteGeometry;
                            if (lastPrecisionSwitchRouteId !== selectedRouteObj.id) {
                                lastPrecisionSwitchRouteId = selectedRouteObj.id || null;
                                const isKo = I18n.getLanguage().startsWith('ko');
                                TTSVoice.speak(isKo
                                    ? (roleKey === 'shade' ? '건물·지형 그늘 우선 경로로 안내를 갱신합니다.' : '정밀 역광 회피 경로로 안내를 갱신합니다.')
                                    : (roleKey === 'shade' ? 'Guidance updated to the precision shade route.' : 'Guidance updated to the precision glare-free route.'), true, 'precision-route-update');
                            }
                        } else if (!isLiveNavActive || !navigationSessionRouteId || !selectedRouteObj ||
                            getRouteGeometryIdentity(enrichedSelection) === navigationSessionRouteId ||
                            (isMidDrive && !liveRerouteCommitted && progress.analysisPhase === 'heuristic-initial')) {
                            // A partial precision callback is an enrichment
                            // event, not permission to replace active guidance.
                            // Live swaps must pass precisionRouteStartsAtVehicle
                            // above; explicit reroutes may commit their first
                            // verified heuristic route through the mid-drive path.
                            selectedRouteObj = enrichedSelection;
                        }
                        if(isLiveNavActive&&selectedRouteObj){
                            FieldJournal.select(selectedRouteObj,currentMode,selectedRouteObj===enrichedSelection?
                                {request:rerouteRecordId,stage:progress.analysisPhase}:null);
                            FieldJournal.trace('applied',rerouteRecordId,progress.analysisPhase,selectedRouteObj,enrichedSelection,
                                !precisionStartsAtVehicle?'origin-moved':!precisionReadyForRole?'preview-only':'active-route-retained');
                        }
                        if (isMidDrive && isLiveNavActive && !liveRerouteCommitted && selectedRouteObj) {
                            // Commit the new session only after the first
                            // verified OSRM result. This is the point where it
                            // is safe to remove the old remaining polyline.
                            liveRerouteCommitted = true;
                            cancelRerouteVoice?.();
                            if(recovering)FieldJournal.trace('add','recovery-clock',{request:rerouteRecordId,
                                beforeSec:priorEta,afterSec:validationQuote(selectedRouteObj).seconds,
                                elapsedMs:Date.now()-routeStartedAt});
                            if(recovering){arrivalZone.ready(Date.now());moving?.ready(Date.now());departureChecked=true;}
                            if(offRouteRecoveryController===requestController)offRouteRecoveryController=null;
                            startRouteEta(selectedRouteObj);
                            FieldJournal.trace('add','reroute-ready',{request:rerouteRecordId,reason:rerouteReason,elapsedMs:Date.now()-routeStartedAt,path:FieldJournal.trace('path',selectedRouteObj),recovery:routeData.recovery?.reason});
                            DriveArchive.record('reroute-ready', {id:rerouteRecordId,recovery:routeData.recovery?.reason});
                            if(!precision)JourneyUI.requestState('ready',routeData.recovery?.reason);
                            rerouteRecorded = true;
                            if (rerouteReason === 'destination-change') {
                                movingRecovery.reset();signalPressure.reset();junctionTraffic.reset();departureChecked=true;
                                arrivalZone.reset();
                                corridorDelay.reset();
                                const leavingFreeDrive = isFreeDriveMode;
                                if (!leavingFreeDrive) DriveArchive.record('trip-redirect', {id:navigationSessionStartedAt});
                                if (liveDestinationWatchdog !== null) {
                                    clearTimeout(liveDestinationWatchdog);
                                    liveDestinationWatchdog = null;
                                }
                                try{
                                    if(destinationBackup?.nextPlan)TripTools.set(destinationBackup.nextPlan);else TripTools.clear();
                                }catch{showApiNotice(I18n.getLanguage().startsWith('ko')?'남은 여정 저장 실패':'Could not save remaining itinerary');}
                                liveDestinationBackup = null;
                                remainingItinerary=null;
                                renderTripPlan();
                                isFreeDriveMode = false;
                                if (leavingFreeDrive) beginTripTiming(Date.now());
                                refreshDrivingFocus();
                                setFreeDriveUi(false);
                                saveActiveNavigationSession();
                                routeOptions.onLegCommit?.();
                            }
                            if (rerouteReason === 'gps-origin-refinement') {
                                // A provisional route must not leak its speed or
                                // queue into the first accepted GPS origin.
                                corridorDelay.reset();signalPressure.reset();junctionTraffic.reset();
                                const quote=etaQuote(selectedRouteObj,tripEta);
                                FieldJournal.trace('add','eta-origin',{request:rerouteRecordId,
                                    provisional:!!requestOriginProvisional,seconds:quote.seconds,
                                    signalSec:Math.round(quote.signalSec),personal:quote.personal});
                                // A reroute response is not enough by itself:
                                // its frozen origin must also be recent and
                                // accurate. If the provider returned another
                                // cached/coarse fix, keep guidance suppressed
                                // and retry from the next reliable sample.
                                navigationRouteNeedsReliableOrigin = requestOriginProvisional;
                                gpsOriginReroutePending = false;
                            }
                            navigationSessionRouteId = getRouteGeometryIdentity(selectedRouteObj);
                            navigationSessionRouteGeometry = selectedRouteObj.analyzed && Array.isArray(selectedRouteObj.analyzed.coordinates)
                                ? selectedRouteObj.analyzed.coordinates.map(point => [Number(point[0]), Number(point[1])])
                                : null;
                            if (activeRoutePolylineGroup) activeRoutePolylineGroup.clearLayers();
                            clearRemainingPath();
                            lastPrecisionSwitchRouteId = null;
                            resetNavigationRouteProgress(selectedRouteObj);
                            if(recovering) {
                                TTSVoice.markNewRoute();
                                syncNativeRoute();
                            }
                            // The direct OSRM route is already usable. Scene
                            // and weather refinement may continue, but must
                            // not leave the turn banner stuck on “calculating”.
                            markRouteCalculationPending(false);
                            presentRouteAtLastFix(recovering);
                            if(precision)syncNativeRoute();
                            if (window.DebugLogger) window.DebugLogger.log('route-reroute-committed', {
                                reason: rerouteReason, routeId: navigationSessionRouteId || 'geometry-session'
                            });
                        }
                        setNavigationButtonsEnabled(isCurrentRouteReady());
                        updateSummaryBox(selectedRouteObj);
                        renderMapMarkersAndPolyline(selectedRouteObj, isMidDrive || isLiveNavActive);
                        updateHUDWithRoute(selectedRouteObj, sunPos);
                        if (window.DebugLogger) window.DebugLogger.log('route-first-result', { elapsedMs: Date.now() - routeStartedAt, routeCount: routeData.routes.all.length });
                        if (window.DebugLogger) window.DebugLogger.log('route-progress-rendered', { elapsedMs: Date.now() - routeStartedAt });
                    }
                }
            );

            if (requestGeneration !== routeAnalysisGeneration || requestController.signal.aborted || routeAbortController !== requestController) return;
            routeTiming('done');
            const completedRequestKey = requestKey;
            if(precision&&!liveRerouteCommitted){
                pendingRouteRequestKey=null;activeRouteRequestKey=null;routeRefinementPending=false;
                FieldJournal.trace('add','precision-retained',{unconfirmed:true});
                return;
            }
            routeData = rankJourney(nextRouteData);
            routingUnavailable = false;
            routeData.calculatedAt = Date.now();
            routeData.requestKey = completedRequestKey;
            routeData.routeCandidateKey = candidateCacheKey;
            routeCandidateCacheKey = candidateCacheKey;
            if (routeData.routes) {
                Object.values(routeData.routes).forEach(route => {
                    if (route && typeof route === 'object') route.requestKey = completedRequestKey;
                });
            }
            verifiedRouteRequestKey = completedRequestKey;
            if (previewRequest) setPreviewRequest(null);
            verifiedRouteOriginProvisional = requestOriginProvisional;
            pendingRouteRequestKey = null;
            activeRouteRequestKey = null;
            routeRefinementPending = false;
            if (window.DebugLogger) window.DebugLogger.log('route-enrichment-complete', { elapsedMs: Date.now() - routeStartedAt, routeCount: routeData.routes && routeData.routes.all ? routeData.routes.all.length : 0 });
        } catch (e) {
            if (requestGeneration !== routeAnalysisGeneration || requestController.signal.aborted || routeAbortController !== requestController) return;
            if(precision&&!liveRerouteCommitted){
                pendingRouteRequestKey=null;activeRouteRequestKey=null;routeRefinementPending=false;
                FieldJournal.trace('add','precision-retained',{movingHold:!!e?.movingHold});
                return;
            }
            if(e?.movingHold&&recovering&&!liveRerouteCommitted){
                pendingRouteRequestKey=null;activeRouteRequestKey=null;routeRefinementPending=false;
                rerouteRecorded=true;
                FieldJournal.trace('add','reroute-deferred',{request:rerouteRecordId,elapsedMs:Date.now()-routeStartedAt});
                // Re-anchor once to the latest measured point. No parallel
                // request, synthetic straight connector, or unbounded loop.
                if(!routeOptions.reanchored&&!e.awaitExit&&isLiveNavActive&&!isFreeDriveMode&&!drivingFixRejected&&
                    lastGpsTimestamp>requestStart.timestamp&&Date.now()-lastGpsTimestamp<3000&&offRouteEvidence.confirmed){
                    return updateRoute(true,{reason:'connection-recovery',reanchored:true,
                        decisionAt:routeOptions.decisionAt??routeStartedAt});
                }
                if(follow){
                    follow.stop();
                    follow.arm(({plan,motion})=>{
                        if(pendingRouteRequestKey||requestGeneration!==routeAnalysisGeneration||
                           lastGpsTimestamp!==motion.origin.at||!offRouteEvidence.confirmed)return;
                        updateRoute(true,{reason:'connection-recovery',reanchored:true,decisionAt:routeOptions.decisionAt??routeStartedAt,
                            nativeCandidates:plan.routes,localWaypoints:plan.waypoints,localFollowup:true}).catch(()=>{});
                    });
                }
                showGuidanceHold('retry');
                return;
            }
            if (isMidDrive && !precision && !rerouteRecorded) {
                FieldJournal.trace('add','reroute-failed',{request:rerouteRecordId,reason:rerouteReason,elapsedMs:Date.now()-routeStartedAt});
                DriveArchive.record('reroute-failed', {id:rerouteRecordId}); rerouteRecorded = true; JourneyUI.requestState('failed');
            }
            routingUnavailable = true;
            const hadPreviousRoute = !!(routeData && selectedRouteObj);
            pendingRouteRequestKey = null;
            activeRouteRequestKey = null;
            routeRefinementPending = false;
            verifiedRouteRequestKey = null;
            if (!hadPreviousRoute) {
                NaviUI.preview(null);
                routeData = null;
                selectedRouteObj = null;
                clearRouteFromMap(true);
                showCachedPreview();
                setNavigationButtonsEnabled(false);
            } else {
                // Keep the last verified OSRM route visible, but it is tied to
                // the old start/end/mode and must not be used for this request.
                setNavigationButtonsEnabled(false);
            }
            if (destinationBackup && isLiveNavActive) {
                restoreLiveDestinationBackup(destinationBackup);
                setNavigationButtonsEnabled(true);
            }
            showRouteFailureMessage(e, hadPreviousRoute);
            if (window.DebugLogger) window.DebugLogger.log('route-enrichment-failure', { message: String(e && e.message || e), keptPreviousRoute: hadPreviousRoute });
            return;
        } finally {
            cancelRerouteVoice?.();
            routeOptions.legSignal?.removeEventListener('abort',cancelLeg);
            if(offRouteRecoveryController===requestController) {
                offRouteRecoveryController=null;
                if(isLiveNavActive && !isFreeDriveMode && !requestController.signal.aborted)
                    showGuidanceHold(navigator.onLine===false?'offline':'retry');
            }
            if (isMidDrive && !rerouteRecorded) {
                FieldJournal.trace('add','reroute-cancelled',{request:rerouteRecordId,reason:rerouteReason,elapsedMs:Date.now()-routeStartedAt});
                DriveArchive.record('reroute-cancelled', {id:rerouteRecordId});
            }
            if (liveDestinationWatchdog !== null) clearTimeout(liveDestinationWatchdog);
            if (rerouteReason === 'precision-refresh') precisionReroutePending = false;
            if (rerouteReason === 'gps-origin-refinement') gpsOriginReroutePending = false;
            if (routeAbortController === requestController) {
                routeAbortController = null;
            }
            if (sceneRefinementAbortController === sceneController) {
                sceneRefinementAbortController = null;
            }
            if (requestGeneration === routeAnalysisGeneration) {
                if(!precision)markRouteCalculationPending(false);
                if(recoveryTraffic)applyRecoveryTraffic();
            }
            journeyControls?.render();
        }

        updateRouteOptionButtons(routeData);

        const enrichedSelection = recoverySelection(routeData);
        FieldJournal.trace('candidates',routeData,currentMode,routeBudget,enrichedSelection,rerouteRecordId,validationQuote,!!routeOptions.acceptedId);
        if (!isLiveNavActive || !navigationSessionRouteId || !selectedRouteObj ||
            getRouteGeometryIdentity(enrichedSelection) === navigationSessionRouteId) {
            selectedRouteObj = enrichedSelection;
        }
        if (isLiveNavActive && selectedRouteObj) {
            FieldJournal.select(selectedRouteObj,currentMode,selectedRouteObj===enrichedSelection?
                {request:rerouteRecordId,stage:'complete'}:null);
            FieldJournal.trace('applied',rerouteRecordId,'complete',selectedRouteObj,enrichedSelection,'active-route-retained');
            navigationSessionRouteId = getRouteGeometryIdentity(selectedRouteObj);
            navigationSessionRouteGeometry = selectedRouteObj.analyzed && Array.isArray(selectedRouteObj.analyzed.coordinates)
                ? selectedRouteObj.analyzed.coordinates.map(point => [Number(point[0]), Number(point[1])]) : navigationSessionRouteGeometry;
        }
        setNavigationButtonsEnabled(isCurrentRouteReady());

        updateSummaryBox(selectedRouteObj);
        renderMapMarkersAndPolyline(selectedRouteObj, isMidDrive || isLiveNavActive);
        updateHUDWithRoute(selectedRouteObj, sunPos);

        if (isMidDrive || isLiveNavActive) {
            if (currentStart) {
                updateVehicleMarkerPosition(currentStart.lat, currentStart.lng, currentHeading, lastNavigationSpeedKmh);
            }
        }
    }

    function updateRouteOptionButtons(routeData) {
        journeyControls?.render();
        const isKo = I18n.getLanguage().startsWith('ko');
        const fst = routeData.routes.fastest;
        const glr = routeData.routes.glareFree;
        const shd = routeData.routes.shade;

        const fstMin = Math.max(1, Math.round(etaQuote(fst,etaEstimate(fst)).seconds / 60));
        const glrMin = Math.max(1, Math.round(etaQuote(glr,etaEstimate(glr)).seconds / 60));
        const shdMin = Math.max(1, Math.round(etaQuote(shd,etaEstimate(shd)).seconds / 60));

        function formatRouteDetourText(routeMin, routeMeters, fstMin, fstMeters) {
            const diffMin = routeMin - fstMin;
            const diffMeters = routeMeters - fstMeters;
            const hasDistDiff = Math.abs(diffMeters) >= 50;

            if (diffMin > 0) {
                return `+${diffMin}${isKo ? '분 우회' : ' min detour'}`;
            } else if (diffMin < 0) {
                return `${diffMin}${isKo ? '분 단축' : ' min faster'}`;
            } else {
                if (hasDistDiff) {
                    const sign = `${diffMeters > 0 ? '+' : '-'}${NavigationUnits.distance(Math.abs(diffMeters))}`;
                    return isKo ? `시간 동일 (${sign})` : `Same time (${sign})`;
                } else {
                    return isKo ? '최단과 동일' : 'Same as fastest';
                }
            }
        }

        const fstGlarePct = fst.analyzed ? Math.round(fst.analyzed.avgGlareRisk * 100) : 0;
        const glrGlarePct = glr.analyzed ? Math.round(glr.analyzed.avgGlareRisk * 100) : 0;
        const shdGlarePct = shd.analyzed ? Math.round(shd.analyzed.avgGlareRisk * 100) : 0;

        const glrUvCut = Number(glr.solarExposureReductionPct ?? glr.uvReductionPct) || 0;
        const shdUvCut = Number(shd.solarExposureReductionPct ?? shd.uvReductionPct) || 0;
        const routeShadeText = route => {
            const analyzed = route && route.analyzed || {};
            const mode = route && (route.analysisMode || analyzed.analysisMode);
            if (['scene', 'hybrid-scene'].includes(mode)) {
                if(!Number.isFinite(analyzed.confirmedShadeRatio)||analyzed.confirmedSceneTimeRatio===0)
                    return isKo?'그늘 확인 자료 부족':'Insufficient shade data';
                const confirmed = Math.round(Math.max(0, Math.min(1, Number(analyzed.confirmedShadeRatio) || 0)) * 100);
                const uncertain = Math.round(Math.max(0, Math.min(1, Number(analyzed.uncertainOcclusionDistanceRatio) || 0)) * 100);
                const uncertaintyText = uncertain > 0
                    ? (isKo ? ` · 차광 불확실 ${uncertain}%` : ` · Occlusion uncertain ${uncertain}%`)
                    : '';
                return (isKo ? `확인된 그늘 ${confirmed}%` : `Confirmed shade ${confirmed}%`) + uncertaintyText;
            }
            if(!Number.isFinite(analyzed.estimatedShadeRatio??analyzed.avgShadeCoverage))
                return isKo?'그늘 추정 자료 없음':'Shade estimate unavailable';
            const estimated = Math.round(Math.max(0, Math.min(1, Number(analyzed.estimatedShadeRatio ?? analyzed.avgShadeCoverage) || 0)) * 100);
            return isKo ? `추정 그늘 가능성 ${estimated}%` : `Estimated shade potential ${estimated}%`;
        };
        const routeSunlitTimeText = route => {
            const analyzed = route && route.analyzed || {};
            if(!Number.isFinite(analyzed.sunlitTimeSeconds)&&!Number.isFinite(analyzed.sunlitTimeRatio))
                return isKo?'직사광 노출 자료 없음':'Direct sun estimate unavailable';
            const seconds = Number.isFinite(analyzed.sunlitTimeSeconds)
                ? Math.max(0, Number(analyzed.sunlitTimeSeconds))
                : Math.max(0, Number(analyzed.sunlitTimeRatio) || 0) * Math.max(0, Number(JourneyUpgrades.seconds(route)) || 0);
            const totalSeconds = Number.isFinite(Number(analyzed.totalTimeSeconds)) && Number(analyzed.totalTimeSeconds) > 0
                ? Number(analyzed.totalTimeSeconds) : Math.max(0, Number(JourneyUpgrades.seconds(route)) || 0);
            const timeText = seconds > 0 && seconds < 60
                ? (isKo ? '1분 미만' : '<1 min')
                : `${Math.round(seconds / 60)}${isKo ? '분' : ' min'}`;
            const ratio = totalSeconds > 0 ? Math.round(Math.min(1, seconds / totalSeconds) * 100) : 0;
            return isKo
                ? `직사광선 노출 예상 ${timeText} (${ratio}%)`
                : `Estimated direct-sun exposure ${timeText} (${ratio}%)`;
        };

        // 1. Fastest Route (OSRM baseline: estimated glare and solar exposure)
        document.getElementById('eta-fastest').innerText = `⏱️ ${fstMin}${isKo ? '분' : ' min'} (${NavigationUnits.distance(fst.distanceMeters, { long: true })})`;
        const fstDesc = document.getElementById('desc-fastest');
        if (fstDesc) {
            fstDesc.innerText = isKo
                ? `역광 위험 추정 ${fstGlarePct}% | ${routeSunlitTimeText(fst)} | ${routeShadeText(fst)}`
                : `Estimated glare ${fstGlarePct}% | ${routeSunlitTimeText(fst)} | ${routeShadeText(fst)}`;
        }
        const fstTraffic = document.getElementById('traffic-fastest');
        if (fstTraffic) {
            fstTraffic.classList.remove('hidden');
            fstTraffic.innerText = PublicTraffic.label(fst.traffic, isKo);
            fstTraffic.className = 'traffic-chip mod';
        }

        // 2. Glare-Free Route (estimated glare possibility and solar exposure)
        const glrDiffText = glr.id === fst.id
            ? RoutePresentation.fallbackText(ShadowRouter.glareAlternativeReason(routeData.routes, glr, routeData.preferenceBudgetMinutes), I18n.getLanguage())
            : formatRouteDetourText(glrMin, glr.distanceMeters, fstMin, fst.distanceMeters);
        document.getElementById('eta-glare').innerText = `⏱️ ${glrMin}${isKo ? '분' : ' min'} (${NavigationUnits.distance(glr.distanceMeters, { long: true })})`;

        const glrDesc = document.getElementById('desc-glare');
        if (glrDesc) {
            if (glr.isNight) {
                glrDesc.innerText = `${glrDiffText} | ${isKo ? '역광 위험 추정 0% | 야간 (태양 노출 0% 🌙)' : 'Estimated glare 0% | Night (solar exposure 0% 🌙)'}`;
            } else if (glrUvCut > 0) {
                glrDesc.innerText = `${glrDiffText} | ${isKo ? `역광 위험 추정 ${glrGlarePct}% | 태양 노출 ${glrUvCut}% 감소 | ${routeShadeText(glr)} 🛡️` : `Estimated glare ${glrGlarePct}% | Solar exposure -${glrUvCut}% | ${routeShadeText(glr)} 🛡️`}`;
            } else {
                glrDesc.innerText = `${glrDiffText} | ${isKo ? `역광 위험 추정 ${glrGlarePct}% | 태양 노출 기준 | ${routeShadeText(glr)} 🛡️` : `Estimated glare ${glrGlarePct}% | Solar exposure baseline | ${routeShadeText(glr)} 🛡️`}`;
            }
        }

        if (glrDesc) {
            const metrics = ShadowRouter.glareMetrics(glr.analyzed);
            const note=RoutePresentation.glareCheckText(glr.tradeoff?.glareCheck,I18n.getLanguage());
            if(note)glrDesc.innerText=note+' · '+glrDesc.innerText;
            const minutes = seconds => Math.round(seconds / 6) / 10;
            glrDesc.innerText += isKo
                ? ` | 강한 눈부심 가능 구간 약 ${minutes(metrics.strongSeconds)}분 · 최장 연속 ${minutes(metrics.longestSeconds)}분 (추정)`
                : ` | Strong-glare potential ~${minutes(metrics.strongSeconds)} min · longest continuous ${minutes(metrics.longestSeconds)} min (estimated)`;
        }

        // 3. Shade Route (estimated shade possibility and solar exposure)
        const shdDiffText = shd.id === fst.id
            ? RoutePresentation.shadeFallbackText(routeData,I18n.getLanguage())
            : formatRouteDetourText(shdMin, shd.distanceMeters, fstMin, fst.distanceMeters);
        document.getElementById('eta-shade').innerText = `⏱️ ${shdMin}${isKo ? '분' : ' min'} (${NavigationUnits.distance(shd.distanceMeters, { long: true })})`;
        for(const [id,route] of [['eta-fastest',fst],['eta-glare',glr],['eta-shade',shd]]){
            const prediction=etaEstimate(route);
            const span=etaQuote(route,prediction).scenario;
            if(prediction.applied)document.getElementById(id).innerText+=isKo?' · 내 기록 보정':' · Personal estimate';
            else if(span)document.getElementById(id).innerText+=' · '+(isKo?'예상 범위 ':'Est. range ')+
                Math.round(span.low/60)+'–'+Math.round(span.high/60)+(isKo?'분':' min');
        }

        const shdDesc = document.getElementById('desc-shade');
        if (shdDesc) {
            if (shd.isNight) {
                shdDesc.innerText = `${shdDiffText} | ${isKo ? '야간 · 직사광선 노출 예상 0분 🌙' : 'Night · estimated direct-sun exposure 0 min 🌙'}`;
            } else if (shdUvCut > 0) {
                shdDesc.innerText = `${shdDiffText} | ${isKo ? `${routeSunlitTimeText(shd)} | 누적 직접 일사 ${shdUvCut}% 감소 | ${routeShadeText(shd)} ☂️` : `${routeSunlitTimeText(shd)} | Integrated direct solar -${shdUvCut}% | ${routeShadeText(shd)} ☂️`}`;
            } else {
                shdDesc.innerText = `${shdDiffText} | ${isKo ? `${routeSunlitTimeText(shd)} | 누적 직접 일사 기준 | ${routeShadeText(shd)} ☂️` : `${routeSunlitTimeText(shd)} | Integrated direct solar baseline | ${routeShadeText(shd)} ☂️`}`;
            }
        }

        const weightedSaved=shd.tradeoff?.weightedSunSaved;
        if(shdDesc&&!shd.isNight&&shd.id!==fst.id&&weightedSaved>=30){
            const benefit=RoutePresentation.elapsedLabel(weightedSaved,I18n.getLanguage());
            shdDesc.innerText=(isKo?'가림 반영 환산 노출 약 '+benefit+' 감소':'Weighted exposure ~'+benefit+' less')+
                ' · '+shdDesc.innerText;
        }

        // Make data provenance visible beside every route card. A route stays
        // usable when public scene services fail, but it must not look as if a
        // full building/terrain model was used in that case.
        function sceneLabel(route) {
            // A route can retain partial scene diagnostics while its final
            // ranking deliberately falls back to the common heuristic tier.
            // Read the route-level coverage first; the initial analyzed object
            // otherwise hides successfully downloaded long-route coverage.
            const coverage = route && (route.sceneCoverage || (route.analyzed && route.analyzed.sceneCoverage));
            const mode = route && (route.analysisMode || (route.analyzed && route.analyzed.analysisMode));
            if (route && route.fallbackReason === 'NIGHT_SCENE_NOT_NEEDED') {
                return isKo ? '야간 · 장면 분석 불필요' : 'Night · scene analysis not needed';
            }
            if (routeData && routeData.enrichmentPending && !['scene', 'hybrid-scene'].includes(mode)) {
                return isKo ? '휴리스틱 초기값 · 기상·건물·지형 보정 중' : 'Heuristic first pass · weather/scene refinement running';
            }
            if (mode === 'hybrid-scene') {
                const ratio = coverage && Number.isFinite(Number(coverage.segmentRatio))
                    ? Math.round(Number(coverage.segmentRatio) * 100) : null;
                return isKo
                    ? `부분 장면 분석${ratio === null ? '' : ` (${ratio}% 구간)`}`
                    : `Partial scene analysis${ratio === null ? '' : ` (${ratio}% of segments)`}`;
            }
            if (mode === 'scene') {
                const light=route?.analyzed?.lightAxis;
                if(light?.gridPoints)return isKo?'그늘 경계 분석 · 일부 구간 2021 LiDAR':'Shadow edges · partial 2021 LiDAR';
                if(light?.probes)return isKo?'그늘 경계 정밀 분석':'Adaptive shadow analysis';
                if (coverage && coverage.buildings && coverage.terrain) return isKo ? '건물·지형 정밀 분석' : 'Building/terrain precision analysis';
                if (coverage && coverage.buildings) return isKo ? '건물 데이터 반영 · 지형 데이터 미확보' : 'Building data applied · terrain unavailable';
                if (coverage && coverage.tunnels) return isKo ? '터널 데이터만 반영' : 'Tunnel data only';
                return isKo ? '장면 데이터 반영' : 'Scene data applied';
            }
            const failureLabels = {
                SCENE_MANIFEST_TIMEOUT: isKo ? '\uc7a5\uba74 \ubaa9\ub85d \ub2e4\uc6b4\ub85c\ub4dc \uc2dc\uac04 \ucd08\uacfc' : 'scene manifest timeout',
                SCENE_MANIFEST_UNAVAILABLE: isKo ? '\uc7a5\uba74 \ubaa9\ub85d \uc5f0\uacb0 \uc2e4\ud328' : 'scene manifest unavailable',
                SCENE_MANIFEST_HTTP_ERROR: isKo ? '\uc7a5\uba74 \ubaa9\ub85d \uc11c\ubc84 \uc624\ub958' : 'scene manifest server error',
                SCENE_MANIFEST_PARSE_FAILURE: isKo ? '\uc7a5\uba74 \ubaa9\ub85d \ud30c\uc2f1 \uc2e4\ud328' : 'scene manifest parse failure',
                SCENE_PACK_DOWNLOAD_TIMEOUT: isKo ? '\uc7a5\uba74 \ud0c0\uc77c \ub2e4\uc6b4\ub85c\ub4dc \uc2dc\uac04 \ucd08\uacfc' : 'scene tile download timeout',
                SCENE_PACK_HTTP_ERROR: isKo ? '\uc7a5\uba74 \ud0c0\uc77c \uc11c\ubc84 \uc624\ub958' : 'scene tile server error',
                SCENE_PACK_CHECKSUM_FAILURE: isKo ? '\uc7a5\uba74 \ud0c0\uc77c \ubb34\uacb0\uc131 \uc624\ub958' : 'scene tile checksum failure',
                SCENE_WORKER_TIMEOUT: isKo ? '\uc7a5\uba74 \uc555\ucd95 \ud574\uc81c \uc2dc\uac04 \ucd08\uacfc' : 'scene processing timeout',
                SCENE_DECOMPRESS_FAILURE: isKo ? '\uc7a5\uba74 \uc555\ucd95 \ud574\uc81c \uc2e4\ud328' : 'scene decompression failure',
                SCENE_JSON_PARSE_FAILURE: isKo ? '\uc7a5\uba74 \ud0c0\uc77c \ud30c\uc2f1 \uc2e4\ud328' : 'scene tile parse failure',
                SCENE_TILE_MISSING: isKo ? '\ud574\ub2f9 \uad6c\uac04 \uc7a5\uba74 \ud0c0\uc77c \uc5c6\uc74c' : 'scene tile not available',
                SCENE_REFINEMENT_INCOMPLETE: isKo ? '\uc7a5\uba74 \ube44\uad50 \ub4f1\uae09 \ubd88\uc644\uc804' : 'scene comparison tier incomplete',
                COMMON_SCENE_TIER_INCOMPLETE: isKo ? '일부 장면 미확보 · 공통 기상 등급으로 비교' : 'Partial scene coverage · common weather tier used',
                SCENE_DATA_UNAVAILABLE: isKo ? '\uc7a5\uba74 \ub370\uc774\ud130 \uc0ac\uc6a9 \ubd88\uac00' : 'scene data unavailable'
            };
            const failureReason = route && route.fallbackReason;
            const coverageRatio = coverage && Number.isFinite(Number(coverage.segmentRatio))
                ? Math.round(Number(coverage.segmentRatio) * 100) : null;
            const coverageNote = coverageRatio > 0
                ? (isKo ? ` · 장면 ${coverageRatio}% 확보` : ` · ${coverageRatio}% scene coverage retained`)
                : '';
            const reason = failureReason ? ` (${failureLabels[failureReason] || failureReason})` : '';
            return isKo ? `휴리스틱 추정${reason}${coverageNote}` : `Heuristic estimate${reason}${coverageNote}`;
        }
        function weatherLabel(route) {
            const analyzed = route && route.analyzed || {};
            const mode = route && route.weatherMode || analyzed.weatherMode || routeData && routeData.weatherMode;
            const retrievedAt = route && route.weatherRetrievedAt || analyzed.weatherRetrievedAt ||
                routeData && routeData.weatherRetrievedAt;
            if (mode === 'forecast') {
                const ageMinutes = Number.isFinite(Number(retrievedAt))
                    ? Math.max(0, Math.round((Date.now() - Number(retrievedAt)) / 60000)) : null;
                return isKo
                    ? `기상예보 반영${ageMinutes === null ? '' : ` · ${ageMinutes}분 전 갱신`}`
                    : `Weather forecast applied${ageMinutes === null ? '' : ` · updated ${ageMinutes} min ago`}`;
            }
            return isKo ? '맑은하늘 추정' : 'Clear-sky estimate';
        }
        [[fstDesc, fst], [glrDesc, glr], [shdDesc, shd]].forEach(([element, route]) => {
            if (element) element.innerText += ` | ${weatherLabel(route)} · ${sceneLabel(route)}`;
        });
        if (shdDesc && shd.id!==fst.id && shd.tradeoff?.shadeCheck) {
            const note=RoutePresentation.shadeCheckText(shd.tradeoff.shadeCheck,I18n.getLanguage());
            if(note)shdDesc.innerText+=' · '+note;
        }
        [[fstDesc, fst], [glrDesc, glr], [shdDesc, shd]].forEach(([element, route]) => {
            if (element && route && route.arrivalAccess && route.arrivalAccess.kind === "inferred-road-access") {
                element.innerText += isKo ? " · 주변 도로까지 안내 (출입구 미확인)" : " · Guidance to nearby road (entrance unverified)";
            }
            if (!element || !route) return;
            const quality = ShadowRouter.routeDrivingQuality(route.raw || route);
            if (quality.uturns) element.innerText += isKo ? ` · 유턴 ${quality.uturns}회` : ` · ${quality.uturns} U-turn(s)`;
            const endpoint = ShadowRouter.getRouteEndpoint(route);
            if (endpoint && currentEnd) {
                const gap = ShadowRouter.calculateDistanceMeters(currentEnd.lat, currentEnd.lng, endpoint.lat, endpoint.lng);
                if (gap > 25) element.innerText += isKo ? ` · 경로 도착점과 선택한 핀 ${NavigationUnits.distance(gap)} 차이 (출입구 확인 필요)` : ` · Route ends ${NavigationUnits.distance(gap)} from your pin (check entrance)`;
            }
            if (route !== fst) element.innerText += ` · ${PublicTraffic.label(route.traffic, isKo)}`;
        });
        DriveExperience.routeSummary(routeData);
        NaviUI.preview(selectedRouteObj, routeData, currentMode, routeBudget, r=>etaQuote(r,etaEstimate(r)));
    }

    function getRouteRequestKeyFor(start, end, mode, tollFree, dateObj) {
        if (!window.RouteState || typeof window.RouteState.createRouteRequestKey !== 'function') return null;
        const timeToken = isRealTimeMode
            ? 'realtime'
            : dateObj.getTime();
        return window.RouteState.createRouteRequestKey(
            start,
            end,
            mode,
            tollFree,
            dateObj instanceof Date ? timeToken : NaN
        );
    }

    function getCurrentRouteRequestKey(dateObj) {
        return getRouteRequestKeyFor(currentStart, currentEnd, currentMode, isTollFreeOnly, dateObj);
    }

    // An explicit comparison choice is trip-local. Never substitute a role for a road.
    const comparisonActions = {
        quote:route=>etaQuote(route,etaEstimate(route)),
        async start(road, base, departure, deadline, active) {
            const ko=I18n.getLanguage().startsWith('ko');
            const data=routeData, key=verifiedRouteRequestKey;
            const valid=()=>active() && !navigationTransitionPending && !isLiveNavActive && data===routeData &&
                key===verifiedRouteRequestKey && isCurrentRouteReady() && !routeRefinementPending &&
                data.routes.fastest===base && data.routes.all.includes(road) && !road.traffic?.blocked;
            const changed=ko?'경로가 변경됐거나 계산 중입니다. 비교를 다시 열어 주세요.':'Route changed or still updating. Reopen the comparison.';
            if(!valid())return changed;
            const at=Date.now(), baseEta=comparisonActions.quote(base), roadEta=comparisonActions.quote(road);
            const delta=Math.max(JourneyUpgrades.seconds(road)-JourneyUpgrades.seconds(base),roadEta.seconds-baseEta.seconds);
            if(!isRealTimeMode)return ko?'실시간으로 전환한 뒤 경로를 다시 확인해 주세요.':'Switch to live time and check the route again.';
            if(!JourneyUpgrades.canChoose(base,road,routeBudget,delta))return ko?'이 경로는 허용 범위를 넘습니다.':'Outside the available detour range.';
            const warnings=[];
            const duration=n=>RoutePresentation.elapsedLabel(n,I18n.getLanguage());
            if(delta>routeBudget*60)warnings.push(ko?'이번에만 우회 한도를 '+duration(delta-routeBudget*60)+' 초과합니다.':'One trip only · '+duration(delta-routeBudget*60)+' beyond your limit.');
            if(departure>at+60000 || departure<at-300000)
                warnings.push(ko?'예정 시각과 달라 눈부심 예측이 달라집니다.':'Starting at a different time changes the glare estimate.');
            if(deadline && at+roadEta.seconds*1000>deadline+30000)
                warnings.push(ko?'선택한 도착 시각을 넘을 수 있습니다.':'You may miss the selected arrival deadline.');
            if(warnings.length&&!confirm([...warnings,ko?'이 경로로 지금 출발할까요?':'Start this route now?'].join('\n')))return '';
            let chosen=road;
            if(Date.now()-data.calculatedAt>300000){
                const fresh=await ShadowRouter.fetchAndAnalyzeRoutes(currentStart,currentEnd,new Date(),isTollFreeOnly,
                    {reuseOsrmCache:false,viaRequestBudget:2,detourLimit:searchFor,recommendLimit:limitFor,passageQuote:validationQuote,deviceDetour:budgetSetting,
                        preferredRouteRole:currentMode,disableWeatherRefinement:true,disableLiveSceneFallback:true});
                if(!valid())return changed;
                const points=JSON.stringify(road.analyzed.coordinates);
                JourneyUpgrades.apply(fresh,limitFor(JourneyUpgrades.seconds(fresh.routes.fastest))/60,
                    {policy:budgetSetting,manualSec:searchFor(JourneyUpgrades.seconds(fresh.routes.fastest))});
                chosen=fresh.routes.all.find(r=>JSON.stringify(r.analyzed.coordinates)===points);
                if(!chosen||!JourneyUpgrades.canChoose(fresh.routes.fastest,chosen,routeBudget,comparisonActions.quote(chosen).seconds-comparisonActions.quote(fresh.routes.fastest).seconds)||
                    chosen.durationSec!==road.durationSec||fresh.routes.fastest.durationSec!==base.durationSec||
                    JourneyUpgrades.seconds(chosen)!==JourneyUpgrades.seconds(road)||JourneyUpgrades.seconds(fresh.routes.fastest)!==JourneyUpgrades.seconds(base)){
                    RouteCompareView.close();
                    showApiNotice(ko?'도로 또는 예상 시간이 변경됐습니다. 다시 선택해 주세요.':'Road or travel time changed. Please choose again.');
                    updateRoute(false,{nativeCandidates:fresh.routeCandidates});
                    return '';
                }
            }
            if(!navigator.geolocation)return ko?'GPS를 사용할 수 없습니다.':'GPS is unavailable.';
            const pos=await new Promise(resolve=>navigator.geolocation.getCurrentPosition(resolve,()=>resolve(null),
                {enableHighAccuracy:true,timeout:8000,maximumAge:1000}));
            if(!valid())return changed;
            const fix=pos&&{lat:pos.coords.latitude,lng:pos.coords.longitude,accuracy:pos.coords.accuracy,timestamp:pos.timestamp};
            const origin=road.analyzed.coordinates[0];
            if(!fix||fix.timestamp>Date.now()+2000||RouteState.isProvisionalRouteOrigin(fix)||ShadowRouter.calculateDistanceMeters(fix.lat,fix.lng,origin[1],origin[0])>60)
                return ko?'출발지 근처에서 GPS를 확인하거나 현재 위치로 다시 검색해 주세요.':'Check GPS near the start or search again from your location.';
            selectedRouteObj=chosen;
            applyGpsFix(pos,'comparison');
            verifiedRouteOriginProvisional=false;
            verifiedRouteRequestKey=getCurrentRouteRequestKey(new Date());
            data.requestKey=verifiedRouteRequestKey;
            RouteCompareView.close();
            setSidebarOpen(false);
            updateSummaryBox(chosen);
            renderMapMarkersAndPolyline(chosen,false);
            await toggleLiveGpsNavigation({comparison:true});
            return '';
        }
    };

    function isCurrentRouteReady() {
        const dateObj = isRealTimeMode ? new Date() : getDateFromMinutes(selectedTimeMinutes);
        return !!selectedRouteObj && !pendingRouteRequestKey &&
            !!window.RouteState && verifiedRouteRequestKey === getCurrentRouteRequestKey(dateObj);
    }

    function renderMapMarkersAndPolyline(selectedRouteObj, isLiveDrive = false) {
        StartupMap.close();
        removeMapHint();
        showBaseMap();
        if (!selectedRouteObj || !selectedRouteObj.analyzed || !selectedRouteObj.analyzed.coordinates) return;
        clearCachedPreview();
        drivingSceneSegments=null;

        if (activeRoutePolylineGroup) {
            activeRoutePolylineGroup.clearLayers();
        } else {
            activeRoutePolylineGroup = L.featureGroup().addTo(map);
        }
        if (!dynamicRemainingPolylineGroup) dynamicRemainingPolylineGroup = L.featureGroup().addTo(map);
        // Weather and shade results can arrive after driving has started.
        // Keep the accepted fix, recovery evidence and spoken-turn history
        // only when the active route still follows the same ordered geometry.
        const previous = navigationRouteProgress.coordinates;
        const coordinates = selectedRouteObj.analyzed.coordinates;
        if(!selectedRouteObj.offline&&currentEnd&&(!isFreeDriveMode||!isLiveDrive)){
            const hints=!isLiveDrive&&!isBatterySaverActive&&!isPipMode&&routeData?.routes?.fastest===selectedRouteObj
                ?window.SolarExploration?.frontier?.(selectedRouteObj,routeData.routes.all,currentMode,routeBudget*60):null;
            RoadPack.auto?.select(coordinates,0,hints);
            if(isLiveNavActive&&isLiveDrive)RoadPack.guidance?.(currentStart,currentEnd);
        }
        const sameDrive = isLiveDrive && isLiveNavActive &&
            navigationRouteProgress.routeId === getRouteGeometryIdentity(selectedRouteObj) &&
            (previous === coordinates || (previous?.length === coordinates.length &&
                previous.every((p, i) => p[0] === coordinates[i][0] && p[1] === coordinates[i][1])));
        if (!sameDrive) {
            clearRemainingPath();
            resetNavigationRouteProgress(selectedRouteObj);
        }

        const endIcon = L.divIcon({
            className: 'custom-map-marker end',
            html: `<div style="background:#ff453a; color:#fff; font-weight:800; width:34px; height:34px; border-radius:50%; display:flex; align-items:center; justify-content:center; box-shadow:0 0 16px #ff453a; border:2px solid #fff; font-size:14px;"><i class="fa-solid fa-flag-checkered"></i></div>`,
            iconSize: [34, 34],
            iconAnchor: [17, 17]
        });

        const routedEnd = ShadowRouter.getRouteEndpoint(selectedRouteObj) || currentEnd;
        if (endMarker) map.removeLayer(endMarker);
        endMarker = L.marker([routedEnd.lat, routedEnd.lng], { icon: endIcon }).addTo(map);
        if (!isLiveDrive && currentEnd && ShadowRouter.calculateDistanceMeters(currentEnd.lat, currentEnd.lng, routedEnd.lat, routedEnd.lng) > 25) {
            const label = document.createElement('span');
            label.textContent = I18n.getLanguage().startsWith('ko') ? '선택한 목적지 핀 · 경로 도착점과 다름' : 'Selected destination pin · differs from route end';
            L.circleMarker([currentEnd.lat, currentEnd.lng], { radius: 8, color: '#a78bfa', fillOpacity: 0.7 }).bindTooltip(label).addTo(activeRoutePolylineGroup);
        }

        updateVehicleMarkerPosition(currentStart.lat, currentStart.lng, currentHeading, 0, {
            snapToRoute: !verifiedRouteOriginProvisional
        });

        // Planning may use an older GPS fix or a deliberately selected address.
        // Show its verified road geometry as a preview, while retaining the
        // strict reliable-origin requirement for actual live guidance.
        updateRoutePreviewStatus();
        if ((isLiveDrive || isLiveNavActive) && (verifiedRouteOriginProvisional || navigationRouteNeedsReliableOrigin)) return;

        if (!isLiveDrive && routeData && routeData.routes && routeData.routes.all) {
            routeData.routes.all.forEach(rt => {
                if (rt !== selectedRouteObj && rt.analyzed && rt.analyzed.coordinates) {
                    const inactiveCoords = rt.analyzed.coordinates.map(c => [c[1], c[0]]);
                    L.polyline(inactiveCoords, {
                        color: RoutePresentation.colors.alternative,
                        weight: 5,
                        opacity: 0.5,
                        dashArray: '6, 8'
                    }).addTo(activeRoutePolylineGroup);
                }
            });
        }

        const segments = selectedRouteObj.analyzed.segments;
        const useDynamicRemainingPath = isLiveDrive && isLiveNavActive;
        if (segments && !useDynamicRemainingPath) {
            if(isLiveNavActive){flatRouteFrame={segments,index:0};traceFlatMap();}
            for (const run of RoutePresentation.segmentRuns(segments)) drawRouteRun(run, activeRoutePolylineGroup);
        }

        if (!isLiveDrive && !isLiveNavActive) {
            frameRoutePreview(selectedRouteObj.analyzed.coordinates);
            if (routeData?.routes) RouteCompareView.refresh(routeData.routes.all, routeData.routes.fastest, selectedRouteObj,routeBudget);
        }
    }

    function frameRoutePreview(coordinates) {
        if (compassMode !== 'north-up' || Math.abs(manualMapRotation) >= 0.1) setCompassMode('north-up');
        const allCoords = coordinates.map(c => [c[1], c[0]]);
        if (currentEnd) allCoords.push([currentEnd.lat, currentEnd.lng]);
        if (allCoords.length < 2) return;
        fitPreviewBounds(L.latLngBounds(allCoords));
    }

    function fitPreviewBounds(bounds) {
        const size = map.getSize();
        if (!size.x || !size.y) return;
        const mapRect = map.getContainer().getBoundingClientRect();
        const topBar = document.getElementById('map-top-bar').getBoundingClientRect();
        const bottomStack = document.getElementById('map-bottom-overlay-stack').getBoundingClientRect();
        const tools = document.querySelector('.map-controls-group').getBoundingClientRect();
        const speed = document.getElementById('speedometer-bottom-left').getBoundingClientRect();
        // Reserve room for the pins on all four edges. Keep positive space for
        // Leaflet even in split screen or with expanded preview details.
        const topSpace = Math.min(size.y * 0.4, Math.max(24, topBar.bottom - mapRect.top + 24));
        const bottomSpace = Math.min(size.y - topSpace - 32, Math.max(24, mapRect.bottom - bottomStack.top + 24));
        const leftSpace = Math.min(size.x * 0.35, Math.max(60, speed.right - mapRect.left + 24));
        const rightSpace = Math.min(size.x * 0.45, Math.max(60, mapRect.right - tools.left + 24));
        map.fitBounds(bounds, {
            paddingTopLeft: [leftSpace, topSpace],
            paddingBottomRight: [rightSpace, bottomSpace],
            maxZoom: PREVIEW_MAX_ZOOM,
            animate: false
        });
        framedPreviewBounds = bounds;
    }

    /* CLEAR ALL MAP POLYLINES, DESTINATION MARKERS, & BANNER WHEN GUIDANCE ENDS */
    function clearRouteFromMap(keepDestination = false) {
        framedPreviewBounds = null;
        setPreviewRequest(null);
        RoadPack.auto?.reset();
        drivingSceneSegments=null;
        clearCachedPreview();
        if (!keepDestination) cachedPreview = null;
        if (routeAbortController) {
            routeAbortController.abort();
            routeAbortController = null;
        }
        if (sceneRefinementAbortController) {
            sceneRefinementAbortController.abort();
            sceneRefinementAbortController = null;
        }
        if (activeRoutePolylineGroup) {
            activeRoutePolylineGroup.clearLayers();
        }
        clearRemainingPath();
        resetNavigationRouteProgress(null);
        if (endMarker) {
            map.removeLayer(endMarker);
            endMarker = null;
        }

        if (!keepDestination) {
            currentEnd = null;
            destinationName = '';
            const destinationInput = document.getElementById('destination-input');
            if (destinationInput) destinationInput.value = '';
        }
        NaviUI.preview(null);
        routeData = null;
        selectedRouteObj = null;
        pendingRouteRequestKey = null;
        activeRouteRequestKey = null;
        routeRefinementPending = false;
        verifiedRouteRequestKey = null;
        verifiedRouteOriginProvisional = false;

        updateRoutePreviewStatus();

        const isKo = I18n.getLanguage().startsWith('ko');
        const destChip = document.getElementById('bar-dest-text');
        if (destChip && !keepDestination) destChip.innerText = isKo ? "목적지를 설정하세요" : "Set Destination";

        const turnBanner = document.getElementById('mobile-turn-banner');
        if (turnBanner) turnBanner.classList.remove('active', 'hazard');

        document.getElementById('sum-time').innerText = "--:--";
        document.getElementById('sum-destination').innerText = "--";
        document.getElementById('sum-duration').innerText = "--";
        delete document.getElementById('sum-dist').dataset.distanceMeters;
        document.getElementById('sum-dist').innerText = `-- ${NavigationUnits.system() === 'imperial' ? 'mi' : 'km'}`;
        resetRouteOptionCards();
        setNavigationButtonsEnabled(false);
    }

    function resetRouteOptionCards() {
        const isKo = I18n.getLanguage().startsWith('ko');
        const defaults = {
            fastest: isKo ? 'OSRM 기준 일반 경로' : 'OSRM baseline route',
            glare: isKo ? '목적지를 설정하면 계산합니다' : 'Set a destination to calculate',
            shade: isKo ? '목적지를 설정하면 계산합니다' : 'Set a destination to calculate'
        };
        const etaPlaceholder = isKo ? '⏱️ --분' : '⏱️ -- min';
        [['eta-fastest', etaPlaceholder], ['eta-glare', etaPlaceholder], ['eta-shade', etaPlaceholder]].forEach(([id, value]) => {
            const element = document.getElementById(id); if (element) element.innerText = value;
        });
        [['desc-fastest', defaults.fastest], ['desc-glare', defaults.glare], ['desc-shade', defaults.shade]].forEach(([id, value]) => {
            const element = document.getElementById(id); if (element) element.innerText = value;
        });
        const chip = document.getElementById('traffic-fastest');
        if (chip) { chip.innerText = ''; chip.classList.add('hidden'); }
        document.querySelectorAll('.mode-btn, .route-option-card').forEach(card => card.classList.remove('calculating'));
    }

    function updateSummaryBox(selectedRouteObj) {
        NaviUI.preview(selectedRouteObj, routeData, currentMode, routeBudget, r=>etaQuote(r,etaEstimate(r)));
        journeyControls?.render();
        updateRemainingSummary(selectedRouteObj.durationSec, selectedRouteObj.distanceMeters);
    }

    function updateHUDWithRoute(selectedRouteObj, sunPos) {
        const isKo = I18n.getLanguage().startsWith('ko');
        document.getElementById('btn-arrival-preview').disabled = !selectedRouteObj.analyzed?.coordinates?.length;
        document.getElementById('btn-arrival-preview').textContent = isKo ? '도착 구간 미리보기' : 'Preview arrival approach';
        document.getElementById('traffic-status').textContent = selectedRouteObj.offline
            ? (selectedRouteObj.raw?.resumedJourney ? (isKo ? '저장 경로의 남은 구간 · 실시간 교통 미반영' : 'Remaining saved route · no live traffic') : isKo ? '저장 도로 경로 · 정체/통제 미반영 · 기본 ETA' : 'Saved-road route · no live traffic/closures · base ETA')
            : PublicTraffic.label(selectedRouteObj.traffic, isKo);
        if (selectedRouteObj.offline && map) RoadPack.draw(map);
        const analyzed = selectedRouteObj.analyzed;
        if (isLiveNavActive) renderGlareStatus(liveGlareAssessment.risk,liveGlareAssessment.uncertain,true);
        else renderGlareStatus(analyzed?.avgGlareRisk || 0, (analyzed?.segments || []).some(s => RoutePresentation.assessment(s).uncertain), false);
    }

    function savedSearchPlaces() {
        const places=[];
        const add=(coords,name,address,saved,alias)=>{
            if (!coords || !name || typeof name!=='string') return;
            const displayName=address || name;
            places.push({lat:coords.lat,lng:coords.lng,source:coords.source,entranceConfirmed:coords.entranceConfirmed,
                shortTitle:name.replace(/^(\d+[a-z]?),\s*/i,'$1 ').split(',')[0],displayName,saved,alias});
        };
        const favs=getFavorites(), history=getDestinationHistory();
        if (Array.isArray(favs)) for (const fav of favs) {
            if (fav?.coords && typeof fav.name==='string') add(fav.coords,getLocalizedFavName(fav),fav.address,'favorite',fav.name);
        }
        if (Array.isArray(history)) for (const entry of history) add(entry?.coords,entry?.name,null,'recent');
        return places;
    }

    function setupAutocomplete(inputId, dropdownId, onSelect) {
        const input=document.getElementById(inputId),dropdown=document.getElementById(dropdownId);
        if (!input || !dropdown) return;
        const isDestination=inputId==='destination-input';
        const ko=()=>I18n.getLanguage().startsWith('ko');
        const t=(a,b)=>ko()?a:b;
        const searchButton=document.getElementById(inputId+'-search');
        const sheet=document.getElementById('start-search-modal');
        let timer, slowTimer, controller, generation=0, active=-1, recovery=null, submission=null;
        let composing=false, lastAuto=0, touching=false, lastView='';
        input.setAttribute('role','combobox');
        input.setAttribute('aria-controls',dropdownId);
        input.setAttribute('aria-autocomplete','list');
        input.setAttribute('aria-expanded','false');
        input.setAttribute('enterkeyhint','search');
        dropdown.setAttribute('role','listbox');

        function markRecentRouteEditing() {
            lastDestinationEditingAt=Date.now();
            autoFreeDriveMotionState={};
        }
        function cancel() {
            clearTimeout(timer);
            clearTimeout(slowTimer);
            dropdown.classList.remove('search-delayed');
            submission=null;
            generation++;
            controller?.abort();
            recovery?.remove(); recovery=null;
            dropdown.parentElement.classList.remove('search-recovery-active');
            active=-1; touching=false; lastView='';
            input.removeAttribute('aria-activedescendant');
            dropdown.removeAttribute('aria-busy');
        }
        function close() {
            cancel();
            dropdown.replaceChildren();
            dropdown.classList.remove('active');
            input.setAttribute('aria-expanded','false');
        }
        function reveal() {
            dropdown.classList.add('active');
            input.setAttribute('aria-expanded','true');
        }
        function showRecovery() {
            if (recovery) return;
            recovery=JourneyUI.searchRecovery(dropdown,input,{
                submit:()=>runSearch(true),
                recent:()=>{close();document.getElementById('recent-history-group')?.scrollIntoView({block:'nearest'});document.querySelector('#recent-history-list button')?.focus();},
                pin:isDestination&&!isLiveNavActive?async()=>{
                    const center=map.getCenter(),name=t('지도에서 선택한 도착점','Arrival pin selected on map');
                    await applyDestinationSelection({lat:center.lat,lng:center.lng,source:'user-pin'},name);
                }:null
            });
        }
        function action(val) {
            const item=document.createElement('button');
            item.type='button';item.className='result-item search-address-action';
            const numbered=/^\d+[a-z]?\s/i.test(val);
            item.textContent=(numbered?t('입력한 주소 검색: ','Search this address: '):t('전체 검색: ','Search for '))+val;
            item.setAttribute('aria-label',item.textContent);
            item.addEventListener('click',event=>{ event.stopPropagation();runSearch(true); });
            return item;
        }
        function option(res,val,index) {
            const item=document.createElement('button');
            item.type='button';item.className='result-item place-option';
            item.setAttribute('role','option');
            item.id=dropdownId+'-option-'+index;
            item.setAttribute('aria-selected','false');
            const icon=document.createElement('i');
            icon.className='fa-solid '+(res.saved==='favorite'?'fa-star':res.saved?'fa-clock-rotate-left':'fa-location-dot');
            icon.setAttribute('aria-hidden','true');
            const content=document.createElement('span');
            content.className='place-content';
            const titleRow=document.createElement('span');
            titleRow.className='place-heading';
            const title=document.createElement('strong');
            title.textContent=res.shortTitle || res.displayName;
            titleRow.append(title);
            if (Number.isFinite(res.distKm)) {
                const distance=document.createElement('span');
                distance.className='dist-tag';
                setDistanceLabel(distance,res.distKm*1000,false,t('직선 ','Direct '));
                titleRow.append(distance);
            }
            const address=document.createElement('span');
            address.className='search-full-address';
            address.textContent=res.displayName;
            const evidence=document.createElement('small');
            evidence.className='search-match-evidence';
            evidence.textContent=res.source==='map-place' ? (res.correction?t('비슷한 철자 · ','Similar spelling · ')+res.correction+' · ':'')+t('지도 장소명 · 주소 확인 필요','Map name · verify address')
                :res.correction ? t('비슷한 철자 · ','Similar spelling · ')+res.correction
                :res.saved==='favorite'?t('즐겨찾기','Favorite'):res.saved?t('최근 선택','Recent')
                :res.source==='local-places'?t('저장한 지역','Saved area')
                :res.source==='device-search'?t('기기에 저장된 결과','Saved result')
                :res.unconfirmed?t('일부 단어만 일치 · 지역 확인','Partial match · check location')
                :SearchEvidence.label(SearchEvidence.assess(val,res),ko());
            if (res.correction || res.unconfirmed || res.source==='map-place') evidence.classList.add('check-spelling');
            content.append(titleRow,address,evidence);
            item.append(icon,content);
            item.addEventListener('click',()=>{
                close();
                input.value=res.displayName;
                if (isDestination) document.getElementById('btn-confirm-destination').disabled=false;
                onSelect({lat:res.lat,lng:res.lng,source:res.source,entranceConfirmed:res.entranceConfirmed===true},res.displayName);
            });
            return item;
        }
        function paint(val,items,{pending=false,submitted=false,error=null}={}) {
            const results=val?items:items.slice(0,5);
            if (!val && !results.length) { close();return; }
            // An optional second provider must not keep a usable list marked busy.
            const waiting=pending && !results.length;
            dropdown.setAttribute('aria-busy',String(waiting));
            if (!waiting) {
                clearTimeout(slowTimer);
                dropdown.classList.remove('search-delayed');
            }
            if (results.length && recovery && !recovery.contains(document.activeElement) &&
                !recovery.querySelector('input')?.value) {
                recovery.remove(); recovery=null;
                dropdown.parentElement.classList.remove('search-recovery-active');
            }
            // Keep a user's chosen row stable while a second service responds.
            if (active>=0 || touching || (dropdown.contains(document.activeElement) && document.activeElement.matches('[role=option]'))) return;
            const key=JSON.stringify([val,submitted,!!error,results.map(r=>[r.lat,r.lng,r.displayName,r.shortTitle,r.correction,r.saved]),!results.length&&pending]);
            if (key===lastView) return;
            lastView=key;
            const fragment=document.createDocumentFragment();
            for (const [i,res] of results.entries()) fragment.append(option(res,val,i));
            if (!results.length) {
                const status=document.createElement('div');
                status.className='search-result-status';
                status.setAttribute('role','status');
                status.textContent=error ? (error.messageKey==='offlineSearchUnavailable'?I18n.getText('offlineSearchUnavailable')
                    :t('검색 서비스에 연결하지 못했습니다. 다시 시도하세요.','Search unavailable. Please try again.'))
                    :pending?t('주소와 장소를 찾고 있습니다…','Finding addresses and places…')
                    :submitted?t('일치하는 주소나 장소가 없습니다. 도시나 우편번호를 추가하세요.','No matching address or place. Add a city or postal code.')
                    :t('추천 결과가 없습니다. 아래에서 직접 검색하세요.','This address may still be available. Try a full search below.');
                fragment.append(status);
            }
            if (val.length>=2 && (!submitted || error)) fragment.append(action(val));
            dropdown.replaceChildren(fragment);
            dropdown.scrollTop=0;
            reveal();
            if (submitted && !pending && !results.length) showRecovery();
        }
        function local(val) {
            return Geocoder.instantPlaces(val,currentStart,savedSearchPlaces());
        }
        function offerSearchHelp(val, submitted) {
            const token=generation;
            slowTimer=setTimeout(()=>{
                if (token!==generation || val!==input.value.trim() || dropdown.getAttribute('aria-busy')!=='true') return;
                const status=dropdown.querySelector('.search-result-status');
                if (!status) return;
                dropdown.setAttribute('aria-busy','false');
                if (submitted) {
                    status.textContent=t('검색 중입니다. 도시나 우편번호를 추가할 수 있습니다.', 'Still searching. You can add a city or postal code.');
                    showRecovery();
                    return;
                }
                // Keep Photon alive on slow connections. Only the user's explicit
                // action may use the rate-limited full search service.
                dropdown.classList.add('search-delayed');
                status.textContent=t('추천이 늦어지고 있습니다. 아래에서 직접 검색하세요.', 'Suggestions are slow. Search directly below.');
            },submitted ? 2300 : 1000);
        }
        async function runSearch(submitted, instant) {
            if (composing) return;
            const val=input.value.trim();
            if (val.length<2) { close();return; }
            if (submitted) {
                if (submission===val) return;
                cancel();
                submission=val;
            }
            const token=generation, initial=instant || local(val);
            const current=()=>token===generation && val===input.value.trim() && !sheet.classList.contains('hidden');
            const combine=items=>Geocoder.rankPlaces(val,currentStart,[...initial,...items],{partial:!submitted});
            controller=new AbortController();
            if (!submitted) lastAuto=Date.now();
            paint(val,initial,{submitted,pending:true});
            if (submitted && !initial.length) offerSearchHelp(val,true);
            try {
                const results=await Geocoder.searchPlaces(val,currentStart,{
                    includeNominatim:submitted,signal:controller.signal,
                    onResults:items=>{if(current())paint(val,combine(items),{submitted,pending:true});}
                });
                if (current()) paint(val,combine(results),{submitted});
            } catch (error) {
                if (current() && error.code!=='ABORTED') paint(val,initial,{submitted,error});
            } finally {
                if (token===generation) submission=null;
            }
        }
        function typed() {
            markRecentRouteEditing();
            if (isDestination) {
                if (navigationStartPending) {
                    navigationStartPending.end = null;
                    dismissDeparture();
                }
                document.getElementById('btn-confirm-destination').disabled=!input.value.trim();
            }
            cancel();
            const val=input.value.trim();
            const results=local(val);
            if (val.length<2 && !results.length) { close();return; }
            paint(val,results,{pending:val.length>=2});
            if (val.length>=2 && !composing && navigator.onLine!==false &&
                !results.some(r=>!r.correction && (r.saved||r.source==='device-search'||r.source==='local-places') &&
                    r.displayName.toLowerCase()===val.toLowerCase())) {
                const delay=Math.max(val.length<4?300:200,650-(Date.now()-lastAuto));
                if (!results.length) offerSearchHelp(val,false);
                timer=setTimeout(()=>{if (val===input.value.trim()) runSearch(false,results);},delay);
            } else if (!composing && navigator.onLine===false && val.length>=2 && !results.length) {
                timer=setTimeout(()=>{if (val===input.value.trim()) runSearch(false,results);},0);
            } else dropdown.setAttribute('aria-busy','false');
        }
        input.addEventListener('pointerdown', markRecentRouteEditing,{passive:true});
        input.addEventListener('focus',()=>{
            markRecentRouteEditing();
            if(isDestination&&!isLiveNavActive)window.RoadPack?.warmForSearch?.();
            if (!input.value.trim()) paint('',local(''));
        });
        input.addEventListener('compositionstart',()=>{composing=true;cancel();});
        input.addEventListener('compositionend',()=>{composing=false;typed();});
        input.addEventListener('input',typed);
        searchButton.addEventListener('click',()=>runSearch(true));
        dropdown.addEventListener('pointerdown',()=>{touching=true;},{passive:true});
        dropdown.addEventListener('pointercancel',()=>{touching=false;});
        document.addEventListener('pointerup',()=>{touching=false;},{passive:true});
        input.addEventListener('keydown',e=>{
            if (e.isComposing || composing || e.keyCode===229) return;
            markRecentRouteEditing();
            if (e.key==='Escape') { e.preventDefault();close();return; }
            if (!['ArrowDown','ArrowUp','Enter'].includes(e.key)) return;
            const choices=Array.from(dropdown.querySelectorAll('[role="option"]'));
            e.preventDefault();
            if (e.key==='Enter') {
                if (active>=0 && choices[active]) choices[active].click();
                else runSearch(true);
                return;
            }
            if (!choices.length) return;
            active=active<0?(e.key==='ArrowDown'?0:choices.length-1):(active+(e.key==='ArrowDown'?1:-1)+choices.length)%choices.length;
            choices.forEach((choice,i)=>{
                choice.setAttribute('aria-selected',String(i===active));
                choice.classList.toggle('keyboard-active',i===active);
            });
            input.setAttribute('aria-activedescendant',choices[active].id);
            choices[active].scrollIntoView({block:'nearest'});
        });
        document.addEventListener('click',e=>{
            if (input.contains(e.target)||dropdown.contains(e.target)||recovery?.contains(e.target)||searchButton.contains(e.target)) return;
            if (isDestination && e.target.closest('#btn-confirm-destination')) return;
            close();
        });
        new MutationObserver(()=>{if(sheet.classList.contains('hidden'))close();})
            .observe(sheet,{attributes:true,attributeFilter:['class']});
        function dismiss() {
            if (!dropdown.classList.contains('active')) return false;
            close();
            return true;
        }
        function captureQuery() {
            const token=generation, text=input.value;
            return ()=>token===generation && input.value===text && !sheet.classList.contains('hidden');
        }
        return {submit:()=>runSearch(true), dismiss, captureQuery};
    }

    const originSearch = setupAutocomplete('origin-input', 'origin-results', (coords, name) => {
        StartupMap.close();
        removeMapHint();
        showBaseMap();
        currentStart = { ...coords, source: 'selected-address' };
        if (currentEnd && !navigationStartPending) updateRoute();
        else if (currentEnd && navigationStartPending.end === currentEnd) startNavigationFlow();
    });

    const destinationSearch = setupAutocomplete('destination-input', 'destination-results', applyDestinationSelection);

    document.getElementById('btn-confirm-destination').addEventListener('click', resolveAndStartNavigation);
    function renderTripPlan(){
        const plan=TripTools.get(),ko=I18n.getLanguage().startsWith('ko');
        document.getElementById('trip-stops-status').textContent=plan?(ko?'이후 목적지: ':'Next destinations: ')+plan.pending.map(p=>p.name).join(' → '):'';
        document.getElementById('btn-next-stop').hidden=!plan?.pending.length;
        document.getElementById('btn-clear-stops').hidden=!plan;
        journeyControls?.render();
    }
    let stopQuoteEpoch=0,stopQuoteCancel=null,remainingItinerary=null;
    function openTripEditor(){
        document.getElementById('start-search-modal').classList.add('hidden');
        setSidebarOpen(true);
        document.getElementById('sidebar-panel').classList.add('trip-focus');
        document.getElementById('settings-all').click();
        journeyControls.render();
        requestAnimationFrame(()=>document.getElementById('trip-tools-title').scrollIntoView({block:'center'}));
    }
    function requestStop(query=''){
        const ko=I18n.getLanguage().startsWith('ko');
        if(!currentEnd||isFreeDriveMode||liveDestinationBackup||TripTools.get()?.pending.length>=8){
            showApiNotice(ko?'목적지 또는 경유지 개수를 확인하세요.':'Check destination and stop limit.');return;
        }
        openSearchModal();pendingStopRequest=true;
        const input=document.getElementById('destination-input');
        input.value=query;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
        renderSearchTitle();
        document.getElementById('search-trip').hidden=true;
    }
    document.getElementById('btn-add-stop').addEventListener('click',()=>requestStop());
    async function liveStopReview(stop,name,baseEnd){
        const ko=I18n.getLanguage().startsWith('ko'),snap=navigationRouteProgress.snap;
        if(!snap||!navigationRouteProgress.result?.isSnapped||navigator.onLine===false||drivingFixRejected)return false;
        stopQuoteCancel?.();
        const epoch=++stopQuoteEpoch,controller=new AbortController(),route=EtaLearning.routeKey(selectedRouteObj),toll=isTollFreeOnly;
        const start={lat:snap.lat,lng:snap.lng},at=Date.now(),session=navigationSessionStartedAt;
        const valid=()=>epoch===stopQuoteEpoch&&session===navigationSessionStartedAt&&isLiveNavActive&&!isFreeDriveMode&&
            !liveDestinationBackup&&!drivingFixRejected&&navigationRouteProgress.result?.isSnapped&&Date.now()-lastReliableFixAt<10000&&
            route===EtaLearning.routeKey(selectedRouteObj)&&toll===isTollFreeOnly&&TripTools.same(baseEnd,currentEnd)&&Date.now()-at<45000&&
            ShadowRouter.calculateDistanceMeters(start.lat,start.lng,navigationRouteProgress.snap.lat,navigationRouteProgress.snap.lng)<180;
        const box=document.getElementById('stop-offer'),accept=document.getElementById('stop-insert'),keep=document.getElementById('stop-keep'),label=document.getElementById('stop-gain');
        document.getElementById('start-search-modal').classList.add('hidden');setSidebarOpen(false);
        journeyControls.alternatives.clear();
        document.getElementById('api-status-banner')?.classList.remove('active');
        label.textContent=ko?'추가 시간 계산 중…':'Checking extra driving time…';box.hidden=false;
        accept.disabled=true;accept.textContent=ko?'경유지 추가':'Insert stop';keep.textContent=ko?'기존 경로 유지':'Keep route';
        return new Promise(resolve=>{
            let line=false,ended=false;
            const finish=ok=>{
                if(ended)return;
                ended=true;clearTimeout(timer);controller.abort();box.hidden=true;
                if(line)previewAlternative(null);
                keep.onclick=accept.onclick=null;stopQuoteCancel=null;
                resolve(ok);
            };
            const timer=setTimeout(()=>finish(false),45000);
            stopQuoteCancel=keep.onclick=()=>finish(false);
            (async()=>{
                const opts={signal:controller.signal,tollFree:toll};
                const base=await RouteDetours.request(start,baseEnd,null,opts);
                if(!valid())return finish(false);
                const via=await RouteDetours.request(start,baseEnd,stop,opts);
                const feeds=await PublicTraffic.load(via.geometry.coordinates);
                if(!valid()||ended||PublicTraffic.evaluate(via,feeds).blocked)throw Error('STALE');
                const q=RouteDetours.quote(base,via);
                const delta=document.createElement('span'),note=document.createElement('small');
                delta.textContent='+'+Math.ceil(q.extraSeconds/60)+(ko?'분':' min')+' · +'+NavigationUnits.distance(q.extraMeters)+
                    (q.uturns?' · '+(ko?'유턴 ':'U-turns ')+q.uturns:'');
                note.textContent=ko?'정차 제외 · 그늘 미확인':'No dwell · shade unknown';
                label.replaceChildren(name,delta,note);
                line=true;previewAlternative({analyzed:{coordinates:via.geometry.coordinates}});
                accept.disabled=false;accept.onclick=()=>finish(valid()&&navigator.onLine!==false);
            })().catch(()=>{if(!ended){finish(false);showApiNotice(ko?'우회 경로 미확인 · 기존 안내 유지':'Detour unavailable. Original route kept.');}});
        });
    }
    async function addTripStop(coords,name){
        const ko=I18n.getLanguage().startsWith('ko'),end=currentEnd&&{...currentEnd},live=isLiveNavActive;
        if(!end||isFreeDriveMode||liveDestinationBackup)return;
        const old=TripTools.get(),original=JSON.stringify(old);
        const reviewed=await DestinationReview.show(coords,name,currentStart,{stop:true});
        if(!reviewed||live!==isLiveNavActive||!TripTools.same(end,currentEnd))return;
        try{
            const plan=TripTools.insert({coords:end,name:destinationName},{coords:reviewed,name:String(name).slice(0,300)},old);
            pendingStopRequest=false;
            renderSearchTitle();
            if(live){
                if(!await liveStopReview(reviewed,name,end)||original!==JSON.stringify(TripTools.get())){
                    showApiNotice(ko?'기존 안내를 유지합니다.':'Original guidance kept.');return;
                }
                return applyDestinationSelection(reviewed,name,{reviewed:true,keepTrip:true,confirmLive:false,nextPlan:plan});
            }
            // A failed write must not silently turn a stop into the final destination.
            TripTools.set(plan);
            let applied=false;
            try{
                applied=await applyDestinationSelection(reviewed,name,{reviewed:true,keepTrip:true,armDeparture:true});
                if(applied){renderTripPlan();return true;}
            }finally{
                if(!applied){if(old)TripTools.set(old);else TripTools.clear();}
            }
        }catch{showApiNotice(ko?'중복 지점, 저장 공간 또는 경유지 8개 한도를 확인하세요.':'Check for duplicates, storage or the eight-stop limit.');}
    }

    document.getElementById('btn-voice-destination').addEventListener('click',async event=>{
        event.stopPropagation();
        const button=event.currentTarget,ko=I18n.getLanguage().startsWith('ko'),status=document.getElementById('voice-search-status');
        const plugin=window.Capacitor?.Plugins?.VoiceInput;
        if(!plugin?.recognize){status.textContent=ko?'Android 앱의 시스템 음성 입력을 사용하세요.':'Voice input requires the Android app and a system recognizer.';return;}
        const current=destinationSearch.captureQuery();
        button.disabled=true;status.textContent=ko?'듣는 중…':'Listening…';
        try{const result=await plugin.recognize({language:document.getElementById('voice-search-language').value});
            if(!current()){status.textContent='';return;}
            if(result.cancelled||!String(result.text||'').trim()){status.textContent=ko?'음성 입력 취소':'Voice input cancelled';return;}
            const input=document.getElementById('destination-input');
            input.value=String(result.text).slice(0,300);input.dispatchEvent(new Event('input',{bubbles:true}));
            status.textContent=ko?'검색 결과에서 주소를 선택해 주세요.':'Choose the correct address from the results.';
            await destinationSearch.submit();
        }catch{status.textContent=current()?(ko?'음성 입력을 사용할 수 없습니다. 시스템 음성 앱을 확인하거나 직접 입력하세요.':'Voice input unavailable. Check the system recognizer or type the address.'):'';}
        finally{button.disabled=false;}
    });
    const mic=document.getElementById('drive-mic');
    mic.addEventListener('click',async()=>{
        const plugin=window.Capacitor?.Plugins?.VoiceInput,ko=I18n.getLanguage().startsWith('ko');
        const message=(a,b)=>showApiNotice(ko?a:b);
        if(!plugin?.recognize){message('기기 음성 인식을 사용할 수 없습니다.','System speech recognition unavailable.');return;}
        const session=navigationSessionStartedAt;
        const offers=journeyControls.alternatives,pending=offers.listen();
        mic.disabled=true;mic.setAttribute('aria-busy','true');
        try{
            const r=await plugin.recognize({language:pending?(ko?'ko-KR':'en-US'):document.getElementById('voice-search-language').value,command:true});
            if(r.cancelled||!r.text||!isLiveNavActive||session!==navigationSessionStartedAt)return;
            const c=DriveAssist.command(r.text);
            if(c?.type==='offer'||pending&&c?.type==='cancel'){
                // System recognition can return just before the WebView resumes.
                for(let i=0;i<10&&document.hidden&&offers.listening();i++)await new Promise(resolve=>setTimeout(resolve,80));
                const action=c.action||'keep';
                if(!await offers.respond(pending,action))message('지금 변경할 수 있는 경로가 없습니다.','No current route offer.');
                else if(action==='keep')message('현재 경로를 유지합니다.','Keeping this route.');
                else message('새 경로로 변경했습니다.','Switched to the new route.');
                return;
            }
            if(!c){message('명령 미확인 · 내 위치, 안내 다시, 근처 주유소','Try “recenter”, “repeat” or “gas station”.');return;}
            if(!['repeat','eta'].includes(c.type) || canReportGuidance())showApiNotice(String(r.text).slice(0,80));
            switch(c.type){
                case 'nearby':openTripEditor();await findAlongRoute(c.kind);break;
                case 'stop':requestStop(c.query);break;
                case 'cancel':stopQuoteCancel?.();break;
                case 'skip':if(TripTools.get()?.pending.length)document.getElementById('btn-next-stop').click();else message('경유지가 없습니다.','No stops to skip.');break;
                case 'repeat': {
                    const reliable=lastGpsPosition && canReportGuidance();
                    const turn=reliable && findNextManeuver(lastGpsPosition.lat,lastGpsPosition.lng);
                    if(turn && turn.type!=='arrive')TTSVoice.announceTurnManeuver(turn,turn.distanceFromCar,lastNavigationSpeedKmh,true);
                    else TTSVoice.speak(ko?'현재 다시 들을 회전 안내가 없습니다.':'No current turn instruction to repeat.',true);
                    break;
                }
                case 'mute':if(c.value!==TTSVoice.isMuted())document.getElementById('btn-toggle-voice').click();break;
                case 'recenter':document.getElementById('btn-recenter-gps').click();break;
                case 'zoom':if(drivingView?.active())drivingView.zoom(c.delta);else map.setZoom(Math.min(20,Math.max(3,map.getZoom()+c.delta)));break;
                case 'eta':
                    if(!isFreeDriveMode){
                        const eta=document.getElementById('sum-time').innerText;
                        TTSVoice.speak(canReportGuidance() && /\d/.test(eta)
                            ? (ko?'도착 예정 ':'Estimated arrival ')+eta
                            : (ko?'도착 시간을 다시 확인 중입니다.':'Checking your arrival time.'),true);
                    }
                    break;
                case 'alternatives':if(!isFreeDriveMode)document.getElementById('btn-compare-routes').click();break;
                case 'glare':if(!isFreeDriveMode){const select=document.getElementById('route-preference');select.value='glareFree';select.dispatchEvent(new Event('change'));}break;
            }
        }catch{message('음성 인식에 실패했습니다.','Could not recognize speech.');}
        finally{offers.endListening(pending);mic.disabled=false;mic.removeAttribute('aria-busy');}
    });
    let lastPlaceQuote=0,lastPlaceSearch=0,placeSearchGeneration=0,placeSearchAbort=null;
    function cancelPlaceSearch(){
        if(!placeSearchAbort)return;
        ++placeSearchGeneration;
        placeSearchAbort.abort();
        placeSearchAbort=null;
        const container=document.getElementById('route-place-results');
        if(container){
            container.removeAttribute('aria-busy');
            container.textContent=I18n.getLanguage().startsWith('ko')?'경로 또는 위치가 변경되었습니다. 다시 검색하세요.':'Route or position changed. Search again.';
        }
    }
    // Bind every row to one POI for its entire life. A late quote never moves a
    // target under a finger or changes the point it will open.
    function alongRouteView(container,ko,current,signal,onFirst){
        const rows=new Map(),list=document.createElement('div'),note=document.createElement('small');
        note.className='stop-search-note';
        container.replaceChildren(list,note);
        const skeleton=setTimeout(()=>{
            if(!signal.aborted&&!rows.size)list.classList.add('loading-stops');
        },300);
        signal.addEventListener('abort',()=>clearTimeout(skeleton),{once:true});
        const text=(tag,css,content)=>{
            const el=document.createElement(tag);el.className=css;el.textContent=content;return el;
        };
        function show(items,pending,summary){
            if(signal.aborted)return;
            if(items.length||!pending){
                clearTimeout(skeleton);
                list.classList.remove('loading-stops');
            }
            const quoted=items.filter(p=>p.detour);
            const best=quoted.length>1?quoted[0]:null;
            for(const item of items){
                let row=rows.get(item.id);
                if(!row){
                    const button=document.createElement('button');
                    button.type='button';button.className='stop-choice';
                    const title=text('strong','stop-title',item.shortTitle);
                    const metrics=text('span','stop-metrics',(ko?'앞으로 ':'Ahead ')+NavigationUnits.distance(item.aheadMeters,{long:true})+
                        (ko?' · 경로에서 ':' · Off route ')+NavigationUnits.distance(item.corridorMeters));
                    const estimate=text('span','stop-estimate','');
                    button.append(title,metrics,estimate);
                    button.addEventListener('click',async()=>{
                        if(!current()){showApiNotice(ko?'경로 또는 위치가 변경되었습니다. 다시 검색하세요.':'Route or position changed. Search again.');return;}
                        if(row.busy||button.disabled)return;
                        row.busy=true;button.disabled=true;
                        try{await addTripStop({lat:item.lat,lng:item.lng},item.displayName);}
                        finally{row.busy=false;button.disabled=row.blocked;}
                    });
                    row={button,estimate};rows.set(item.id,row);
                    list.append(button);
                    if(rows.size===1)onFirst();
                }
                const q=item.detour;
                row.button.classList.toggle('best-detour',item===best);
                row.estimate.textContent=pending?(ko?'우회 시간 확인 중…':'Checking detour…'):
                    q?((item===best?(ko?'최소 우회 · ':'Least delay · '):'')+'+'+Math.ceil(q.extraSeconds/60)+(ko?'분':' min')+' · +'+NavigationUnits.distance(q.extraMeters)+
                        (q.uturns?' · '+(ko?'유턴 ':'U-turns ')+q.uturns:'')):
                        (item.blocked?(ko?'통제된 구간 포함':'Road closure'):(ko?'우회 시간 미확인':'Detour not verified'));
                row.blocked=!!item.blocked;
                row.button.disabled=pending||row.busy||row.blocked;
            }
            note.textContent=summary;
            container.setAttribute('aria-busy',String(pending));
        }
        return show;
    }

    async function findAlongRoute(kind){
        const generation=++placeSearchGeneration;
        placeSearchAbort?.abort();placeSearchAbort=new AbortController();
        const signal=placeSearchAbort.signal;
        const route=selectedRouteObj,ko=I18n.getLanguage().startsWith('ko'),container=document.getElementById('route-place-results');
        const start=isLiveNavActive&&navigationRouteProgress.snap?{lat:navigationRouteProgress.snap.lat,lng:navigationRouteProgress.snap.lng}:{...currentStart};
        const end=currentEnd?{...currentEnd}:null;
        const quoteAt=Date.now(),quoteToll=isTollFreeOnly,quoteGeometry=EtaLearning.routeKey(route),quoteLive=isLiveNavActive;
        // Scene/weather refinement replaces route objects without changing
        // the road. Only a different geometry invalidates these driving quotes.
        const current=()=>generation===placeSearchGeneration&&quoteLive===isLiveNavActive&&!!quoteGeometry&&quoteGeometry===EtaLearning.routeKey(selectedRouteObj)&&!signal.aborted&&TripTools.same(end,currentEnd)&&quoteToll===isTollFreeOnly&&Date.now()-quoteAt<120000&&
            (!isLiveNavActive||navigationRouteProgress.result?.isSnapped&&ShadowRouter.calculateDistanceMeters(start.lat,start.lng,navigationRouteProgress.snap.lat,navigationRouteProgress.snap.lng)<100);
        container.replaceChildren();
        if(!route||!currentEnd||isLiveNavActive&&!navigationRouteProgress.result?.isSnapped){container.textContent=ko?'경로와 현재 위치를 먼저 확인하세요.':'Confirm a route and your position first.';return;}
        const progress=isLiveNavActive?navigationRouteProgress.snap.progressMeters:0,coords=route.analyzed.coordinates;
        let items=RoadPack.along(coords,kind,progress),liveSearchFailed=false,quoteFailure=false;
        const show=alongRouteView(container,ko,current,signal,()=>ServiceHealth.shared.observe('stop-first',Date.now()-quoteAt));
        const unique=places=>Array.from(new Map(places.map(item=>[item.id,item])).values());
        const loaded=Object.values(roadLayerSet?.primary||{}).find(layer=>layer?._glMap)?._glMap;
        try{
            const features=loaded?.getSource('openmaptiles')?loaded.querySourceFeatures('openmaptiles',{sourceLayer:'poi'}):[];
            const names=PlaceLibrary.fromMap(features.filter(f=>[f.properties?.class,f.properties?.subclass].includes(kind)),[-85,-180,85,180]);
            const local=OfflineCatalog.along(names.slice(0,200).map((p,i)=>({...p,id:'map/'+i,amenity:kind})),coords,kind,progress);
            items=[...items,...local].sort((a,b)=>a.aheadMeters-b.aheadMeters).slice(0,8);
        }catch{}
        items=unique(items);
        const searched=navigator.onLine!==false&&Date.now()-lastPlaceSearch>=60000;
        if(searched){
            lastPlaceSearch=Date.now();
            // Reserve three local choices. Add newly found places below, then
            // calculate the three nearest detours without losing the pinned rows.
            const pinned=items.slice(0,3);
            show(pinned,true,ko?'경로 주변 검색 중…':'Searching along route…');
            const samples=TripTools.corridor(coords,progress);
            try{
                if(!samples.length)throw Error('NO_REMAINING_ROUTE');
                const query=`[out:json][timeout:15];(${samples.map(p=>`nwr[${kind==='convenience'?'shop':'amenity'}=${kind}](around:750,${p[1]},${p[0]});`).join('')});out center 200;`;
                const {data}=await RouteDetours.bounded(signal,10000,(searchSignal,timedOut)=>
                    ServiceHealth.shared.run('along-route',async()=>{
                        const response=await fetch('https://overpass.private.coffee/api/interpreter',{method:'POST',body:new URLSearchParams({data:query}),signal:searchSignal});
                        if(!response.ok)throw Object.assign(Error('POI_FETCH'),{status:response.status,retryAfter:response.headers.get('retry-after')});
                        const text=await response.text();
                        if(text.length>2000000)throw Error('POI_SIZE');
                        const data=JSON.parse(text);
                        if(!Array.isArray(data.elements)||data.remark)throw Error('POI_INCOMPLETE');
                        return {ok:true,data};
                    },{timedOut}));
                const found=OfflineCatalog.along(OfflineCatalog.build({elements:data.elements}),coords,kind,progress);
                const merged=[...items,...found].sort((a,b)=>a.aheadMeters-b.aheadMeters);
                const pinnedIds=new Set(pinned.map(p=>p.id));
                items=[...pinned,...unique(merged.filter(p=>!pinnedIds.has(p.id))).slice(0,8-pinned.length)]
                    .sort((a,b)=>a.aheadMeters-b.aheadMeters);
            }catch{liveSearchFailed=true;}
        }
        if(generation!==placeSearchGeneration)return;
        if(!current()){cancelPlaceSearch();return;}
        if(items.length&&navigator.onLine!==false&&Date.now()-lastPlaceQuote>30000){
            lastPlaceQuote=Date.now();
            show(items,true,ko?'가까운 최대 3곳의 우회 시간 비교 중…':'Comparing detours for up to 3 stops…');
            try{
                const budget=Math.max(1,Math.min(12000,20000-(Date.now()-quoteAt)));
                items=await RouteDetours.bounded(signal,budget,quoteSignal=>RouteDetours.rank(items,start,end,{
                    signal:quoteSignal,isCurrent:current,tollFree:isTollFreeOnly,baseRevision:quoteGeometry,
                    heading:isLiveNavActive&&hasValidGpsHeading?currentHeading:undefined,
                    inspect:async routes=>{
                        const feeds=await PublicTraffic.load(routes.flatMap(r=>r.geometry.coordinates));
                        return routes.map(r=>!PublicTraffic.evaluate(r,feeds).blocked);
                    }
                }));
            }catch{quoteFailure=true;}
        }
        if(generation!==placeSearchGeneration)return;
        if(!current()){cancelPlaceSearch();return;}
        const range=NavigationUnits.distance(10000,{long:true});
        const offline=navigator.onLine===false;
        if(!items.length){
            const empty=offline?(ko?'저장된 주변 장소가 없습니다. 연결 후 다시 검색하세요.':'No saved stops nearby. Reconnect and search again.'):
                liveSearchFailed?(ko?'온라인 검색에 실패했습니다. 잠시 후 다시 시도하세요.':'Online search unavailable. Try again shortly.'):
                Date.now()-lastPlaceSearch<60000&&!searched?(ko?'저장된 장소가 없습니다. 잠시 후 다시 검색하세요.':'No saved stops. Try a new search shortly.'):
                (ko?'앞쪽 '+range+' 내에 찾은 장소가 없습니다. 다른 종류를 선택하세요.':'No stops found within '+range+' ahead. Try another category.');
            show([],false,empty);
            return;
        }
        const summary=ko?'영업·차량 입구 미확인 · 정차 시간 제외':'Hours and entrances unverified · Stops excluded';
        const extra=offline||liveSearchFailed?(ko?'저장 자료만 표시':'Saved places only'):
            quoteFailure?(ko?'우회 확인 시간 초과':'Detour check timed out'):'';
        show(items,false,extra?extra+' · '+summary:summary);
        if(items.some(p=>p.detour))ServiceHealth.shared.observe('stop-quoted',Date.now()-quoteAt);
        if((kind==='fuel'||kind==='parking')&&!isLiveNavActive&&route.analyzed?.segments?.length){
            const advice=GlareContext.rest(route.analyzed,items,progress,Number(route.analyzed.startTimestamp));
            if(advice){
                const note=document.createElement('p'),saved=Math.floor(advice.saved/60);
                note.className='rest-glare-tip';
                note.textContent=ko?'휴식 후보 · '+advice.place.shortTitle+'에서 '+advice.wait+'분 쉬면 이후 강한 역광이 약 '+saved+'분 줄 수 있습니다. '+
                    (advice.forecast?'예보 반영':'맑은 하늘 가정')+' · 원래 경로 기준, 건물 그늘 제외. 주차 가능 여부를 확인하세요.':
                    'Break option · Waiting '+advice.wait+' min at '+advice.place.shortTitle+' may cut later glare by about '+saved+' min. '+
                    (advice.forecast?'Forecast':'Clear sky assumed')+' · Original route, excluding building shade. Check parking availability.';
                container.appendChild(note);
            }
        }
    }
    document.getElementById('btn-route-fuel').addEventListener('click',()=>findAlongRoute('fuel'));
    document.getElementById('btn-route-parking').addEventListener('click',()=>findAlongRoute('parking'));
    document.getElementById('btn-arrival-preview').addEventListener('click', () => {
        const ready = isCurrentRouteReady() || (isLiveNavActive && !isFreeDriveMode && !liveDestinationBackup && !pendingRouteRequestKey);
        if (ready && selectedRouteObj?.analyzed?.coordinates?.length && currentEnd) DestinationReview.show(currentEnd, destinationName, currentStart, { route: selectedRouteObj });
        else showApiNotice(I18n.getLanguage().startsWith('ko') ? '현재 목적지의 경로를 먼저 계산해 주세요.' : 'Calculate a route to the current destination first.');
    });
    ['btn-start-free-drive'].forEach(id => {
        const button = document.getElementById(id);
        if (button) button.addEventListener('click', startFreeDriveMode);
    });
    function dismissSearchModal() {
        document.body.classList.toggle('map-browsing', !isLiveNavActive && !currentEnd);
        document.getElementById('start-search-modal').classList.add('hidden');
        clearSearchMode();
        if (!currentEnd && !isLiveNavActive) document.getElementById('browse-search').focus({preventScroll:true});
    }
    document.getElementById('search-return').addEventListener('click', clearSearchMode);
    NaviUI.bindPull(sheetAction, dismissSearchModal);
    document.getElementById('btn-open-search-modal').addEventListener('click', openSearchModal);
    document.getElementById('btn-top-bar-change').addEventListener('click', openSearchModal);
    document.getElementById('preview-change').addEventListener('click', openSearchModal);
    document.getElementById('preview-retry').addEventListener('click', () => {
        if (!previewRequest || previewRequest.reason === 'pending' || isLiveNavActive ||
            previewRequest.generation !== routeAnalysisGeneration || previewRequest.end !== currentEnd ||
            !currentStart || !currentEnd || pendingRouteRequestKey) return;
        // Reuse the current itinerary, departure settings and route preference.
        // Re-selecting the destination here would clear the rest of the trip.
        updateRoute();
    });
    document.getElementById('browse-search').addEventListener('click',openSearchModal);
    document.getElementById('browse-free-drive').addEventListener('click',()=>{ if (!currentEnd && !isLiveNavActive) startFreeDriveMode(); });
    document.getElementById('departure-cancel').addEventListener('click',()=>dismissDeparture(true));
    document.getElementById('departure-now').addEventListener('click',()=>{ if (countdown && !isLiveNavActive) toggleLiveGpsNavigation(); });
    document.getElementById('btn-close-drawer').addEventListener('click', () => {
        setSidebarOpen(false);
    });

    const clearHistBtn = document.getElementById('btn-clear-history');
    if (clearHistBtn) {
        clearHistBtn.addEventListener('click', clearDestinationHistory);
    }

    document.getElementById('btn-toggle-compass').addEventListener('click', toggleCompassMode);

    document.getElementById('btn-toggle-voice').addEventListener('click', () => {
        const isMuted = TTSVoice.toggleMute();
        const icon = document.getElementById('voice-icon');
        const btn = document.getElementById('btn-toggle-voice');

        if (isMuted) {
            icon.className = "fa-solid fa-volume-xmark";
            btn.classList.add('muted');
            TTSVoice.speak(I18n.getLanguage().startsWith('ko') ? "음성 안내 꺼짐" : "Muted", true);
        } else {
            icon.className = "fa-solid fa-volume-high";
            btn.classList.remove('muted');
            TTSVoice.speak(I18n.getLanguage().startsWith('ko') ? "음성 안내 켜짐" : "Voice enabled", true);
        }
    });

    function getRoadRuleQueryContext(lat, lng, snap) {
        const context = {heading:hasValidGpsHeading ? currentHeading : null, segmentIndex:null,position:{lat,lng},routeKey:null};
        if (!isLiveNavActive || isFreeDriveMode) return context;
        if (!snap?.isSnapped || !selectedRouteObj || liveDestinationBackup || navigationRouteNeedsReliableOrigin) return null;
        const street = NavigationGuidance.roadAt(selectedRouteObj,snap);
        return {...context, heading:snap.heading, segmentIndex:street?.start ?? null,
            name:street?.name, ref:street?.ref, routeKey:selectedRouteObj.id || verifiedRouteRequestKey};
    }

    const fallbackStreet=SpeedHumps.trackStreet();
    let sectionShown=false,sectionRoad=null;
    let roadCue=null,roadPins=[],nearbyControls=[],lastControlAt=0,lastHumpAt=0;
    const spokenControls=new Set(),flatControlMarkers=new Map();
    let pinMap=null;
    function drawFlatControls(){
        const bounds=roadPins.length&&map?.getBounds().pad(.15);
        RoadControls.sync(flatControlMarkers,roadPins,h=>bounds.contains([h.lat,h.lon]),(h,symbol)=>{
            const icon=L.divIcon({className:'control-anchor',
                html:'<span class="road-control-pin kind-'+h.kind+'">'+symbol+'</span>',
                iconSize:[0,0],iconAnchor:[0,0]});
            return L.marker([h.lat,h.lon],{icon,interactive:false,keyboard:false,zIndexOffset:-100}).addTo(map);
        });
    }
    function showRoadCue(cue,items=[],progress,zone){
        const box=document.getElementById('road-control-hud');
        const visual=AlertSettings.allows('road','visual');
        if(!items.length&&progress===undefined&&zone===undefined)fallbackStreet();
        roadCue=visual?cue:null;
        if(roadCue?.kind==='bump')roadCue.series=SpeedHumps.group(items,roadCue);
        roadPins=visual?RoadControls.pins(items,progress,roadCue):[];
        if(pinMap!==map&&map){
            pinMap?.off('moveend',drawFlatControls);
            pinMap=map;
            map.on('moveend',drawFlatControls);
        }
        drawFlatControls();
        if(!box)return;
        sectionShown=!!(visual&&zone&&(!roadCue||RoadControls.sign(roadCue)));
        if(sectionShown){
            box.hidden=false;box.dataset.kind='section';
            box.textContent=I18n.getLanguage().startsWith('ko')?'방지턱 가능 구간':'Possible humps';
            return;
        }
        box.hidden=!roadCue||RoadControls.sign(roadCue);
        if(box.hidden){box.textContent='';return;}
        const ko=I18n.getLanguage().startsWith('ko');
        const name=cue.kind==='bump'?SpeedHumps.label(cue.type,ko)+(cue.series.length>1?' ×'+cue.series.length:''):
            RoadControls.label(cue.kind,ko,(currentCountryCode||currentCountry).toUpperCase());
        const meter=NavigationUnits.distance(Math.max(5,Math.round(cue.distance/5)*5));
        box.dataset.kind=cue.kind;
        box.textContent=name+' · '+meter;
    }
    function approachControls(lat,lng,heading,speed,snap,at){
        if(!isLiveNavActive||isPipMode||signalUncertain()||liveDestinationBackup||offRouteRecoveryController||
            (!isFreeDriveMode&&(!snap?.isSnapped||offRouteEvidence.confirmed)))return showRoadCue(null);
        const items=isFreeDriveMode?[]:RoadControls.onRoute(selectedRouteObj);
        let cue=isFreeDriveMode?null:RoadControls.ahead(items,snap.progressMeters,speed);
        if(!cue&&Number.isFinite(heading)){
            let best=105;
            for(const h of nearbyControls){
                const dx=(h.lon-lng)*111195*Math.cos(lat*Math.PI/180),dy=(h.lat-lat)*111195;
                const gap=Math.hypot(dx,dy);
                if(at-h.at>12000||gap<4||gap>=best||Math.abs((heading-h.heading+540)%360-180)>40||
                    Math.abs((Math.atan2(dx,dy)*180/Math.PI-heading+540)%360-180)>32)continue;
                best=gap;cue={...h,distance:gap};
            }
        }
        if(cue)cue.id=cue.kind+':'+cue.lat.toFixed(5)+':'+cue.lon.toFixed(5);
        const offlineName=isFreeDriveMode?fallbackStreet(lng,lat,heading,speed,lastProcessedNavigationAccuracy,at):null;
        const street=isFreeDriveMode
            ?(sectionRoad&&Math.abs(at-sectionRoad.at)<12000&&Math.hypot((lat-sectionRoad.lat)*111195,(lng-sectionRoad.lng)*111195)<55?
                sectionRoad.name:offlineName)
            :selectedRouteObj?.analyzed?NavigationGuidance.roadAt(selectedRouteObj,snap)?.name:null;
        showRoadCue(cue,items,snap?.progressMeters,SpeedHumps.section(lng,lat,street));
    }
    function announceControl(turn,speed,glare){
        const h=roadCue,now=Date.now();
        if(!h||TTSVoice.isMuted()||!Number.isFinite(speed)||speed<6||glare>.45||
            spokenControls.has(h.id)||!AlertSettings.allows('road','voice'))return;
        if(h.kind==='bump'){
            if(!SpeedHumps.canSpeak(h,speed,turn?.distanceFromCar,now-lastControlAt,now-lastHumpAt))return;
            const spoken=h.series.filter((item,i)=>!i||!Number.isFinite(turn?.distanceFromCar)||
                item.at-h.at+h.distance<turn.distanceFromCar);
            const message=SpeedHumps.speech(spoken,I18n.getLanguage().startsWith('ko'));
            TTSVoice.speak(message,false,null,0,[],{alertType:'road'});
            for(const item of spoken)spokenControls.add('bump:'+item.lat.toFixed(5)+':'+item.lon.toFixed(5));
            lastHumpAt=now;return;
        }
        if(h.distance>Math.min(180,Math.max(42,speed*2.2))||
            turn?.distanceFromCar<Math.max(120,speed*3.5)||now-lastControlAt<20000||now-lastHumpAt<4500)return;
        // A signal icon is sufficient. Reserve short audio cues for less routine features.
        const text=({stop:['앞에 일시정지 표지가 있습니다.','Stop sign ahead.'],all:['앞에 전 방향 일시정지 표지가 있습니다.','All-way stop ahead.'],
            yield:['앞에 양보 표지가 있습니다.',currentCountryCode?.toUpperCase()==='GB'?'Give way sign ahead.':'Yield sign ahead.'],
            rail:['앞에 철도 건널목이 있습니다.','Rail crossing ahead.'],
            school:['학교 주변입니다. 표지판을 확인하세요.','School area ahead. Check posted signs.'],
            noRed:['적색 신호 회전 제한 표지를 확인하세요.','Check the no turn on red sign.']})[h.kind];
        if(!text)return;
        spokenControls.add(h.id);lastControlAt=now;
        TTSVoice.speak(text[I18n.getLanguage().startsWith('ko')?0:1],false,null,0,[],{alertType:'road'});
    }

    function clearRoadRules() {
        sectionRoad=null;
        nearbyControls=[];
        currentSpeedLimit = null;
        localSign=false;
        isSpeedingWarningActive = false;
        for (const id of ['speed-limit-badge-kr','speed-limit-badge-us','us-stop-sign-badge','road-badge-highway',
            'road-badge-toll','road-badge-tollbooth','speeding-warning-overlay']) document.getElementById(id)?.classList.add('hidden');
        if (isCurrentRoadTunnel) { isCurrentRoadTunnel=false; checkAndUpdateMapTileTheme(); }
    }

    function holdRoadRules() {
        if (!lastSpeedLimitQueryPosition && !speedLimitAbortController) return;
        speedLimitRequestGeneration++;
        speedLimitAbortController?.abort();
        speedLimitAbortController=null;
        lastSpeedLimitQueryPosition=null;
        latestRuleFix=workerSign=null;
        Geocoder.clearNearbyRules?.();
        lastSpeedLimitFetchTime=0;
        clearRoadRules();
    }

    function shouldRefreshRoadRules(now, context) {
        if (!lastSpeedLimitQueryPosition) return true;
        if (window.RouteState && typeof window.RouteState.shouldRefreshRoadRules === 'function') {
            return window.RouteState.shouldRefreshRoadRules(now, {
                lastPosition: lastSpeedLimitQueryPosition,
                lastFetchAt: lastSpeedLimitFetchTime,
                lastSegment: lastSpeedLimitQuerySegment,
                lastHeading: lastSpeedLimitQueryHeading,
                lastRouteKey: lastSpeedLimitQueryRouteKey
            }, {
                lat: context.position.lat,
                lng: context.position.lng,
                segmentIndex: context.segmentIndex,
                heading: context.heading,
                routeKey: context.routeKey
            }, {
                distanceMeters: ShadowRouter.calculateDistanceMeters,
                minMoveMeters: SPEED_LIMIT_MOVE_REFRESH_METERS,
                headingDelta: SPEED_LIMIT_HEADING_REFRESH_DEGREES,
                maxAgeMs: SPEED_LIMIT_MAX_REFRESH_MS
            });
        }
        const movedMeters = ShadowRouter.calculateDistanceMeters(
            lastSpeedLimitQueryPosition.lat, lastSpeedLimitQueryPosition.lng,
            context.position.lat, context.position.lng
        );
        const headingDelta = lastSpeedLimitQueryHeading === null
            ? Infinity
            : Math.abs(((context.heading - lastSpeedLimitQueryHeading + 540) % 360) - 180);
        const segmentChanged = context.segmentIndex !== null && context.segmentIndex !== lastSpeedLimitQuerySegment;
        const ttlExpired = now - lastSpeedLimitFetchTime >= SPEED_LIMIT_MAX_REFRESH_MS;
        return ttlExpired || segmentChanged || movedMeters >= SPEED_LIMIT_MOVE_REFRESH_METERS ||
            headingDelta >= SPEED_LIMIT_HEADING_REFRESH_DEGREES;
    }

    /* COUNTRY-SPECIFIC ROAD SIGN DISPLAY (US MUTCD RECTANGULAR vs KR RED CIRCLE & US STOP SIGN) */
    let localSign=false,latestRuleFix=null,workerSign=null;
    function showSpeedLimit(kmh,country,local=false){
        const visible=Number.isFinite(kmh)&&kmh>0;
        currentSpeedLimit=visible?kmh:null;
        localSign=visible&&local;
        for(const style of ['us','kr']){
            const show=visible&&((country==='US')===(style==='us'));
            const badge=document.getElementById('speed-limit-badge-'+style);
            if(show)hudText(document.getElementById('limit-val-'+style),String(NavigationUnits.speed(kmh)));
            badge?.classList.toggle('hidden',!show);
        }
        if(!visible){
            isSpeedingWarningActive=false;
            document.getElementById('speeding-warning-overlay')?.classList.add('hidden');
        }
    }
    async function updateSpeedLimitDisplay(lat, lng, snap) {
        const now = Date.now();
        const roadContext = getRoadRuleQueryContext(lat, lng, snap);
        if (!roadContext) { holdRoadRules(); return; }
        latestRuleFix={lat,lng,roadContext};
        const localLimit=()=>{
            const {lat,lng,roadContext}=latestRuleFix;
            const country=Geocoder.detectCountry(lat,lng,Geocoder.getCachedCountryCode(lat,lng));
            const graphs=window.RoadPack?.glareGraphs||[];
            const snapshot=workerSign;
            if(snapshot&&Date.now()-snapshot.at<=6000&&
                ShadowRouter.calculateDistanceMeters(lat,lng,snapshot.lat,snapshot.lng)<=5)
                graphs.push({nearbyRules:()=>snapshot.rules});
            const value=Geocoder.localRoadLimit?.(lat,lng,{...roadContext,accuracy:lastProcessedNavigationAccuracy},
                graphs,country);
            showSpeedLimit(value,country,true);
        };
        const needsRefresh = shouldRefreshRoadRules(now, roadContext);
        const requestInFlight = speedLimitAbortController && !speedLimitAbortController.signal.aborted;
        const movedSinceQuery = lastSpeedLimitQueryPosition
            ? ShadowRouter.calculateDistanceMeters(lastSpeedLimitQueryPosition.lat, lastSpeedLimitQueryPosition.lng, lat, lng)
            : Infinity;
        const headingSinceQuery = lastSpeedLimitQueryHeading === null
            ? (roadContext.heading===null?0:Infinity)
            : roadContext.heading===null?Infinity:Math.abs(((roadContext.heading - lastSpeedLimitQueryHeading + 540) % 360) - 180);
        const segmentChanged = roadContext.segmentIndex !== null && roadContext.segmentIndex !== lastSpeedLimitQuerySegment;
        const urgentContextChange = segmentChanged || movedSinceQuery >= SPEED_LIMIT_MOVE_REFRESH_METERS ||
            headingSinceQuery >= SPEED_LIMIT_HEADING_REFRESH_DEGREES ||
            roadContext.routeKey !== lastSpeedLimitQueryRouteKey;
        // Do cadence/spatial checks before touching the active request. A GPS
        // tick must not abort a valid lookup and then return due to throttle.
        if (!needsRefresh&&!urgentContextChange) {
            if(localSign||requestInFlight&&currentSpeedLimit===null)localLimit();
            return;
        }
        if (requestInFlight && now - speedLimitRequestStartedAt < SPEED_LIMIT_MIN_REFRESH_MS && !urgentContextChange) return;
        if (lastSpeedLimitFetchTime && now - lastSpeedLimitFetchTime < SPEED_LIMIT_MIN_REFRESH_MS &&
            !urgentContextChange) return;

        workerSign=null;
        if (segmentChanged || roadContext.routeKey !== lastSpeedLimitQueryRouteKey ||
            headingSinceQuery >= SPEED_LIMIT_HEADING_REFRESH_DEGREES ||
            (roadContext.segmentIndex === null && urgentContextChange)) clearRoadRules();
        if(currentSpeedLimit===null||localSign||movedSinceQuery>=SPEED_LIMIT_MOVE_REFRESH_METERS)localLimit();
        const requestGeneration = ++speedLimitRequestGeneration;
        if (speedLimitAbortController) speedLimitAbortController.abort();
        lastSpeedLimitFetchTime = now;
        speedLimitRequestStartedAt = now;
        lastSpeedLimitQueryPosition = { lat, lng };
        lastSpeedLimitQuerySegment = roadContext.segmentIndex;
        lastSpeedLimitQueryHeading = roadContext.heading;
        lastSpeedLimitQueryRouteKey = roadContext.routeKey;
        const requestController = new AbortController();
        speedLimitAbortController = requestController;
        let authoritative=false;
        if(roadContext.routeKey&&currentSpeedLimit===null&&lastProcessedNavigationAccuracy<=20)
            window.RoadPack?.guidanceRules?.(lat,lng,roadContext.heading,requestController.signal)?.then(rules=>{
                if(!rules?.length||authoritative||requestController.signal.aborted||
                    requestGeneration!==speedLimitRequestGeneration)return;
                workerSign={lat,lng,rules,at:now};
                localLimit();
            },()=>{});

        const stopBadgeUs = document.getElementById('us-stop-sign-badge');

        // Reuse the reverse-geocoder ISO code for this quantized GPS cell.
        // The geocoder resolves and caches it when it is not available, while
        // avoiding reuse of a code from a different country after movement.
        const cachedCountryCode = Geocoder.getCachedCountryCode
            ? Geocoder.getCachedCountryCode(lat, lng)
            : null;
        let roadData;
        try {
            roadData = await Geocoder.fetchCurrentRoadSpeedLimitAndRules(lat, lng, {
                countryCode: cachedCountryCode || undefined,
                signal: requestController.signal,
                rememberRules:true, roadContext
            });
        } catch (error) {
            if (!requestController.signal.aborted && requestGeneration === speedLimitRequestGeneration) {
                // Do not leave a previous road's limit visible after a lookup
                // failure; an unknown limit is safer than a stale one.
                clearRoadRules();
                localLimit();
                DriveExperience.roadRuleAvailability(true);
            }
            return;
        } finally {
            if (speedLimitAbortController === requestController) speedLimitAbortController = null;
        }
        if (requestGeneration !== speedLimitRequestGeneration || requestController.signal.aborted) return;
        authoritative=!roadData.errorCode;
        sectionRoad=roadData.roadName&&!roadData.errorCode?{name:roadData.roadName,lat,lng,at:now}:null;
        nearbyControls=(roadData.controls||[]).map(h=>({...h,at:Date.now()}));
        currentCountry = roadData.country;
        currentCountryCode = roadData.countryCode || cachedCountryCode || currentCountryCode;
        DriveExperience.roadRuleAvailability(!!roadData.errorCode);
        if (roadData.errorCode) {
            clearRoadRules();
            localLimit();
            NavigationUnits.setCountry(currentCountry);
            renderSpeedDisplay();
            return;
        }

        // Nearby OSM road-tunnel tag and automatic theme refresh
        if (isCurrentRoadTunnel !== !!roadData.isTunnel) {
            isCurrentRoadTunnel = !!roadData.isTunnel;
            checkAndUpdateMapTileTheme();
        }

        // Store speed limits internally in km/h; localize only the display.
        NavigationUnits.setCountry(currentCountry);
        renderSpeedDisplay();

        // US STOP Sign Badge Display Control
        if (stopBadgeUs) {
            if (currentCountry === 'US' && !roadData.controls && roadData.isStopSignAhead) {
                stopBadgeUs.classList.remove('hidden');
            } else {
                stopBadgeUs.classList.add('hidden');
            }
        }

        // A complete live response supersedes the graph, including an
        // explicit unknown, conditional zone or ambiguous match.
        showSpeedLimit(Number(roadData.speedLimitKmh??roadData.speedLimit),currentCountry);

        // Highway, toll-road and toll-booth badges from nearby OSM tags
        const badgeHwy = document.getElementById('road-badge-highway');
        const badgeToll = document.getElementById('road-badge-toll');
        const badgeBooth = document.getElementById('road-badge-tollbooth');

        if (badgeHwy) {
            if (roadData.isMotorway) badgeHwy.classList.remove('hidden');
            else badgeHwy.classList.add('hidden');
        }
        if (badgeToll) {
            if (roadData.isToll) badgeToll.classList.remove('hidden');
            else badgeToll.classList.add('hidden');
        }
        if (badgeBooth) {
            if (roadData.isTollBoothAhead) badgeBooth.classList.remove('hidden');
            else badgeBooth.classList.add('hidden');
        }

        // 3-Tier Highway / Toll Entry & Toll Booth Voice Guidance Announcement
        if(!AlertSettings.allows('road','visual'))[badgeToll,badgeHwy,badgeBooth].forEach(b=>b?.classList.add('hidden'));
        if (TTSVoice && typeof TTSVoice.announceRoadEnvironment === 'function') {
            TTSVoice.announceRoadEnvironment(roadData);
        }
    }

    function getPositionSpeedKmh(pos) {
        const coords = pos && pos.coords;
        if (!coords) return 0;
        if (coords.speed !== null && Number.isFinite(Number(coords.speed)) && Number(coords.speed) >= 0) {
            return Number(coords.speed) * 3.6;
        }
        if (!lastGpsPosition || !lastGpsTimestamp || !Number.isFinite(Number(pos.timestamp))) return 0;
        const timeDeltaSec = (Number(pos.timestamp) - Number(lastGpsTimestamp)) / 1000;
        if (timeDeltaSec <= 0.5) return 0;
        const distMeters = ShadowRouter.calculateDistanceMeters(
            lastGpsPosition.lat,
            lastGpsPosition.lng,
            Number(coords.latitude),
            Number(coords.longitude)
        );
        const calcSpeedMps = distMeters / timeDeltaSec;
        return calcSpeedMps < 50 ? calcSpeedMps * 3.6 : 0;
    }

    function updateGpsSpeedometer(pos, snap = null, kmh = getPositionSpeedKmh(pos)) {
        const speedEl = document.getElementById('speed-val');
        if (!speedEl) return;
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        lastDisplaySpeedKmh = kmh;
        NavigationUnits.setCountry(Geocoder.detectCountry(lat, lng, Geocoder.getCachedCountryCode(lat, lng)));
        renderSpeedDisplay();
        updateSpeedLimitDisplay(lat, lng, snap);
        // Speed comparison remains in km/h regardless of the display unit.
        checkSpeedingHazard(kmh);
    }

    function checkSpeedingHazard(currentSpeedKmh) {
        const warningOverlay = document.getElementById('speeding-warning-overlay');
        if(!AlertSettings.allows('speeding','visual')){warningOverlay?.classList.add('hidden');isSpeedingWarningActive=false;return;}
        const isKo = I18n.getLanguage().startsWith('ko');
        const now = Date.now();
        const unitText = currentSpeedUnit;
        const displayLimit = currentSpeedLimit === null ? 0 : NavigationUnits.speed(currentSpeedLimit);

        // Both operands are normalized km/h. Conversion is presentation-only.
        if (currentSpeedLimit !== null && currentSpeedKmh > currentSpeedLimit) {
            if (!isSpeedingWarningActive) {
                isSpeedingWarningActive = true;
                if (warningOverlay) warningOverlay.classList.remove('hidden');
                lastSpeedingAnnounceTime = now;
                TTSVoice.speak(isKo ? `과속 위험! 제한속도 ${displayLimit}${unitText}를 초과했습니다. 속도를 줄이세요.` : `Speed warning! Speed limit is ${displayLimit} ${unitText}. Please reduce speed.`, true, 'speeding');
            } else if (now - lastSpeedingAnnounceTime > 30000) {
                lastSpeedingAnnounceTime = now;
                TTSVoice.speak(isKo ? `속도 경고! 제한속도 ${displayLimit}${unitText} 감속하세요.` : `Speed warning! Please reduce speed below ${displayLimit} ${unitText}.`, true, 'speeding');
            }
        } else if (isSpeedingWarningActive) {
            isSpeedingWarningActive = false;
            if (warningOverlay) warningOverlay.classList.add('hidden');
        }
    }

    function beginTripTiming(navStartTime) {
        forgetBranches();
        recoveryWindow?.stop();recoveryWindow=null;
        movingRecovery.reset();signalPressure.reset();junctionTraffic.reset();displayedLegSeconds=routeClockSeconds=null;departureChecked=false;lastMatchedProgress=null;
        arrivalZone.reset();
        corridorDelay.reset();
        FieldJournal.begin(isFreeDriveMode?null:selectedRouteObj,isFreeDriveMode?'free':currentMode,
            isFreeDriveMode?null:{request:'departure',stage:routeData?.analysisPhase||'ready'});
        if(!isFreeDriveMode&&flatRouteFrame)traceFlatMap();
        if(!isFreeDriveMode&&FieldJournal.running()&&selectedRouteObj)
            FieldJournal.trace('change','signal-coverage',{...RoadControls.coverage(selectedRouteObj),phase:'departure'});
        if(!isFreeDriveMode)FieldJournal.trace('candidates',routeData,currentMode,routeBudget,selectedRouteObj,'departure',validationQuote);
        const navStartDistanceMeters = selectedRouteObj ? (selectedRouteObj.distanceMeters || 0) : 0;
        navigationSessionStartedAt = navStartTime;
        startRouteEta(selectedRouteObj);
        if (!isFreeDriveMode) DriveArchive.record('trip-start', {id:navStartTime,predictedDurationSec:selectedRouteObj?etaQuote(selectedRouteObj,tripEta).seconds:null,baseDurationSec:selectedRouteObj?.durationSec,
            solar:JourneyPolicy.solarTradeoff(routeData?.routes?.fastest, selectedRouteObj)});
        navigationSessionStartDistanceMeters = navStartDistanceMeters;
    }

    function handleDestinationArrival(navStartTime, navStartDistanceMeters) {
        journeyControls?.invalidate();
        try{etaLearning.finish(selectedRouteObj,true);renderEtaSettings();}catch{renderEtaSettings(true);}
        tripEta=null;
        DriveArchive.record('trip-end', {id:navigationSessionStartedAt,arrived:true});
        // Finish route guidance in place. The existing GPS watch, foreground
        // service, screen lock, compass preference and PiP session stay live.
        completedStop = {end: currentEnd, name: destinationName};
        isFreeDriveMode = true;
        clearActiveNavigationSession();
        NativeNavigation.clear(true);
        refreshDrivingFocus();
        const isKo = I18n.getLanguage().startsWith('ko');

        const durTotalMin = Math.max(1, Math.round((Date.now() - (navStartTime || Date.now())) / 60000));

        const destNameEl = document.getElementById('arrival-dest-name');
        if (destNameEl) destNameEl.innerText = destinationName || (isKo ? "목적지" : "Destination");

        const timeValEl = document.getElementById('arrival-val-time');
        if (timeValEl) timeValEl.innerText = `${durTotalMin} ${isKo ? '분' : 'min'}`;

        const distValEl = document.getElementById('arrival-val-dist');
        setDistanceLabel(distValEl, navStartDistanceMeters || 0, true);

        const modeValEl = document.getElementById('arrival-val-mode');
        if (modeValEl) {
            if (currentMode === 'glareFree') modeValEl.innerText = isKo ? "눈부심 최소화 우선" : "Less glare preferred";
            else if (currentMode === 'shade') modeValEl.innerText = isKo ? "그늘·구조물 우선" : "Shade Priority";
            else modeValEl.innerText = currentMode === 'simple' ? (isKo ? '편한 경로' : 'Easier driving') : (isKo ? "최단 시간" : "Fastest");
        }

        NaviUI.trip(selectedRouteObj, routeData, currentMode, routeBudget);
        navigationSessionRouteId = null;
        navigationSessionRouteGeometry = null;
        navigationRouteNeedsReliableOrigin = false;
        gpsOriginReroutePending = false;
        navigationSessionStartedAt = Date.now();
        navigationSessionStartDistanceMeters = 0;
        clearRouteFromMap();
        DriveExperience.arrival(false, 0, null, null);
        updateTurnBannerText(null, 0, true);
        setFreeDriveUi(true);
        journeyControls?.arrival();
        journeyControls?.render();
        recenterMapToVehicle();
        const next=journeyControls?.nextAfterArrival();
        if(!next)detours.reset();
        const arrivalPrompt=next ? (isKo?'경유지에 도착했습니다. 다음 경유지 안내를 선택하세요.':'Arrived at stop. Choose Next stop to continue.') :
            (isKo?'목적지 부근에 도착했습니다. 자유 주행을 계속합니다.':'You have arrived. Continuing in free drive.');
        FieldJournal.trace('add','arrival-prompt',{},{text:arrivalPrompt});
        FieldJournal.finish('arrived');
        TTSVoice.speak(arrivalPrompt,true,null,3);
    }

    async function toggleLiveGpsNavigation(options = {}) {
        if (navigationTransitionPending) return;
        dismissDeparture();
        const transitionGeneration = ++navigationTransitionGeneration;
        setNavigationTransitionPending(true);
        try {
            return await performLiveGpsNavigationToggle(options);
        } finally {
            if (transitionGeneration === navigationTransitionGeneration) {
                setNavigationTransitionPending(false);
            }
        }
    }

    async function performLiveGpsNavigationToggle(options = {}) {
        const btn = document.getElementById('live-gps-nav-btn');
        const directMapBtn = document.getElementById('btn-map-start-nav');
        const isKo = I18n.getLanguage().startsWith('ko');
        const requestedFreeDrive = options.freeDrive === true;
        const automaticallyDetectedFreeDrive = requestedFreeDrive && options.automatic === true;

        if (isLiveNavActive) {
            const wasFreeDrive = isFreeDriveMode;
            journeyControls?.invalidate();
            DriveArchive.record('trip-end', {id:navigationSessionStartedAt,arrived:false});
            FieldJournal.finish('stopped');
            detours.reset();
            etaLearning.cancel();tripEta=null;
            stopGpsWatch();
            stopQuoteCancel?.();driveBand='road';
            cancelPlaceSearch();
            isLiveNavActive = false;
            NativeNavigation.clear(true);
            isFreeDriveMode = false;
            refreshDrivingFocus();
            setLiveNavigationMapMode(false);
            setFreeDriveUi(false);
            const serviceStop = window.PipController?.setNavigationActive(false);
            recenterMapToVehicle();

            // Completely clear route lines, destination markers, and turn banner from map
            clearRouteFromMap();

            if (btn) {
                btn.innerHTML = `<i class="fa-solid fa-location-arrow"></i> ${I18n.getText('liveNavStart')}`;
                btn.classList.remove('active', 'reroute-mode');
            }
            if (directMapBtn) {
                directMapBtn.innerHTML = `<i class="fa-solid fa-play"></i> ${I18n.getText('mapStartNav')}`;
                directMapBtn.classList.remove('active', 'reroute-mode');
            }
            updateDrawerPrimaryActionButton();
            disableKeepAwake();
            temporaryStop.reset();
            navigationSessionArrived = true;
            if (!options.preserveTrip) clearActiveNavigationSession();
            else { JourneyUI.junction(null,null,false); recentDelay.reset(); }
            liveDestinationBackup = null;
            navigationSessionRouteId = null;
            navigationSessionRouteGeometry = null;
            navigationRouteNeedsReliableOrigin = false;
            gpsOriginReroutePending = false;
            window.__solarlessProcessNavigationPosition = null;
            compassModeUserOverride = false;
            setCompassMode('north-up');
            autoFreeDriveSuppressedUntil = wasFreeDrive
                ? Date.now() + AUTO_FREE_DRIVE_MANUAL_STOP_COOLDOWN_MS : 0;
            schedulePassiveDrivingDetection(wasFreeDrive ? AUTO_FREE_DRIVE_MANUAL_STOP_COOLDOWN_MS : 0);
            TTSVoice.speak(wasFreeDrive
                ? (isKo ? '자유 주행을 종료합니다.' : 'Ending free drive.')
                : (isKo ? '안내를 종료합니다.' : 'Ending navigation guidance.'));
            if (options.forUpdate) await serviceStop;
            return;
        }

        if (!requestedFreeDrive && !isCurrentRouteReady()) {
            // The direct/live guidance buttons can be pressed while the first
            // GPS fix is still pending. Route-start owns that wait and will
            // calculate the road route once coordinates arrive; do not show a
            // misleading “navigation disabled”/permission-style alert.
            if (currentEnd && !currentStart) {
                startNavigationFlow();
                return;
            }
            const isKo = I18n.getLanguage().startsWith('ko');
            alert(isKo
                ? '새 출발지·목적지의 실제 도로 경로 계산이 끝날 때까지 내비게이션을 시작할 수 없습니다.'
                : 'Navigation is disabled until a verified road route for the current origin and destination is ready.');
            return;
        }

        if (!requestedFreeDrive && !currentEnd) {
            alert(isKo ? "목적지를 먼저 선택해 주세요." : "Please select a destination first.");
            openSearchModal();
            return;
        }

        if (!navigator.geolocation) {
            alert("Geolocation is not supported on this device.");
            return;
        }

        stopPassiveDrivingDetection();
        cancelPlaceSearch();
        isLiveNavActive = true;
        updateRoutePreviewStatus();
        isFreeDriveMode = requestedFreeDrive;
        if(!requestedFreeDrive&&routeData?.routes?.fastest&&selectedRouteObj){
            const base=JourneyUpgrades.seconds(routeData.routes.fastest);
            const plan=TripTools.get();
            const pending=plan&&TripTools.same(plan.current.coords,currentEnd)?plan.pending.length:0;
            detours.start(DetourPolicy.recommend(budgetSetting,tripSeconds(base)),JourneyUpgrades.seconds(selectedRouteObj)-base,pending);
        }
        refreshDrivingFocus();
        if (isFreeDriveMode) NativeNavigation.clear(true);
        setFreeDriveUi(isFreeDriveMode);
        setLiveNavigationMapMode(true);
        // Planning/preview stays north-up. Once a valid movement heading is
        // available, guidance switches to heading-up; manual compass changes
        // remain respected after this point.
        if (!compassModeUserOverride) {
            setCompassMode(hasValidGpsHeading ? 'heading-up' : 'north-up');
        } else {
            setCompassMode(compassMode);
        }
        if (window.PipController) {
            try {
                const nativeState = await window.PipController.setNavigationActive(true);
                if (nativeState && nativeState.locationServiceStarted === false) {
                    showApiNotice(isKo
                        ? 'Android 백그라운드 위치 서비스는 시작되지 않았습니다. 앱을 열어 둔 동안 WebView GPS로 안내합니다.'
                        : 'Android background location service did not start. Guidance will use WebView GPS while the app remains open.');
                }
            } catch (error) {
                showApiNotice(isKo
                    ? 'Android 위치 서비스 상태를 확인하지 못했습니다. 앱을 열어 둔 상태에서 안내를 계속합니다.'
                    : 'Android location service status is unavailable. Guidance will continue while the app remains open.');
            }
        }
        if (window.DebugLogger) window.DebugLogger.log('navigation-start', { pipAutoEnter: window.PipController && window.PipController.getAutoEnter ? window.PipController.getAutoEnter() : false });
        recenterMapToVehicle();

        const navStartTime = Date.now();
        beginTripTiming(navStartTime);
        glareTracker?.reset();
        lastReliableFixAt = 0;
        routingUnavailable = false;
        navigationSessionArrived = false;
        if (!isFreeDriveMode) saveActiveNavigationSession();
        precisionReroutePending = false;
        precisionRerouteCooldownUntil = 0;
        lastRerouteTime = 0;
        navigationConsecutiveOffRouteCount = 0;
        lastPrecisionSwitchRouteId = null;
        lastProcessedNavigationTimestamp = 0;
        lastVehicleTargetTimestamp = 0;
        observedVehicleSampleIntervalMs = 250;
        lastVehicleRenderAt = 0;
        lastVehicleMapPanAt = 0;
        // Anchor GPS validation to the verified route origin. This prevents
        // the first indoor/network watch fix from teleporting guidance to a
        // nearby block before there is a prior watch sample to compare.
        lastProcessedNavigationPosition = !isFreeDriveMode && currentStart && Number.isFinite(Number(currentStart.lat)) && Number.isFinite(Number(currentStart.lng))
            ? { lat: Number(currentStart.lat), lng: Number(currentStart.lng) }
            : null;
        lastProcessedNavigationTimestamp = isFreeDriveMode ? 0 : Date.now();
        lastProcessedNavigationAccuracy = currentStart && Number(currentStart.accuracy) > 0
            ? Number(currentStart.accuracy)
            : 50;
        navigationRouteNeedsReliableOrigin = !isFreeDriveMode && (verifiedRouteOriginProvisional ||
            (window.RouteState && typeof window.RouteState.isProvisionalRouteOrigin === 'function'
                ? window.RouteState.isProvisionalRouteOrigin(currentStart, Date.now())
                : Number(currentStart && currentStart.accuracy) > 50));
        gpsOriginReroutePending = false;
        navigationSessionRouteId = getRouteGeometryIdentity(selectedRouteObj);
        navigationSessionRouteGeometry = selectedRouteObj && selectedRouteObj.analyzed && Array.isArray(selectedRouteObj.analyzed.coordinates)
            ? selectedRouteObj.analyzed.coordinates.map(point => [Number(point[0]), Number(point[1])]) : null;
        resetNavigationRouteProgress(selectedRouteObj);
        if (window.DebugLogger) window.DebugLogger.log('route-frozen-for-navigation', { routeId: navigationSessionRouteId || 'geometry-session' });

        if (btn) {
            btn.innerHTML = `<i class="fa-solid fa-square"></i> ${isFreeDriveMode
                ? (isKo ? '자유 주행 종료' : 'Stop free drive')
                : I18n.getText('liveNavStop')}`;
            btn.classList.add('active');
            btn.classList.remove('reroute-mode', 'free-drive-entry');
        }
        if (directMapBtn) {
            directMapBtn.innerHTML = `<i class="fa-solid fa-square"></i> ${isFreeDriveMode
                ? (isKo ? '자유 주행 종료' : 'Stop free drive')
                : I18n.getText('mapStopNav')}`;
            directMapBtn.classList.add('active');
            directMapBtn.classList.remove('reroute-mode');
        }

        const banner = document.getElementById('mobile-turn-banner');
        if (banner) banner.classList.add('active');

        if (isFreeDriveMode) {
            const bannerIcon = document.getElementById('banner-turn-icon');
            const bannerDistance = document.getElementById('banner-dist');
            const bannerDescription = document.getElementById('banner-desc');
            if (bannerIcon) bannerIcon.innerHTML = '<i class="fa-solid fa-gauge-high"></i>';
            if (bannerDistance) bannerDistance.textContent = isKo ? '자유 주행' : 'Free drive';
            if (bannerDescription) bannerDescription.textContent = isKo
                ? '목적지 없이 현재 위치와 주행 정보를 표시합니다.'
                : 'Showing your live position and driving information without a destination.';
        }

        if (navigationRouteNeedsReliableOrigin) {
            // A coarse/stale fix may be used to keep startup responsive, but
            // never draw that provisional road geometry as trusted guidance.
            if (activeRoutePolylineGroup) activeRoutePolylineGroup.clearLayers();
            clearRemainingPath();
            updateVehicleMarkerPosition(currentStart.lat, currentStart.lng, currentHeading, 0, { snapToRoute: false });
            renderProvisionalGuidanceBanner();
        }

        enableKeepAwake();

        setSidebarOpen(false);

        // Dynamically announce exact selected route mode ("최단 시간 경로", "눈부심 방지 역광 회피 경로", "그늘 우선 경로")
        TTSVoice.speak(isFreeDriveMode
            ? (automaticallyDetectedFreeDrive
                ? (isKo ? '차량 이동을 감지해 자유 주행을 시작합니다.' : 'Driving detected. Starting free drive.')
                : (isKo ? '자유 주행을 시작합니다.' : 'Starting free drive.'))
            : options.comparison ? (isKo?'선택한 경로로 안내를 시작합니다.':'Starting guidance on the selected route.')
                : getRouteAnnouncementText(currentMode, false));
        if (automaticallyDetectedFreeDrive) {
            showApiNotice(isKo
                ? '차량 이동이 연속 확인되어 자유 주행을 자동으로 시작했습니다.'
                : 'Free drive started automatically after continuous vehicle movement was detected.');
        }

        // WebView geolocation and the Android foreground service feed the same
        // navigation pipeline. The active callback below returns immediately
        // after this function so arrival, reroute, turn, speed, and hazard
        // logic cannot diverge between providers.
        function processNavigationPosition(position, source = 'web-watch') {
            if (!isLiveNavActive || navigationSessionArrived || !position || !position.coords) return true;
            const receivedAt=Date.now();
            const coords = position.coords;
            const lat = Number(coords.latitude);
            const lng = Number(coords.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return true;
            const timestamp = Number(position.timestamp) > 0 ? Number(position.timestamp) : Date.now();
            const accuracy = Number(coords.accuracy);
            const activeGeometry = selectedRouteObj && selectedRouteObj.analyzed && selectedRouteObj.analyzed.coordinates;
            if (driveRecorder.active) driveRecorder.add({ lat, lng, timestamp, receivedAt: Date.now(), accuracy,
                reportedSpeedKmh: getPositionSpeedKmh(position), online: navigator.onLine !== false || RoadPack.hasRoads,
                heading: coords.heading,
                batteryPercent: runtimeHealth?.batteryPercent, batteryTemperatureC: runtimeHealth?.batteryTemperatureC,
                thermalStatus: runtimeHealth?.thermalStatus, batterySaver: isBatterySaverActive,
                pending: !!pendingRouteRequestKey, routeId: navigationSessionRouteId,
                distanceMeters: activeGeometry ? ShadowRouter.distanceToRoute(lat, lng, activeGeometry) : null });
            const ageMs = Math.max(0, Date.now() - timestamp);
            const sourceName = String(source || 'web-watch');
            const incomingNativeGps = /^native-.*gps/i.test(sourceName);
            const previousNativeGps = /^native-.*gps/i.test(String(gpsLastFixSource || ''));
            // Android can deliver the foreground-service GPS fix and the
            // WebView/network fix for the same moment. Prefer fresh hardware
            // GPS so the marker does not oscillate between two providers.
            if (!incomingNativeGps && previousNativeGps && !drivingFixRejected && Date.now() - gpsLastFixAt < (lastProcessedNavigationAccuracy<=25?4000:1200)) {
                if (window.DebugLogger) window.DebugLogger.log('gps-secondary-provider-ignored', { source });
                return true;
            }
            // A delayed provider copy must not cancel a newer, verified turn.
            const reference=routeReference();
            const confirming=reference || navigationRouteProgress.recovering;
            if (ageMs > 2 * 60 * 1000 || timestamp + 1000 < lastProcessedNavigationTimestamp ||
                (confirming && (timestamp<=lastProcessedNavigationTimestamp || ageMs>NavigationGuidance.SIGNAL_GAP_MS || timestamp>Date.now()+2000))) {
                if (window.DebugLogger) window.DebugLogger.log('gps-stale-ignored', { source, ageMs });
                return true;
            }
            const distanceFromLast = lastProcessedNavigationPosition
                ? ShadowRouter.calculateDistanceMeters(lastProcessedNavigationPosition.lat, lastProcessedNavigationPosition.lng, lat, lng)
                : Infinity;
            const incomingAccuracy = Number.isFinite(accuracy) && accuracy > 0 ? accuracy : Infinity;
            if(confirming && navigationRouteProgress.pending && incomingAccuracy<=35 &&
                timestamp-navigationRouteProgress.pending.timestamp<NavigationGuidance.CONFIRM_MS)return true;
            const sameFix = distanceFromLast <= 3 && Math.abs(timestamp - lastProcessedNavigationTimestamp) <= NAVIGATION_LOCATION_DEDUPE_WINDOW_MS;
            const confirmationDue=navigationRouteProgress.recovering &&
                timestamp-lastProcessedNavigationTimestamp>=NavigationGuidance.CONFIRM_MS;
            if (sameFix && !confirmationDue) {
                const improvesAccuracy = incomingAccuracy + 0.5 < lastProcessedNavigationAccuracy;
                const sourcePriority = String(source).startsWith('native') ? 2 : 1;
                const priorSourcePriority = String(gpsLastFixSource).startsWith('native') ? 2 : 1;
                if (!improvesAccuracy && (timestamp <= lastProcessedNavigationTimestamp || sourcePriority <= priorSourcePriority)) {
                    if(incomingNativeGps){
                        gpsSources.observe({source:sourceName,timestamp,accuracy:incomingAccuracy,accepted:!drivingFixRejected&&lastReliableFixAt>0&&timestamp-lastReliableFixAt<=1500},Date.now());
                        syncGpsSources();
                    }
                    if (window.DebugLogger) window.DebugLogger.log('gps-duplicate-ignored', { source, distanceMeters: Math.round(distanceFromLast) });
                    return true;
                }
            }
            const normalized = { coords: { ...coords, latitude: lat, longitude: lng, accuracy:coords.accuracy, speed:coords.speed, heading:coords.heading }, timestamp };
            const rawSpeedKmh = getPositionSpeedKmh(normalized);
            const previousForValidation = navigationRouteNeedsReliableOrigin ? null :
                (lastProcessedNavigationPosition && {
                    ...lastProcessedNavigationPosition,
                    timestamp: lastProcessedNavigationTimestamp,
                    accuracy: lastProcessedNavigationAccuracy
                });
            const fixEvaluation = window.RouteState && typeof window.RouteState.evaluateNavigationFix === 'function'
                ? window.RouteState.evaluateNavigationFix(
                    previousForValidation,
                    { lat, lng, timestamp, accuracy: incomingAccuracy, reportedSpeedKmh: rawSpeedKmh },
                    ShadowRouter.calculateDistanceMeters,
                    { nowMs: Date.now(), maxAccuracyMeters:confirming?35:50 }
                )
                : { accepted: true };
            gpsSources.observe({source:sourceName,timestamp,accuracy:incomingAccuracy,accepted:fixEvaluation.accepted},Date.now());
            syncGpsSources();
            if (!fixEvaluation.accepted) {
                drivingFixRejected=true;forgetBranches();syncDrivingView();
                offRouteEvidence = { lastAttempt: offRouteEvidence.lastAttempt, confirmed:offRouteEvidence.confirmed,
                    decisionAt:offRouteEvidence.decisionAt,
                    attemptLat:offRouteEvidence.attemptLat,attemptLng:offRouteEvidence.attemptLng,repeats:offRouteEvidence.repeats };
                navigationRouteProgress.fork=null;
                if(confirming) {
                    navigationRouteProgress.recovering=true;
                    navigationRouteProgress.pending=null;
                    retainGuidance();
                }
                // Still show the receiver's uncertainty, but do not move the
                // vehicle, alter route progress, announce arrival, or reroute
                // from a low-confidence indoor/network position.
                gpsLastFixSource = source || 'web-watch';
                gpsLastFixAt = timestamp;
                updateGpsAccuracyCircle(lat, lng, accuracy);
                navigationConsecutiveOffRouteCount = 0;
                syncGpsControl();
                if (window.DebugLogger) window.DebugLogger.log('gps-fix-rejected', {
                    source,
                    reason: fixEvaluation.reason,
                    accuracy: Number.isFinite(incomingAccuracy) ? incomingAccuracy : null,
                    distanceMeters: Number.isFinite(fixEvaluation.distanceMeters) ? Math.round(fixEvaluation.distanceMeters) : null
                });
                return true;
            }
            const hasHwHeading = coords.heading !== null && coords.heading !== undefined && Number.isFinite(Number(coords.heading)) && Number(coords.heading) >= 0;
            lastReliableFixAt = timestamp;
            lastNavigationSpeedKmh = rawSpeedKmh;
            observeUpdateMotion(normalized);
            drivingFixRejected=false;
            if (hasHwHeading) hasValidGpsHeading = true;
            if (hasHwHeading && !isUserMapPanning && !compassModeUserOverride && compassMode === 'north-up') setCompassMode('heading-up');
            applyGpsFix(normalized, source);

            let heading = currentHeading;
            if (!lastStableMovingGps) {
                lastStableMovingGps = { lat, lng };
                if (hasHwHeading) { heading = Number(coords.heading); stableGpsHeading = heading; }
            } else {
                const distMoved = ShadowRouter.calculateDistanceMeters(lastStableMovingGps.lat, lastStableMovingGps.lng, lat, lng);
                if (rawSpeedKmh < 3.5 && distMoved < 4.5) heading = stableGpsHeading || currentHeading;
                else {
                    if (hasHwHeading && rawSpeedKmh > 2.0) heading = Number(coords.heading);
                    else if (distMoved >= 3.0) heading = ShadowRouter.calculateBearing(lastStableMovingGps.lat, lastStableMovingGps.lng, lat, lng);
                    stableGpsHeading = heading;
                    lastStableMovingGps = { lat, lng };
                }
            }
            currentHeading = heading;
            movingRecovery.observe({at:timestamp,lat,lng,accuracy:incomingAccuracy,speed:rawSpeedKmh,
                heading:hasHwHeading||hasValidGpsHeading?heading:null});
            lastGpsPosition = { lat, lng };
            lastGpsTimestamp = timestamp;
            lastProcessedNavigationTimestamp = timestamp;
            lastProcessedNavigationPosition = { lat, lng };
            lastProcessedNavigationAccuracy = incomingAccuracy;

            const activeNavigationCoords = selectedRouteObj && selectedRouteObj.analyzed &&
                Array.isArray(selectedRouteObj.analyzed.coordinates)
                ? selectedRouteObj.analyzed.coordinates : null;
            const navigationSnap = !navigationRouteNeedsReliableOrigin && activeNavigationCoords && activeNavigationCoords.length > 1
                ? snapNavigationPosition(lat, lng, heading, selectedRouteObj)
                : null;
            if(navigationSnap&&FieldJournal.running()){
                navigationSnap.receivedAt=receivedAt;
                navigationSnap.matchedAt=Date.now();
            }
            if(!temporaryStop.status().held)approachControls(lat,lng,heading,rawSpeedKmh,navigationSnap,timestamp);
            updateGpsSpeedometer(normalized,navigationSnap,rawSpeedKmh);
            if (!isFreeDriveMode && !navigationSnap?.isSnapped) holdLiveGlare();
            const markerOptions = navigationSnap
                ? { knownSnap: navigationSnap, sampleTimestampMs: timestamp }
                : { snapToRoute: false, sampleTimestampMs: timestamp };
            const recordedSegment = driveRecorder.active && navigationSnap?.isSnapped && currentGlareSegments(selectedRouteObj,navigationSnap)[navigationSnap.segmentIndex];
            if (FieldJournal.running()) {
                const blocked=!!(navigationRouteNeedsReliableOrigin||liveDestinationBackup||offRouteRecoveryController||offRouteEvidence.confirmed);
                FieldJournal.sample({at:timestamp,lat,lng,speed:rawSpeedKmh,accuracy:incomingAccuracy,heading,
                    sign:{value:currentSpeedLimit===null?null:NavigationUnits.speed(currentSpeedLimit),
                        unit:NavigationUnits.speedUnit(),source:currentSpeedLimit===null?'unknown':localSign?'local':'network',
                        pending:!!speedLimitAbortController&&!speedLimitAbortController.signal.aborted},
                    altitude:coords.altitude,altitudeAccuracy:coords.altitudeAccuracy,
                    route:isFreeDriveMode?null:selectedRouteObj,snap:navigationSnap,mode:currentMode,blocked,
                    paused:temporaryStop.status().held,pauseReason:temporaryStop.status().reason});
            }
            if (navigationSnap) driveRecorder.annotate(timestamp, {
                snapReason: navigationSnap.reason, snapped: navigationSnap.isSnapped,
                progressMeters: navigationSnap.progressMeters,
                nearbyRoad: navigationRouteProgress.nearby?.status,
                nearbyWay: navigationRouteProgress.nearby?.way,
                glarePrediction: recordedSegment ? {...RoutePresentation.assessment(recordedSegment),
                    computedAt:selectedRouteObj.glareSnapshot?.at,occlusionRatio:recordedSegment.occlusionRatio,
                    evidenceKnown:recordedSegment.irradiance?.model==='OPEN_METEO_FORECAST'&&Number.isFinite(recordedSegment.occlusionRatio),
                    sunAltitude:evidenceSunAltitude(recordedSegment,lat,lng),
                    roadHeading:recordedSegment.heading,passTime:recordedSegment.passTime,dni:recordedSegment.irradiance?.dni,
                    occlusionAt:recordedSegment.occlusionAt,weatherModel:recordedSegment.irradiance?.model||null,shadeState:recordedSegment.shadeState||null} : null,
                oppositeDirection: navigationSnap.reason === 'opposite-direction'
            });

            if (navigationRouteNeedsReliableOrigin) {
                // The first reliable fix after a coarse/stale start becomes
                // the authoritative origin immediately. Keep the marker at
                // raw GPS and suppress provisional turn guidance until OSRM
                // returns a forward replacement from this position.
                updateVehicleMarkerPosition(lat, lng, heading, rawSpeedKmh, markerOptions);
                const now = Date.now();
                if (!gpsOriginReroutePending && now - lastRerouteTime >= 8000) {
                    gpsOriginReroutePending = true;
                    lastRerouteTime = now;
                    updateRoute(true, { reason: 'gps-origin-refinement' })
                        .catch(() => { gpsOriginReroutePending = false; });
                }
                return true;
            }

            if (liveDestinationBackup) {
                NativeNavigation.clear();
                // The old polyline may remain as visual context while OSRM is
                // pending, but it belongs to the previous destination. Do not
                // announce its turns or arrival after the user has confirmed
                // a different destination.
                updateVehicleMarkerPosition(lat, lng, heading, rawSpeedKmh, {
                    snapToRoute: false,
                    sampleTimestampMs: timestamp
                });
                return true;
            }

            if(recoveryWindow?.active&&offRouteRecoveryController)void recoveryWindow.tick();
            if(offRouteRecoveryController && !offRouteRecoveryController.signal.aborted){
                updateVehicleMarkerPosition(lat,lng,heading,rawSpeedKmh,{snapToRoute:false,sampleTimestampMs:timestamp});
                return true;
            }
            if (selectedRouteObj && !isFreeDriveMode) syncNativeRoute();
            if (Date.now() - lastSessionCheckpointAt >= 30000) saveActiveNavigationSession();
            if(temporaryStop.status().held){
                syncGpsControl();
                if(document.getElementById('mobile-turn-banner').dataset.hold!=='stop')showGuidanceHold('stop');
                updateVehicleMarkerPosition(lat,lng,heading,rawSpeedKmh,markerOptions);
                return true;
            }
            const roadDestination = getActiveRoadDestination();
            if (roadDestination) {
                const distToDest = ShadowRouter.calculateDistanceMeters(lat, lng, roadDestination.lat, roadDestination.lng);
                const routeCoords = selectedRouteObj && selectedRouteObj.analyzed && selectedRouteObj.analyzed.coordinates
                    ? selectedRouteObj.analyzed.coordinates : navigationSessionRouteGeometry;
                const remaining = navigationSnap && Number.isFinite(navigationSnap.remainingMeters)
                    ? navigationSnap.remainingMeters : (routeCoords && navigationSnap
                        ? ShadowRouter.calculateRemainingRouteDistance(lat, lng, routeCoords, navigationSnap.segmentIndex) : Infinity);
                arrivalZone.observe(Date.now(),distToDest,remaining,incomingAccuracy,rawSpeedKmh,navigationSnap?.isSnapped);
                if (navigationSnap && navigationSnap.isSnapped && RouteState.canConfirmArrival(distToDest, remaining, incomingAccuracy, rawSpeedKmh,
                    remaining<=65&&selectedRouteObj?NavigationGuidance.model(selectedRouteObj).maneuvers
                        .filter(m=>m.progressMeters>navigationSnap.progressMeters)
                        .map(m=>({...m,distanceFromCar:m.progressMeters-navigationSnap.progressMeters})):[])) {
                    updateVehicleMarkerPosition(lat, lng, heading, rawSpeedKmh, { snapToRoute: false, sampleTimestampMs: timestamp });
                    handleDestinationArrival(navigationSessionStartedAt, navigationSessionStartDistanceMeters);
                    return true;
                }
            }
            if (activeNavigationCoords) {
                if(!reference || navigationSnap?.isSnapped){
                    driveBand=DriveAssist.band(driveBand,rawSpeedKmh);
                    DriveExperience.moving(drivingFocus&&window.innerHeight<=740&&rawSpeedKmh>5);
                }
                const holding=holdingPosition(navigationSnap);
                const status=document.getElementById('route-preview-status');
                if(holding&&!isPipMode&&!routeReference()){
                    status.dataset.routeHold='1';status.hidden=false;
                    status.textContent=I18n.getLanguage().startsWith('ko')?'도로 위치 확인 중':'Checking road position';
                }else if(status.dataset.routeHold){delete status.dataset.routeHold;status.hidden=true;}
                const offRouteDist = navigationSnap && Number.isFinite(Number(navigationSnap.rawDistanceMeters))
                    ? Number(navigationSnap.rawDistanceMeters)
                    : ShadowRouter.distanceToRoute(lat, lng, activeNavigationCoords);
                const now = Date.now();
                const upcoming=navigationSnap?.isSnapped?NavigationGuidance.next(selectedRouteObj,navigationSnap):null;
                if(isRealTimeMode&&!holding&&navigationSnap?.isSnapped&&etaLearning.enabled)
                    TurnEffort.observe(upcoming,{at:timestamp,accuracy:incomingAccuracy},navigationSessionStartedAt);
                const choice=upcoming?.distanceFromCar<=65?JunctionPreview.choice(NavigationGuidance.model(selectedRouteObj),upcoming):null;
                navigationRouteProgress.fork=RouteState.observeFork(navigationRouteProgress.fork,choice,{
                    timestamp,lat,lng,accuracy:incomingAccuracy,speedKmh:rawSpeedKmh,distanceMeters:offRouteDist,
                    matched:!!navigationSnap?.isSnapped,uncertain:holding,heading:hasHwHeading?Number(coords.heading):null,
                    followsRouteCourse:navigationSnap?.followsRouteCourse
                });
                if(navigationSnap?.isSnapped&&Number.isFinite(navigationSnap.progressMeters)){
                    lastMatchedProgress=navigationSnap.progressMeters;
                    if(lastMatchedProgress>100)departureChecked=true;
                }
                const branch=navigationRouteProgress.branch=RouteState.observeDeparture(navigationRouteProgress.branch,{
                    at:timestamp,lat,lng,speed:rawSpeedKmh,accuracy:incomingAccuracy,offset:offRouteDist,
                    heading:hasHwHeading?Number(coords.heading):null,roadHeading:navigationSnap?.roadHeading,
                    aligned:navigationSnap?.followsRouteCourse,hold:holding||upcoming?.distanceFromCar<=65||
                        now-timestamp>4000||temporaryStop.status().held});
                const departureConflict=!departureChecked&&!holding&&now-navigationSessionStartedAt<90000&&
                    movingRecovery.departureConflict(activeNavigationCoords,now);
                if(departureConflict)departureChecked=true;
                const decisionAt=offRouteEvidence.decisionAt;
                offRouteEvidence = RouteState.evaluateOffRoute(offRouteEvidence, {
                    timestamp: now, distanceMeters: offRouteDist, accuracy: incomingAccuracy, lat, lng, speedKmh:rawSpeedKmh,
                    matchReason:navigationSnap?.reason,fixAt:timestamp,heading:hasHwHeading?Number(coords.heading):null,
                    forkConfirmed:departureConflict||branch?.confirmed||navigationRouteProgress.fork?.confirmed,
                    oppositeDirection: navigationSnap && navigationSnap.reason === 'opposite-direction',
                    uncertain: holding,
                    // A verified route can still have optional analysis in flight.
                    // Only an uncommitted replacement must block a new recovery.
                    online: navigator.onLine !== false || RoadPack.hasRoads, pending: !!pendingRouteRequestKey||arrivalZone.holding(now)
                });
                // Keep the clock through a held/re-anchored diversion. It is
                // diagnostic only and never contributes to the evidence score.
                if(offRouteEvidence.confirmed)offRouteEvidence.decisionAt=decisionAt??now;
                prepareRecovery(now,activeNavigationCoords,lastMatchedProgress,offRouteDist,upcoming?.distanceFromCar);
                if(recoveryWindow?.active&&!offRouteEvidence.shouldReroute)void recoveryWindow.tick();
                if(arrivalZone.near(now))FieldJournal.trace('change','arrival-zone',{
                    holding:arrivalZone.holding(now)&&!!offRouteEvidence.confirmed,reroute:!!offRouteEvidence.shouldReroute});
                FieldJournal.trace('change','route-match',{confirmed:!!offRouteEvidence.confirmed,reroute:!!offRouteEvidence.shouldReroute});
                if(!holding&&navigationSnap?.isSnapped&&!offRouteEvidence.confirmed&&incomingAccuracy<=20)
                    RoadPack.auto?.advance(navigationSnap.progressMeters);
                if(recoveryTraffic&&!holding&&!offRouteEvidence.confirmed)applyRecoveryTraffic();
                if (offRouteEvidence.confirmed) navigationRouteProgress.reference=null;
                if (offRouteEvidence.shouldReroute) {
                    const cause=offRouteEvidence.side?.confirmed?'parallel-track':departureConflict?'departure-direction':branch?.confirmed?'side-branch':navigationRouteProgress.fork?.confirmed?'fork':
                        navigationSnap?.reason==='opposite-direction'?'opposite':'distance';
                    if(etaLearning.enabled&&isRealTimeMode&&!holding&&hasHwHeading&&
                        !departureConflict&&cause!=='opposite'&&!temporaryStop.status().held&&
                        TurnEffort.bypass({lat,lng,heading:Number(coords.heading),at:timestamp,accuracy:incomingAccuracy,speed:rawSpeedKmh},navigationSessionStartedAt))
                        FieldJournal.trace('add','turn-bypass',{cause});
                    movingRecovery.missed(selectedRouteObj,lastMatchedProgress,now);
                    FieldJournal.trace('add','divergence',{cause,offsetM:Math.round(offRouteDist),accuracyM:incomingAccuracy,
                        speedKmh:rawSpeedKmh,progressM:lastMatchedProgress,fixAgeMs:now-timestamp,
                        repeated:offRouteEvidence.repeats||0,msSincePrior:lastRerouteTime?now-lastRerouteTime:null,
                        path:FieldJournal.trace('path',selectedRouteObj),previousEtaSec:displayedLegSeconds});
                    lastRerouteTime = now;
                    navigationConsecutiveOffRouteCount = 0;
                    TTSVoice.pauseGuidance();
                    JourneyUI.junction(null,null,false);
                    updateRoute(true, { reason: 'off-route',decisionAt:offRouteEvidence.decisionAt??now });
                }
                if (offRouteEvidence.confirmed) {
                    if(!offRouteEvidence.shouldReroute)TTSVoice.pauseGuidance();
                    updateVehicleMarkerPosition(lat, lng, heading, rawSpeedKmh, { snapToRoute: false, sampleTimestampMs: timestamp });
                    if(!pendingRouteRequestKey) showGuidanceHold(navigator.onLine===false?'offline':arrivalZone.holding(now)?'near-end':'retry');
                    return true;
                }
            }
            if (navigationSnap && !navigationSnap.isSnapped) {
                // A provisional snap must not drag the map to a competing road.
                if (routeReference() && navigationSnap.reason!=='opposite-direction' &&
                    (holdingPosition(navigationSnap) || Date.now()-reference?.at<NavigationGuidance.EXPIRED_FIX_MS)) {
                    syncDrivingView();
                } else {
                    updateVehicleMarkerPosition(lat, lng, heading, rawSpeedKmh, markerOptions);
                }
                syncGpsControl();
                retainGuidance();
                return true;
            }
            const glareRisk = calculateLiveGlareRisk(lat,lng,currentHeading,navigationSnap,new Date(timestamp),
                {at:timestamp,speed:rawSpeedKmh,accuracy:incomingAccuracy});
            if(FieldJournal.running())FieldJournal.shown(timestamp,liveGlareAssessment);
            const nextManeuver = findNextManeuver(lat, lng);
            // The marker also publishes 2D/3D overlays synchronously. Publish the
            // turn first, including the first trusted fix after a gap.
            updateTurnBannerText(nextManeuver, glareRisk);
            updateVehicleMarkerPosition(lat, lng, heading, rawSpeedKmh, markerOptions);
            TTSVoice.announceTurnManeuver(nextManeuver, nextManeuver?.distanceFromCar, lastNavigationSpeedKmh,
                false,arrivalZone.near(Date.now()));
            announceControl(nextManeuver,rawSpeedKmh,glareRisk);
            if(glareRisk>0.45)TTSVoice.announceProactiveGlareWarning(currentHeading,glareRisk);else TTSVoice.observeGlareRecovery(glareRisk);
            // Do not let the generic "continue straight" hazard message
            // overwrite a real upcoming left/right turn announcement.
            if (!nextManeuver) TTSVoice.announceNavHazard(200, currentHeading, glareRisk);
            return true;
        }
        window.__solarlessProcessNavigationPosition = processNavigationPosition;

        gpsWatchId = navigator.geolocation.watchPosition(
            pos => processNavigationPosition(pos, 'web-watch'),
            (err) => {
                gpsLastError = err && err.code;
                setGpsStatusIndicator(false, false);
                if (window.DebugLogger) window.DebugLogger.log('gps-watch-error', { code: err && err.code });
            },
            { enableHighAccuracy: true, timeout: 5000, maximumAge: 15000 }
        );
    }

    const btnUseGps = document.getElementById('btn-use-gps');
    if (btnUseGps) {
        btnUseGps.addEventListener('click', () => {
            const previousStart = currentStart;
            requestUserGpsLocation(false).then(() => {
                // Preserve the old “refresh origin” behavior without making
                // the route-start flow issue a second request for the same fix.
                if (currentEnd && currentStart !== previousStart && !navigationStartPending && !pendingRouteRequestKey) {
                    updateRoute();
                }
            }).catch(() => {});
        });
    }
    document.getElementById('btn-recenter-gps').addEventListener('click', recenterMapToVehicle);

    document.getElementById('btn-arrival-summary').addEventListener('click', () => {
        if (!completedStop || !isFreeDriveMode || liveDestinationBackup) return;
        journeyControls?.render();
        document.getElementById('arrival-modal').classList.remove('hidden');
        document.getElementById('btn-close-arrival-modal').focus({preventScroll:true});
    });
    const btnCloseArrival = document.getElementById('btn-close-arrival-modal');
    if (btnCloseArrival) {
        btnCloseArrival.addEventListener('click', () => {
            const arrivalModal = document.getElementById('arrival-modal');
            if (arrivalModal) arrivalModal.classList.add('hidden');
            document.getElementById('btn-arrival-summary').focus({preventScroll:true});
        });
    }

    /* Direct One-Tap Map Start Button Listener */
    const directMapStartBtn = document.getElementById('btn-map-start-nav');
    if (directMapStartBtn) {
        directMapStartBtn.addEventListener('click', () => {
            if (isLiveNavActive && directMapStartBtn.classList.contains('reroute-mode')) {
                // Reroute active guidance to newly selected route
                updateRoute(true, { reason: 'manual-route-change' });
                directMapStartBtn.classList.remove('reroute-mode');
                directMapStartBtn.innerHTML = `<i class="fa-solid fa-square"></i> ${I18n.getText('mapStopNav')}`;

                const liveBtn = document.getElementById('live-gps-nav-btn');
                if (liveBtn) {
                    liveBtn.classList.remove('reroute-mode');
                    liveBtn.innerHTML = `<i class="fa-solid fa-square"></i> ${I18n.getText('liveNavStop')}`;
                }

                setSidebarOpen(false);
                TTSVoice.speak(getRouteAnnouncementText(currentMode, true));
            } else if(!isLiveNavActive || !journeyControls?.chooseStop()) {
                toggleLiveGpsNavigation();
            }
        });
    }

    const timeSlider = document.getElementById('time-slider');
    function scheduleTimeBasedRouteAnalysis(immediate = false) {
        if (!currentEnd || !currentStart) return;
        pendingRouteRequestKey = 'time-update-pending';
        setNavigationButtonsEnabled(false);
        markRouteCalculationPending(true);
        updateSunInfo();
        if (!scheduleTimeRouteUpdate) {
            const run = () => updateRoute(false, { reuseCachedCandidates: true });
            if (window.RouteState && typeof window.RouteState.createDebouncedScheduler === 'function') {
                scheduleTimeRouteUpdate = window.RouteState.createDebouncedScheduler(run, 320);
            } else {
                let timer = null;
                const schedule = (...args) => {
                    clearTimeout(timer);
                    timer = setTimeout(() => run(...args), 320);
                };
                schedule.flush = () => { clearTimeout(timer); timer = null; run(); };
                schedule.cancel = () => { clearTimeout(timer); timer = null; };
                scheduleTimeRouteUpdate = schedule;
            }
        }
        if (immediate && typeof scheduleTimeRouteUpdate.flush === 'function') {
            const now = Date.now();
            // Browsers commonly emit pointerup followed by change. Treat that
            // pair as one commit so a drag cannot trigger two expensive passes.
            if (now - lastTimeAnalysisCommitAt >= 80) {
                lastTimeAnalysisCommitAt = now;
                scheduleTimeRouteUpdate.flush();
            }
        } else scheduleTimeRouteUpdate();
    }

    timeSlider.addEventListener('input', (e) => {
        isRealTimeMode = false;
        selectedTimeMinutes = parseInt(e.target.value, 10);
        document.querySelectorAll('.time-btn').forEach(b => b.classList.remove('active'));
        if (currentEnd) scheduleTimeBasedRouteAnalysis(false);
    });
    timeSlider.addEventListener('change', () => scheduleTimeBasedRouteAnalysis(true));
    timeSlider.addEventListener('pointerup', () => scheduleTimeBasedRouteAnalysis(true));

    document.getElementById('btn-now-time').addEventListener('click', () => {
        document.querySelectorAll('.time-btn').forEach(b => b.classList.remove('active'));
        document.getElementById('btn-now-time').classList.add('active');
        isRealTimeMode = true;
        if (currentEnd) scheduleTimeBasedRouteAnalysis(true);
    });

    document.getElementById('btn-sunrise-time').addEventListener('click', () => {
        document.querySelectorAll('.time-btn').forEach(b => b.classList.remove('active'));
        document.getElementById('btn-sunrise-time').classList.add('active');
        isRealTimeMode = false;
        selectedTimeMinutes = gpsSunTimes.sunriseMins;
        timeSlider.value = selectedTimeMinutes;
        if (currentEnd) scheduleTimeBasedRouteAnalysis(true);
    });

    document.getElementById('btn-noon-time').addEventListener('click', () => {
        document.querySelectorAll('.time-btn').forEach(b => b.classList.remove('active'));
        document.getElementById('btn-noon-time').classList.add('active');
        isRealTimeMode = false;
        selectedTimeMinutes = gpsSunTimes.noonMins;
        timeSlider.value = selectedTimeMinutes;
        if (currentEnd) scheduleTimeBasedRouteAnalysis(true);
    });

    document.getElementById('btn-sunset-time').addEventListener('click', () => {
        document.querySelectorAll('.time-btn').forEach(b => b.classList.remove('active'));
        document.getElementById('btn-sunset-time').classList.add('active');
        isRealTimeMode = false;
        selectedTimeMinutes = gpsSunTimes.sunsetMins;
        timeSlider.value = selectedTimeMinutes;
        if (currentEnd) scheduleTimeBasedRouteAnalysis(true);
    });

    /* ROUTE MODE SELECTOR & MID-ROUTE REROUTING LOGIC WITH CANCEL HIGHLIGHT REVERT */
    function saveRouteModePreference(mode) {
        if (!['glareFree', 'fastest', 'shade', 'simple'].includes(mode)) return;
        try {
            localStorage.setItem(SAVED_ROUTE_MODE_KEY, mode);
        } catch (e) {}
    }

    function updateModeButtonsHighlight() {
        journeyControls?.render();
        document.querySelectorAll('.mode-btn').forEach(b => {
            if (b.getAttribute('data-mode') === currentMode) {
                b.classList.add('active');
            } else {
                b.classList.remove('active');
            }
        });
    }

    document.querySelectorAll('.mode-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const targetMode = btn.getAttribute('data-mode');
            if (currentMode === targetMode) return;

            if (isLiveNavActive) {
                // Ask Confirmation Prompt for Mid-Route Rerouting BEFORE changing highlight or mode!
                const confirmReroute = confirm(I18n.getText('rerouteConfirm'));

                if (confirmReroute) {
                    // User confirmed OK: update mode, persist preference, and highlight to targetMode!
                    currentMode = targetMode;
                    saveRouteModePreference(currentMode);
                    saveActiveNavigationSession();
                    updateModeButtonsHighlight();
                    updateRoute(true, { reason: 'manual-route-change', reuseCachedCandidates: true });
                    setSidebarOpen(false);
                    TTSVoice.speak(getRouteAnnouncementText(currentMode, true));
                } else {
                    // User pressed CANCEL: REVERT highlight back to currently active guidance mode!
                    updateModeButtonsHighlight();
                }
            } else {
                currentMode = targetMode;
                saveRouteModePreference(currentMode);
                updateModeButtonsHighlight();
                // Switching cards while planning must not abort a running ZIP
                // download/refinement. Reuse the latest verified result and
                // let the existing background session finish normally.
                if (routeData && routeData.routes) {
                    selectedRouteObj = routeData.routes[currentMode] || routeData.routes.fastest;
                    const currentRequestKey = getCurrentRouteRequestKey(
                        isRealTimeMode ? new Date() : getDateFromMinutes(selectedTimeMinutes)
                    );
                    routeData.requestKey = currentRequestKey;
                    pendingRouteRequestKey = null;
                    if (routeRefinementPending) activeRouteRequestKey = currentRequestKey;
                    verifiedRouteRequestKey = currentRequestKey;
                    updateRouteOptionButtons(routeData);
                    updateSummaryBox(selectedRouteObj);
                    renderMapMarkersAndPolyline(selectedRouteObj, false);
                    updateHUDWithRoute(selectedRouteObj, updateSunInfo());
                    setNavigationButtonsEnabled(isCurrentRouteReady());
                } else if (currentEnd) {
                    updateRoute();
                }
            }
        });
    });

    document.getElementById('live-gps-nav-btn').addEventListener('click', () => {
        const liveBtn = document.getElementById('live-gps-nav-btn');
        if (isLiveNavActive && liveBtn && liveBtn.classList.contains('reroute-mode')) {
            // Reroute active guidance to newly selected route
            updateRoute();
            liveBtn.classList.remove('reroute-mode');
            liveBtn.innerHTML = `<i class="fa-solid fa-square"></i> ${I18n.getText('liveNavStop')}`;

            const directMapBtn = document.getElementById('btn-map-start-nav');
            if (directMapBtn) {
                directMapBtn.classList.remove('reroute-mode');
                directMapBtn.innerHTML = `<i class="fa-solid fa-square"></i> ${I18n.getText('mapStopNav')}`;
            }

            setSidebarOpen(false);
            TTSVoice.speak(getRouteAnnouncementText(currentMode, true));
        } else {
            if (isLiveNavActive && journeyControls?.chooseStop()) return;
            if (!currentEnd && !isLiveNavActive) startFreeDriveMode();
            else toggleLiveGpsNavigation();
        }
    });

    journeyControls = JourneyControls.create({
        state: () => ({ route: selectedRouteObj, data: routeData, start: currentStart, end: currentEnd, name: destinationName,
            manualSec:!isLiveNavActive&&routeData?.routes?.fastest?searchFor(JourneyUpgrades.seconds(routeData.routes.fastest)):0,
            mode: currentMode, displayedLegSeconds, glareWeight:GlareContext.weight, policy:budgetSetting, budget: routeBudget, toll: isTollFreeOnly, live: isLiveNavActive, free: isFreeDriveMode,
            completedStop: isFreeDriveMode && !liveDestinationBackup ? completedStop : null,
            realtime: isRealTimeMode, ready: isCurrentRouteReady(), busy: !!pendingRouteRequestKey || !!routeAbortController || navigationTransitionPending || !!liveDestinationBackup,
            fixAt: lastGpsTimestamp || gpsLastFixAt, accuracy: currentStart?.accuracy, speed: lastNavigationSpeedKmh,
            snapped: navigationRouteProgress.result?.isSnapped === true, heading: hasValidGpsHeading ? currentHeading : null }),
        remaining: () => JourneyPolicy.remaining(selectedRouteObj, navigationRouteProgress.snap),
        driving: () => {
            const snap=navigationRouteProgress.snap;
            const traffic=selectedRouteObj?.remainingForecast?.traffic||selectedRouteObj?.traffic;
            const turn=NavigationGuidance.next(selectedRouteObj,snap);
            return {session:navigationSessionStartedAt,progress:snap?.progressMeters,meters:snap?.remainingMeters,
                additionalSec:detours.additional(),maneuvers:snap?.isSnapped&&selectedRouteObj?.analyzed?.coordinates?
                    NavigationGuidance.model(selectedRouteObj).maneuvers:null,
                turn:turn?.distanceFromCar??Infinity,
                delay:recentDelaySeconds,congested:recentDelay.congested()||junctionTraffic.state().queueCost>0,
                congestion:junctionTraffic.state(),glare:lastTurnPresentation.glare,incident:!!traffic?.warnings?.length,
                remainingSec:routeClockSeconds,sky:RouteWatch.weather((selectedRouteObj?.remainingForecast||selectedRouteObj)?.analyzed),
                reduced:RouteWatch.constrained(runtimeHealth)===1,
                constrained:isPipMode||isBatterySaverActive||RouteWatch.constrained(runtimeHealth)>=2||drivingFixRejected||
                    navigationRouteNeedsReliableOrigin||isUserMapPanning||isSpeedingWarningActive||!!traffic?.blocked||
                    document.getElementById('map-perspective-wrapper').classList.contains('bottom-sheet-open')};
        },
        previewAlternative,
        availableSeconds:limitFor,
        timing:(a,b,mode)=>{
            const check=SunPaths.compare(ShadowRouter.sensitivity(a),ShadowRouter.sensitivity(b),mode);
            return !check||!check.reversed&&!check.overcast&&check.stable;
        },
        quote:(r,s,current)=>{
            if(!isRealTimeMode||r.offline||r.traffic?.coverage>0)return etaQuote(r,null);
            if(!current)return etaQuote(r,etaLearning.enabled?etaLearning.estimate(r):null);
            const q=etaQuote(r,etaEstimate(s.route),s.progress);
            if(q.personal||!Number.isFinite(s.delay))return q;
            // A recent queue alone must not make a detour look faster. Keep the lower bound conservative.
            const seconds=Math.max(30,Math.round(q.seconds-q.signalSec+s.delay));
            return {...q,seconds,low:Math.min(q.low,seconds),high:Math.max(q.high,seconds)};
        },
        compare: (s,remaining,signal) => ShadowRouter.fetchAndAnalyzeRoutes(s.start,s.end,new Date(),s.toll,{
            onNoAlternative:reason=>{s.noAlternative=reason;},
            comparisonRoute:{geometry:{coordinates:remaining.coordinates},distance:s.meters,duration:remaining.duration,
                legs:[{steps:remaining.steps||[]}]},signal,reuseOsrmCache:false,viaRequestBudget:s.reduced?0:1,
            queueProbe:s.congested||s.slow||s.trigger==='delayed',
            solarProbe:['glareFree','shade'].includes(s.mode)&&['weather','cleared','sun-ahead','glare','delayed','periodic','fork','eta-shift','sunset'].includes(s.trigger),
            viaTimeoutMs:3000,directTimeoutMs:6500,deviceDetour:budgetSetting,passageQuote:r=>{
                    const q=validationQuote(r);
                    if(!s.congested||!(s.congestion?.queueCost>0)||s.congestion.release||
                        !Number.isFinite(s.delay)||q.personal||r.offline||r.traffic?.coverage>0)return q;
                    const current=r.analyzed.coordinates===remaining.coordinates;
                    const extra=current?Math.max(0,s.delay-q.signalSec):
                        LiveAlternatives.sharedDelay(s,{analyzed:remaining},r,q.signalSec);
                    if(!(extra>0))return q;
                    const seconds=q.seconds+extra;
                    return {...q,seconds,queueSec:Math.min(extra,s.congestion.queueCost),
                        scenario:EtaProgress.scenario(r,seconds),high:Math.max(q.high,seconds)};
                },
            preferredRouteRole:s.mode,detourLimit:t=>Math.min(limitFor(t),s.budget*60),startHeading:s.heading}),
        preference: async (mode, budget, weight=GlareContext.weight) => {
            if (!JourneyUpgrades.modes.includes(mode)) return;
            localStorage.setItem('solarless_glare_weight',String(weight));
            GlareContext.setWeight(weight);
            localStorage.setItem('solarless_route_budget', String(budget));
            localStorage.setItem(SAVED_ROUTE_MODE_KEY, mode);
            currentMode=mode;
            if(budgetSetting!==budget)detours.reset();
            budgetSetting=budget;
            routeBudget=DetourPolicy.recommend(budget,JourneyUpgrades.seconds(routeData?.routes?.fastest)||0)/60;
            updateModeButtonsHighlight();
            if (currentStart && currentEnd) await updateRoute(isLiveNavActive, { reason: 'manual-route-change', reuseCachedCandidates: true });
        },
        nextLeg:arrived=>{undoLeg=detours.remember();if(arrived)detours.next();else detours.next(0);},
        restoreLeg:()=>undoLeg?.(),
        destination: point => applyDestinationSelection(point.coords, point.name, { reviewed: true, keepTrip: true }),
        openEditor:openTripEditor,nearby:findAlongRoute,
        departureTime:()=>isRealTimeMode?Date.now():getDateFromMinutes(selectedTimeMinutes).getTime(),
        schedule:(p,result)=>{
            remainingItinerary=p?{plan:JSON.stringify(p),drive:result.seconds-result.legs[0].raw.duration,extra:result.seconds-result.legs[0].raw.duration+result.dwell*60,
                meters:result.meters-result.legs[0].raw.distance}:null;
            if(selectedRouteObj&&!isLiveNavActive)updateRemainingSummary(selectedRouteObj.durationSec,selectedRouteObj.distanceMeters);
        },
        redirect:(point,plan,legSignal)=>applyDestinationSelection(point.coords,point.name,{reviewed:true,keepTrip:true,confirmLive:false,nextPlan:plan,legSignal}),
        renderTrip: renderTripPlan,
        gps: () => new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject,
            { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 })),
        useGps: pos => applyGpsFix(pos, 'leg-transition'),
        stop: () => toggleLiveGpsNavigation(), notice: showApiNotice,
        candidates: (state, signal) => ShadowRouter.fetchAndAnalyzeRoutes(state.start, state.end, new Date(), state.toll,
            { signal, sceneSignal: signal, reuseOsrmCache: false, viaRequestBudget: 4, preferredRouteRole: state.mode,deviceFirst:false,passageQuote:validationQuote,
                detourLimit:t=>Math.min(limitFor(t),state.budget*60),
                startHeading: hasValidGpsHeading ? currentHeading : null }),
        commit: async (data,choice,extraSec=0) => {
            const session=navigationSessionStartedAt;
            await updateRoute(true, { reason: choice?'alternative-accepted':'closure-accepted',
                acceptedId:choice?.id,precomputed: data });
            const committed=!choice||!!selectedRouteObj&&getRouteGeometryIdentity(selectedRouteObj)===getRouteGeometryIdentity(choice);
            if(choice&&committed&&session===navigationSessionStartedAt)detours.charge(extraSec);
            return committed;
        }
    });
    journeyControls.render();
    FieldJournal.setPreviewGuard(()=>isLiveNavActive||updateMotionBlocked());
    const updateSession = () => isLiveNavActive ? (isFreeDriveMode ? 'free' : 'route') : null;
    const appUpdater = SolarlessUpdater.create({
        language: () => I18n.getLanguage(),
        isMoving: updateMotionBlocked,
        session: updateSession,
        noSignal: () => isLiveNavActive && (drivingFixRejected || !updateFixAt || Date.now()-updateFixAt > 15000),
        resumeTrip: kind => {
            if (isLiveNavActive || currentEnd || navigationTransitionPending) return;
            setSidebarOpen(false);
            if (kind === 'free') startFreeDriveMode();
            else offerActiveNavigationSessionRestore(true);
        },
        stopForInstall: async kind => {
            if (kind !== updateSession() || updateMotionBlocked()) throw new Error('DRIVING');
            const preserveTrip = kind === 'route';
            // TripTools already persists pending stops separately.
            if (preserveTrip && !saveActiveNavigationSession()) throw new Error('SAVE_FAILED');
            await toggleLiveGpsNavigation({forUpdate:true, preserveTrip});
        }
    });
    // Check once per fresh app launch, independently of map or GPS readiness.
    appUpdater.check(false);
    setupRuntimeHealthListener();

    initMap();
    DriverProfile.init();
    if(!savedVoiceLanguage)document.getElementById('voice-search-language').value=I18n.getLanguage().startsWith('ko')?'ko-KR':'en-US';
    map.on('contextmenu',e=>{
        if(!currentEnd||isLiveNavActive||!e.latlng||isUserMapPanning||TripTools.get()?.pending.length>=8)return;
        const ko=I18n.getLanguage().startsWith('ko');
        if(confirm(ko?'선택한 지도 위치를 경유지로 추가할까요?':'Add the selected map point as a stop?'))
            addTripStop({lat:e.latlng.lat,lng:e.latlng.lng,source:'user-pin'},ko?'지도에서 선택한 경유지':'Map stop');
    });
});
