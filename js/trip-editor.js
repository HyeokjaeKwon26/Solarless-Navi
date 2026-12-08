/* One itinerary model behind the route sheet, settings, and preview. */
window.TripEditor={create(api){
    'use strict';
    const $=id=>document.getElementById(id);
    const t=(k,e)=>I18n.getLanguage().startsWith('ko')?k:e;
    const savedKey='solarless_saved_itinerary_v1';
    const button=(id,parent,action)=>{
        const b=document.createElement('button');b.type='button';b.id=id;b.className='nav-btn secondary';b.onclick=action;parent.append(b);return b;
    };
    const group=$('trip-tools-title').parentElement, list=$('trip-order-list');
    const actions=document.createElement('div');actions.className='trip-actions';list.after(actions);
    const notice=message=>{$('trip-editor-note').textContent=message;};
    const note=document.createElement('small');note.id='trip-editor-note';note.setAttribute('role','status');actions.after(note);
    const open=()=>api.openEditor();
    const pill=button('trip-pill',$('bar-route-summary'),open);
    const shortcut=button('search-trip',$('start-search-modal').querySelector('.start-search-card'),()=>{
        if(api.state().end)$('btn-add-stop').click();
        else restore();
    });
    $('recent-history-group').before(shortcut);
    const opt=button('trip-optimize',actions,optimize),undo=button('trip-undo',actions,()=>commit(undoPoints));
    const save=button('trip-save',actions,()=>{
        try{localStorage.setItem(savedKey,JSON.stringify(points()));notice(t('이 기기에 여정을 저장했습니다.','Itinerary saved on this device.'));render();}
        catch{notice(t('저장 공간을 확인하세요.','Check device storage.'));}
    });
    const restoreBtn=button('trip-restore',actions,restore);
    const del=button('trip-delete',actions,()=>{
        if(!confirm(t('저장한 여정을 삭제할까요?','Delete saved itinerary?')))return;
        localStorage.removeItem(savedKey);notice('');render();
    });
    const resume=button('trip-resume',actions,()=>{const p=TripTools.get();if(p&&!api.state().live)commit([p.current,...p.pending]);});
    const edit=button('trip-edit-preview',$('btn-close-trip-preview').parentElement,()=>{$('btn-close-trip-preview').click();open();});
    const clear=$('btn-clear-stops');
    $('btn-trip-preview').after(clear);
    clear.onclick=()=>{
        const rows=points();
        if(rows.length>1&&!api.state().live)commit(rows.slice(-1),true);
    };
    const chips=document.createElement('div');chips.className='trip-chips';$('btn-route-fuel').before(chips);
    chips.append($('btn-route-fuel'),$('btn-route-parking'));
    const types=[['cafe','카페','Cafe'],['restaurant','식당','Food'],['toilets','화장실','Restroom'],['charging_station','충전소','EV charging'],['convenience','편의점','Convenience']];
    for(const [kind] of types)button('btn-route-'+kind,chips,()=>api.nearby(kind));
    let busy=false,undoPoints=null,undoKey='',drag=null,renderKey='';
    function points(){
        const p=api.plan(),s=api.state();
        return p?[p.current,...p.pending]:s.end?[{coords:s.end,name:s.name}]:[];
    }
    function stored(){try{const rows=JSON.parse(localStorage.getItem(savedKey));TripTools.planFor(rows);return rows;}catch{return null;}}
    function restore(){
        const rows=stored();if(!rows||api.state().live)return;
        if(api.state().end&&!confirm(t('현재 여정을 저장한 여정으로 교체할까요?','Replace this trip with your saved itinerary?')))return;
        commit(rows);
    }
    async function commit(rows,remember=false){
        if(!rows?.length||busy||api.state().live)return;
        const old=TripTools.get(),before=points(),s=api.state();busy=true;
        try{
            const p=TripTools.planFor(rows);
            if(p.pending.length)TripTools.set(p);else TripTools.clear();
            if(!TripTools.same(s.end,p.current.coords)&&!await api.destination(p.current))throw Error('DESTINATION');
            undoPoints=remember?before:null;undoKey=JSON.stringify(rows);
            notice('');api.renderTrip();
        }catch{try{if(old)TripTools.set(old);else TripTools.clear();}catch{}notice(t('여정을 변경하지 못했습니다.','Could not edit itinerary.'));}
        finally{busy=false;render();}
    }
    async function optimize(){
        const s=api.state(),rows=points(),key=JSON.stringify(rows);
        if(s.live||!s.start||busy||rows.length<3)return;
        busy=true;render();notice(t('도로별 소요 시간 비교 중…','Comparing driving times…'));
        try{
            const result=await TripTools.optimize(s.start,rows,s.toll,RouteDetours.routingFetch,AbortSignal.timeout(10000));
            const now=api.state();
            if(now.live||now.toll!==s.toll||key!==JSON.stringify(points())||!TripTools.same(s.start,now.start))throw Error('STALE');
            if(result.savedSeconds<1){notice(t('현재 순서가 가장 빠릅니다.','Current order is already fastest.'));return;}
            const mins=Math.round(result.savedSeconds/6)/10;
            if(confirm(t('기본 도로 속도 기준 약 '+mins+'분 단축. 적용할까요?','Save ~'+mins+' min at base road speeds. Apply?')+'\n'+result.points.map(p=>p.name).join(' → '))){
                busy=false;await commit(result.points,true);
            }else notice('');
        }catch{notice(t('시간을 확인할 수 없어 기존 순서를 유지합니다.','Times unavailable. Original order kept.'));}
        finally{busy=false;render();}
    }
    function move(i,j){
        const rows=points();
        if(i===j||i<0||j<0||i>=rows.length-1||j>=rows.length-1)return;
        rows.splice(j,0,rows.splice(i,1)[0]);commit(rows);
    }
    function draw(rows,locked){
        list.replaceChildren();
        rows.forEach((p,i)=>{
            const row=document.createElement('div');row.className='trip-order-row';row.dataset.stop=String(i);
            const title=document.createElement('span');title.textContent=(i===rows.length-1?t('도착','Final'):String(i+1))+' · '+p.name;
            row.append(title);list.append(row);
            if(i===rows.length-1||locked)return;
            const dwell=document.createElement('select');dwell.setAttribute('aria-label',p.name+t(' 정차 시간',' stop duration'));
            for(const n of [0,5,10,15,20,30,45,60])dwell.add(new Option(n?n+t('분',' min'):t('정차 없음','No wait'),String(n)));
            dwell.value=String(p.dwell||0);dwell.onchange=()=>{rows[i]={...p,dwell:Number(dwell.value)};commit(rows);};row.append(dwell);
            for(const [label,delta,caption] of [['↑',-1,t('앞으로','Earlier')],['↓',1,t('뒤로','Later')],['×',0,t('삭제','Remove')]]){
                const b=button('',row,()=>delta?move(i,i+delta):commit(rows.filter((_,j)=>j!==i)));
                b.textContent=label;b.setAttribute('aria-label',caption+' '+p.name);
                b.disabled=!!delta&&(i+delta<0||i+delta>=rows.length-1);
            }
            if(rows.length<3)return;
            title.className='trip-handle';title.textContent='⠿  '+title.textContent;
            title.onpointerdown=e=>{if(e.button!==0)return;drag=i;title.setPointerCapture(e.pointerId);row.classList.add('dragging');};
            title.onpointercancel=()=>{drag=null;row.classList.remove('dragging');};
            title.onpointerup=e=>{
                row.classList.remove('dragging');
                const dest=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-stop]');
                if(drag===i&&dest)move(i,+dest.dataset.stop);drag=null;
            };
        });
    }
    function render(){
        const s=api.state(),rows=points(),stops=Math.max(0,rows.length-1),saved=stored(),p=api.plan();
        const locked=s.live||busy,locale=I18n.getLanguage(),key=JSON.stringify([rows,locked,locale]);
        if(key!==renderKey){draw(rows.length>1?rows:[],locked);renderKey=key;}
        pill.hidden=!stops;pill.textContent='+'+stops;pill.setAttribute('aria-label',t('여정 편집','Edit itinerary'));
        shortcut.hidden=!(s.end||saved)||s.free||stops>=8;
        shortcut.textContent=s.end?t('＋ 경유지 추가','＋ Add stop'):t('저장한 여정 불러오기','Restore saved trip');
        $('btn-add-stop').disabled=busy||stops>=8||!s.end||s.free;
        $('btn-add-stop').textContent=t('＋ 경유지 추가','＋ Add stop');
        $('quick-trip').textContent=stops?t('경유 '+stops+'개','Stops · '+stops):t('＋ 경유지','＋ Stop');
        $('quick-trip').onclick=()=>stops?open():$('btn-add-stop').click();
        $('trip-stops-status').textContent=stops>=8?t('최대 8개 · 최종 목적지 고정','8-stop limit · final destination pinned'):stops?t('정차 시간 · 최종 목적지 고정','Stop time · final destination pinned'):'';
        $('btn-next-stop').hidden=!p?.pending.length;$('btn-clear-stops').hidden=!p||s.live;
        for(const [k,kr,en] of [...types,['fuel','주유소','Fuel'],['parking','주차장','Parking']])$('btn-route-'+k).textContent=t(kr,en);
        opt.textContent=t('순서 최적화','Optimize');opt.hidden=stops<2;opt.disabled=locked;
        undo.textContent=t('되돌리기','Undo');undo.hidden=!undoPoints||undoKey!==JSON.stringify(rows);
        save.textContent=t('여정 저장','Save trip');save.hidden=!stops;save.disabled=locked;
        restoreBtn.textContent=t('불러오기','Restore');del.textContent=t('저장본 삭제','Delete saved');
        del.hidden=restoreBtn.hidden=!saved;restoreBtn.disabled=locked;
        resume.hidden=!!p||!TripTools.get()||s.live||!!s.end;resume.textContent=t('남은 여정 복원','Resume itinerary');
        edit.textContent=t('여정 편집','Edit itinerary');edit.hidden=!stops;
        actions.hidden=s.live;$('btn-trip-preview').hidden=s.live;
        group.classList.toggle('trip-live',s.live);
    }
    return {render,commit};
}};
