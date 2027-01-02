/**
 * TTSVoice - Dynamic Context-Aware Turn-by-Turn Voice Navigation Engine
 * Proactive 200m Sun Glare Chime Warning, Native Android TTS, Automotive Web Audio Chime & Instant Language Switch.
 */

window.TTSVoice = (function () {
    let isMuted = false;
    try { isMuted = window.localStorage?.getItem('solarless_voice_muted') === 'true'; } catch (e) {}
    // Auto-detect browser language at load time to match I18n initial detection
    let currentLang = (navigator.language || navigator.userLanguage || '').toLowerCase().startsWith('ko') ? 'ko-KR' : 'en-US';
    let lastSpokenText = '';
    let lastSpokenTime = 0;
    let lastAnnouncedBucket = "";
    const glareEpisodes = window.AlertSettings?.glareGate();
    let glarePending=false,nearTurnUntil=0;
    let lastTurnAnnounceTime = 0;
    let audioCtx = null;
    let interruptionActive = false;
    let speechGeneration = 0;
    let stopBarrier = Promise.resolve();
    let turnProtectedUntil = 0;
    const spokenStages = new Map();
    let guidancePaused = false;
    let voiceFallbackNotified = false;
    let currentTurnKey="",activeSpeechTurnKey="";
    let turnUpdateBarrier=Promise.resolve();
    const spokenDistance = meters => window.NavigationUnits.distance(meters, { speech: true, language: currentLang });
    let newRouteNotice=false,uncertainSince=null,uncertainSpoken=false;
    let lastEntrancePreview=null;
    let turnRetry=null;
    function deniedTurn(options, result={}) {
        const key=options.turnKey;
        if(!key||key!==currentTurnKey||spokenStages.get(key)!==options.milestone)return;
        if(options.previousMilestone)spokenStages.set(key,options.previousMilestone);
        else spokenStages.delete(key);
        if(options.entrancePreview)lastEntrancePreview=null;
        lastTurnAnnounceTime=0;
        turnProtectedUntil=0;
        turnRetry={key,until:result.reason==='focus-transient'?Infinity:
            Date.now()+Math.max(250,Math.min(10000,Number(result.retryMs)||2000))};
    }

    function resetGuidance() {
        turnRetry=null;
        newRouteNotice=false;uncertainSince=null;uncertainSpoken=false;
        lastEntrancePreview=null;
        guidancePaused = false;
        currentTurnKey="";activeSpeechTurnKey="";
        glareEpisodes?.reset();nearTurnUntil=0;
        stopSpeech();
        spokenStages.clear();
        turnProtectedUntil = 0;
        lastTurnAnnounceTime = 0;
        lastSpokenText = '';
    }
    function pauseGuidance(preserveStages=false) {
        if (!preserveStages && spokenStages.size) spokenStages.clear();
        if (guidancePaused) return;
        guidancePaused = true;
        stopSpeech();
        turnProtectedUntil = 0;
        lastTurnAnnounceTime = 0;
    }

    function getAudioContext() {
        if (!audioCtx) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (AudioContext) audioCtx = new AudioContext();
        }
        if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume().catch(e => {});
        }
        return audioCtx;
    }

    /* Synthesize Crisp Automotive 2-Tone Warning Chime (Ding-Dong / Beep-Beep) */
    function playWarningChime(type = 'speeding') {
        if (isMuted) return;
        try {
            const ctx = getAudioContext();
            if (!ctx) return;

            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();

            osc.type = 'sine';

            if (type === 'speeding') {
                // High alert two-pitch chime: 987.77Hz (B5) -> 1318.51Hz (E6)
                osc.frequency.setValueAtTime(987.77, now);
                osc.frequency.setValueAtTime(1318.51, now + 0.12);

                gain.gain.setValueAtTime(0.3, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

                osc.connect(gain);
                gain.connect(ctx.destination);

                osc.start(now);
                osc.stop(now + 0.45);
            } else {
                // Gentle sun glare notification chime: 587.33Hz (D5) -> 880Hz (A5)
                osc.frequency.setValueAtTime(587.33, now);
                osc.frequency.setValueAtTime(880.0, now + 0.15);

                gain.gain.setValueAtTime(0.2, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

                osc.connect(gain);
                gain.connect(ctx.destination);

                osc.start(now);
                osc.stop(now + 0.5);
            }
        } catch (e) {
            console.warn("Chime synth warning:", e);
        }
    }

    function setLanguage(lang) {
        if (window.NativeNavigation) window.NativeNavigation.invalidate();
        stopSpeech();
        if (lang === 'en' || lang === 'en-US') {
            currentLang = 'en-US';
        } else {
            currentLang = 'ko-KR';
        }
        lastSpokenText = '';
        lastAnnouncedBucket = '';
    }

    function toggleMute() {
        isMuted = !isMuted;
        try { window.localStorage?.setItem('solarless_voice_muted', String(isMuted)); } catch (e) {}
        const native = window.Capacitor?.Plugins?.Pip;
        if (native?.setGuidanceMuted) native.setGuidanceMuted({ muted: isMuted }).catch(() => {});
        if (isMuted) {
            stopSpeech();
        }
        return isMuted;
    }

    function stopSpeech() {
        speechGeneration++;
        if (window.speechSynthesis) window.speechSynthesis.cancel();
        const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.TextToSpeech;
        // Serialize native stop operations. A delayed stop must not cut off a
        // newer utterance, and a rejected stop must not become unhandled.
        stopBarrier = stopBarrier.then(() => window.Capacitor?.Plugins?.Pip?.stopFocusedSpeech
            ? window.Capacitor.Plugins.Pip.stopFocusedSpeech() : plugin ? plugin.stop() : undefined).catch(() => {});
        return stopBarrier;
    }

    function handleInterruptionStart() {
        interruptionActive = true;
        stopSpeech();
    }

    function handleInterruptionEnd() {
        interruptionActive = false;
        turnRetry=null;
        if(currentTurnKey)spokenStages.delete(currentTurnKey);
        currentTurnKey='';
        // Permit the next accepted GPS fix to repeat the current maneuver.
        // A call or another full-screen interruption may have hidden or
        // silenced the instruction that was emitted immediately beforehand.
        lastSpokenText = '';
        lastSpokenTime = 0;
        lastTurnAnnounceTime = 0;
        lastAnnouncedBucket = '';
        turnProtectedUntil = 0;
    }

    function showVoiceToast(text) {
        if (typeof document === 'undefined') return;
        let toast = document.getElementById('voice-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'voice-toast';
            toast.className = 'voice-toast-banner';
            if (document.body) document.body.appendChild(toast);
        }

        if (toast) {
            toast.replaceChildren();
            const icon = document.createElement('i');
            icon.className = 'fa-solid fa-volume-high';
            const message = document.createElement('span');
            // Voice text may include an external road/place name. Keep it as
            // text so it cannot become executable markup in the toast.
            message.textContent = String(text);
            toast.append(icon, document.createTextNode(' '), message);
            toast.classList.add('active');

            clearTimeout(toast.timer);
            toast.timer = setTimeout(() => {
                toast.classList.remove('active');
            }, 4500);
        }
    }

    async function speak(text, force = false, playChimeType = null, priority = 0, roadNames = [], options = {}) {
        if (!text || interruptionActive) return false;
        const now = Date.now(),alertType=options.alertType||playChimeType;
        if (priority < 2 && now < Math.max(turnProtectedUntil,nearTurnUntil)) return false;
        if(alertType&&window.AlertSettings&&!window.AlertSettings.allows(alertType,'visual'))return false;
        if(alertType&&(isMuted||window.AlertSettings&&!window.AlertSettings.allows(alertType,'voice'))){showVoiceToast(text);return true;}
        if(isMuted)return false;
        if (!force && text === lastSpokenText && now - lastSpokenTime < 4000) return false;
        lastSpokenText = text;
        lastSpokenTime = now;
        if (priority === 2) turnProtectedUntil = now + Math.min(12000,Math.max(6000,text.length*65));
        const stopped = stopSpeech();
        activeSpeechTurnKey=options.turnKey||"";
        const generation = speechGeneration;
        const utteranceId = `web-${now}-${generation}`;
        if(playChimeType==='glare')window.FieldJournal?.spoken?.(utteranceId,now);
        const language = options.language || currentLang;
        let segments = window.NavigationGuidance.speechSegments(text, language, roadNames);
        const preferences = window.VoiceSettings?.get() || {rate:1,pitch:1,koVoice:'',enVoice:''};
        await stopped;
        if(options.turnKey)await turnUpdateBarrier;
        if (generation !== speechGeneration || isMuted || interruptionActive || options.turnKey&&options.turnKey!==currentTurnKey) return false;
        if (playChimeType && !window.Capacitor?.Plugins?.Pip?.speakFocused) playWarningChime(playChimeType);
        showVoiceToast(text);
        if (window.dispatchEvent && window.CustomEvent) window.dispatchEvent(new CustomEvent('solarless:voice', { detail: { text, utteranceId, timestamp: now, priority, lang:language, status: 'requested',turn:!!options.turnKey } }));
        const focused = window.Capacitor?.Plugins?.Pip;
        if (focused?.speakFocused) {
            try {
                const result = await focused.speakFocused({ text, lang: language, segments, turnKey:options.turnKey||'' });
                if (generation !== speechGeneration) return false;
                if (!result.accepted) deniedTurn(options,result);
                if(result.onDeviceVoiceUnavailable)showVoiceToast(currentLang.startsWith('ko')?'기기용 음성을 설치한 뒤 다시 시도해 주세요.':'Install an on-device voice, then try again.');
                else if (result.languageFallback) showVoiceToast(currentLang.startsWith('ko') ? '영어 음성이 없어 한국어 음성으로 안내합니다. Android 음성 출력 설정에서 영어 음성을 설치해 주세요.' : 'English voice unavailable. Check Android text-to-speech settings.');
                else if(result.voiceFallback&&!voiceFallbackNotified){voiceFallbackNotified=true;showVoiceToast(currentLang.startsWith('ko')?'선택한 목소리가 없어 같은 언어의 기본 음성으로 안내합니다.':'Selected voice unavailable. Using the language default.');}
                if (window.dispatchEvent && window.CustomEvent) window.dispatchEvent(new CustomEvent('solarless:voice', { detail: { text, utteranceId, timestamp: Date.now(), status: result.accepted ? 'accepted' : 'denied', source: 'native-foreground',reason:result.reason,retryMs:result.retryMs,group:result.group,lang:language } }));
                return result.accepted === true;
            } catch (e) {
                window.FieldJournal?.trace?.('voice',{utteranceId,status:'error',source:'native-foreground'});
                if(generation===speechGeneration)deniedTurn(options);return false;
            }
        }

        // The focused Android owner reads persisted settings itself, including
        // screen-off guidance. Browser/legacy fallback applies the same plan.
        segments = window.NavigationGuidance.voicePlan(segments, language);
        // 1. Native Android Capacitor TextToSpeech Plugin
        if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.TextToSpeech) {
            let completed = 0;
            try {
                const plugin=window.Capacitor.Plugins.TextToSpeech;
                const voices=(await plugin.getSupportedVoices()).voices||[];
                const plan=segments.map(segment=>{
                    const id=segment.lang.startsWith('ko')?preferences.koVoice:preferences.enVoice;
                    const usable=v=>v.localService===true&&v.lang.replace('_','-').split('-')[0]===segment.lang.split('-')[0];
                    let index=voices.findIndex(v=>usable(v)&&id&&('web:'+v.voiceURI===id||id.endsWith(':'+v.voiceURI)));
                    if(index<0)index=voices.findIndex(v=>usable(v)&&v.lang===segment.lang);
                    if(index<0)index=voices.findIndex(usable);
                    if(index<0)throw Error('ON_DEVICE_VOICE_UNAVAILABLE');
                    return {...segment,voice:index};
                });
                for (const segment of plan) {
                    if (generation !== speechGeneration || isMuted || interruptionActive) return false;
                    await window.Capacitor.Plugins.TextToSpeech.speak({
                    text: segment.text,
                    lang: segment.lang,
                    rate: preferences.rate,
                    pitch: preferences.pitch,
                    volume: 1.0,
                    category: 'ambient',
                    voice: segment.voice
                });
                    window.FieldJournal?.trace?.('voice',{utteranceId,status:'completed',source:'capacitor',part:completed,lang:segment.lang});
                    completed++;
                }
                return true;
            } catch (err) {
                if (generation !== speechGeneration || isMuted || interruptionActive) return false;
                if (completed) { deniedTurn(options); return false; }
                console.warn("Capacitor Native TTS fallback to Web Speech:", err);
            }
        }

        // 2. Web Speech API Fallback
        if (window.speechSynthesis) {
            try {
                window.speechSynthesis.resume();

                const queued=[];
                for (const segment of segments) {
                const utterance = new SpeechSynthesisUtterance(segment.text);
                utterance.lang = segment.lang;
                utterance.rate = preferences.rate;
                utterance.pitch = preferences.pitch;

                const voices = window.speechSynthesis.getVoices().filter(v=>v.localService!==false);
                if (voices && voices.length > 0) {
                    const id=segment.lang.startsWith('ko')?preferences.koVoice:preferences.enVoice;
                    const compatible=v=>v.lang.replace('_','-').split('-')[0]===segment.lang.split('-')[0];
                    const match = voices.find(v=>'web:'+v.voiceURI===id&&compatible(v)) || voices.find(v=>compatible(v)&&v.lang===segment.lang) || voices.find(compatible);
                    if (match) utterance.voice = match;
                }
                if(!utterance.voice){showVoiceToast(currentLang.startsWith('ko')?'기기용 음성을 설치한 뒤 다시 시도해 주세요.':'Install an on-device voice, then try again.');deniedTurn(options);return false;}
                const part=queued.length;
                const log=status=>window.FieldJournal?.trace?.('voice',{utteranceId,status,part,lang:segment.lang});
                utterance.onstart=()=>log('started');
                utterance.onend=()=>log('completed');
                utterance.onerror=e=>log(['interrupted','canceled'].includes(e.error)?'cancelled':'error');
                queued.push(utterance);
                }
                for(const utterance of queued)window.speechSynthesis.speak(utterance);
                return true;
            } catch (err) {
                console.warn("Web Speech API Error:", err);
            }
        }
    }

    /* Proactive 200m Sun Glare Chime Warning */
    function announceProactiveGlareWarning(heading, glareRisk) {
        const now=Date.now(),eligible=glareEpisodes?.observe(glareRisk,now);
        if(!eligible||glarePending||!window.AlertSettings?.allows('glare','visual'))return;
        const text=currentLang.startsWith('ko')?'현재 구간에 눈부심이 예상됩니다. 전방 시야를 확인하세요.':'Sun glare is predicted on this section. Check visibility ahead.';
        glarePending=true;
        Promise.resolve(speak(text,true,'glare')).then(accepted=>{if(accepted)glareEpisodes?.sent(glareRisk,Date.now());}).finally(()=>{glarePending=false;});
    }
    function announceNavHazard(distanceMeters,heading,glareRisk,stepName=''){announceProactiveGlareWarning(heading,glareRisk);}

    let lastRoadTypeState = 'normal'; // 'normal' | 'free_highway' | 'toll_road' | 'toll_highway'
    let lastRoadAnnounceTime = 0;
    let lastTollBoothAnnounceTime = 0;

    /* 3-Tier Highway & Toll Road Entry & Toll Booth Voice Engine */
    let roadPending=false;
    function announceRoadEnvironment(roadData) {
        if(!roadData||roadPending||!window.AlertSettings?.allows('road','visual'))return;
        const now=Date.now(),ko=currentLang.startsWith('ko');
        const type=roadData.isMotorway?(roadData.isToll?'toll_highway':'free_highway'):(roadData.isToll?'toll_road':'normal');
        if(type==='normal')lastRoadTypeState='normal';
        const booth=roadData.isTollBoothAhead&&now-lastTollBoothAnnounceTime>60000;
        if(!booth&&(type==='normal'||type===lastRoadTypeState||now-lastRoadAnnounceTime<=90000))return;
        const text=booth?(ko?'잠시 후 요금소가 있습니다.':'Toll booth ahead.'):
            type==='toll_highway'?(ko?'유료 고속도로에 진입합니다.':'Entering toll highway.'):
            type==='free_highway'?(ko?'고속도로에 진입합니다.':'Entering highway.'):(ko?'유료 도로에 진입합니다.':'Entering toll road.');
        roadPending=true;
        Promise.resolve(speak(text,true,booth?'glare':null,0,[],{alertType:'road'})).then(accepted=>{
            if(!accepted)return;
            if(booth)lastTollBoothAnnounceTime=Date.now();else{lastRoadAnnounceTime=Date.now();lastRoadTypeState=type;}
        }).finally(()=>{roadPending=false;});
    }

    /**
     * Convert OSRM maneuver type+modifier to localized turn instruction text.
     */
    function getManeuverText(type, modifier) {
        const isKo = currentLang.startsWith('ko');

        // Map OSRM modifier to i18n key
        const modifierMap = {
            'left': 'turnLeft',
            'right': 'turnRight',
            'slight left': 'turnSlightLeft',
            'slight right': 'turnSlightRight',
            'sharp left': 'turnSharpLeft',
            'sharp right': 'turnSharpRight',
            'uturn': 'turnUturn',
            'straight': 'turnStraight'
        };

        const typeMap = {
            'roundabout': 'turnRoundabout',
            'rotary': 'turnRoundabout',
            'merge': 'turnMerge',
            'fork': 'turnFork',
            'end of road': 'turnEndOfRoad',
            'arrive': 'turnArrive'
        };

        // Priority: specific type overrides, then modifier-based
        if (type === 'arrive') {
            return window.I18n ? window.I18n.getText('turnArrive') : (isKo ? '도착' : 'Arrive');
        }

        if (typeMap[type] && !modifier) {
            return window.I18n ? window.I18n.getText(typeMap[type]) : type;
        }

        const modKey = modifierMap[modifier];
        if (modKey) {
            return window.I18n ? window.I18n.getText(modKey) : modifier;
        }

        // Fallback for roundabout with modifier
        if (type === 'roundabout' || type === 'rotary') {
            const base = window.I18n ? window.I18n.getText('turnRoundabout') : (isKo ? '로터리' : 'Roundabout');
            if (modifier && modifierMap[modifier]) {
                const dir = window.I18n ? window.I18n.getText(modifierMap[modifier]) : modifier;
                return `${base} ${dir}`;
            }
            return base;
        }

        return window.I18n ? window.I18n.getText('turnStraight') : (isKo ? '직진' : 'Continue straight');
    }

    // Announce each maneuver phase once; speed changes cannot replay an older phase.
    function announceTurnManeuver(maneuver, distanceMeters, speedKmh = 0, repeat = false, nearEndpoint=false) {
        uncertainSince=null;uncertainSpoken=false;
        const nextKey=maneuver&&maneuver.type!=='arrive'&&Number.isFinite(distanceMeters)&&distanceMeters>=-8 ? `${maneuver.sequence ?? ''}|${maneuver.location}|${maneuver.type}|${maneuver.modifier}` : '';
        if(nextKey!==currentTurnKey){
            turnRetry=null;
            currentTurnKey=nextKey;
            if(activeSpeechTurnKey&&activeSpeechTurnKey!==nextKey){stopSpeech();activeSpeechTurnKey='';turnProtectedUntil=0;}
            turnUpdateBarrier=Promise.resolve(window.Capacitor?.Plugins?.Pip?.updateSpeechTurn?.({turnKey:nextKey})).catch(()=>{});
        }
        if (isMuted || interruptionActive || !nextKey || (turnRetry?.key===nextKey && Date.now()<turnRetry.until)) return;
        const now = Date.now();
        guidancePaused = false;
        const limits = window.NavigationGuidance.thresholds(speedKmh, maneuver);
        const gap=maneuver.cue?.passGap;
        const pass=maneuver.ordinalReliable && distanceMeters>gap+6 && distanceMeters<gap+45;
        const close=!repeat&&!pass&&window.NavigationGuidance.closeCue?.(distanceMeters,speedKmh,newRouteNotice);
        const stage = distanceMeters <= limits.execute || close ? 3 : distanceMeters <= limits.prepare ? 2 : distanceMeters <= limits.preview || newRouteNotice || repeat ? 1 : 0;
        if(stage>=2)nearTurnUntil=now+2000;
        if (!stage) return;
        const key = `${maneuver.sequence ?? ''}|${maneuver.location}|${maneuver.type}|${maneuver.modifier}`;
        const milestone=stage*2+(stage===2&&pass?1:0);
        const previousMilestone=spokenStages.get(key)||0;
        if (!repeat && previousMilestone >= milestone) return;
        // An uncertain entrance may produce a second plan for the identical
        // U-turn. Only suppress its repeat preview, never prepare/execute.
        const entrancePreview=nearEndpoint&&stage===1&&(maneuver.modifier==='uturn'||maneuver.type==='uturn')&&
            Array.isArray(maneuver.location)?maneuver.location.join(','):null;
        if(!repeat&&entrancePreview&&lastEntrancePreview?.point===entrancePreview&&now-lastEntrancePreview.at<60000){
            newRouteNotice=false;return;
        }
        // A newly reached close turn can supersede the prior turn's cooldown.
        if (!repeat && stage !== 3 && now - lastTurnAnnounceTime < 2500) return;
        spokenStages.set(key, Math.max(milestone,previousMilestone));
        if (spokenStages.size > 128) spokenStages.delete(spokenStages.keys().next().value);
        lastTurnAnnounceTime = now;
        if(entrancePreview)lastEntrancePreview={point:entrancePreview,at:now};
        const isKo = currentLang.startsWith('ko');
        const guidance=window.NavigationGuidance;
        const plan=guidance.voiceCue(maneuver,currentLang,getManeuverText,maneuver.cue);
        const next=maneuver.following;
        const following=next&&{...guidance.voiceCue(next,currentLang,getManeuverText),distanceAfter:next.distanceAfter};
        let message=guidance.voiceMessage(plan,following,stage,distanceMeters,speedKmh,isKo,spokenDistance,maneuver.ordinalReliable,window.VoiceSettings?.get()?.rate||1);
        if(newRouteNotice){message=(isKo?'새 경로입니다. ':'New route. ')+message;newRouteNotice=false;}
        speak(message,true,null,2,[maneuver.name,maneuver.ref,maneuver.destinations,next?.name,next?.ref],{turnKey:key,milestone:Math.max(milestone,previousMilestone),previousMilestone,entrancePreview});
    }

    function preview() {
        const imperial=window.NavigationUnits?.system()==='imperial';
        const d=window.NavigationUnits?.distance(imperial?965.6064:1600,{speech:true,language:currentLang});
        const message = currentLang.startsWith('ko') ? (d?d+' 앞에서':'잠시 후')+' Lee St.로 우회전하세요. 이어서 Harvard Ave. 방면으로 좌회전하세요.'
            : (d?'In '+d:'Shortly')+', turn right onto Lee St. Then turn left toward Harvard Ave.';
        return speak(message, true, null, 0, ['Lee St.', 'Harvard Ave.']);
    }
    function previewLanguage(language) {
        const lang=language==='ko-KR'?'ko-KR':'en-US';
        const text=lang==='ko-KR'?'잠시 후 Harvard Ave.에서 우회전하세요. 목적지까지 안내하겠습니다.':'Shortly, turn right onto Lee Street. Then continue toward Harvard Avenue.';
        return speak(text,true,null,0,['Harvard Ave.'],{language:lang});
    }

    return {
        markNewRoute:()=>{newRouteNotice=true;},
        uncertainPosition:(temporary=false)=>{
            pauseGuidance(temporary);
            uncertainSince??=Date.now();
            if(!uncertainSpoken&&Date.now()-uncertainSince>=4000){
                uncertainSpoken=true;
                speak(currentLang.startsWith('ko')?'위치가 정확하지 않습니다. 확인되면 다시 안내합니다.':'Position uncertain. Guidance will resume when your location is clear.',true,null,2);
            }
        },
        resetGuidance, pauseGuidance, refreshUnits: stopSpeech, preview, previewLanguage,
        setLanguage: setLanguage,
        toggleMute: toggleMute,
        speak: speak,
        handleInterruptionStart: handleInterruptionStart,
        handleInterruptionEnd: handleInterruptionEnd,
        playWarningChime: playWarningChime,
        observeGlareRecovery: risk=>glareEpisodes?.observe(risk,Date.now()),
        announceProactiveGlareWarning: announceProactiveGlareWarning,
        announceNavHazard: announceNavHazard,
        announceRoadEnvironment: announceRoadEnvironment,
        announceTurnManeuver: announceTurnManeuver,
        getManeuverText: getManeuverText,
        isMuted: () => isMuted,
        getLanguage: () => currentLang
    };
})();
