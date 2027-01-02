/* Trip-local references, no route hashes or persistent identifiers in a redacted ZIP. */
(function(root,factory){
    const api=factory(root);
    if(typeof module==='object'&&module.exports)module.exports=api;
    else root.GuidanceTrace=api;
})(globalThis,function(root){
    'use strict';
    const num=v=>Number.isFinite(v)?Math.round(v*1000)/1000:null;
    const text=v=>String(v??'').slice(0,1200);
    const seconds=r=>r?.passage?.durationSec??r?.durationSec;
    function decision(r,base,selected,roles,mode,budget,trade,comparable,recovery,override){
        if(r.traffic?.blocked)return 'closure';
        if(r===selected){
            if(override)return 'explicit-choice';
            if(recovery&&recovery!=='preferred')return 'recovery-'+recovery;
            if(r===base)return mode==='fastest'?'fastest':'fastest-fallback';
            if(mode==='fastest'||mode!=='simple'&&!roles?.includes(r)&&r.isNight)return r.distanceMeters<=base.distanceMeters-500?'near-tie-shorter':'near-tie-mainline';
            if(mode==='simple')return 'simpler-turns';
            return mode==='shade'?'less-sun':'less-glare';
        }
        if(!comparable)return 'outside-comparison-tier';
        if(override)return 'not-chosen-by-user';
        if(recovery==='forward-recovery'&&root.RecoveryPolicy?.profile(r)?.earlyUturns)return 'avoid-early-uturn';
        if(r===base&&selected?.isNight&&base.isNight&&mode!=='simple'&&!roles?.includes(selected))
            return selected.distanceMeters<=base.distanceMeters-500?'near-tie-longer':'near-tie-more-ramps';
        if(r===base)return mode==='simple'?'more-complex':mode==='shade'?'more-sun':'more-glare';
        if(mode==='fastest')return seconds(r)===seconds(base)?'time-tie':'slower';
        if(seconds(r)>seconds(base)+budget*60+.001)return 'over-time-budget';
        if(mode==='simple')return root.JourneyUpgrades?.comfort(base,r,budget)?.eligible?'lower-comfort-rank':'comfort-threshold';
        if(trade?.detourRatio>1.35)return 'detour-ratio';
        if(roles?.includes(r))return recovery?'recovery-preference':'lower-benefit-rank';
        const timing=mode==='glareFree'?trade?.timingGlare:trade?.timingShade;
        if(timing?.overcast)return 'weak-direct-sun';
        if(trade?.extraDurationSec>0&&timing?.queueDelta < -5)return 'signal-timing';
        if(trade?.extraDurationSec>0&&timing?.cloudDelta < -5)return 'variable-sunlight';
        if(mode==='glareFree'&&trade?.frictionSec>0&&
            trade.glareBurdenSaved+trade.continuousGlareSecondsSaved<=trade.frictionSec)return 'driving-complexity';
        if(timing?.reversed||!timing?.recast&&timing?.worstDelta < -5)return 'solar-timing';
        if(mode==='glareFree'){
            if(trade?.continuousGlareSecondsSaved<-.5||trade?.strongGlareSecondsSaved<-.5)return 'worse-strong-glare';
            if(trade?.glareBurdenSaved<=0)return 'no-glare-reduction';
            return 'glare-threshold';
        }
        return 'shade-threshold';
    }
    function create(){
        const ids=new WeakMap(),drawn=new WeakMap(),shapes=new Map(),recent=new Map();
        let count=0,bytes=0,skipped=0,points=0,pending=[],view=null,activePath=null;
        let activeDecision=null;
        // One diversion at a time. Only record timings for a committed path.
        // Audio callbacks can arrive before the native bridge resolves the
        // request, or after a different path replaces the original one.
        let recovery=null;
        function milestone(stage,at){
            const r=recovery;
            if(!r?.path||r.path!==activePath||r.request!==activeDecision?.request||
                at<r.readyAt||at-r.start>120000||r[stage])return;
            r[stage]=true;
            add('recovery-stage',{request:r.request,path:r.path,stage,elapsedMs:at-r.start},null,at);
        }
        const decisions=new Map();
        function bindDecision(id,request,stage){
            if(!id||!request)return;
            activeDecision={request,stage};
            decisions.set(id,activeDecision);
            if(decisions.size>128)decisions.delete(decisions.keys().next().value);
        }
        function add(kind,fields={},detail,at=Date.now()){
            if(kind==='reroute-start'){
                const start=fields.decisionAt;
                recovery=fields.request&&['off-route','connection-recovery'].includes(fields.reason)?
                    {request:fields.request,start:Number.isFinite(start)&&start<=at?start:at,
                        ids:new Map(),early:new Map()}:null;
            }else if(recovery&&fields.request===recovery.request){
                if(kind==='reroute-ready'){
                    recovery.readyAt=at;
                    recovery.path=fields.path;
                }else if(/^reroute-(cancelled|failed|deferred)$/.test(kind))recovery=null;
            }
            const link=activeDecision&&['map','banner','voice','turn-lead','turn-frame','selected'].includes(kind);
            const row={kind,at,...(link?{decision:activeDecision.request,phaseAtSelection:activeDecision.stage}:{}),...fields,...(detail?{detail}:{})};
            const size=JSON.stringify(row).length;
            if(count>=10000||size+bytes>2400000){skipped++;return false;}
            bytes+=size;pending.push({...row,seq:count++});return true;
        }
        function change(kind,fields,detail){
            const key=JSON.stringify([fields,detail]);
            if(recent.get(kind)===key)return;
            recent.set(kind,key);add(kind,fields,detail);
        }
        function path(route){
            const line=route?.analyzed?.coordinates||route?.geometry?.coordinates||route;
            if(!Array.isArray(line)||!line.length)return null;
            if(ids.has(line))return ids.get(line);
            const key=line.length+'|'+line[0]+'|'+line[line.length>>1]+'|'+line.at(-1);
            const same=shapes.get(key)?.find(entry=>line.every((p,i)=>entry.line[i][0]===p[0]&&entry.line[i][1]===p[1]));
            if(same){ids.set(line,same.id);return same.id;}
            const id=++api.paths;
            ids.set(line,id);
            const room=Math.min(60000-points,Math.max(0,Math.floor((1900000-bytes)/28)));
            const stride=Math.max(1,Math.ceil(line.length/Math.max(1,room-1)));
            const coordinates=[];
            if(room>=2){
                for(let i=0;i<line.length;i+=stride)coordinates.push(line[i].map(v=>+v.toFixed(6)));
                if((line.length-1)%stride)coordinates.push(line.at(-1).map(v=>+v.toFixed(6)));
            }
            points+=coordinates.length;
            if(coordinates.length===line.length){
                if(!shapes.has(key))shapes.set(key,[]);
                shapes.get(key).push({line,id});
            }
            add('path',{path:id,vertices:line.length,stride,partial:line.length!==coordinates.length},{coordinates});
            return id;
        }
        function bind(segments,route){
            if(segments&&route)drawn.set(segments,path(route));
        }
        let lastCamera=0,zoomAnchor=null;
        function render(engine,segments,index,zoom,pitch,held=false,alternative=null,fit=null){
            let id=segments?.length?drawn.get(segments):null;
            if(!id&&segments?.length){
                // A renderer can still own geometry from the preceding request.
                const coords=segments.map(s=>[s.p1[1],s.p1[0]]);
                coords.push([segments.at(-1).p2[1],segments.at(-1).p2[0]]);
                id=path(coords);drawn.set(segments,id);
            }
            const alternate=path(alternative);
            if(fit&&Number.isFinite(zoom)&&(zoomAnchor===null||Math.abs(zoom-zoomAnchor)>=.7||view?.held!==held||
               (Date.now()-lastCamera>=3000&&Math.abs(zoom-zoomAnchor)>=.25))){
                add('camera',{...fit,zoom:num(zoom),pitch:num(pitch),held,index,path:id});
                zoomAnchor=zoom;lastCamera=Date.now();
            }
            if(view?.engine!==engine||view?.path!==id||view?.held!==held||view?.alternate!==alternate||
                view?.request!==activeDecision?.request||view?.stage!==activeDecision?.stage)
                add('map',{engine,path:id,alternate,index,held,selected:activePath,zoom:num(zoom),pitch:num(pitch)});
            view={engine,path:id,index,held,alternate,request:activeDecision?.request,stage:activeDecision?.stage,zoom:num(zoom),pitch:num(pitch)};
            if(!held&&id&&id===recovery?.path)milestone('map',Date.now());
        }
        function select(route,mode,plan,source){
            const id=path(route);
            if(source?.request)bindDecision(id,source.request,source.stage);
            for(const entry of offers.values()){
                const target=entry.decision==='accepted'?entry.suggested:entry.original;
                if(id!==target)entry.changed=true;
            }
            activePath=id;activeDecision=decisions.get(id)||null;bind(route?.analyzed?.segments,route);
            change('selected',{path:id,plan,mode,weather:route?.analyzed?.weatherMode,etaSec:num(seconds(route))});
        }
        function routingCount(data,base,mode,budget){
            if(!['shade','glareFree'].includes(mode))return null;
            const list=data.solarAlternatives?.[mode];
            return Array.isArray(list)?list.filter(r=>r!==base&&!r.traffic?.blocked&&seconds(r)<=seconds(base)+budget*60+.001).length:null;
        }
        function candidates(data,mode,budget,selected,request,quote,override=false){
            const roles=data?.routes,base=roles?.fastest;
            if(!base)return;
            if(request==='departure')bindDecision(path(selected),request,data.analysisPhase||'ready');
            const all=[...new Set([...(roles.all||[]),base,selected].filter(Boolean))];
            const rows=all.map(r=>{
                const trade=r===base?null:root.ShadowRouter?.calculateRouteTradeoff(base,{...r});
                const t=r.timeBreakdown||{};
                const comparable=!data.comparisonIds||data.comparisonIds.includes(r.id);
                const q=quote?.(r);
                return {path:path(r),device:!!r.raw?.device,passageSec:num(r.passage?.durationSec),lowSpreadSec:num(r.passage?.spreadSec),
                    highSpreadSec:num(r.passage?.lateSec),solarCorridor:!!r.raw?.solarCorridor,timingGlare:trade?.timingGlare,timingShade:trade?.timingShade,urbanBypass:!!r.raw?.urbanBypass,meters:num(r.distanceMeters),baseSec:num(r.baseDurationSec),etaSec:num(r.durationSec),
                    turnEffort:root.JourneyUpgrades?.complexity?.(r)?.burden,
                    signalReserveSec:num(q?.signalSec),solarFrictionSec:num(trade?.frictionSec),complexitySec:root.MovingRecovery?.complexity(r),
                    recoveryProbe:r.raw?.recoveryProbe,personalizedSec:num(q?.seconds),lowSec:num(q?.scenario?.low??q?.low),highSec:num(q?.scenario?.high??q?.high),
                    scenario:!!q?.scenario,volumeCoverage:num(t.volumeCoverage),pooledCoverage:num(t.pooledCoverage),
                    priorSec:num(t.priorSec),cycleSec:num(t.cycleSec),typicalSec:num(t.typicalSec),
                    demandCoverage:num(t.demandCoverage),typicalCoverage:num(t.typicalCoverage),
                    roadSec:num(t.roadSec),turnSec:num(t.turnSec),queueSec:num(t.queueSec),signals:t.signals,localSec:num(t.localSec),arterialSec:num(t.arterialSec),controlSec:num(r.controlSeconds),learnedStops:t.learnedStops||0,
                    traffic:num(r.traffic?.coverage),weather:r.analyzed?.weatherMode,weatherAt:r.analyzed?.weatherRetrievedAt,
                    earlyUturns:root.RecoveryPolicy?.profile(r)?.earlyUturns,
                    glare:num(r.analyzed?.avgGlareRisk),glareSaved:num(trade?.glareBurdenSaved),
                    strongSecSaved:num(trade?.strongGlareSecondsSaved),sunSecSaved:num(trade?.sunlitTimeReductionSec),
                    roles:['fastest','simple','glareFree','shade'].filter(k=>roles[k]===r),
                    chosen:r===selected,reason:decision(r,base,selected,data.solarAlternatives?.[mode],mode,budget,
                        trade,comparable,data.recovery?.reason,override)};
            });
            for(const item of data.exclusions||[])rows.push({path:path(item.raw),meters:num(item.raw.distance),
                etaSec:num(item.raw.traffic?.duration||item.raw.duration),reason:item.reason,chosen:false,raw:true});
            change('candidates',{request,stage:data.analysisPhase||'ready',search:data.search,compared:all.length,
                eligible:routingCount(data,base,mode,budget),mode,budgetMin:budget,
                suggested:path(selected),baseline:path(base),rows});
        }
        function rejected(items,request){
            add('candidates',{request,stage:'filtered',rows:items.map(({raw,reason})=>({
                path:path(raw),meters:num(raw.distance),etaSec:num(raw.traffic?.duration||raw.duration),reason,chosen:false,raw:true
            }))});
        }
        function applied(request,stage,selected,recommended,reason){
            const actual=path(selected),preferred=path(recommended);
            if(actual===activePath&&actual===preferred&&selected===recommended)bindDecision(actual,request,stage);
            change('application',{request,stage,actual,preferred,reason:actual===preferred?'applied':reason});
        }
        const offers=new Map();
        function resolveOffer(request,decision){
            const entry=offers.get(request);
            if(!entry||entry.decision)return;
            entry.decision=decision;
            add('offer-decision',{request,decision,waitSec:Math.round((Date.now()-entry.at)/1000)});
        }
        function finishOffers(reason,now=Date.now()){
            for(const [request,entry] of offers){
                const {at,decision,baselineSec,suggestedSec,original,suggested,changed}=entry;
                const selected=decision==='accepted'?suggested:['voice-kept','kept','expired'].includes(decision)?original:null;
                const followed=!!selected&&activePath===selected&&!changed;
                const actualSec=reason==='arrived'&&followed&&now>=at?Math.round((now-at)/1000):null;
                const expectedSec=followed?(decision==='accepted'?suggestedSec:baselineSec):null;
                add('offer-outcome',{request,decision:decision||'interrupted',reason,followed,expectedSec,actualSec,
                    errorSec:actualSec!=null&&expectedSec!=null?actualSec-expectedSec:null},null,now);
            }
            offers.clear();
        }
        function offer(data,baseline,best,s,at,quote,reasons){
            const rows=[baseline,...data.routes.all].map(r=>{
                const q=quote(r);
                return {path:path(r),etaSec:num(r.durationSec),personalizedSec:num(q.seconds),sharedDelay:num(q.sharedDelay),lowSec:num(q.low),highSec:num(q.high),
                    weather:r.weatherMode,chosen:r===best?.route,reason:r===baseline?'current':r===best?.route?best.reason:
                        reasons.get(r)||'lower-offer-rank'};
            });
            for(const e of data.exclusions||[])rows.push({path:path(e.raw),etaSec:num(e.raw.traffic?.duration||e.raw.duration),
                raw:true,chosen:false,reason:e.reason});
            const request='offer-'+at;
            if(best&&offers.size<128)offers.set(request,{at,original:activePath,suggested:path(best.route),
                baselineSec:num(quote(baseline).seconds),suggestedSec:num(quote(best.route).seconds)});
            add('candidates',{request,stage:'live-offer',search:data.search,trigger:s.trigger,slow:!!s.slow,sky:s.sky,gainSec:num(best?.saved),
                minimumSec:num(best?.minimum),extraSec:num(best?.extraSec),additionalSec:num(s.additionalSec),glareSavedSec:num(best?.glare),sunSavedSec:num(best?.sun),congested:!!s.congested,delaySec:num(s.delay),mode:s.mode,budgetMin:s.budget,
                suggested:path(best?.route),baseline:path(baseline),rows});
        }
        // Only transitions create a frame probe. Never let a callback for a
        // replaced route, prior trip, or hidden map confirm the new arrow.
        let arrow=null,frameId=0;
        function turnFrame(turn,snap,engine,flatVisible){
            const paired=!!turn?.paired;
            if(!activePath||!turn||!snap?.isSnapped||!engine){arrow=null;return;}
            const key=[activePath,turn.sequence,turn.progressMeters,turn.following?.progressMeters,paired,engine].join('|');
            if(arrow?.key===key)return;
            const now=Date.now(),id=++frameId;
            const a=arrow={key,id,engine,path:activePath,submitted:now};
            add('turn-frame',{id,path:activePath,engine,stage:'submitted',fixAt:snap.timestamp,
                receivedAt:snap.receivedAt??null,matchedAt:snap.matchedAt??null,decisionAt:turn.decisionAt??null,
                turn:turn.sequence,paired,meters:num(turn.distanceFromCar),gap:num(turn.following?.distanceAfter),
                nextMeters:num(turn.distanceFromCar+turn.following?.distanceAfter),handover:!!snap.handover,
                jump:snap.jump?{advance:num(snap.jump.advance),raw:num(snap.jump.step),adjusted:snap.jump.adjusted}:null},null,now);
            if(engine==='2d')root.requestAnimationFrame?.(()=>{
                if(arrow===a&&flatVisible())paint(a);
            });
        }
        function paint(a){
            if(!a||a!==arrow||a.rendered||a.path!==activePath||root.document?.hidden)return;
            a.rendered=true;
            const at=Date.now(),meta={path:a.path,engine:a.engine,id:a.id};
            add('turn-frame',{...meta,stage:'renderer',elapsedMs:at-a.submitted},null,at);
            const bridge=root.Capacitor?.Plugins?.FieldValidation;
            if(bridge?.arrowFrame)Promise.resolve().then(()=>bridge.arrowFrame()).then(v=>{
                if(arrow!==a||a.path!==activePath||root.document?.hidden)return;
                const ok=v?.readyAt>=at&&v?.drawAt>=v.readyAt;
                add('turn-frame',{...meta,stage:ok?'webview-draw':'unconfirmed',
                    readyAt:ok?v.readyAt:null,elapsedMs:ok?v.drawAt-a.submitted:null},null,ok?v.drawAt:Date.now());
            }).catch(()=>{ /* optional diagnostic, never block navigation */ });
        }
        function arrowRender(map){
            if(!arrow||arrow.rendered||arrow.engine==='2d'||arrow.path!==activePath)return;
            if(Date.now()-arrow.submitted>1800){arrow.rendered=true;return;}
            if(map.getLayer('nav-arrow') && map.isSourceLoaded('nav-arrows') &&
                map.queryRenderedFeatures({layers:['nav-arrow']}).length)paint(arrow);
        }
        let lastLead=null;
        function lead(turn,speed,at){
            const meters=turn.distanceFromCar;
            if(!Number.isFinite(meters)||!Number.isFinite(at)||!activePath)return;
            const stage=meters<=1?'at':meters<=75?'close':meters<=300?'near':'ahead';
            const id=[activePath,turn.cumulativeDistance,turn.location,turn.type,turn.modifier,stage].join('|');
            if(id===lastLead)return;
            lastLead=id;
            add('turn-lead',{path:activePath,display:view?.path,stage,meters:num(meters),
                speedKmh:num(speed),seconds:speed>=4?num(meters*3.6/speed):null,action:turn.type,
                direction:turn.modifier,verifiedBranch:!!turn.verifiedBranch},null,at);
        }
        function voice(v){
            const id=text(v.utteranceId||v.group).slice(0,80);
            const at=Number.isFinite(v.timestamp)?v.timestamp:Date.now();
            add('voice',{id,source:v.source||'web',status:v.status,part:v.part,language:v.lang,
                engineGroup:v.group,elapsedMs:num(v.elapsedMs),path:activePath,display:view?.path},
                v.text?{text:text(v.text)}:null,at);
            const r=recovery;
            if(!r?.path||r.spoken||!id||r.path!==activePath||r.request!==activeDecision?.request||
                at<r.readyAt||at-r.start>120000)return;
            if(v.status==='requested'&&v.turn&&r.ids.size<32){
                r.ids.set(id,id);
                milestone('turn-request',at);
            }else if(['denied','cancelled','error','failed'].includes(v.status)){
                // Drop both web and engine identifiers for a failed attempt.
                // A queued callback for it must not beat an audible retry.
                const owner=r.ids.get(id)||r.ids.get(v.group);
                if(owner)for(const [key,value] of r.ids){
                    if(value===owner){r.ids.delete(key);r.early.delete(key);}
                }
                if(v.group)r.early.delete(v.group);
            }else if(v.status==='accepted'&&v.group&&r.ids.has(id)){
                r.ids.set(v.group,id);
                if(r.early.has(v.group))milestone('spoken',r.early.get(v.group));
            }else if(v.status==='started'){
                if(r.ids.has(id)||r.ids.has(v.group))milestone('spoken',at);
                else if(v.group&&r.early.size<16)r.early.set(v.group,at);
            }
        }
        function banner(doc){
            const el=doc.getElementById('mobile-turn-banner');
            if(!el)return;
            const visible=!!el.getClientRects().length;
            const field=id=>{const node=doc.getElementById(id);return node?.getClientRects().length?text(node.innerText):'';};
            change('banner',{visible,selected:activePath,path:view?.path,phase:el.dataset.junctionPhase,hold:el.dataset.hold},
                visible?{distance:field('banner-dist'),action:field('banner-desc'),road:field('banner-road'),
                    sign:field('banner-sign'),lanes:field('banner-lanes'),following:field('banner-following')}:null);
        }
        const api={paths:0,path,bind,render,select,candidates,applied,rejected,offer,resolveOffer,finishOffers,lead,voice,banner,add,change,turnFrame,arrowRender,
            sample:()=>view?{...view,selected:activePath}:null,
            flush(){const batch=pending;pending=[];return batch;},
            stats:()=>({version:1,events:count,dropped:skipped,paths:api.paths})};
        return api;
    }
    return {create,decision};
});
