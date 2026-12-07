/**
 * SOLARIS NAV - Internationalization (i18n) Language System
 * Pure English & Korean Full UI Translation Dictionary
 */

window.I18n = (function () {
    function detectDefaultLanguage() {
        const navLang = (navigator.language || navigator.userLanguage || '').toLowerCase();
        if (navLang.startsWith('ko')) {
            return 'ko-KR';
        }
        return 'en-US';
    }

    let currentLang = detectDefaultLanguage();

    const translations = {
        'ko-KR': {
            recordStart: '주행 기록 시작', recordStop: '기록 중지',
            docTitle: "SolarLess Navi | 햇빛을 피하는 스마트 내비게이션",
            logoTagline: "햇빛을 피하는 스마트 내비게이션",
            shadedRestBtn: "그늘 쉼터",
            searchTitle: "어디로 가시나요?",
            searchSub: "NREL 태양 위치·Bird 기준·기상예보와 장면 차광으로 실험용 노출 지표를 계산합니다.",
            originLabel: "출발지",
            destLabel: "목적지 (필수)",
            originPlaceholder: "🎯 내 위치 (현재 GPS)",
            destPlaceholder: "장소명, 주소, 또는 건물 검색...",
            favTitle: "즐겨찾기 / 자주 가는 장소",
            recentTitle: "최근 검색한 장소",
            clearHistoryBtn: "전체 삭제",
            confirmStartBtn: "목적지 검색",
            freeDriveStart: "목적지 없이 자유 주행",
            freeDriveStop: "자유 주행 종료",
            autoFreeDriveTitle: "🚘 주행 감지 시 자동 자유 주행",
            autoFreeDriveDesc: "앱이 화면에 열려 있고 차량 이동이 연속 확인되면 목적지 없이 주행 화면을 시작",
            addFavBtn: "즐겨찾기 추가",
            aboutTitle: "앱 정보 (About App)",
            lblAppName: "어플리케이션 이름",
            lblAppVer: "버전 정보",
            lblAppDev: "개발자 정보",
            lblAppWeb: "개발자 홈페이지",
            lblAppCert: "보안 서명",
            aboutDisclaimer: "NREL SPA·Bird 맑은하늘 기준, Open-Meteo 기상예보와 공개 장면 데이터로 계산한 실험용 추정값입니다. 실제 UV 선량·실내온도·의학적 보호효과가 아닙니다. 위치·경로 표본·검색어가 OSRM, Open-Meteo 등 외부 공개 API로 전송될 수 있으며, 오프라인에서는 실제 도로 경로를 계산하지 않습니다. 예보 실패 시 맑은하늘 또는 휴리스틱 등급을 명시합니다.",
            btnCloseAbout: "닫기",
            drawerResetTitle: "장소 재설정",
            openSearchBtn: "출발지 / 목적지 변경하기",
            driveOptionsTitle: "주행 & 화면 옵션",
            autoDarkTitle: "🕶️ 야간/터널 자동 다크모드",
            autoDarkDesc: "일몰 시각 후 및 터널 진입 시 지도 자동 어둡게",
            tollFreeTitle: "🚫 무료 도로 우선 (통행료 회피)",
            tollFreeDesc: "유료 도로 및 요금소 회피 경로 안내",
            satelliteTitle: "🛰️ 위성 사진 지도 뷰",
            satelliteDesc: "주행 중 2D·3D 지원 · 절전, 데이터 절약, PiP에서는 일반 지도",
            aboutAppBtn: "ℹ️ 앱 정보 및 개발자 정보",
            timeCardTitle: "주행 시각 설정",
            timeLive: "실시간 (기본)",
            btnNowTime: "실시간 (기본)",
            sunrise: "일출",
            solarNoon: "태양 남중",
            sunset: "일몰",
            azimuthLbl: "태양 방위각 (Azimuth)",
            elevationLbl: "태양 고도 (Elevation)",
            trafficCardTitle: "OSRM 예상시간 비교",
            fastestTitle: "최단 시간 경로",
            glareTitle: "역광(눈부심) 회피 경로",
            shadeTitle: "그늘·구조물 우선 경로",
            fastestDesc: "OSRM 기준 일반 경로",
            glareDesc: "역광 가능성 추정이 낮은 경로",
            shadeDesc: "실제 차광 우선 · 데이터가 없으면 가능성 추정",
            badgeRec: "추천",
            hudTitle: "모바일 주행 HUD 계기판",
            meterLabel: "정면 역광(눈부심) 위험도",
            hazardAdvice: "태양각·도로방향 기반 실험용 추정 지표입니다.",
            liveNavStart: "GPS 내비 시작",
            liveNavStop: "안내 종료",
            origChip: "🎯 내 위치",
            barDestDefault: "목적지를 설정하세요",
            btnTopBarChange: "변경",
            sumTimeLbl: "도착 예정",
            sumDestinationLbl: "목적지",
            sumDurationLbl: "남은 시간",
            sumDistLbl: "남은 거리",
            sumGlareLbl: "역광 위험 추정",
            sumShadeLbl: "그늘 가능성 추정",
            etaPlaceholder: "⏱️ --분",
            mapStartNav: "안내 시작",
            mapStopNav: "안내 종료",
            recenterToastTitle: "📍 내 위치로 자동 복귀",
            recenterToastSub: "3초 후 차량 위치 중심으로 자동 복귀합니다.",
            recenterNow: "지금 복귀",
            compassHeading: "주행방향",
            compassNorth: "북쪽고정",
            mapLayerSubtitle: "🗺️ 지도 레이어 하위 설정",
            rerouteConfirm: "🔄 선택하신 경로로 변경하여 재안내를 시작하시겠습니까?",
            rerouteBtn: "선택한 경로로 재안내",
            updateTitle: "🚀 최신 버전 업데이트 안내",
            updateMsg: "SolarLess Navi의 새로운 기능과 안정성이 향상된 최신 버전이 출시되었습니다.",
            updateDownloadBtn: "지금 업데이트 다운로드",
            updateLaterBtn: "나중에 하기",
            titleHome: "홈 / 출발지 검색",
            titleShadedRest: "근처 5분 그늘 쉼터/주차장 경유지 찾기",
            titleLangToggle: "언어 즉시 전환 (한국어 <-> English)",
            titleVoiceToggle: "음성 안내 켜기/끄기",
            titleGpsWarning: "GPS 신호 탐색 중 / 미연결",
            titleDrawer: "주행 설정 및 옵션 열기",
            titleDragHandle: "아래로 끌어 설정창 닫기",
            titleSpeedLimit: "제한 속도 (대한민국/국제 규격)",
            titleBatterySaver: "OLED 발열/배터리 절전 HUD 모드",
            titleCompass: "방위 모드 변경 (주행 방향 / 북쪽 정렬)",
            titleRecenterGps: "내 GPS 위치로 지도 이동",
            roadBadgeHighway: "고속도로",
            roadBadgeToll: "유료",
            roadBadgeTollbooth: "요금소",
            bannerDistPlaceholder: "-- 앞",
            titleUseGps: "내 GPS 위치로 재설정",
            arrivalTitle: "🏁 목적지 부근에 도착했습니다!",
            arrivalSub: "자유 주행을 계속합니다. 주행을 종료하면 화면 유지가 해제됩니다.",
            arrivalLblTime: "주행 시간",
            arrivalLblDist: "주행 거리",
            arrivalLblMode: "선택 경로 모드",
            arrivalLblScore: "마지막 경로의 예상 눈부심",
            arrivalScoreComfort: "자료 없음",
            arrivalBtnConfirm: "지도로 돌아가기",
            // Turn-by-turn maneuver keys
            turnLeft: "좌회전",
            turnRight: "우회전",
            turnSlightLeft: "좌측 방향",
            turnSlightRight: "우측 방향",
            turnSharpLeft: "급좌회전",
            turnSharpRight: "급우회전",
            turnUturn: "유턴",
            turnStraight: "직진",
            turnRoundabout: "로터리",
            turnMerge: "합류",
            turnArrive: "도착",
            turnFork: "분기점",
            turnEndOfRoad: "도로 끝",
            turnAhead: "앞에서",
            turnToward: "방면으로",
            turnBannerSafe: "안전 주행 중",
            turnBannerGlare: "⚠️ 전방 역광 가능성 추정!",
            estimateNote: "실험용 추정값",
            offlineRouteUnavailable: "오프라인에서는 실제 도로 경로를 계산할 수 없습니다.",
            offlineSearchUnavailable: "오프라인 검색을 사용하려면 먼저 해당 지역의 도로·주소 자료를 저장하세요. 저장한 지역의 등록된 주소만 검색할 수 있습니다.",
            routeClosureError: "검색된 경로가 모두 확인된 전면 통제 구간을 지납니다. 다른 도착점을 선택하거나 나중에 다시 검색하세요. 통제 없는 우회 경로를 확보하지 못했습니다.",
            routeNetworkError: "경로 서버에 연결할 수 없습니다. 오프라인에서는 실제 도로 경로를 계산할 수 없습니다.",
            existingRouteKept: "이전 경로를 유지합니다.",
            searchNetworkError: "장소 검색 서버에 연결할 수 없습니다.",
            roadDataUnavailable: "도로 규칙 데이터를 불러오지 못했습니다. 제한속도/표지판 표시가 일시적으로 제한됩니다.",
            mapAttribution: "지도 출처",
            permissionTitle: "위치 권한 안내",
            permissionSubtitle: "내비게이션을 시작할 때 선택한 경우에만 GPS를 사용합니다.",
            permissionAllow: "위치 허용",
            permissionContinue: "GPS 없이 계속",
            permissionChecking: "위치 권한을 확인하는 중…",
            permissionAllowed: "위치 권한이 허용되었습니다.",
            permissionDenied: "위치가 차단되었습니다. Android 설정에서 허용해 주세요.",
            permissionPrompt: "허용 버튼을 누른 뒤에만 위치 권한을 요청합니다.",
            pipTitle: "화면 속 화면(PiP)",
            pipAutoTitle: "내비게이션 중 자동 진입",
            pipAutoDesc: "선택 기능이며 오버레이·백그라운드 위치 권한을 요청하지 않습니다.",
            pipSettings: "Android PiP 설정 열기",
            pipUnsupported: "이 기기 또는 웹 빌드에서는 PiP를 사용할 수 없습니다.",
            pipSupported: "이 Android 기기에서 PiP를 지원합니다."
        },
        'en-US': {
            recordStart: 'Record drive', recordStop: 'Stop recording',
            docTitle: "SolarLess Navi | Smart Solar-Glare Avoidance Navigation",
            logoTagline: "Mobile Sun & Glare-Aware Navigation",
            shadedRestBtn: "Shaded Rest",
            searchTitle: "Where to go?",
            searchSub: "Uses NREL solar position, the Bird baseline, weather forecasts, and scene occlusion for experimental exposure estimates.",
            originLabel: "Origin",
            destLabel: "Destination (Required)",
            originPlaceholder: "🎯 My Location (Current GPS)",
            destPlaceholder: "Search place, address, or landmark...",
            favTitle: "Favorites / Saved Places",
            recentTitle: "Recent Searches",
            clearHistoryBtn: "Clear All",
            confirmStartBtn: "Search destination",
            freeDriveStart: "Free drive without destination",
            freeDriveStop: "Stop free drive",
            autoFreeDriveTitle: "🚘 Start free drive when driving is detected",
            autoFreeDriveDesc: "While the app is visible, start destination-free driving after continuous vehicle movement is confirmed",
            addFavBtn: "Add Favorite",
            aboutTitle: "About App",
            lblAppName: "Application Name",
            lblAppVer: "Version",
            lblAppDev: "Developer",
            lblAppWeb: "Developer Website",
            lblAppCert: "Security Signature",
            aboutDisclaimer: "Experimental estimates from NREL SPA, the Bird clear-sky baseline, Open-Meteo forecasts, and public scene data—not measured UV dose, cabin temperature, or medical protection. Location, route samples, and search terms may be sent to public APIs including OSRM and Open-Meteo. Real road routing is unavailable offline. Forecast failures are labeled as clear-sky or heuristic fallbacks.",
            btnCloseAbout: "Close",
            drawerResetTitle: "Change Location",
            openSearchBtn: "Change Origin / Destination",
            driveOptionsTitle: "Driving & Screen Options",
            autoDarkTitle: "🕶️ Auto Night/Tunnel Dark Mode",
            autoDarkDesc: "Dimmers map after sunset & inside tunnels",
            tollFreeTitle: "🚫 Avoid Toll Roads",
            tollFreeDesc: "Route around toll roads and pay gates",
            satelliteTitle: "🛰️ High-Res Satellite View",
            satelliteDesc: "2D and tilted guidance. Road map during battery saver, data saver or PiP.",
            aboutAppBtn: "ℹ️ App & Developer Info",
            timeCardTitle: "Driving Time & Sun Simulation",
            timeLive: "Live (Default)",
            btnNowTime: "Live (Default)",
            sunrise: "Sunrise",
            solarNoon: "Solar Noon",
            sunset: "Sunset",
            azimuthLbl: "Sun Azimuth Angle",
            elevationLbl: "Sun Elevation Angle",
            trafficCardTitle: "OSRM Profile ETA Estimates",
            fastestTitle: "Fastest Route",
            glareTitle: "Less glare",
            shadeTitle: "Shade-Priority Route",
            fastestDesc: "OSRM baseline route",
            glareDesc: "Lower estimated glare possibility",
            shadeDesc: "Confirmed shade first; estimated where data is missing",
            badgeRec: "RECOMMENDED",
            hudTitle: "Mobile Driving HUD Dashboard",
            meterLabel: "Front Sun Glare Risk Level",
            hazardAdvice: "Experimental estimate based on sun angle and road direction.",
            liveNavStart: "Start GPS Navigation",
            liveNavStop: "Stop Navigation",
            origChip: "🎯 My Location",
            barDestDefault: "Set Destination",
            btnTopBarChange: "Change",
            sumTimeLbl: "Arrival",
            sumDestinationLbl: "Destination",
            sumDurationLbl: "Remaining",
            sumDistLbl: "Distance left",
            sumGlareLbl: "Estimated Glare Risk",
            sumShadeLbl: "Estimated Shade Possibility",
            etaPlaceholder: "⏱️ -- min",
            mapStartNav: "Start Nav",
            mapStopNav: "Stop Nav",
            recenterToastTitle: "📍 Recenter Map",
            recenterToastSub: "Recentering map to vehicle in 3s.",
            recenterNow: "Recenter Now",
            compassHeading: "HEADING-UP",
            compassNorth: "NORTH-UP",
            mapLayerSubtitle: "🗺️ Map Layer Settings",
            rerouteConfirm: "🔄 Change navigation guidance to the selected route?",
            rerouteBtn: "Reroute to Selected",
            updateTitle: "🚀 New Version Available",
            updateMsg: "A new version of SolarLess Navi is available with enhanced performance and features.",
            updateDownloadBtn: "Download Update Now",
            updateLaterBtn: "Remind Me Later",
            titleHome: "Home / Search Location",
            titleShadedRest: "Find nearby shaded parking / rest spot",
            titleLangToggle: "Toggle Language (Korean <-> English)",
            titleVoiceToggle: "Turn Voice Guidance On/Off",
            titleGpsWarning: "Searching GPS signal / Disconnected",
            titleDrawer: "Open Driving Settings & Options",
            titleDragHandle: "Swipe down to close drawer",
            titleSpeedLimit: "Speed Limit (MUTCD/International Standard)",
            titleBatterySaver: "OLED Thermal & Battery Saver HUD Mode",
            titleCompass: "Toggle Compass Mode (Heading-Up / North-Up)",
            titleRecenterGps: "Recenter Map to My GPS Location",
            roadBadgeHighway: "Highway",
            roadBadgeToll: "Toll",
            roadBadgeTollbooth: "Toll Booth",
            bannerDistPlaceholder: "-- ahead",
            titleUseGps: "Reset to My GPS Location",
            arrivalTitle: "🏁 Arrived at Destination!",
            arrivalSub: "Free drive continues. Stop free drive to restore the screen timeout.",
            arrivalLblTime: "Trip Time",
            arrivalLblDist: "Distance",
            arrivalLblMode: "Selected Route",
            arrivalLblScore: "Predicted glare · last route",
            arrivalScoreComfort: "Unavailable",
            arrivalBtnConfirm: "Back to map",
            // Turn-by-turn maneuver keys
            turnLeft: "Turn left",
            turnRight: "Turn right",
            turnSlightLeft: "Bear left",
            turnSlightRight: "Bear right",
            turnSharpLeft: "Sharp left",
            turnSharpRight: "Sharp right",
            turnUturn: "U-turn",
            turnStraight: "Continue straight",
            turnRoundabout: "Roundabout",
            turnMerge: "Merge",
            turnArrive: "Arrive",
            turnFork: "Fork",
            turnEndOfRoad: "End of road",
            turnAhead: "ahead",
            turnToward: "onto",
            turnBannerSafe: "Safe driving",
            turnBannerGlare: "⚠️ Estimated sun-glare risk ahead!",
            estimateNote: "Experimental estimate",
            offlineRouteUnavailable: "A real road route cannot be calculated while offline.",
            offlineSearchUnavailable: "Save a local road/address area first. Offline search only includes addresses recorded in that saved area.",
            routeClosureError: "All returned routes cross confirmed full closures. Try another arrival point or search again later. No closure-free detour was found.",
            routeNetworkError: "The routing service could not be reached. A real road route cannot be calculated offline.",
            existingRouteKept: "Keeping the previous route.",
            searchNetworkError: "The place-search services could not be reached.",
            roadDataUnavailable: "Road-rule data is unavailable; speed-limit and sign indicators may be incomplete.",
            mapAttribution: "Map data",
            permissionTitle: "Location access",
            permissionSubtitle: "GPS is used only after you choose to start navigation.",
            permissionAllow: "Allow location",
            permissionContinue: "Continue without GPS",
            permissionChecking: "Checking location permission…",
            permissionAllowed: "Location permission is allowed.",
            permissionDenied: "Location is blocked. Enable it in Android settings.",
            permissionPrompt: "Permission is requested only after you press Allow.",
            pipTitle: "Picture-in-picture",
            pipAutoTitle: "Auto-enter while navigating",
            pipAutoDesc: "Optional; no overlay or background-location permission is requested.",
            pipSettings: "Open Android PiP settings",
            pipUnsupported: "PiP is not available in this web build/device.",
            pipSupported: "PiP is supported on this Android device."
        }
    };

    function setLanguage(lang) {
        if (translations[lang]) {
            currentLang = lang;
            applyUiLanguage();
        }
    }

    function getLanguage() {
        return currentLang;
    }

    function getText(key) {
        const dict = translations[currentLang] || translations['ko-KR'];
        return dict[key] !== undefined ? dict[key] : key;
    }

    function applyUiLanguage() {
        const dict = translations[currentLang] || translations['ko-KR'];

        if (document.title && dict.docTitle) {
            document.title = dict.docTitle;
        }

        const setElemText = (id, text) => {
            const el = document.getElementById(id);
            if (el && text !== undefined) el.innerText = text;
        };

        const setElemHtml = (id, html) => {
            const el = document.getElementById(id);
            if (el && html !== undefined) el.innerHTML = html;
        };

        const setElemTitle = (id, title) => {
            const el = document.getElementById(id);
            if (el && title !== undefined) el.title = title;
        };

        const settingsText = currentLang.startsWith('ko') ? {
            'junction-auto-label': '교차로 자동 확대', 'app-update-section-title': '앱 업데이트', 'check-update-label': '업데이트 확인',
            'offline-section-title': '오프라인 도로', 'road-save-label': '주변 도로 저장', 'road-delete-label': '저장 도로 삭제',
            'road-pack-help': '선택 다운로드 · 최대 12MB · 7일 유효 · 저장 도로·주소·장소만 사용 · 지도 타일 미포함',
            'diagnostics-section-title': '주행 진단', 'drive-export-label': '기록 내보내기', 'drive-delete-label': '저장 기록 삭제',
            'drive-record-help': '선택 시 위치·시간을 기기에만 기록합니다. 외부 업로드는 없습니다.', 'btn-cancel-update': '다운로드 취소'
        } : {
            'junction-auto-label': 'Junction auto zoom', 'app-update-section-title': 'App update', 'check-update-label': 'Check for updates',
            'offline-section-title': 'Offline roads', 'road-save-label': 'Save nearby roads', 'road-delete-label': 'Delete road pack',
            'road-pack-help': 'Optional download, max 12 MB, valid 7 days. Saved roads/addresses/places only; no map tiles.',
            'diagnostics-section-title': 'Drive diagnostics', 'drive-export-label': 'Export recording', 'drive-delete-label': 'Delete recordings',
            'drive-record-help': 'Opt-in location and time recording on this device. No upload.', 'btn-cancel-update': 'Cancel download'
        };
        Object.entries(settingsText).forEach(([id, value]) => setElemText(id, value));
        setElemText('drive-record-label', getText(document.getElementById('btn-drive-record')?.dataset.recording === 'true' ? 'recordStop' : 'recordStart'));
        const settingsButton = document.getElementById('mobile-toggle-panel');
        if (settingsButton) settingsButton.setAttribute('aria-label', currentLang.startsWith('ko') ? '설정' : 'Settings');
        // Title Attributes
        setElemTitle('btn-header-home', dict.titleHome);
        setElemTitle('btn-find-shaded-rest', dict.titleShadedRest);
        setElemTitle('btn-toggle-lang', dict.titleLangToggle);
        setElemTitle('btn-toggle-voice', dict.titleVoiceToggle);
        setElemTitle('gps-warning-icon', dict.titleGpsWarning);
        setElemTitle('mobile-toggle-panel', dict.titleDrawer);
        setElemTitle('drawer-drag-handle', dict.titleDragHandle);
        setElemTitle('speed-limit-badge-kr', dict.titleSpeedLimit);
        setElemTitle('btn-toggle-battery-saver', dict.titleBatterySaver);
        setElemTitle('btn-toggle-compass', dict.titleCompass);
        setElemTitle('btn-recenter-gps', dict.titleRecenterGps);

        setElemText('logo-tagline-text', dict.logoTagline);
        setElemHtml('btn-find-shaded-rest', `<i class="fa-solid fa-umbrella"></i> <span>${dict.shadedRestBtn}</span>`);
        setElemText('search-modal-title', dict.searchTitle);
        setElemText('search-modal-sub', dict.searchSub);
        setElemHtml('origin-label-text', `<i class="fa-solid fa-circle-dot"></i> ${dict.originLabel}`);
        setElemHtml('dest-label-text', `<i class="fa-solid fa-location-dot"></i> ${dict.destLabel}`);
        setElemHtml('fav-title-text', `<i class="fa-solid fa-star" style="color:#fbbf24;"></i> ${dict.favTitle}`);
        setElemHtml('recent-title-text', `<i class="fa-solid fa-clock-rotate-left"></i> ${dict.recentTitle}`);
        setElemText('btn-clear-history', dict.clearHistoryBtn);
        setElemHtml('btn-confirm-destination', `<i class="fa-solid fa-route"></i> ${dict.confirmStartBtn}`);
        ['btn-start-free-drive'].forEach(id => {
            const button = document.getElementById(id);
            if (!button) return;
            const active = button.classList.contains('active');
            button.innerHTML = active
                ? `<i class="fa-solid fa-square"></i> ${dict.freeDriveStop}`
                : `<i class="fa-solid fa-gauge-high"></i> ${dict.freeDriveStart}`;
        });
        
        setElemText('about-title-text', dict.aboutTitle);
        setElemText('lbl-app-name', dict.lblAppName);
        setElemText('lbl-app-ver', dict.lblAppVer);
        setElemText('lbl-app-dev', dict.lblAppDev);
        setElemText('lbl-app-web', dict.lblAppWeb);
        setElemText('lbl-app-cert', dict.lblAppCert);
        setElemText('about-disclaimer', dict.aboutDisclaimer);
        setElemText('btn-close-about-modal', dict.btnCloseAbout);

        setElemHtml('drawer-reset-title', `<i class="fa-solid fa-location-arrow"></i> ${dict.drawerResetTitle}`);
        setElemHtml('btn-open-search-modal', `<i class="fa-solid fa-magnifying-glass"></i> ${dict.openSearchBtn}`);
        setElemHtml('drive-options-title', `<i class="fa-solid fa-gear"></i> ${dict.driveOptionsTitle}`);
        setElemText('auto-dark-title', dict.autoDarkTitle);
        setElemText('auto-dark-desc', dict.autoDarkDesc);
        setElemText('toll-free-title', dict.tollFreeTitle);
        setElemText('toll-free-desc', dict.tollFreeDesc);
        setElemText('satellite-title', dict.satelliteTitle);
        setElemText('satellite-desc', dict.satelliteDesc);
        setElemText('map-layer-subtitle', dict.mapLayerSubtitle);
        setElemText('permission-onboarding-title', dict.permissionTitle);
        setElemText('permission-onboarding-subtitle', dict.permissionSubtitle);
        setElemText('btn-request-location', dict.permissionAllow);
        setElemText('btn-skip-onboarding', dict.permissionContinue);
        setElemText('permission-onboarding-status', dict.permissionChecking);
        setElemText('pip-settings-title', dict.pipTitle);
        setElemText('auto-free-drive-title', dict.autoFreeDriveTitle);
        setElemText('auto-free-drive-desc', dict.autoFreeDriveDesc);
        setElemText('pip-auto-title', dict.pipAutoTitle);
        setElemText('pip-auto-desc', dict.pipAutoDesc);
        setElemText('btn-pip-settings', dict.pipSettings);
        setElemText('btn-about-app', dict.aboutAppBtn);

        setElemHtml('time-card-title', `<i class="fa-solid fa-clock"></i> ${dict.timeCardTitle}`);
        setElemHtml('btn-now-time', `<i class="fa-solid fa-bolt"></i> ${dict.btnNowTime}`);
        setElemText('azimuth-lbl', dict.azimuthLbl);
        setElemText('elevation-lbl', dict.elevationLbl);

        setElemHtml('traffic-card-title', `<i class="fa-solid fa-route"></i> ${dict.trafficCardTitle}`);
        setElemText('estimate-note', dict.estimateNote);
        setElemText('fastest-title-text', dict.fastestTitle);
        setElemText('glare-title-text', dict.glareTitle);
        setElemText('shade-title-text', dict.shadeTitle);
        setElemText('desc-fastest', dict.fastestDesc);
        setElemText('desc-glare', dict.glareDesc);
        setElemText('desc-shade', dict.shadeDesc);
        setElemText('badge-rec-text', dict.badgeRec);

        setElemHtml('hud-card-title', `<i class="fa-solid fa-car-side"></i> ${dict.hudTitle}`);
        setElemText('meter-label-text', dict.meterLabel);
        setElemHtml('hazard-advice-text', `<i class="fa-solid fa-circle-info"></i> ${dict.hazardAdvice}`);
        
        setElemText('orig-chip-text', dict.origChip);
        const barDest = document.getElementById('bar-dest-text');
        if (barDest && (barDest.innerText === "목적지를 설정하세요" || barDest.innerText === "Set Destination")) {
            barDest.innerText = dict.barDestDefault;
        }
        setElemHtml('btn-top-bar-change', `<i class="fa-solid fa-magnifying-glass"></i> ${dict.btnTopBarChange}`);

        setElemText('sum-time-lbl', dict.sumTimeLbl);
        setElemText('sum-destination-lbl', dict.sumDestinationLbl);
        setElemText('sum-duration-lbl', dict.sumDurationLbl);
        setElemText('sum-dist-lbl', dict.sumDistLbl);

        setElemText('recenter-toast-title', dict.recenterToastTitle);
        setElemText('recenter-toast-sub', dict.recenterToastSub);
        setElemText('recenter-now-lbl', dict.recenterNow);

        setElemText('road-badge-highway-text', dict.roadBadgeHighway);
        setElemText('road-badge-toll-text', dict.roadBadgeToll);
        setElemText('road-badge-tollbooth-text', dict.roadBadgeTollbooth);

        setElemText('shaded-rest-btn-text', dict.shadedRestBtnText);
        setElemTitle('btn-use-gps', dict.titleUseGps);

        const timeDisp = document.getElementById('time-display-text');
        if (timeDisp && (timeDisp.innerText.includes('실시간') || timeDisp.innerText.includes('Live'))) {
            timeDisp.innerText = dict.timeLive;
        }

        ['eta-fastest', 'eta-glare', 'eta-shade'].forEach(id => {
            const el = document.getElementById(id);
            if (el && el.innerText.includes('--')) el.innerText = dict.etaPlaceholder;
        });

        const bannerDist = document.getElementById('banner-dist');
        if (bannerDist && bannerDist.innerText.includes('--')) {
            bannerDist.innerText = dict.bannerDistPlaceholder;
        }

        // The updater owns these labels and the live version/result state.

        setElemText('arrival-modal-title', dict.arrivalTitle);
        setElemText('arrival-modal-sub', dict.arrivalSub);
        setElemText('arrival-lbl-time', dict.arrivalLblTime);
        setElemText('arrival-lbl-dist', dict.arrivalLblDist);
        setElemText('arrival-lbl-mode', dict.arrivalLblMode);
        setElemText('arrival-lbl-score', dict.arrivalLblScore);
        if (!document.getElementById('arrival-val-score')?.dataset.hasEstimate) setElemText('arrival-val-score', dict.arrivalScoreComfort);
        setElemText('arrival-btn-confirm-text', dict.arrivalBtnConfirm);

        const compassTag = document.getElementById('compass-mode-tag');
        if (compassTag) {
            const isHeadingUp = document.getElementById('btn-toggle-compass')?.classList.contains('heading-up');
            compassTag.innerText = isHeadingUp ? dict.compassHeading : dict.compassNorth;
        }

        const directMapBtn = document.getElementById('btn-map-start-nav');
        if (directMapBtn) {
            const isLive = directMapBtn.classList.contains('active');
            const isFreeDrive = document.body.classList.contains('free-drive-active');
            directMapBtn.innerHTML = isLive ?
                `<i class="fa-solid fa-square"></i> ${isFreeDrive ? dict.freeDriveStop : dict.mapStopNav}` :
                `<i class="fa-solid fa-play"></i> ${dict.mapStartNav}`;
        }

        const liveNavBtn = document.getElementById('live-gps-nav-btn');
        if (liveNavBtn) {
            const isLive = liveNavBtn.classList.contains('active');
            const isFreeDrive = document.body.classList.contains('free-drive-active');
            liveNavBtn.innerHTML = isLive ?
                `<i class="fa-solid fa-square"></i> ${isFreeDrive ? dict.freeDriveStop : dict.liveNavStop}` :
                `<i class="fa-solid fa-location-arrow"></i> ${dict.liveNavStart}`;
        }

        const originInput = document.getElementById('origin-input');
        if (originInput) {
            originInput.placeholder = dict.originPlaceholder;
            if (!originInput.value || originInput.value.includes('내 위치') || originInput.value.includes('My Location')) {
                originInput.value = dict.originPlaceholder;
            }
        }

        window.SettingsLayout?.render();
        const destInput = document.getElementById('destination-input');
        if (destInput) destInput.placeholder = dict.destPlaceholder;
    }

    return {
        setLanguage: setLanguage,
        getLanguage: getLanguage,
        getText: getText,
        applyUiLanguage: applyUiLanguage
    };
})();
