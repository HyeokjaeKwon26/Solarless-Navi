(function(root){
    'use strict';
    const J=root.FieldJournal, R=root.FieldReview, id=name=>document.getElementById(name), field=name=>id('field-'+name);
    const ko=()=>root.I18n?.getLanguage()?.startsWith('ko'), t=(a,b)=>ko()?a:b;
    const set=(key,a,b)=>{field(key).textContent=t(a,b);};
    const clock=ms=>new Date(ms).toLocaleTimeString(ko()?'ko-KR':'en-US',{hour12:false});
    const key='solarless_field_unlocked_v1';
    const version=id('about-app-version'),card=field('panel').parentElement;
    const chip=document.createElement('button');
    chip.id='field-chip';chip.type='button';
    const bar=document.createElement('div'),mark=document.createElement('button');
    bar.id='field-actions';bar.hidden=true;
    mark.id='field-mark';mark.type='button';
    mark.setAttribute('aria-live','polite');
    bar.append(chip,mark);
    id('map-perspective-wrapper').append(bar);
    let holding,feedback,feedbackTimer,activeId;
    function cancelHold(){
        clearTimeout(holding);holding=null;chip.classList.remove('holding');
    }
    function startHold(){
        if(holding||bar.hidden)return;
        chip.classList.add('holding');
        holding=setTimeout(()=>{
            cancelHold();
            if(!bar.hidden&&J.running())J.finish('manual');
        },1500);
    }
    chip.onpointerdown=e=>{if(e.isPrimary&&e.button===0)startHold();};
    chip.onpointerup=chip.onpointercancel=chip.onpointerleave=chip.onblur=cancelHold;
    chip.oncontextmenu=e=>e.preventDefault();
    chip.onkeydown=e=>{if([' ','Enter'].includes(e.key)&&!e.repeat)startHold();};
    chip.onkeyup=cancelHold;
    mark.onclick=async e=>{
        e.stopPropagation();
        if(feedback||bar.hidden)return;
        const session=activeId;
        feedback='saving';render();
        const status=await J.markGlare().catch(()=>'storage');
        if(session!==activeId||bar.hidden)return;
        feedback=['duplicate','inactive'].includes(status)?null:status;
        render();
        if(status==='saved'||status==='time-only'){
            try{navigator.vibrate?.(30);}catch{}
        }
        clearTimeout(feedbackTimer);
        feedbackTimer=setTimeout(()=>{feedback=null;render();},1500);
    };
    let taps=0,last=0,loaded,unlocked=J.status().enabled,epoch=0,exporting=false;
    try{unlocked=unlocked||localStorage.getItem(key)==='1';}catch{}
    function render(){
        const {enabled,running,paused,sensor,count,camera,error,marks,started}=J.status();
        field('open').hidden=!unlocked;
        bar.hidden=!running||paused;
        const session=started;
        if(activeId!==session||bar.hidden){
            cancelHold();activeId=session;feedback=null;clearTimeout(feedbackTimer);
        }
        if(running){
            const label=(sensor?.cameraState==='active'?t('측정 + 카메라','Log + cam'):t('검증 중','Logging'))+
                t('\n길게 종료','\nHold to stop');
            if(chip.textContent!==label)chip.textContent=label;
            chip.title=t('1.5초 누르면 검증 기록 종료','Hold 1.5 s to end recording');
            const title={saving:t('저장 중','Saving'),saved:t('✓ '+marks+'건 기록','✓ Saved · '+marks),
                'time-only':t('● 시각만','● Time only'),limit:t('한도 도달','Limit reached'),
                storage:t('저장 실패','Save failed')}[feedback]||t('☀ 눈부심 기록','☀ Glare');
            if(mark.textContent!==title)mark.textContent=title;
            mark.dataset.status=feedback||'ready';
        }
        set('open',enabled?'개발자 검증 · 켜짐':'개발자 검증',enabled?'Dev validation · On':'Dev validation');
        if(field('panel').hidden)return;
        set('title','개발자 검증','Dev validation');
        set('back','뒤로','Back');
        field('stop').hidden=!running;
        set('stop','이번 기록만 종료','End this recording');
        const state=error?t('저장하지 못했습니다. 기기 여유 공간을 확인하세요.','Storage unavailable. Check free space.')
            :running?t('주행 기록 중 · '+count+'건','Recording · '+count+' samples')
            :enabled?t('다음 주행부터 기록','Ready for the next drive'):t('수집 꺼짐','Recording off');
        const info=running&&sensor?(sensor.impulses?t(' · 충격 감지 중',' · Impact sensing'):'')+' · '+(sensor.lightAvailable?t('조도 지원','Lux available'):t('조도 없음','No lux sensor'))+
            (camera?' · '+({active:t('카메라 작동','Camera on'),power:t('전력 보호로 카메라 중지','Camera paused for power'),opening:t('카메라 준비 중','Starting camera')}[sensor.cameraState]||t('카메라 사용 불가','Camera unavailable')):''):'';
        field('status').textContent=state+info;
        set('notice','켜 두면 앱을 화면에 띄우고 안내 또는 자유주행을 할 때 정밀 위치, 시각, 기울기, 기압, 조도와 예측값을 기록합니다. 경로 후보와 화면 안내, 재탐색, 음성 안내 문장과 재생 상태도 기기에 저장합니다. 마이크 녹음은 없습니다. 도착하거나 안내를 끝내면 저장합니다. 최근 주행 5건을 각 7,200개 표본까지 보관합니다. 1.3.73까지의 기록은 직접 삭제할 때까지 따로 보관합니다.',
            'Records precise GPS, time, tilt, pressure, light and predictions during visible navigation or free drive. Also stores route choices, display changes, reroutes and spoken instructions with playback status locally. No microphone recording. Saves on arrival or stop. Keeps the latest 5 trips with up to 7,200 samples each. Trips from 1.3.73 and earlier stay here until you delete them.');
        set('demo-label','눈부심 기록','Glare');
        set('passenger','동승자가 한 번 눌러 눈부신 순간을 표시해요. 운전자는 주차 후 기록을 확인하세요.',
            'A passenger can tap Glare to mark a moment. Drivers should review only when parked.');
        set('enable',enabled?'검증 끄기':'동의하고 검증 켜기',enabled?'Turn off validation':'Agree and enable');
        field('enable').setAttribute('aria-pressed',String(enabled));
        field('transit').disabled=!enabled||running;
        field('transit').checked=J.transitEnabled();
        field('transit').nextElementSibling.textContent=t('보스턴 버스 속도 비교 · 이번 실행만','Boston bus speed trial · this session');
        set('transit-info','MassDOT/MBTA에 주행당 최대 8회 공개 차량 목록을 요청합니다. 서버에 IP가 보이며 내 위치는 보내지 않습니다. 비교 결과는 검증 기록에만 저장합니다.',
            'Up to 8 public fleet requests per drive to MassDOT/MBTA. The service sees your IP. Your location stays on this device. For validation only.');
        field('camera').checked=camera;
        const mount=J.status();
        field('camera').disabled=!enabled||running||mount.preview;
        field('aim').hidden=!camera;
        field('yaw').disabled=running||mount.preview;
        field('preview').disabled=running||mount.preview;
        set('preview',running?'기록 종료 후 미리보기':'카메라 미리보기 · 각도 맞추기',
            running?'Preview after recording':'Preview camera & align');
        const select=field('yaw');
        if(![...select.options].some(o=>Number(o.value)===mount.yaw)){
            select.querySelector('[data-custom]')?.remove();
            const option=new Option((mount.yaw>0?'+':'')+mount.yaw+'°',mount.yaw);
            option.dataset.custom='1';select.add(option);
        }
        select.value=String(mount.yaw);
        set('detail-title','기록 상세 · 조도는 참고용','Recording details · ambient light is context only');
        set('mount','후면 렌즈 방향','Rear camera angle');
        set('alignment','주차 후 앞유리 너머 도로가 보이는지 확인하세요. 렌즈가 정면이면 0°, 왼쪽이면 −, 오른쪽이면 +입니다.',
            'While parked, check that you can see the road through the windshield. Set 0° for straight ahead, − for left or + for right.');
        field('camera').nextElementSibling.textContent=t('후면 카메라 밝기 측정','Measure rear camera brightness');
        set('camera-info','선택 사항입니다. 영상은 저장하지 않습니다. 앱을 다시 실행하면 카메라는 꺼집니다. 발열·절전 시 측정이 제한됩니다.',
            'Optional. No images saved. Camera permission is requested separately. Resets at app restart. Heat or low power can pause capture.');
        set('recent','이 기기의 주행 기록','Trips on this device');
        set('observe','햇빛과 그늘','Sun and shade');
        set('glare-question','눈이 부셨나요?','Did you feel glare?');
        set('shade-question','운전석에 햇빛이 들었나요?','Was the driver’s seat in direct sun?');
        set('sun','직사광','Direct sun');set('partial','부분 그늘','Partial shade');
        set('shadow','그늘','Shade');set('unknown','모름','Unsure');
        set('instruction','주차 후 기억나는 위치를 누르거나 시간을 옮겨 보세요. 평가를 누르면 바로 저장됩니다.',
            'Once parked, tap the route or move through time. Tap a rating to save it.');
        set('prev','−10초','−10 sec');
        set('next','+10초','+10 sec');
        set('yes','눈부셨음','Glare');
        set('mild','약한 눈부심','Mild glare');set('strong','강한 눈부심','Strong glare');
        set('no','없었음','No glare');
        set('skip','모름','Unsure');
        field('precise').nextElementSibling.textContent=t('ZIP에 정밀 위치·후보 경로·화면과 음성 안내 문구 포함','Include precise GPS, candidate routes, screen and speech text in ZIP');
        set('privacy','검증 기록은 자동으로 전송하지 않습니다. 좌표를 빼도 시각과 이동 정보는 남습니다.','No automatic uploads of these records. Time and motion data remain even without coordinates.');
        set('export','다른 이름으로 저장…','Save as…');
        set('delete','이 기록 삭제','Delete this trip');
        set('hide','검증 끄고 메뉴 숨기기','Disable and hide validation');
        if(loaded){eventList();stats();}
    }
    function message(a,b){set('message',a,b);}
    const failure=()=>message('처리하지 못했습니다. 저장 공간을 확인해 주세요.','Operation failed. Check device storage.');
    function draw(){
        if(!loaded||!sketch.clientWidth||!loaded.valid.length)return;
        const w=sketch.clientWidth,h=sketch.clientHeight;
        if(loaded.w!==w||loaded.h!==h){
            loaded.points=R.layout(loaded.model,w,h);
            loaded.w=w;loaded.h=h;
        }
        R.paint(sketch,loaded.points,+slider.value,loaded.markIndexes,loaded.numbers);
    }
    function seek(index,method='manual'){
        if(!loaded?.valid?.[index])return;
        slider.value=index;
        loaded.method=method;
        if(method!=='mark'){
            field('mark-select').value='';
            highlightMark();
            field('mark-detail').textContent='';
        }
        message('','');
        point();
    }
    function point(){
        if(!loaded?.valid?.length)return;
        const index=+slider.value,r=loaded.valid[index];
        if(!r)return;
        const elapsed=Math.max(0,Math.round((r.at-loaded.trip.started)/1000));
        const mmss=Math.floor(elapsed/60)+':'+String(elapsed%60).padStart(2,'0');
        const time=clock(r.at)+' · +'+mmss+(r.street?'\n'+r.street:'');
        field('time').textContent=time;
        slider.style.setProperty('--done',(100*index/Math.max(1,loaded.valid.length-1))+'%');
        slider.setAttribute('aria-valuetext',time+' · '+(index+1)+' / '+loaded.valid.length);
        field('prev').disabled=!index;
        field('next').disabled=index===loaded.valid.length-1;
        const pending=loaded.prompts.filter(i=>pendingReview(loaded.valid[i])).length;
        field('prompt').hidden=!pending;
        const differences=loaded.differences?.length||0;
        field('disagreement').hidden=!differences;
        if(differences)set('disagreement','평가와 예측이 다른 곳 보기 · '+differences+'곳','Review prediction mismatches · '+differences);
        set('prompt','다음 평가 지점 · '+pending+'곳 남음','Next review point · '+pending+' left');
        for(const [k,value] of [['yes',true],['no',false],['skip',null]]){
            field(k).setAttribute('aria-pressed',String(r.glare===value));
        }
        field('strength').hidden=r.glare!==true;
        for(const k of ['mild','strong'])field(k).setAttribute('aria-pressed',String(r.glare===true&&r.glareStrength===k));
        for(const k of shadeKeys)field(k).setAttribute('aria-pressed',String(r.sunLabel===k));
        const saved=Object.hasOwn(r,'glare');
        const note=field('judgement');
        note.hidden=!saved;
        if(saved){
            const label=r.glare==null?t('모름','Unsure'):r.glare?t('눈부셨음','Glare'):t('없었음','No glare');
            const estimate=p=>!p?.evidence||!Number.isFinite(p.risk)?t('근거 부족','Insufficient data'):
                p.risk>.45?t('눈부심 예상','Glare expected'):t('낮음','Low');
            note.textContent=t('저장됨 · ','Saved · ')+label+(r.sunLabel&&shadeKeys.includes(r.sunLabel)?' · '+field(r.sunLabel).textContent:'');
            // Avoid anchoring a second, independent daylight judgement on the forecast.
            if(r.glare!=null && r.live?.sunAltitude>0 && !r.sunLabel){
                note.textContent+='\n'+t('운전석 햇빛도 평가하면 예측을 보여 드립니다. 기억나지 않으면 모름을 누르세요.',
                    'Rate sunlight on the driver’s seat to reveal the forecast. Choose Unsure if you don’t remember.');
            }else if(r.glare!=null){
                note.textContent+='\n'+t('경로 선택 시 · ','Route plan · ')+estimate(r.planned);
                if(r.matched)note.textContent+='\n'+t('같은 지점의 예정 시각 · ','Planned at point · ')+estimate(r.matched);
                note.textContent+='\n'+t('실제 통과 시각 · ','At passage · ')+estimate(r.live);
                if(Number.isFinite(r.matched?.passAt)&&Number.isFinite(r.at)){
                    const seconds=Math.round((r.at-r.matched.passAt)/1000);
                    note.textContent+='\n'+t('예정 대비 ','Timing error ')+(seconds>0?'+':'')+seconds+t('초',' s');
                }
            }
            if(r.glare!=null&&r.sunLabel&&r.live){
                const l=r.live,details=[];
                if(l.evidence&&Number.isFinite(l.risk))details.push((l.risk>.45)===r.glare?t('평가와 일치','Matches rating'):
                    r.glare?t('예측 누락','Missed glare'):t('눈부심 과대 예측','Overpredicted glare'));
                if(l.obstacle?.edge||l.boundary)details.push(t('그늘 경계','Shade boundary'));
                if(Number.isFinite(l.obstacle?.support))details.push(t('차폐 지지율 ','Obstruction support ')+Math.round(l.obstacle.support*100)+'%');
                if(l.building||l.terrain||l.obstacle?.kind==='tree')details.push(l.building?t('건물','Building'):l.terrain?t('지형','Terrain'):t('수목','Trees'));
                if(l.beam?.volatile)details.push(t('일사량 변동','Variable sunlight'));
                if(l.cabin?.blocked>0)details.push(t('차내 가림 추정','Cabin shading estimated'));
                if(Number.isFinite(r.accuracy))details.push('GPS ±'+Math.round(r.accuracy)+' m');
                if(details.length)note.textContent+='\n'+details.join(' · ');
            }
            if(r.sunLabel&&loaded.trip.camera){
                const signal=root.FieldEvidence.rearSignal(r);
                const names={localized:t('국소 밝은 빛','Local bright spot'),'no-peak':t('밝은 점 미검출','No peak detected'),
                    diffuse:t('넓게 밝음','Broad light'),ambiguous:t('판단 보류','Uncertain')};
                note.textContent+='\n'+t('후면 카메라 · ','Rear camera · ')+(names[signal]||t('비교할 표본 없음','No matched sample'));
            }
        }else note.textContent='';
        if(!loaded.raf)loaded.raf=requestAnimationFrame(()=>{if(loaded){loaded.raf=null;draw();}});
    }
    function highlightMark(){
        const index=field('mark-select').value;
        for(const node of field('events').children)node.setAttribute('aria-pressed',String(node.value===index));
        for(const node of field('timeline').children)node.classList.toggle('current',node.dataset.mark===index);
    }
    // A missing fix has no row. Never assign it the preceding or following observation.
    function eventList(){
        const events=field('events'),line=field('timeline');
        events.replaceChildren();
        line.replaceChildren();
        const {trip,rows}=loaded;
        const end=trip.ended || Math.max(rows.at(-1)?.at||0,trip.marks?.at(-1)?.at||0);
        const span=Math.max(1,end-trip.started);
        for(const [i,m] of (trip.marks||[]).entries()){
            const row=loaded.valid[loaded.indexes.get(m.seq)];
            const button=document.createElement('button');
            button.type='button';
            button.value=String(i);
            const dot=document.createElement('i');
            dot.dataset.mark=String(i);
            dot.style.left=Math.max(0,Math.min(100,100*(m.at-trip.started)/span))+'%';
            dot.classList.toggle('missing',!row);
            line.append(dot);
            const badge=document.createElement('b'),time=document.createElement('time'),rating=document.createElement('span'),detail=document.createElement('small');
            badge.textContent=String(i+1);
            time.textContent=new Date(m.at).toLocaleTimeString('en-GB',{hour12:false});
            rating.textContent=!row?t('시각만 저장','Time only'):row.glare==null?t('모름','Unsure'):row.glare?t('눈부셨음','Glare'):t('없었음','No glare');
            detail.textContent=row?t('위치 확인','GPS fix'):t('위치 불확실','No fix');
            button.classList.toggle('missing',!row);
            button.append(badge,time,rating,detail);
            button.onclick=()=>{
                field('mark-select').value=button.value;
                field('mark-select').dispatchEvent(new Event('change'));
                field('mark-detail').scrollIntoView({block:'nearest'});
            };
            events.append(button);
        }
        highlightMark();
    }
    function stats(){
        loaded.differences=R.disagreements(loaded.valid);
        const s=root.FieldEvidence.summary(loaded.rows);
        const {driver:d,rear:a}=root.FieldEvidence.validation(loaded.rows);
        const block=(title,detail)=>{
            const card=document.createElement('div'),name=document.createElement('b'),info=document.createElement('span');
            name.textContent=title;info.textContent=detail;card.append(name,info);return card;
        };
        field('summary').replaceChildren(
            block(t('내 평가 '+(d.glare+d.noGlare)+'건','Driver ratings · '+(d.glare+d.noGlare)),
                t('눈부심 '+d.glare+' · 없음 '+d.noGlare+' · 운전석 햇빛 '+d.seatRatings,
                    'Glare '+d.glare+' · No glare '+d.noGlare+' · Seat ratings '+d.seatRatings)),
            block(t('후면 카메라','Rear camera'),a.unique?
                t('태양 방향 비교 '+a.usable+'/'+a.unique+' · 평가와 일치 시각 '+d.paired,
                    'Usable sun samples '+a.usable+'/'+a.unique+' · With a rating '+d.paired):
                loaded.trip.camera?t('비교할 주간 표본 없음','No daytime samples'):t('측정 꺼짐','Off')));
        field('stats').textContent=t(
            '태양 방향 밝은 점 '+a.localized+' · 밝은 점 미검출 '+a['no-peak']+' · 불확실 '+(a.diffuse+a.ambiguous)+
             '\n지연 시 보존한 표본 '+a.recovered+' · 화각 밖 또는 위치 불명 '+a.outside+' · 방향 미확인 '+a.unaligned+' · 시각 오류 등 '+(a.stale+a.other)+'\n',
            'Bright spot '+a.localized+' · No peak '+a['no-peak']+' · Uncertain '+(a.diffuse+a.ambiguous)+
            '\nRetained before delay '+a.recovered+' · Outside or unknown '+a.outside+' · Not aimed '+a.unaligned+' · Stale or unmatched '+(a.stale+a.other)+'\n');
        field('stats').textContent+=t(
            '위치 확인 '+s.valid+'/'+s.samples+' · 예측 비교 '+s.paired+'\n조도 '+s.luxReadings+' · 카메라 '+s.cameraFrames+' · 내 평가 '+s.labels,
            'Valid fixes '+s.valid+'/'+s.samples+' · Paired '+s.paired+'\nLux '+s.luxReadings+' · Camera '+s.cameraFrames+' · Labels '+s.labels);
        field('stats').textContent+=t('\n운전석 햇빛 평가 '+s.sunLabels+' · 태양 방향 측정 '+s.sunFrames,
            '\nSun labels '+s.sunLabels+' · Sun regions '+s.sunFrames);
        if(s.impulses)field('stats').textContent+=t('\n노면 충격 후보 '+s.impulses+'건 · 방지턱 여부 미확인','\nRoad impact candidates · '+s.impulses+' (unverified)');
        const g=loaded.trip?.guidance;
        if(g){
            const n=kind=>g.events.filter(e=>e.kind===kind).length;
            const cut=g.dropped||g.errors||g.events.some(e=>e.partial);
            field('stats').textContent+=t(
                '\n경로 비교 '+n('candidates')+'회 · 재탐색 시작 '+n('reroute-start')+'회 · 음성 이벤트 '+n('voice')+'건'+(cut?' · 일부 기록 생략':''),
                '\nComparisons '+n('candidates')+' · Reroutes '+n('reroute-start')+' · Voice events '+n('voice')+(cut?' · Partial log':''));
        }
        const parts=root.FieldEvidence.elapsedParts(loaded.rows,loaded.trip.routes);
        field('stats').textContent+=t(
            '\n이동 '+parts.movingSec+'초 · 교차로 주변 정차 '+parts.junctionSec+'초 · 기타 정차 '+parts.stoppedSec+'초 · 일시정차 '+parts.pauseSec+'초 · 분류 불가 '+parts.gapSec+'초',
            '\nMoving '+parts.movingSec+' s · Stopped near controls '+parts.junctionSec+' s · Other stops '+parts.stoppedSec+' s · Paused '+parts.pauseSec+' s · Unknown '+parts.gapSec+' s');
        const device=root.FieldEvidence.deviceSummary(loaded.rows,g?.events);
        const timing=root.FieldEvidence.markTiming(loaded.rows,loaded.trip.marks);
        loaded.markTiming=timing.matched;
        if(timing.eligible){
            const counts=k=>timing.windows.map(w=>w[k]).join(' / ');
            field('stats').textContent+=t(
                '\n표시 전 2·4·8초 이내 · 평가 가능 '+timing.eligible+'건\n강한 경고 '+counts('strong')+' · 시각 신호 포함 '+counts('signals'),
                '\nWithin 2 / 4 / 8 s before tap · '+timing.eligible+' eligible\nStrong warnings '+counts('strong')+' · Including cues '+counts('signals'));
        }
        if(device.intervalP95Ms!=null)field('stats').textContent+=t(
            '\n기록 간격 p95 '+device.intervalP95Ms+' ms','\nRecording interval p95 '+device.intervalP95Ms+' ms');
        if(device.peakTemperatureC!=null)field('stats').textContent+=t(
            ' · 최고 배터리 온도 '+device.peakTemperatureC+'°C',' · Peak battery temperature '+device.peakTemperatureC+'°C');
        if(device.unpluggedSec>0)field('stats').textContent+=t(
            '\n전원 미연결 '+Math.round(device.unpluggedSec/60)+'분 · 기기 잔량 '+device.batteryDropPoints+'%p 감소',
            '\nUnplugged '+Math.round(device.unpluggedSec/60)+' min · Device battery down '+device.batteryDropPoints+' pp');
        const report=root.FieldEvidence.calibration(loaded.rows);
        const ctrl=report.interval;
        const compared=ctrl.hit+ctrl.miss+ctrl.falseAlarm+ctrl.correctNegative;
        field('stats').textContent+=t(
            '\n시간 간격 표본 · 눈부심 비교 '+compared+'건 · 누락 '+ctrl.miss+' · 오경보 '+ctrl.falseAlarm+
            '\n운전석 직사광 평가 '+ctrl.seatRated+'건 · 실외 차폐와 비교 가능 '+(ctrl.matched+ctrl.mismatched)+'건'+
            '\n별도 평가 · 주행 표시 '+report.driver.rated+' · 추가 표본 '+report.targeted.rated,
            '\nTime samples · Glare compared '+compared+' · Missed '+ctrl.miss+' · False alarms '+ctrl.falseAlarm+
            '\nSeat ratings '+ctrl.seatRated+' · Comparable outdoor shade '+(ctrl.matched+ctrl.mismatched)+
            '\nSeparate ratings · Live '+report.driver.rated+' · Extra samples '+report.targeted.rated);
        const errors=root.FieldEvidence.reviewErrors(loaded.rows.filter(r=>r.sunLabel||!(r.live?.sunAltitude>0)));
        if(errors.strong+errors.mild+errors.missed+errors.excess)field('stats').textContent+=t(
            '\n강한 눈부심 '+errors.strong+' · 약한 눈부심 '+errors.mild+' · 예측과 다른 지점 중 그늘 경계 '+errors.edges,
            '\nStrong glare '+errors.strong+' · Mild glare '+errors.mild+' · Mismatches near shade edges '+errors.edges);
        if(s.groundSamples)field('stats').textContent+=t(
            '\n지형 고도 '+s.groundSamples+' · 경사 추정 '+s.gradeSamples,
            '\nElevation '+s.groundSamples+' · Grade '+s.gradeSamples);
        if(s.terrain&&(s.terrain.regional||s.terrain.lateral||s.terrain.canopy||s.terrain.glass)){
            const v=s.terrain;
            field('stats').textContent+=t(
                '\n지역 지형 '+v.regional+' · 좌우 차이 '+v.lateral+' · 수관 '+v.canopy+' · 차량 가림 추정 '+v.glass,
                '\nRegional '+v.regional+' · Lateral changes '+v.lateral+' · Canopy '+v.canopy+' · Vehicle mask '+v.glass);
        }
        if(s.terrain?.world)field('stats').textContent+=t(
            '\n세계 지형 참고값 '+s.terrain.world,'\nGlobal terrain samples '+s.terrain.world);
        if(s.terrain?.road||s.terrain?.deck||s.terrain?.paired)field('stats').textContent+=t(
            '\n정밀 도로 '+s.terrain.road+' · 교량 상판 '+s.terrain.deck+' · 경사 보류 '+s.terrain.held+
            '\n기존 방식과 비교 '+s.terrain.paired+' · 기준 통과 여부 변경 '+s.terrain.thresholdChanges,
            '\nFine road '+s.terrain.road+' · Bridge deck '+s.terrain.deck+' · Grade held '+s.terrain.held+
            '\nPaired scores '+s.terrain.paired+' · Threshold changes '+s.terrain.thresholdChanges);
        point();
    }
    async function review(){
        const generation=++epoch;
        field('receipt').hidden=true;
        loaded=null;
        field('result').hidden=true;
        field('precise').checked=false;
        if(!field('trips').value)return;
        const data=await J.load(+field('trips').value);
        if(generation!==epoch)return;
        loaded=data;
        const rows=data.rows;
        loaded.valid=rows.filter(r=>r.valid);
        loaded.model=R.project(loaded.valid);
        const marks=data.trip.marks||[];
        const indexes=new Map(loaded.valid.map((r,i)=>[r.seq,i]));
        loaded.indexes=indexes;
        loaded.markIndexes=marks.map(m=>indexes.get(m.seq)).filter(Number.isInteger);
        loaded.numbers=new Map(marks.map((m,i)=>[indexes.get(m.seq),i+1]));
        eventList();
        field('marks').hidden=!marks.length;
        set('mark-title','주행 중 표시 · '+marks.length+'건','Live marks · '+marks.length);
        field('mark-detail').textContent='';
        field('mark-select').replaceChildren(new Option(t('표시한 시각 선택','Choose a mark'),''),...marks.map((m,i)=>{
            const item=rows[m.seq];
            return new Option(clock(m.at)+' · '+(m.seq==null?t('시각만 저장','Time only'):item?.street||t('눈부심','Glare')),i);
        }));
        const sampled=R.balanced(loaded.valid);
        loaded.prompts=sampled.picks;loaded.tags=sampled.tags;
        const labelled=loaded.markIndexes[0]??loaded.valid.findIndex(r=>typeof r.glare==='boolean');
        loaded.method=labelled<0&&loaded.prompts.length?'interval':'manual';
        field('review').hidden=!loaded.valid.length;
        sketch.hidden=!loaded.model.points;
        slider.max=Math.max(0,loaded.valid.length-1);
        slider.value=labelled>=0?labelled:loaded.prompts[0]??0;
        slider.disabled=loaded.valid.length<=1;
        field('export').disabled=exporting||(!rows.length&&!marks.length);
        field('delete').disabled=exporting;
        for(const k of ['yes','no','skip','mild','strong',...shadeKeys])field(k).disabled=false;
        field('result').hidden=false;
        stats();
        if(marks.length){
            const first=marks.findIndex(m=>indexes.has(m.seq));
            field('mark-select').value=String(Math.max(0,first));
            selectMark();
        }
    }
    function selectMark(){
        highlightMark();
        const choice=field('mark-select').value;
        const m=choice===''?null:loaded?.trip.marks?.[Number(choice)];
        if(!m){field('mark-detail').textContent='';point();return;}
        const idx=loaded.valid.findIndex(r=>r.seq===m.seq);
        if(idx<0){
            field('review').hidden=true;
            set('mark-detail','위치가 불확실해 시각만 저장했습니다. 채점에서 제외합니다.',
                'Uncertain position. Only the time was saved. Excluded from scoring.');
        }else{
            field('review').hidden=false;
            seek(idx,'mark');
            set('mark-detail','누르기 '+(m.ageMs/1000).toFixed(1)+'초 전 GPS 지점 · 주차 후 평가를 수정할 수 있습니다.',
                'Fix '+(m.ageMs/1000).toFixed(1)+' s before the tap. You can correct the rating once parked.');
            const aligned=loaded.markTiming?.[Number(choice)];
            if(aligned?.eligible){
                const lead=e=>!e?t('8초 내 새 신호 없음','No new cue in 8 s'):
                    (e.kind==='strong'?t('경고','Warning'):t('시각 신호','Cue'))+' '+(e.leadMs/1000).toFixed(1)+t('초 전',' s earlier');
                field('mark-detail').textContent+=t(' · 예측 ',' · Prediction ')+lead(aligned.predicted)+
                    t(' · 화면 ',' · Screen ')+(aligned.screenRecorded?lead(aligned.rendered):t('기록 없음','Not recorded'));
            }
        }
    }
    field('mark-select').onchange=()=>{
        if(loaded?.valid.length)field('review').hidden=false;
        selectMark();
    };
    async function refresh(){
        const generation=++epoch;
        field('result').hidden=true;
        const rows=await J.list();
        if(generation!==epoch)return;
        const trips=rows.filter(r=>r.ended||!J.status().running);
        field('trips').replaceChildren(...trips.map(r=>new Option(
            new Date(r.started).toLocaleString(ko()?'ko-KR':'en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'})+' · '+
            (r.ended?Math.max(1,Math.round((r.ended-r.started)/60000))+t('분',' min'):r.count)+
            (!r.ended?t(' · 일부 저장',' · Partial'):r.reason==='limit'?t(' · 기록 한도',' · Limit'):'')+
            (J.protectedTrip(r)?t(' · 보호됨',' · Protected'):''),
            r.started)));
        field('trips').hidden=!trips.length;
        if(!trips.length)message('저장된 주행이 없습니다.','No saved trips yet.');
        await review();
    }
    function open(){
        field('panel').hidden=false;card.classList.add('field-visible');
        message('','');render();card.scrollTop=0;field('back').focus();
        refresh().catch(failure);
    }
    function close(){
        J.cancelPreview();field('preview-result').hidden=true;
        epoch++;loaded=null;
        field('panel').hidden=true;card.classList.remove('field-visible');
        field('trips').replaceChildren();field('mark-select').replaceChildren();
        field('events').replaceChildren();field('timeline').replaceChildren();
        field('sketch').width=1;field('time').textContent='';field('judgement').hidden=true;
        render();card.scrollTop=0;
    }
    version.addEventListener('click',()=>{
        if(unlocked){open();return;}
        const now=performance.now();
        taps=now-last>2200?1:taps+1;last=now;
        if(taps>=4){
            field('unlock').hidden=false;
            set('unlock','개발자 검증까지 '+(7-taps)+'회', (7-taps)+' taps to dev validation');
        }
        if(taps<7)return;
        taps=0;unlocked=true;field('unlock').hidden=true;
        try{localStorage.setItem(key,'1');}catch{}
        open();
    });
    field('open').onclick=open;
    field('back').onclick=()=>{close();field('open').focus();};
    field('enable').onclick=()=>{
        const on=!J.status().enabled;
        if(on&&!confirm(t('주행 중 앱이 화면에 표시될 때 정밀 위치, 센서값과 노면 충격 후보, 경로 후보, 화면 및 음성 안내 문장과 재생 상태를 이 기기에 저장할까요? 지형 조회 시 GitHub, AWS 또는 일본 국토지리원에 주변 타일 번호를 보냅니다.','Save precise location, sensor readings and possible road impacts during foreground drives, plus routes, guidance text and voice playback status on this device? Terrain requests send area tile IDs to GitHub, AWS or Japan’s GSI.')))return;
        J.setEnabled(on);refresh().catch(failure);
    };
    field('yaw').onchange=e=>{
        field('preview-result').hidden=true;
        J.setYaw(Number(e.target.value));
    };
    field('preview').onclick=async()=>{
        if(!confirm(t('안전하게 주차한 상태인가요? 45초 동안만 후면 카메라를 표시합니다. 영상은 저장하지 않습니다.',
            'Are you safely parked? The rear preview closes after 45 seconds. No images are saved.')))return;
        const message=field('preview-result');
        message.hidden=true;
        const status=await J.align(!!ko());
        if(field('panel').hidden||status==='cancel')return;
        const text={
            applied:t('✓ 적용했습니다. 거치대를 옮기면 다시 맞춰 주세요.','✓ Angle saved. Recheck if you move the mount.'),
            temporary:t('이번 실행에만 적용했습니다.','Angle applied for this session only.'),
            timeout:t('시간이 지나 미리보기를 닫았습니다.','Preview timed out.'),
            paused:t('미리보기를 중단했습니다. 주차 중에 다시 열 수 있습니다.','Preview paused. Reopen it while parked.'),
            blocked:t('안내와 절전 모드를 끄고 주차 후 다시 시도하세요.','End guidance, exit power saving and park before trying again.'),
            power:t('발열 또는 절전으로 카메라를 중지했습니다.','Camera paused for heat or power saving.')
        }[status];
        message.textContent=text||t('카메라를 열지 못했습니다. 권한과 다른 앱의 사용 여부를 확인하세요.',
            'Camera unavailable. Check permission or close other camera apps.');
        message.hidden=false;
        render();
    };
    field('transit').onchange=e=>{J.setTransit(e.target.checked);render();};
    field('camera').onchange=async e=>{
        field('preview-result').hidden=true;
        const wanted=e.target.checked;
        e.target.disabled=true;
        const ok=await J.setCamera(wanted);
        if(wanted&&!ok)message('카메라를 사용할 수 없습니다. 나머지 기록은 계속됩니다.','Camera unavailable. Other measurements continue.');
        else message('','');
        render();
    };
    field('hide').onclick=()=>{
        unlocked=false;J.setEnabled(false);
        try{localStorage.removeItem(key);}catch{}
        close();version.focus();
    };
    field('stop').onclick=()=>{
        if(confirm(t('이번 주행의 검증 기록을 종료할까요? 길안내는 계속됩니다.','End this recording? Navigation will continue.'))){
            J.finish('manual');
            message('','');
            refresh().catch(failure);
        }
    };
    field('trips').onchange=()=>{message('','');review().catch(failure);};
    const slider=field('point'),sketch=field('sketch');
    slider.oninput=()=>seek(Number(slider.value));
    function step(seconds){
        if(!loaded)return;
        const rows=loaded.valid,i=+slider.value;
        if(!rows[i])return;
        const target=rows[i].at+seconds*1000;
        let k=i;
        for(let j=i+Math.sign(seconds);j>=0&&j<rows.length;j+=Math.sign(seconds)){
            if(k!==i&&Math.abs(rows[j].at-target)>Math.abs(rows[k].at-target))break;
            k=j;
        }
        seek(k);
    }
    field('prev').onclick=()=>step(-10);
    field('next').onclick=()=>step(10);
    field('disagreement').onclick=()=>{
        if(!loaded?.differences?.length||loaded.busy)return;
        const target=loaded.differences.find(i=>i>Number(slider.value))??loaded.differences[0];
        seek(target);
    };
    field('prompt').onclick=()=>{
        if(!loaded)return;
        const choices=loaded.prompts.filter(i=>pendingReview(loaded.valid[i]));
        const next=choices.find(i=>i>Number(slider.value))??choices[0];
        if(next!=null)seek(next,'interval');
    };
    sketch.onclick=e=>{
        if(!loaded)return;
        const bounds=sketch.getBoundingClientRect();
        const index=R.nearest(loaded.points||[],e.clientX-bounds.left,e.clientY-bounds.top,Number(slider.value));
        if(index>=0)seek(index);
    };
    if(root.ResizeObserver)new ResizeObserver(draw).observe(sketch);
    else root.addEventListener('resize',draw);
    const shadeKeys=['sun','partial','shadow','unknown'];
    const pendingReview=r=>!Object.hasOwn(r,'glare')||(r.live?.sunAltitude>0&&!r.sunLabel);
    for(const [name,value] of [['yes',true],['no',false],['skip',null],['mild',true],['strong',true],...shadeKeys.map(k=>[k,k])]){
        field(name).onclick=async()=>{
            if(!loaded)return;
            const current=loaded;
            const r=current.valid[+slider.value];
            if(!r||current.busy||exporting)return;
            const method=typeof r.glare==='boolean'&&r.glare!==value?'revised':r.reviewMethod||current.method;
            current.busy=true;
            for(const k of ['yes','no','skip','mild','strong',...shadeKeys])field(k).disabled=true;
            field('export').disabled=true;field('delete').disabled=true;
            try{
                const level=['mild','strong'].includes(name)?name:undefined;
                await J.label(r,value,method,level&&r.glareSample||current.tags.get(+slider.value)||'manual',level);
                if(current===loaded){eventList();stats();point();message('평가를 저장했습니다.','Observation saved.');}
            }catch{failure();}
            finally{
                current.busy=false;
                if(current===loaded){
                    field('export').disabled=false;field('delete').disabled=false;
                    for(const k of ['yes','no','skip','mild','strong',...shadeKeys])field(k).disabled=false;
                }
            }
        };
    }
    field('delete').onclick=async()=>{
        if(!loaded||loaded.busy||exporting||!confirm(t('이 주행 기록과 평가를 삭제할까요?','Delete this trip and its observations?')))return;
        try{await J.remove(loaded.trip.started);message('삭제했습니다.','Deleted.');await refresh();}catch{failure();}
    };
    field('export').onclick=exportTrip;
    async function exportTrip(){
        if(!loaded||loaded.busy||exporting)return;
        const current=loaded,receipt=field('receipt');
        const precise=field('precise').checked;
        if(precise&&!confirm(t('이 ZIP에 출발지와 목적지를 포함한 정밀 좌표, 경로 후보, 도로명과 음성 안내 문장이 들어갑니다. 계속할까요?','Include precise locations, route endpoints, alternate routes, road names and spoken instructions in this ZIP?')))return;
        exporting=true;
        const controls=['export','precise','trips','delete','yes','no','skip','mild','strong',...shadeKeys];
        for(const k of controls)field(k).disabled=true;
        message('','');
        receipt.hidden=false;
        set('receipt','ZIP을 저장하고 확인하는 중…','Saving and verifying ZIP…');
        try{
            const result=await J.save(current.trip,current.rows,precise);
            if(current!==loaded)return;
            if(result.cancelled)set('receipt','저장을 취소했습니다. 원본은 그대로입니다.','Save cancelled. Your trip is unchanged.');
            else {
                const size=result.bytes.toLocaleString(ko()?'ko-KR':'en-US');
                set('receipt','✓ 저장 확인 · '+size+'바이트','✓ ZIP saved and verified · '+size+' bytes');
            }
        }catch(e){
            if(current!==loaded)return;
            if(e?.message==='NO_SAVE_PICKER')
                set('receipt','이 브라우저는 다른 이름으로 저장을 지원하지 않습니다. Android 앱에서 저장하세요.',
                    'Save as is unavailable in this browser. Use the Android app to save your ZIP.');
            else if(['INCOMPLETE_TRIP','INVALID_ARCHIVE'].includes(e?.message))
                set('receipt','기록을 확인할 수 없어 내보내지 못했습니다. 원본은 유지됩니다. 기록을 다시 열어 주세요.',
                    'Cannot verify this trip. Your original is unchanged. Reopen the trip and retry.');
            else set('receipt','저장을 확인하지 못했습니다. 원본은 유지됩니다. 저장 공간을 확인하거나 다른 위치에 다시 저장하세요.',
                'Save could not be verified. Your trip is unchanged. Check storage or try another folder.');
        }finally{
            exporting=false;
            field('precise').checked=false;
            for(const k of controls)field(k).disabled=false;
            if(loaded!==current)receipt.hidden=true;
            else receipt.scrollIntoView({block:'nearest'});
        }
    }
    id('btn-about-app').addEventListener('click',()=>{taps=0;field('unlock').hidden=true;close();});
    id('btn-close-about-modal').addEventListener('click',close);
    root.addEventListener('field-status',render);
    root.addEventListener('solarless:languagechange',render);
    root.addEventListener('DOMContentLoaded',()=>{
        if(!root.Capacitor?.Plugins?.AppUpdate)version.textContent=root.BuildInfo.versionName+' ('+root.BuildInfo.versionCode+')';
        render();
    });
})(window);
