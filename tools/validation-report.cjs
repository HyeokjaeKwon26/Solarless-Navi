/* node tools/validation-report.cjs trip.zip report.html
   Standalone offline report. Only relative times and whitelisted numeric data reach the HTML. */
'use strict';
const fs = require('node:fs');
const E = require('../js/field-evidence');
const {decode, analyze} = require('./analyze-validation.cjs');

function series(trip) {
    const {rows} = trip;
    if (!rows.length && !trip.session?.marks?.length) throw Error('Empty session');
    const summary = analyze(trip);
    const edges = new Map(summary.boundaryCandidates.map(b => [b.measuredSeq, b.offsetMeters]));
    const number = n => Number.isFinite(n) ? n : null;
    const linked = new Map(summary.liveMarks.filter(m=>m.seq!=null).map(m=>[m.seq,m]));
    const diagnostic = new Map(summary.motionWindows.filter(m=>m.linked).map(m=>[m.seq,m]));
    const points = rows.map(r => ({
        previous:number(r.live?.previousRisk),spatial:number(r.live?.spatialRisk),trial:number(r.live?.trialRisk),horizon:number(r.live?.horizonDeg),
        approach:number(r.live?.approachDeg),exit:number(r.live?.exitDeg),angle:number(r.live?.viewAngle),
        edgeM:number(r.live?.edgeM),left:number(r.live?.lateral?.left),right:number(r.live?.lateral?.right),
        sides:r.live?.lateral?.complete===true,inner:r.live?.lateral?.innerConflict===true,
        height:number(r.live?.canopy?.heightM),low:number(r.live?.canopy?.low),high:number(r.live?.canopy?.high),
        glass:r.live?.glass?[(r.live.glass.pillar==='left'?1:r.live.glass.pillar==='right'?2:0),
            +(r.live.glass.header===true),+(r.live.glass.visor===true)]:null,
        hold:number(r.motion?.holdMs),arc:r.motion?.arc===true,
        ground:number(r.live?.groundM),grade:number(r.live?.gradeDeg),course:number(r.motion?.course),
        raised:r.motion?.raised===true,replay:number(diagnostic.get(r.seq)?.replay?.score),
        span:number(diagnostic.get(r.seq)?.window?.samples),
        t: r.at - rows[0].at,
        valid: r.valid, route: r.route, resumed:r.resumed===true,
        tap: linked.has(r.seq) ? {ageMs:linked.get(r.seq).ageMs, prior:linked.get(r.seq).prior3s} : null,
        matched: r.valid ? number(r.matched?.risk) : null,
        supported: r.matched?.evidence === true,
        onlyTime: r.valid ? number(r.matched?.clockRisk) : null,
        onlyFlat: r.valid ? number(r.matched?.flatRisk) : null,
        onlySun: r.valid ? number(r.matched?.openRisk) : null,
        pointDelta: r.valid && Number.isFinite(r.matched?.passAt) ? Math.round((r.at-r.matched.passAt)/1000) : null,
        plan: r.valid ? number(r.planned?.risk) : null,
        live: r.valid ? number(r.live?.risk) : null,
        screen: r.valid ? number(r.screenRisk) : null,
        delta: r.valid && Number.isFinite(r.planned?.passAt) ? Math.round((r.at - r.planned.passAt)/1000) : null,
        seat: ['sun','shadow','partial','unknown'].includes(r.sunLabel)?r.sunLabel:null,
        rear: E.rearSignal(r),
        clipped: E.rearSignal(r)?number(r.sensor.image.sunClip):null,
        lux: r.sensor.lightFresh ? number(r.sensor.light?.lux) : null,
        center: r.sensor.imageFresh ? number(r.sensor.image?.centerBright) : null,
        shade: r.valid ? number(r.live?.occlusion) : null,
        label: r.glare ?? null,
        scored: r.valid && r.live?.evidence === true && Number.isFinite(r.live?.risk),
        edge: number(edges.get(r.seq))
    }));
    return {points,validation:summary.validation,liveCount:summary.liveMarkCount,
        unlinked:summary.liveMarks.filter(m=>m.seq==null).map(m=>m.elapsedMs),
        common:summary.comparison.pointVsPassage,
        paired: summary.paired, miss: summary.live.miss, falseAlarm: summary.live.falseAlarm,
        excluded: summary.live.excluded, labels: summary.labels};
}

// This function is embedded verbatim. No file path, absolute time or arbitrary ZIP text is used.
function display(data) {
    const $ = key => document.getElementById(key);
    const rows = data.points, last = rows.length - 1;
    const fmt = t => Math.floor(t/60000) + ':' + String(Math.floor(t/1000)%60).padStart(2,'0');
    const diff = (x, unit) => x == null ? '—' : (x > 0 ? '+' : '') + x + unit;
    const value = x => x == null ? '—' : x.toFixed(2);
    const pct = x => x == null ? '—' : Math.round(x*100) + '%';
    const events = [];
    $('marks').hidden = !data.liveCount;
    $('marksTitle').textContent = '주행 중 표시 '+data.liveCount+'건';
    $('unlinked').textContent = data.unlinked.length ?
        'GPS 위치가 불확실해 채점에서 제외한 표시 '+data.unlinked.length+'건 · 출발 후 '+data.unlinked.map(fmt).join(', ') : '';
    const linked=rows.flatMap((p,i)=>p.tap?[i]:[]);
    $('jump').hidden = !linked.length;
    $('caution').textContent = linked.length ?
        '버튼을 누른 지점은 눈부심을 느낀 경우에 집중됩니다. 아래 건수만으로 전체 주행의 예측 정확도를 판단할 수 없습니다.' : '';
    if (!rows.length) {
        $('analysis').hidden=true;
        $('marksTitle').textContent+=' · 위치 표본 없음';
        return;
    }
    const matched = rows.some(p=>p.matched!=null);
    $('details').hidden=!matched;
    $('lineLabel').hidden=!matched;
    $('common').textContent=data.common.count ?
        '운전자 평가와 두 예측을 모두 비교할 수 있는 '+data.common.count+'곳 중 예정 시각에만 맞은 곳 '+data.common.beforeOnlyCorrect+'곳, 통과 시각에만 맞은 곳 '+data.common.afterOnlyCorrect+'곳입니다.' :
        '같은 지점의 두 예측을 모두 채점할 운전자 평가가 없습니다.';
    for (const [i,r] of rows.entries()) {
        const notes = [];
        if (r.tap) notes.push('☀ 주행 중 표시');
        if (r.label != null) notes.push(!r.scored ? '평가 제외' : r.label === (r.live > .45) ?
            (r.label ? '눈부심 일치' : '눈부심 없음 일치') : (r.label ? '놓친 눈부심' : '과다 예측'));
        if (r.edge != null) notes.push('그늘 경계 후보 ' + diff(r.edge,' m'));
        const conflict = p => p && p.plan != null && p.live != null && (p.plan > .45) !== (p.live > .45);
        if (conflict(r) && (!conflict(rows[i-1]) || rows[i-1].route !== r.route || r.t-rows[i-1].t > 4000))
            notes.push('예측 판단 변화');
        if (notes.length) events.push(new Option(fmt(r.t) + ' · ' + notes.join(' / '),i));
    }
    $('events').replaceChildren(new Option(events.length ? '구간 바로가기' : '표시할 구간 없음',''),...events);
    $('events').disabled = !events.length;
    $('paired').textContent = data.paired + ' / ' + rows.length;
    $('labels').textContent = (data.labels - data.excluded) + ' / ' + data.labels;
    $('miss').textContent = rows.some(p=>p.scored && p.label === true) ? data.miss : '—';
    $('extra').textContent = rows.some(p=>p.scored && p.label === false) ? data.falseAlarm : '—';
    $('zoom').disabled = rows[last].t <= 120000;
    const slider = $('position'), canvas = $('plot');
    slider.max = last;
    slider.value = linked[0] ?? Math.max(0,rows.findIndex(r=>r.scored && r.label != null && r.label !== (r.live > .45)));
    $('jump').onclick = () => {
        slider.value=linked.find(i=>i>+slider.value)??linked[0];
        paint();
    };
    const luxScale = Math.max(1,...rows.map(p=>Math.log10(1+Math.max(0,p.lux||0))));
    let t0,t1,width;
    function paint() {
        const i = +slider.value, r = rows[i];
        $('elapsed').textContent = fmt(r.t);
        slider.setAttribute('aria-valuetext',fmt(r.t));
        $('plan').textContent = value(r.plan);
        $('live').textContent = value(r.live);
        $('aligned').textContent=value(r.matched);
        const fmt=(v,d=2,unit='°')=>v==null?'—':v.toFixed(d)+unit;
        $('oldScore').textContent=fmt(r.previous,3,'');
        $('newScore').textContent=fmt(r.spatial,3,'');
        $('trialScore').textContent=fmt(r.trial,3,'');
        $('nearSky').textContent=fmt(r.horizon);
        $('sideRange').textContent=r.left==null?'—':(r.left||r.right?
            (r.left?'좌 '+r.left+' m ':'')+(r.right?'우 '+r.right+' m':''):
            r.inner?'차이 또는 보류':r.sides?'차이 없음':'표본 부족');
        $('boundaryM').textContent=fmt(r.edgeM,1,' m');
        $('foliage').textContent=r.height==null?'—':fmt(r.height,1,' m')+' · '+fmt(r.low*100,1,'%')+'~'+fmt(r.high*100,1,'%');
        $('mask').textContent=r.glass?([['','왼쪽 기둥','오른쪽 기둥'][r.glass[0]],r.glass[1]?'상단':'',r.glass[2]?'차양':''].filter(Boolean).join(' · ')||'해당 없음'):'—';
        $('motionCue').textContent=r.hold?'감속 '+fmt(r.hold/1000,1,'초'):r.arc?'회전 예측':'—';
        $('viewAngle').textContent=fmt(r.angle);
        $('slopeSides').textContent=fmt(r.approach)+' / '+fmt(r.exit);
        $('ground').textContent=r.ground==null?'—':r.ground.toFixed(1)+' m';
        $('grade').textContent=r.grade==null?'—':r.grade.toFixed(2)+'°';
        $('course').textContent=value(r.course);
        $('replay').textContent=value(r.replay);
        $('window').hidden=!r.tap;
        if(r.tap)$('window').textContent='표시 전후 15초 · 같은 경로의 유효 표본 '+r.span+
            '개 · 재생 지수는 저장된 조건으로 방향 보정을 다시 계산한 값입니다.'+(r.raised?' 실제 안내에서도 회전 보정을 적용했습니다.':'');
        $('only-time').textContent=value(r.onlyTime);
        $('no-pitch').textContent=value(r.onlyFlat);
        $('no-shade').textContent=value(r.onlySun);
        $('sensitivity').textContent=r.matched==null?'이 표본에는 지점별 재계산이 없습니다.':
            (r.supported?'':'근거 부족으로 채점에서 제외합니다. ')+
            '예정 시각 대비 통과 시차 '+diff(r.pointDelta,'초')+' · 각 가정은 같은 지점의 예정 지수에서 조건 하나만 바꾼 결과입니다.';
        $('tap').hidden=!r.tap;
        if (r.tap) {
            const prior=r.tap.prior;
            const band=prior?.known>1?'직전 3초 안의 유효 지수 '+value(prior.minRisk)+' – '+value(prior.maxRisk)+
                (prior.crossesThreshold?' · 이 시간 안에 판단이 바뀌었습니다.':''):'직전 3초 안에 비교할 예측값이 부족합니다.';
            $('tap').textContent='☀ 버튼을 누르기 '+(r.tap.ageMs/1000).toFixed(2)+'초 전의 GPS 지점입니다. '+band;
        }
        $('shown').textContent = value(r.screen);
        $('offset').textContent = diff(r.delta,'초');
        $('lux').textContent = r.lux == null ? '—' : Math.round(r.lux).toLocaleString('ko-KR') + ' lx';
        const names={localized:'밝은 점',diffuse:'넓은 빛',ambiguous:'불확실','no-peak':'밝은 점 미검출'};
        $('camera').textContent = r.rear?names[r.rear]+' · '+pct(r.clipped):'비교 자료 없음';
        $('seat').textContent = ({sun:'직사광',partial:'부분 그늘',shadow:'그늘',unknown:'모름'})[r.seat]||'미평가';
        $('camera-summary').textContent = data.validation.driver.paired+' / '+data.validation.rear.usable;
        $('shade').textContent = pct(r.shade);
        $('label').textContent = !r.valid ? '위치 불확실' : r.label == null ? '평가 없음' :
            (r.label ? '눈부셨음' : '없었음') + (r.scored ? '' : ' · 제외');
        const total = Math.max(rows[last].t,1000);
        const range = $('zoom').checked ? Math.min(120000,total) : total;
        t0 = Math.max(0,Math.min(total-range,r.t-range/2));
        t1 = t0 + range;
        width = canvas.clientWidth;
        const dpr = Math.min(devicePixelRatio,3);
        canvas.width = width*dpr;
        canvas.height = 266*dpr;
        const g = canvas.getContext('2d');
        g.scale(dpr,dpr);
        const x = p => 1+(p.t-t0)/range*(width-2);
        const subset = rows.filter(p=>p.t>=t0 && p.t<=t1);
        const line = (x1,y1,x2,y2,color) => {
            g.strokeStyle=color;g.lineWidth=1;g.beginPath();g.moveTo(x1,y1);g.lineTo(x2,y2);g.stroke();
        };
        for (const y of [11,115,146,200,216,248]) line(0,y,width,y,'#dce5e9');
        g.setLineDash([3,4]);line(0,115-.45*104,width,115-.45*104,'#93a6b4');g.setLineDash([]);
        g.font='12px system-ui';
        g.fillStyle='#506175';
        g.fillText('후면 카메라 · 태양 방향 포화 면적',0,139);
        g.fillText('실내 조도 · 참고용 로그 눈금',0,213);
        function curve(field,y,h,color,transform=v=>v) {
            g.strokeStyle=color;g.fillStyle=color;g.lineWidth=2;
            let prev=null;
            g.beginPath();
            for (const p of subset) {
                if (p[field] == null) { prev=null; continue; }
                const px = x(p), py = y-h*Math.min(1,Math.max(0,transform(p[field])));
                if (!prev || p.resumed || p.t-prev.t>4000 || prev.route!==p.route) {
                    g.moveTo(px,py);g.fillRect(px-1,py-1,2,2);
                } else g.lineTo(px,py);
                prev=p;
            }
            g.stroke();
        }
        g.setLineDash([5,4]);curve('plan',115,104,'#5954bd');g.setLineDash([]);
        g.setLineDash([2,4]);curve('matched',115,104,'#b25209');g.setLineDash([]);
        curve('live',115,104,'#00796a');
        for (const p of subset) if (p.tap) {
            g.fillStyle='#ffc34d';g.strokeStyle='#8d4d00';g.lineWidth=1.5;
            g.beginPath();g.arc(x(p),23,6,0,Math.PI*2);g.fill();g.stroke();
        }
        curve('clipped',200,54,'#2b69a6');
        curve('lux',248,32,'#788591',v=>Math.log10(1+Math.max(0,v))/luxScale);
        for (const p of subset) if(p.label != null) {
            g.fillStyle=p.label?'#bb3920':'#425063';
            g.beginPath();g.arc(x(p),p.label?10:113,4,0,Math.PI*2);g.fill();
        }
        line(x(r),1,x(r),249,'#0b2137');
        g.fillStyle='#506175';g.textAlign='left';g.fillText(fmt(t0),0,264);
        g.textAlign='right';g.fillText(fmt(t1),width,264);
    }
    canvas.onclick = e => {
        const target=t0+(t1-t0)*e.offsetX/width;
        let best=0;
        for (let i=1;i<=last;i++) if(Math.abs(rows[i].t-target)<Math.abs(rows[best].t-target)) best=i;
        slider.value=best;paint();
    };
    $('events').onchange = e => { if(e.target.value!==''){slider.value=e.target.value;e.target.value='';paint();} };
    slider.oninput = paint;
    $('zoom').onchange = paint;
    window.addEventListener('resize',paint);
    paint();
}
function report(trip) {
    const payload = JSON.stringify(series(trip)).replaceAll('<','\\u003c');
    return `<!doctype html><html lang="ko"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SolarLess Navi · 주행 검증</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#eef3f5;color:#152d43;font:15px/1.55 system-ui,sans-serif;word-break:keep-all}
main{width:min(100%,980px);margin:auto;padding:clamp(12px,3vw,32px)}
header{font-weight:700;letter-spacing:.04em;color:#006e61}
h1{margin:4px 0 18px;font-size:clamp(24px,4vw,32px);letter-spacing:-.04em}
section{background:white;border:1px solid #d6e1e6;border-radius:18px;padding:clamp(12px,3vw,24px);margin-bottom:14px}
[hidden]{display:none!important}#marks{background:#fff8e7;border-color:#efca81}
#jump{cursor:pointer;background:#714700;border:0;border-radius:10px;color:white;min-height:44px;padding:8px 15px;font:inherit}
#tap{background:#fff6df;color:#744800;font-size:14px;padding:10px 14px;border-radius:10px}
#details{margin-top:14px;padding-top:14px;border-top:1px solid #d6e1e6}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;color:#465f74;font-size:14px}
b{display:block;color:#102e44;font-size:19px;font-variant-numeric:tabular-nums}
section.grid b{font-size:25px}#miss,#extra{color:#ad3b24}
.bar{display:flex;gap:10px 22px;align-items:center;flex-wrap:wrap}.bar strong{font-size:22px;min-width:58px}
select{font:inherit;flex:1;min-width:min(100%,210px);max-width:100%;padding:9px;border:1px solid #b6c8d0;border-radius:9px;background:white;color:inherit}
canvas{display:block;width:100%;height:266px;cursor:crosshair}input{accent-color:#00796a}input[type=range]{width:100%;margin:4px 0 18px;height:30px}
small,p{display:block;color:#496073;font-size:13px;margin:12px 0 0}span{font-weight:650}
@media(max-width:610px){.grid{grid-template-columns:repeat(2,1fr)}.bar{gap:8px}.bar select{flex-basis:100%;order:3}}
</style>
<main><header>SOLARLESS NAVI　 /　주행 검증</header>
<h1>어느 구간에서 예측과 체감이 달랐을까?</h1>
<section id="marks" hidden><div class="bar"><b id="marksTitle"></b><button id="jump">다음 표시로 이동</button></div><p id="unlinked"></p><p id="caution"></p></section>
<div id="analysis"><section class="grid">
<div>예측 비교 / 전체 표본<b id="paired"></b></div><div>채점 가능 / 내 평가<b id="labels"></b></div>
<div>도로 방향 기준 누락<b id="miss"></b></div><div>눈부심 과다 예측<b id="extra"></b></div></section>
<section>
<div class="bar"><strong id="elapsed"></strong><select id="events" aria-label="검토 구간"></select><label><input id="zoom" type="checkbox"> 2분 확대</label></div>
<p><span style="color:#5954bd">┄ 경로 선택 시 예측</span>　<span id="lineLabel" style="color:#874400">┈ 같은 지점의 예정 시각</span>　<span style="color:#00796a">━ 통과 시각 재계산</span>　<span style="color:#ad3b24">● 눈부셨음</span>　● 없었음</p>
<p id="tap" hidden></p>
<p>눈부심은 운전자 평가로 채점합니다. 태양 방향의 밝은 점은 전방 빛의 단서이며, 미검출만으로 그늘을 확정하지 않습니다.</p>\n<canvas id="plot" aria-label="눈부심 지수와 후면 카메라, 실내 조도 추이"></canvas>
<input type="range" min="0" id="position" aria-label="표본 선택">
<div class="grid"><div>경로 선택 시 지수<b id="plan"></b></div><div>통과 시각 지수<b id="live"></b></div>
<div>화면용 지수<b id="shown"></b></div><div>구간 중간점 대비 시차<b id="offset"></b></div>
<div>운전석 햇빛 평가<b id="seat"></b></div><div>후면 카메라 · 태양 방향<b id="camera"></b></div>
<div>평가와 같은 시점 / 비교 가능한 카메라 표본<b id="camera-summary"></b></div><div>실내 조도 · 참고용<b id="lux"></b></div>
<div>차광 추정 비율<b id="shade"></b></div><div>내 평가<b id="label"></b></div></div>
<div id="details"><div class="grid"><div>같은 지점 예정 지수<b id="aligned"></b></div><div>통과 시각만 적용<b id="only-time"></b></div>
<div>평지로 가정<b id="no-pitch"></b></div><div>차광이 없다고 가정<b id="no-shade"></b></div></div>
<div class="grid"><div>지면 추정 고도<b id="ground"></b></div><div>추정 도로 경사<b id="grade"></b></div>
<div>이동 방향 직사광 지수<b id="course"></b></div><div>표시 지점 재생 지수<b id="replay"></b></div></div>
<div class="grid"><div>이전 경사·차광 방식<b id="oldScore"></b></div><div>3차원 시선 지수<b id="newScore"></b></div><div>지형 보정 비교값<b id="trialScore"></b></div>
<div>지형 최고각<b id="nearSky"></b></div><div>태양과 시선 각도<b id="viewAngle"></b></div>
<div>진입 / 진출 경사<b id="slopeSides"></b></div></div>
<small>동일 시각의 도로 방향으로 계산한 비교값입니다. 실제 경고에는 회전, 정보 신뢰도, 기존 경고 유지 조건이 추가로 적용됩니다.</small>
<div class="grid"><div>좌우 차광 변화<b id="sideRange"></b></div><div>인접 경계까지<b id="boundaryM"></b></div>
<div>나무 높이 · 투과율 가정<b id="foliage"></b></div><div>차량 가림 추정<b id="mask"></b></div><div>주행 보조<b id="motionCue"></b></div></div>
<p>좌우 거리는 경로 중심선 기준입니다. 실제 차로와 차광 여부는 확인되지 않았습니다. — 표시는 비교 자료가 없는 경우입니다.</p>
<p id="window" hidden></p>
<p id="sensitivity"></p><p id="common"></p></div>
</section>
<small>첫 표본부터의 경과 시간입니다. 그래프를 누르거나 막대를 움직여 표본을 살펴보세요. 확대해도 막대로 전체 주행을 탐색할 수 있습니다. 빈 구간은 측정이 없거나 연결할 수 없는 곳입니다.</small>
<p>놓침과 과다 예측은 근거가 충분한 통과 시각 지수와 운전자 평가를 비교한 건수입니다. 수평 점선은 지수 0.45입니다. 센서 밝기는 판단을 돕는 자료입니다. 평가가 없으면 성능을 판단할 수 없습니다. 버튼을 누르지 않은 구간은 미평가로 남습니다.</p></div></main>
<script>(${display.toString()})(${payload});</script></html>`;
}
if (require.main === module) {
    try {
        const [, , source, output] = process.argv;
        if (!source || !output?.endsWith('.html')) throw Error('Usage: node tools/validation-report.cjs trip.zip report.html');
        if (fs.statSync(source).size > 9*1024*1024) throw Error('Archive too large');
        fs.writeFileSync(output, report(decode(fs.readFileSync(source))), {flag:'wx'});
    } catch (e) { console.error(e.message);process.exitCode=1; }
}
module.exports = {series, report};
