/* UI orchestration; the app owns active guidance and explicitly commits proposals. */
window.JourneyControls={create(api){
    const $=id=>document.getElementById(id),ko=()=>I18n.getLanguage().startsWith('ko');
    const text=(a,b)=>ko()?a:b;
    let tripController=null,tripMap=null,tripLayers=null,tripGeneration=0,tripBusy=false,lastPreviewAt=0;
    const stopChoice=$('stop-choice');
    let legRequest=null,legContext=null,legError='',choiceSnapshot=null;
    let proposal=null,proposalController=null,lastProposalAt=0,lastClosureKey='',dismissedKey='';
    const continuity=rootContinuity();
    function rootContinuity(){return window.JourneyContinuityUI?.create(api);}
    const routeKey=route=>EtaLearning.routeKey(route),endKey=end=>JSON.stringify([end?.lat,end?.lng]);
    const distance=(a,b)=>ShadowRouter.calculateDistanceMeters(a.lat,a.lng,b.lat,b.lng);
    function snapshot(){const s=api.state();return {...s,routeKey:routeKey(s.route),destinationKey:endKey(s.end),position:s.start,now:Date.now()};}
    // Both lines share a north-up frame. Never pan the driver's map to a remote fork.
    function overview(current,other){
        const [x,y]=current[0],cos=Math.cos(y*Math.PI/180);
        const sample=coords=>{
            const step=Math.max(1,Math.ceil((coords.length-1)/160)),points=[];
            for(let i=0;i<coords.length-1;i+=step)points.push(coords[i]);
            return [...points,coords.at(-1)].map(([lng,lat])=>[(lng-x)*cos,y-lat]);
        };
        const a=sample(current),b=sample(other),points=a.concat(b);
        const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
        const left=Math.min(...xs),top=Math.min(...ys),w=Math.max(...xs)-left,h=Math.max(...ys)-top;
        const scale=Math.min(54/(w||1e-9),42/(h||1e-9));
        const px=v=>(32+(v-left-w/2)*scale).toFixed(1),py=v=>(26+(v-top-h/2)*scale).toFixed(1);
        const path=line=>'M'+line.map(([u,v])=>px(u)+','+py(v)).join('L');
        $('alternative-current').setAttribute('d',path(a));
        $('alternative-path').setAttribute('d',path(b));
        $('alternative-origin').setAttribute('cx',px(0));$('alternative-origin').setAttribute('cy',py(0));
    }
    let displayedChoice=null;
    // Language changes only repaint text. Do not restart the countdown, redraw maps or repeat speech.
    function refreshOfferText(){
        if(!displayedChoice)return;
        const {reason,saved,glare,sun,weighted,continuous,personal}=displayedChoice;
        const elapsed=n=>RoutePresentation.elapsedLabel(Math.abs(n),I18n.getLanguage());
        const time=Math.round(Math.abs(saved))===0?text('예상시간 동일','Same ETA'):
            elapsed(saved)+' '+(saved>0?text('단축','faster'):text('추가','longer'));
        const gain=reason==='glare'?text('강한 역광 ','Strong glare ')+elapsed(glare)+text(' 감소',' less'):
            reason==='continuous'?text('최장 연속 역광 ','Longest glare stretch ')+elapsed(continuous)+text(' 감소',' shorter'):
            reason==='sun'&&weighted>=90?text('예상 노출 ','Est. exposure ')+elapsed(weighted)+text(' 감소',' less'):
            reason==='sun'?text('직사광 ','Direct sun ')+elapsed(sun)+text(' 감소',' less'):time;
        $('alternative-gain').textContent=gain;
        const context=[];
        if(reason!=='time')context.push(time);
        if(reason==='continuous' && Math.round(glare)!==0)
            context.push(text('총역광 ','Total glare ')+(glare>0?'−':'+')+elapsed(glare));
        else if(reason!=='continuous' && Math.abs(continuous)>=15)
            context.push(text('최장 역광 ','Longest glare ')+(continuous>0?'−':'+')+elapsed(continuous));
        if(reason==='time'&&Math.abs(glare)>=30&&Math.abs(continuous)<15)
            context.push(text('예상 역광 ','Est. glare ')+(glare>0?'−':'+')+elapsed(glare));
        const trigger=displayedChoice.base?.trigger;
        const why={fork:['분기점 전','Before the fork'],'eta-shift':['도착 시각 변동','ETA changed'],weather:['날씨 변화','Weather changed'],
            sunset:['일몰 이후','After sunset'],cleared:['정체 해소','Queue cleared'],queue:['정체 감지','Queue detected'],'sun-ahead':['전방 햇빛','Sun ahead']}[trigger];
        if(why&&context.length<2)context.push(text(...why));
        if(personal)context.push(text('내 기록 ETA','Personal ETA'));
        $('alternative-context').textContent=context.join(' · ')||text('대안 경로','Alternative');
        const bubble=$('alternative-bubble');
        bubble.firstElementChild.textContent=gain;
        bubble.dataset.detail=context[0]||'';
        if(bubble.classList.contains('on-route'))bubble.lastElementChild.textContent=bubble.dataset.detail;
        $('alternative-keep').textContent=text('유지','Keep');
        $('alternative-switch').disabled=!!displayedChoice.rechecking;
        $('alternative-switch').textContent=displayedChoice.rechecking?text('확인 중','Checking'):text('변경','Switch');
        return [gain,reason==='time'?'':time].filter(Boolean).join(', ').replace('~',text('약 ','About '));
    }
    function showAlternative(choice,coordinates){
        const card=$('live-alternative');
        displayedChoice=choice;
        card.hidden=!choice;
        if(!choice){api.previewAlternative(null);return;}
        card.dataset.reason=choice.reason;
        overview(coordinates,choice.route.analyzed.coordinates);
        const summary=refreshOfferText();
        api.previewAlternative(choice.route,choice.split);
        const spoken=summary.replace(/(\d+) min\b/g,'$1 minutes').replace(/(\d+) s\b/g,'$1 seconds');
        TTSVoice.speak(text(`새 경로로 ${summary} 예상됩니다. 바꾸려면 마이크를 누르고 변경해 줘라고 말씀하세요.`,
            `New route. ${spoken}. To switch, tap the microphone and say switch route.`),false,null,0);
    }
    const alternatives=LiveAlternatives.create({
        now:()=>Date.now(),
        state:()=>{
            const driving=api.driving();
            return {...api.state(),...driving,constrained:driving.constrained||document.hidden||
                navigator.onLine===false||navigator.connection?.saveData||!$('closure-offer').classList.contains('hidden')};
        },
        remaining:()=>api.remaining(),search:(...args)=>api.compare(...args),metrics:a=>ShadowRouter.glareMetrics(a),
        availableSeconds:t=>api.availableSeconds?.(t),timing:(...args)=>api.timing?.(...args),
        quote:(route,base,current)=>api.quote?.(route,base,current),
        simple:(base,r)=>JourneyUpgrades.complexity(r).score<=JourneyUpgrades.complexity(base).score,
        key:r=>{
            // A moving start changes route IDs. Key the downstream turn sequence instead.
            const turns=(r.maneuvers||[]).filter(m=>m.type!=='arrive').slice(-10);
            return turns.length?JSON.stringify(turns.map(m=>[m.location,m.modifier])):routeKey(r);
        },
        aligned:(r,s,base)=>{
            const snap=NavigationGuidance.match(r,{...s.start,timestamp:s.fixAt,accuracy:s.accuracy,heading:s.heading,speedKmh:s.speed});
            if(!snap.isSnapped||snap.distMeters>25||Math.abs(snap.progressMeters-(s.progress-base.progress))>55)return false;
            const turn=NavigationGuidance.next(r,snap);
            return !!turn&&turn.distanceFromCar>Math.max(250,s.speed/3.6*16)&&turn.modifier!=='uturn';
        },
        display:showAlternative,refresh:refreshOfferText,commit:(data,r,cost)=>api.commit(data,r,cost),
        failed:e=>window.DebugLogger?.log('alternative-unavailable',{code:e?.code||'unavailable'})
    });
    $('alternative-keep').addEventListener('click',alternatives.clear);
    $('alternative-switch').addEventListener('click',alternatives.accept);
    document.addEventListener('visibilitychange',()=>{if(document.hidden&&!alternatives.listening())alternatives.clear('background');});
    function matchingPlan(){const p=TripTools.get(),s=api.state();return p&&TripTools.same(p.current.coords,s.completedStop?.end||s.end)?p:null;}
    const editor=TripEditor.create({...api,plan:matchingPlan});
    function render(){
        continuity?.render();
        const s=api.state(),p=matchingPlan(),c=JourneyUpgrades.complexity(s.route);
        $('route-preference-title').textContent=text('어떤 길을 우선할까요?','Which route do you prefer?');
        $('route-preference-label').textContent=text('우선순위','Priority');
        $('route-budget-label').textContent=text('최단시간 대비 허용 우회','Maximum extra driving time');
        for(const [i,label] of (ko()?['최단시간','편한 경로','역광 회피','그늘 우선']:['Fastest','Easier driving','Avoid glare','Prefer shade']).entries())$('route-preference').options[i].textContent=label;
        $('glare-weight-row').hidden=s.mode!=='glareFree';
        $('glare-weight-label').textContent=text('역광 회피 강도','Glare avoidance');
        $('glare-weight-note').textContent=text('0은 최단시간, 100은 허용한 우회 시간 안에서 역광 회피 우선','0 favors fastest. 100 prioritizes less glare within your detour limit.');
        if(document.activeElement!==$('glare-weight'))$('glare-weight').value=GlareContext.weight;
        $('glare-weight-value').textContent=$('glare-weight').value;
        $('route-preference').value=s.mode;$('route-budget').value=String(s.policy??s.budget);
        for(const o of $('route-budget').options)o.textContent=DetourPolicy.label(o.value,ko());
        window.NaviUI?.preferences();
        const choice=s.route&&s.data?.routes?.fastest?JourneyUpgrades.comfort(s.data.routes.fastest,s.route,s.budget):null;
        const comfort=s.mode==='simple'&&s.route ? (choice?.eligible
            ?text(`최단 대비 +${Math.max(0,choice.extraSeconds/60).toFixed(1)}분 · 회전 ${choice.turnsSaved>=0?'-':'+'}${Math.abs(choice.turnsSaved)}회 · 연속 회전 ${choice.rapidTurnsSaved>=0?'-':'+'}${Math.abs(choice.rapidTurnsSaved)}회 · 유턴 ${choice.uturnsSaved>=0?'-':'+'}${Math.abs(choice.uturnsSaved)}회 · 급회전 ${-choice.sharpTurnsSaved}회 · 분기 ${-choice.branchesSaved}회. `,
                `Vs fastest +${Math.max(0,choice.extraSeconds/60).toFixed(1)} min · ${choice.turnsSaved>=0?'-':'+'}${Math.abs(choice.turnsSaved)} turns · ${choice.rapidTurnsSaved>=0?'-':'+'}${Math.abs(choice.rapidTurnsSaved)} close turns · ${choice.uturnsSaved>=0?'-':'+'}${Math.abs(choice.uturnsSaved)} U-turns · ${-choice.sharpTurnsSaved} sharp turns · ${-choice.branchesSaved} branches. `)
            :text('허용 시간 안에서 충분히 단순한 후보가 없어 최단시간 경로를 사용합니다. ','No sufficiently simpler candidate within the time limit; using fastest. ')):'';
        const budgetNote=$('route-budget-note');
        budgetNote.textContent=s.mode==='fastest'&&s.policy!=='auto'?text('가장 빠른 후보를 먼저 보여 줍니다.','Fastest candidate first.'):
            s.data?.routes?.fastest?DetourPolicy.describe(s.policy,s.budget*60,ko(),s.policy==='auto'&&!s.live?s.manualSec:null):
                text('자동 추천 한도는 10분 거리에서 2분, 1시간에서 6분, 장거리에서 최대 12분입니다. 더 긴 우회는 직접 선택할 수 있습니다.',
                    'Auto allows 2 min on a 10 min trip, 6 min on a 1 hour trip and up to 12 min on long trips. Longer detours require your approval.');
        $('route-preference-status').textContent=comfort+text('수신한 후보만 비교합니다. 편한 경로는 최대 2분·20% 및 설정한 우회 한도 안에서 선택합니다. 폭 자료가 없으면 좁은 도로로 추정하지 않습니다.',
            'Compares returned candidates only. Easier routes stay within 2 min, 20%, and your detour limit. Missing width data is not treated as a narrow road.')+(s.route&&c.known?text(` 현재: 회전 ${c.turns} · 유턴 ${c.uturns} · 연속 회전 ${c.rapidTurns} · 급회전 ${c.sharpTurns}`,` Current: ${c.turns} turns · ${c.uturns} U-turns · ${c.rapidTurns} close turns · ${c.sharpTurns} sharp turns`):'');
        $('btn-trip-preview').textContent=text('전체 여정 미리보기','Preview entire journey');
        $('trip-preview-title').textContent=text('전체 여정','Entire journey');
        $('btn-close-trip-preview').textContent=text('닫기','Close');
        const arrivedStop=s.live&&s.free&&(s.completedStop||legContext?.arrived);
        const next=arrivedStop&&(p||legContext?.plan)?.pending[0],nextLabel=text('다음 경유지 안내','Next stop');
        const routing=text('경로 계산 중…','Routing…'),arrived=$('arrived-stop-heading');
        arrived.hidden=!next;
        if(next){
            arrived.firstElementChild.textContent=text('경유지 도착','Arrived at stop');
            arrived.lastElementChild.textContent=arrivedStop.name;
        }
        const primary=$('hud-next-stop');
        primary.hidden=!next;
        primary.firstElementChild.textContent=tripBusy?routing:legError?text('다시 시도','Retry'):nextLabel;
        primary.lastElementChild.textContent=next?.name||'';
        $('btn-arrival-next').textContent=nextLabel;
        $('btn-arrival-next').hidden=!next;
        for(const el of [primary,$('btn-arrival-next'),$('btn-next-stop')])el.disabled=tripBusy;
        $('leg-status').hidden=!next||!legError;
        $('leg-status').textContent=legError;
        $('stop-choice-title').textContent=text('안내를 종료할까요?','End guidance?');
        const skip=$('stop-choice-next');
        skip.firstElementChild.textContent=tripBusy?routing:legError?text('다시 시도','Retry'):s.completedStop?nextLabel:text('이 경유지 건너뛰기','Skip this stop');
        skip.lastElementChild.textContent=p?.pending[0]?.name||choiceSnapshot?.nextName||'';
        skip.disabled=tripBusy;
        $('stop-choice-end').disabled=tripBusy;
        $('stop-choice-end').textContent=text('전체 경로 종료','End entire trip');
        $('stop-choice-keep').textContent=text('계속 안내','Keep guiding');
        $('stop-choice-status').hidden=!legError;
        $('stop-choice-status').textContent=legError;
        $('btn-next-stop').textContent=text('현재 구간 건너뛰고 다음 목적지로','Skip current leg / next destination');
        editor.render();
    }
    function invalidate(){alternatives.clear();tripGeneration++;tripController?.abort();proposalController?.abort();proposalController=null;proposal=null;$('closure-offer').classList.add('hidden');
        if(!$('trip-preview-modal').classList.contains('hidden')){tripLayers?.clearLayers();$('trip-preview-legs').replaceChildren();$('trip-preview-status').textContent=text('경로가 변경되었습니다. 닫은 뒤 다시 조회하세요.','The route changed. Close this preview and request it again.');}}
    $('glare-weight').addEventListener('input',()=>{$('glare-weight-value').textContent=$('glare-weight').value;});
    $('glare-weight').addEventListener('change',preferenceChanged);
    async function preferenceChanged(event){
        const s=api.state(),mode=$('route-preference').value,budget=DetourPolicy.parse($('route-budget').value);
        const weight=event?.target?.id==='glare-weight'?Number($('glare-weight').value):GlareContext.weight;
        $('glare-weight').value=GlareContext.weight;
        if(s.live&&!confirm(text('선호도를 바꾸고 현재 위치에서 다시 탐색할까요?','Change preference and reroute from your current position?'))){render();return;}
        try{await api.preference(mode,budget,weight);$('glare-weight').value=GlareContext.weight;invalidate();render();}catch{api.notice(text('경로 설정을 저장하지 못했습니다.','Could not save route preferences.'));render();}
    }
    $('route-preference').addEventListener('change',preferenceChanged);$('route-budget').addEventListener('change',preferenceChanged);
    function identity(){return JSON.stringify([api.driving().session,api.state().live,api.state().free,matchingPlan()]);}
    function dismissStopChoice(){
        if(!stopChoice.open)return false;
        stopChoice.close();
        legRequest?.abort();
        legRequest=null;legContext=null;tripBusy=false;choiceSnapshot=null;
        legError='';
        render();
        return true;
    }
    function chooseStop(){
        if(stopChoice.open)return true;
        const plan=matchingPlan()||legContext?.plan,s=api.state();
        if(!s.live||!plan?.pending.length||s.free&&!s.completedStop&&!legContext?.arrived)return false;
        choiceSnapshot={key:identity(),nextName:plan.pending[0].name};
        legError='';
        render();stopChoice.showModal();$('stop-choice-title').focus();
        return true;
    }
    stopChoice.addEventListener('cancel',e=>{e.preventDefault();dismissStopChoice();});
    stopChoice.addEventListener('click',e=>{if(e.target===stopChoice){const b=stopChoice.getBoundingClientRect();if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)dismissStopChoice();}});
    $('stop-choice-keep').addEventListener('click',dismissStopChoice);
    $('stop-choice-end').addEventListener('click',async()=>{
        if(tripBusy||choiceSnapshot?.key!==identity()){dismissStopChoice();return;}
        dismissStopChoice();
        await api.stop();
        if(!api.state().live){TripTools.clear();api.renderTrip();}
    });
    $('stop-choice-next').addEventListener('click',()=>{
        if(choiceSnapshot?.key!==identity()){dismissStopChoice();return;}
        advance(true,true);
    });
    async function advance(confirmed,fromChoice=false){
        if(tripBusy)return;
        const old=matchingPlan();if(!old?.pending.length)return;
        if(!confirmed&&!confirm(text('현재 목적지를 건너뛰고 다음 목적지로 갈까요?','Skip the current destination and go to the next?')))return;
        const key=identity(),controller=new AbortController();
        legRequest=controller;legContext={plan:old,arrived:api.state().completedStop};
        tripBusy=true;legError='';render();
        try{
            const s=api.state();
            const fresh=(at,accuracy)=>Number.isFinite(at)&&Date.now()-at>=0&&Date.now()-at<=10000&&
                Number.isFinite(accuracy)&&accuracy>=0&&accuracy<=35;
            // Live actions reuse the watch. A one-shot fix is needed only when that sample has expired.
            let fix;
            if(!s.live||!confirmed||!fresh(s.fixAt,s.accuracy)){
                fix=await api.gps();
                if(!fresh(fix?.timestamp,fix?.coords?.accuracy))throw Error('FIX');
                if(!confirmed&&(!Number.isFinite(fix.coords.speed)||fix.coords.speed<0||fix.coords.speed>1))throw Error('STOP_FIRST');
            }
            if(controller.signal.aborted||identity()!==key)return;
            if(api.state().live){
                const next=old.pending[0],plan=old.pending.length>1?TripTools.planFor(old.pending):null;
                if(fix)api.useGps(fix);
                const started=await api.redirect(next,plan,controller.signal);
                if(!started)throw Error('DESTINATION');
                if(stopChoice.open){stopChoice.close();choiceSnapshot=null;}
                $('arrival-modal').classList.add('hidden');
                return;
            }
            api.useGps(fix);
            const next=old.pending[0],remaining={savedAt:Date.now(),current:next,pending:old.pending.slice(1)};
            if(remaining.pending.length)TripTools.set(remaining);else TripTools.clear();invalidate();
            api.nextLeg?.(s.completedStop);
            if(!await api.destination(next)){api.restoreLeg?.();TripTools.set(old);throw Error('DESTINATION');}
            $('arrival-modal').classList.add('hidden');
            api.renderTrip();
            api.notice(text('다음 구간을 계산합니다. 경로 확인 후 안내 시작을 눌러 주세요.','Calculating the next leg. Review it and press Start navigation.'));
        }catch(error){
            if(!controller.signal.aborted){
                legError=error.message==='DESTINATION'?text('다음 경로를 불러오지 못했습니다.','Couldn’t load the next route.'):
                    error.message==='STOP_FIRST'?text('정차 후 다시 시도하세요.','Stop and try again.'):text('정확한 GPS 위치를 기다려 주세요.','Waiting for an accurate GPS fix.');
                if(!fromChoice&&!api.state().completedStop)api.notice(legError);
            }
        }finally{if(legRequest===controller){legRequest=null;legContext=null;tripBusy=false;render();}}
    }
    $('hud-next-stop').addEventListener('click',()=>advance(true));
    $('btn-arrival-next').addEventListener('click',()=>advance(true));
    // Existing next-stop listener is replaced by this guarded transition.
    $('btn-next-stop').addEventListener('click',()=>advance(false));
    function closePreview(){tripGeneration++;tripController?.abort();$('trip-preview-modal').classList.add('hidden');$('btn-trip-preview').focus();}
    $('btn-close-trip-preview').addEventListener('click',closePreview);
    $('trip-preview-modal').addEventListener('keydown',event=>{
        if(event.key==='Escape')closePreview();
        if(event.key==='Tab'){
            const nodes=[...$('trip-preview-modal').querySelectorAll('button:not([disabled]),a[href],[tabindex="0"]')].filter(el=>el.getClientRects().length);
            const first=nodes[0],last=nodes.at(-1);
            if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
            else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
        }
    });
    const legsCache=new Map();
    const legKey=(a,b,toll)=>JSON.stringify([a.lat,a.lng,b.lat,b.lng,toll]);
    const fresh=k=>Date.now()-(legsCache.get(k)?.at||0)<300000;
    async function preview(){
        const s=api.state(),p=matchingPlan(),now=Date.now();
        if(s.live||!s.ready||!s.route||!s.start||!s.end){api.notice(text('주행 전에 현재 구간 경로 계산을 완료하세요.','Finish calculating the current leg before driving.'));return;}
        const stops=p?[p.current,...p.pending]:[];
        const missing=stops.some((a,i)=>i&& !fresh(legKey(stops[i-1].coords,a.coords,s.toll)));
        if(missing&&now-lastPreviewAt<60000){api.notice(text('전체 여정 조회는 1분 간격으로 가능합니다.','Wait one minute between journey requests.'));return;}
        if(missing)lastPreviewAt=now;tripController?.abort();tripController=new AbortController();const signal=tripController.signal;
        const generation=++tripGeneration,key=routeKey(s.route),planKey=JSON.stringify(p);
        const current=()=>generation===tripGeneration&&!signal.aborted&&!api.state().live&&routeKey(api.state().route)===key&&api.state().toll===s.toll&&api.state().mode===s.mode&&api.state().budget===s.budget&&JSON.stringify(matchingPlan())===planKey;
        $('trip-preview-modal').classList.remove('hidden');$('trip-preview-status').textContent=text('구간별 경로 확인 중…','Checking each leg…');$('trip-preview-legs').replaceChildren();
        $('btn-close-trip-preview').focus();
        if(!tripMap){tripMap=L.map('trip-preview-map');L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(tripMap);tripLayers=L.featureGroup().addTo(tripMap);}
        tripLayers.clearLayers();tripMap.invalidateSize();
        try{
            const points=[{coords:s.start,name:text('출발','Start')},...(p?[p.current,...p.pending]:[{coords:s.end,name:s.name}])];
            const first={...s.route.raw,duration:JourneyUpgrades.seconds(s.route),distance:s.route.distanceMeters,geometry:{coordinates:s.route.analyzed.coordinates}};
            const result=await JourneyUpgrades.itinerary(points,first,async(a,b)=>{
                const key=legKey(a,b,s.toll);
                if(fresh(key))return legsCache.get(key).route;
                const route=await RouteDetours.request(a,b,null,{tollFree:s.toll,signal});
                if(current()){
                    legsCache.set(key,{route,at:Date.now()});
                    if(legsCache.size>12)legsCache.delete(legsCache.keys().next().value);
                }
                return route;
            },async raws=>{
                const feeds=await PublicTraffic.load(raws.flatMap(r=>r.geometry.coordinates));return raws.every(r=>!PublicTraffic.evaluate(r,feeds).blocked);
            },current);
            if(!current())return;
            const colors=['#38bdf8','#a78bfa','#fb923c','#4ade80'];
            const clock=ms=>new Date(ms).toLocaleTimeString(I18n.getLanguage(),{hour:'numeric',minute:'2-digit'});
            const times=DriveAssist.timeline(result.legs,api.departureTime?.()??now,(lat,lng,heading,date)=>{
                const sun=SunCalc.getPosition(date,lat,lng);
                return SolarPhysics.drivingGlare(heading,sun,SolarPhysics.birdClearSky(sun,date,{}),0).glareRisk;
            });
            $('trip-preview-status').textContent=text('전체 주행 약 '+Math.ceil(result.seconds/60)+'분','Total driving ~'+Math.ceil(result.seconds/60)+' min')+
                ' · '+NavigationUnits.distance(result.meters)+' · '+text('정차 '+result.dwell+'분 포함 도착 ','Arrival incl. '+result.dwell+' min stopped ')+clock(times.at(-1).arrival)+
                text(' · 이후 구간은 기본 속도, 눈부심은 맑은 하늘 가정',' · Base speeds for later legs, clear-sky glare estimate');
            api.schedule?.(p,result);

            result.legs.forEach((leg,i)=>{
                L.polyline(leg.raw.geometry.coordinates.map(p=>[p[1],p[0]]),{color:colors[i%colors.length],weight:5}).addTo(tripLayers);
                const end=leg.raw.geometry.coordinates.at(-1),label=document.createElement('span');label.textContent=`${i+1}. ${leg.to}`;
                L.marker([end[1],end[0]]).bindTooltip(label,{permanent:false}).addTo(tripLayers);
                const row=document.createElement('li');row.textContent=`${leg.from} → ${leg.to}: ${Math.ceil(leg.raw.duration/60)} ${ko()?'분':'min'} · ${NavigationUnits.distance(leg.raw.distance)}`;row.textContent+=' · '+clock(times[i].arrival)+(leg.dwell?' · '+text('정차 '+leg.dwell+'분',leg.dwell+' min stop'):'')+' · '+text('역광 약 '+Math.round(times[i].seconds)+'초','~'+Math.round(times[i].seconds)+' s glare');row.style.borderLeft='4px solid '+colors[i%colors.length];row.style.paddingLeft='8px';$('trip-preview-legs').appendChild(row);
            });
            setTimeout(()=>{if(current()){tripMap.invalidateSize();tripMap.fitBounds(tripLayers.getBounds(),{padding:[24,24],maxZoom:15});}},250);
        }catch{if(generation===tripGeneration)$('trip-preview-status').textContent=text('전체 여정을 확인하지 못했습니다. 통신·도로 연결·통제 또는 변경된 경로를 확인하세요. 부분 합계는 표시하지 않습니다.','Could not verify the entire journey. Check connectivity, road access, closures or changed routes. No partial total is shown.');}
    }
    $('btn-trip-preview').addEventListener('click',preview);
    function offer(message,enabled){$('closure-offer-text').textContent=message;$('closure-offer').classList.remove('hidden');$('btn-closure-accept').hidden=!enabled;$('btn-closure-accept').textContent=text('우회 경로 사용','Use detour');$('btn-closure-dismiss').textContent=text('나중에','Later');}
    async function considerClosure(traffic,remaining){
        alternatives.clear();
        const s=snapshot(),key=JourneyUpgrades.closureKey(traffic);
        if(!key||!s.live||!s.realtime||!s.snapped||s.busy||s.free||navigator.onLine===false||s.now-s.fixAt>10000||!Number.isFinite(s.accuracy)||s.accuracy>35)return;
        const identity=`${key}:${s.routeKey}`;
        if(identity===dismissedKey||(identity===lastClosureKey&&s.now-lastProposalAt<300000))return;
        lastProposalAt=s.now;lastClosureKey=`${key}:${s.routeKey}`;proposalController?.abort();const controller=new AbortController();proposalController=controller;
        const base={...s,start:{...s.start},at:s.now};
        const current=()=>!controller.signal.aborted&&JourneyUpgrades.proposalCurrent(base,snapshot(),distance);
        offer(text('남은 경로에 확인된 전면 통제가 있습니다. 우회 후보 확인 중…','Confirmed full closure ahead. Checking for a detour…'),false);
        const timer=setTimeout(()=>controller.abort(),45000);
        try{
            const data=JourneyUpgrades.apply(await api.candidates(s,controller.signal),s.budget);
            const candidate=data.routes[s.mode]||data.routes.fastest;
            const remainingRaw={geometry:{coordinates:remaining.coordinates},duration:remaining.duration,legs:[{steps:remaining.steps||[]}]};
            const feeds=await PublicTraffic.load([...remaining.coordinates,...candidate.analyzed.coordinates]);
            if(!current())throw Error('STALE');
            if(JourneyUpgrades.closureKey(PublicTraffic.evaluate(remainingRaw,feeds))!==key)throw Error('CLOSURE_CHANGED');
            if(candidate.offline||PublicTraffic.evaluate(candidate.raw,feeds).blocked)throw Error('BLOCKED');
            proposal={...base,data,candidate,feeds,key,remainingRaw};
            const travel=JourneyUpgrades.seconds(candidate),before=s.displayedLegSeconds??remaining.duration;
            const extra=Math.ceil((travel-before)/60),names=traffic.closures.map(c=>c.name).filter(Boolean).join(', ');
            offer(text(`전면 통제: ${names||'현재 경로'}. 우회 약 ${Math.ceil(travel/60)}분 · 기존 남은 경로 대비 ${extra>=0?'+':''}${extra}분. 공개 피드 기준이며 정체 시간은 미반영입니다.`,`Full closure: ${names||'current route'}. Detour ~${Math.ceil(travel/60)} min · ${extra>=0?'+':''}${extra} min versus remaining route. Based on public feeds; congestion delay is not included.`),true);
        }catch{if(proposalController===controller){proposal=null;offer(text('확인된 전면 통제가 있습니다. 현재 위치에서 유효한 우회 후보를 확보하지 못했습니다. 현장 통제를 확인하세요.','Confirmed full closure ahead. No valid detour could be confirmed from your current position. Check local restrictions.'),false);}}
        finally{clearTimeout(timer);if(proposalController===controller)proposalController=null;}
    }
    $('btn-closure-dismiss').addEventListener('click',()=>{dismissedKey=lastClosureKey;proposalController?.abort();proposalController=null;proposal=null;$('closure-offer').classList.add('hidden');});
    $('btn-closure-accept').addEventListener('click',async()=>{
        const p=proposal,remaining=api.remaining();
        const raw=remaining&&{geometry:{coordinates:remaining.coordinates},duration:remaining.duration,legs:[{steps:remaining.steps||[]}]};
        if(!JourneyUpgrades.proposalCurrent(p,snapshot(),distance)||!raw||JourneyUpgrades.closureKey(PublicTraffic.evaluate(raw,p.feeds))!==p.key||PublicTraffic.evaluate(p.candidate.raw,p.feeds).blocked){proposal=null;offer(text('위치·경로·통제 자료가 변경되어 제안이 만료됐습니다. 현재 위치에서 다시 탐색하세요.','Position, route or closure data changed; this proposal expired. Recalculate from your current position.'),false);return;}
        proposal=null;$('closure-offer').classList.add('hidden');await api.commit(p.data);
    });
    return {render,refreshOfferText,invalidate,chooseStop,dismissStopChoice,nextAfterArrival:()=>api.state().completedStop&&matchingPlan()?.pending[0],considerClosure,alternatives,closePreview,arrival:()=>{legError='';continuity?.arrival();}};
}};
