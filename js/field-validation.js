(function(root){
    'use strict';
    const J=root.FieldJournal, id=name=>document.getElementById(name), field=name=>id('field-'+name);
    const ko=()=>root.I18n?.getLanguage()?.startsWith('ko'), t=(a,b)=>ko()?a:b;
    const set=(key,a,b)=>{field(key).textContent=t(a,b);};
    const clock=ms=>new Date(ms).toLocaleTimeString(ko()?'ko-KR':'en-US',{hour12:false});
    const key='solarless_field_unlocked_v1';
    const version=id('about-app-version'),card=field('panel').parentElement;
    const chip=document.createElement('button');
    chip.id='field-chip';chip.type='button';chip.hidden=true;
    id('speedometer-bottom-left').append(chip);
    let taps=0,last=0,loaded,unlocked=J.status().enabled,epoch=0;
    try{unlocked=unlocked||localStorage.getItem(key)==='1';}catch{}
    function render(){
        const {enabled,running,paused,sensor,count,camera,error}=J.status();
        field('open').hidden=!unlocked;
        chip.hidden=!running||paused;
        if(running){
            const label=sensor?.cameraState==='active'?t('측정 + 카메라','Log + cam'):t('검증 중','Logging');
            if(chip.textContent!==label)chip.textContent=label;
            chip.title=t('검증 기록 중지','Stop field recording');
        }
        set('open',enabled?'개발자 검증 · 켜짐':'개발자 검증',enabled?'Dev validation · On':'Dev validation');
        if(field('panel').hidden)return;
        set('title','개발자 검증','Dev validation');
        set('back','뒤로','Back');
        const state=error?t('저장하지 못했습니다. 기기 여유 공간을 확인하세요.','Storage unavailable. Check free space.')
            :running?t('주행 기록 중 · '+count+'건','Recording · '+count+' samples')
            :enabled?t('다음 주행부터 기록','Ready for the next drive'):t('수집 꺼짐','Recording off');
        const info=running&&sensor?' · '+(sensor.lightAvailable?t('조도 지원','Lux available'):t('조도 없음','No lux sensor'))+
            (camera?' · '+({active:t('카메라 작동','Camera on'),power:t('전력 보호로 카메라 중지','Camera paused for power'),opening:t('카메라 준비 중','Starting camera')}[sensor.cameraState]||t('카메라 사용 불가','Camera unavailable')):''):'';
        field('status').textContent=state+info;
        set('notice','켜 두면 앱을 화면에 띄우고 안내 또는 자유주행을 할 때 정밀 위치, 시각, 기울기, 기압, 조도와 예측값을 기록합니다. 도착하거나 안내를 끝내면 저장합니다. 최근 5건, 주행당 최대 7,200개 표본을 이 기기에 보관합니다.',
            'Records precise GPS, time, tilt, pressure, light and predictions during visible navigation or free drive. Saves on arrival or stop. Keeps 5 trips on this device, up to 7,200 samples each.');
        set('enable',enabled?'검증 끄기':'동의하고 검증 켜기',enabled?'Turn off validation':'Agree and enable');
        field('enable').setAttribute('aria-pressed',String(enabled));
        field('camera').checked=camera;
        field('camera').disabled=!enabled||running;
        field('camera').nextElementSibling.textContent=t('후면 카메라 밝기 측정','Measure rear camera brightness');
        set('camera-info','선택 사항입니다. 영상은 저장하지 않습니다. 앱을 다시 실행하면 카메라는 꺼집니다. 발열·절전 시 측정이 제한됩니다.',
            'Optional. No images saved. Camera permission is requested separately. Resets at app restart. Heat or low power can pause capture.');
        set('recent','이 기기의 주행 기록','Trips on this device');
        set('observe','기억나는 시점의 눈부심','Glare you remember');
        set('yes','눈부셨음','Glare');
        set('no','없었음','None');
        set('skip','모름','Unsure');
        field('precise').nextElementSibling.textContent=t('ZIP에 정밀 위치와 경로 포함','Include precise GPS and route in ZIP');
        set('privacy','검증 기록은 자동으로 전송하지 않습니다. 좌표를 빼도 시각과 이동 정보는 남습니다.','No automatic uploads of these records. Time and motion data remain even without coordinates.');
        set('export','ZIP 내보내기','Export ZIP');
        set('delete','이 기록 삭제','Delete this trip');
        set('hide','검증 끄고 메뉴 숨기기','Disable and hide validation');
    }
    function message(a,b){set('message',a,b);}
    const failure=()=>message('처리하지 못했습니다. 저장 공간을 확인해 주세요.','Operation failed. Check device storage.');
    function point(){
        const r=loaded?.rows[Number(field('point').value)];
        for(const [k,value] of [['yes',true],['no',false],['skip',null]]){
            field(k).disabled=!r?.valid;
            field(k).setAttribute('aria-pressed',String(!!r&&(r.glare??null)===value));
        }
    }
    function stats(){
        const s=root.FieldEvidence.summary(loaded.rows);
        field('stats').textContent=t(
            '위치 확인 '+s.valid+'/'+s.samples+' · 예측 비교 '+s.paired+'\n조도 '+s.luxReadings+' · 카메라 '+s.cameraFrames+' · 내 평가 '+s.labels,
            'Valid fixes '+s.valid+'/'+s.samples+' · Paired '+s.paired+'\nLux '+s.luxReadings+' · Camera '+s.cameraFrames+' · Labels '+s.labels);
        point();
    }
    async function review(){
        const generation=++epoch;
        loaded=null;
        field('result').hidden=true;
        field('precise').checked=false;
        if(!field('trips').value)return;
        const data=await J.load(+field('trips').value);
        if(generation!==epoch)return;
        loaded=data;
        const options=[],rows=loaded.rows;
        let lastAdded=-Infinity;
        for(const r of rows){
            if(!r.valid)continue;
            const event=r.signal==='brighter'||r.signal==='darker'||r.signal==='bright-center';
            if(r.glare==null&&r.at-lastAdded<(event?5000:20000))continue;
            lastAdded=r.at;
            options.push(new Option(clock(r.at)+(r.street?' · '+r.street:''),r.seq));
        }
        field('point').replaceChildren(...options);
        field('point').hidden=field('choices').hidden=field('observe').hidden=!options.length;
        field('export').disabled=!rows.length;
        field('result').hidden=false;
        stats();
    }
    async function refresh(){
        const generation=++epoch;
        field('result').hidden=true;
        const rows=await J.list();
        if(generation!==epoch)return;
        const trips=rows.filter(r=>r.ended||!J.status().running);
        field('trips').replaceChildren(...trips.map(r=>new Option(
            new Date(r.started).toLocaleString(ko()?'ko-KR':'en-US')+' · '+r.count+
            (!r.ended?t(' · 일부 저장',' · Partial'):r.reason==='limit'?t(' · 기록 한도',' · Limit'):''),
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
        epoch++;loaded=null;
        field('panel').hidden=true;card.classList.remove('field-visible');
        field('point').replaceChildren();field('trips').replaceChildren();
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
        if(on&&!confirm(t('앞으로 화면에 앱을 띄우고 주행할 때 정밀 위치와 센서값을 이 기기에 저장할까요?','Save precise location and sensor readings on this device during future foreground drives?')))return;
        J.setEnabled(on);refresh().catch(failure);
    };
    field('camera').onchange=async e=>{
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
    chip.onclick=()=>{
        if(confirm(t('이번 주행의 검증 기록을 종료할까요? 길안내는 계속됩니다.','End this recording? Navigation will continue.')))J.finish('manual');
    };
    field('trips').onchange=()=>{message('','');review().catch(failure);};
    field('point').onchange=point;
    for(const [name,value] of [['yes',true],['no',false],['skip',null]]){
        field(name).onclick=async()=>{
            if(!loaded)return;
            const current=loaded;
            try{await J.label(current.rows[+field('point').value],value);
                if(current===loaded){stats();message('평가를 저장했습니다.','Observation saved.');}
            }catch{failure();}
        };
    }
    field('delete').onclick=async()=>{
        if(!loaded||!confirm(t('이 주행 기록과 평가를 삭제할까요?','Delete this trip and its observations?')))return;
        try{await J.remove(loaded.trip.started);message('삭제했습니다.','Deleted.');await refresh();}catch{failure();}
    };
    field('export').onclick=async()=>{
        if(!loaded)return;
        const precise=field('precise').checked;
        if(precise&&!confirm(t('이 ZIP에 출발지와 목적지를 포함한 정밀 좌표와 경로가 들어갑니다. 계속할까요?','Include precise locations, including route endpoints, in this ZIP?')))return;
        field('export').disabled=true;
        message('파일을 만드는 중…','Preparing ZIP…');
        try{
            if(await J.save(loaded.trip,loaded.rows,precise))message('ZIP을 저장했습니다.','ZIP saved.');
            else message('저장을 취소했습니다.','Save cancelled.');
        }catch{failure();}
        finally{field('precise').checked=false;field('export').disabled=false;}
    };
    id('btn-about-app').addEventListener('click',()=>{taps=0;field('unlock').hidden=true;close();});
    id('btn-close-about-modal').addEventListener('click',close);
    root.addEventListener('field-status',render);
    id('btn-toggle-lang').addEventListener('click',()=>queueMicrotask(render));
    root.addEventListener('DOMContentLoaded',()=>{
        if(!root.Capacitor?.Plugins?.AppUpdate)version.textContent=root.BuildInfo.versionName+' ('+root.BuildInfo.versionCode+')';
        render();
    });
})(window);
