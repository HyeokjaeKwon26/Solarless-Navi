/* node tools/validation-report.cjs trip.zip report.html
   Standalone offline report. Only relative times and whitelisted numeric data reach the HTML. */
'use strict';
const fs = require('node:fs');
const {decode, analyze} = require('./analyze-validation.cjs');

function series(trip) {
    const {rows} = trip;
    if (!rows.length) throw Error('Empty session');
    const summary = analyze(trip);
    const edges = new Map(summary.boundaryCandidates.map(b => [b.measuredSeq, b.offsetMeters]));
    const number = n => Number.isFinite(n) ? n : null;
    const points = rows.map(r => ({
        t: r.at - rows[0].at,
        valid: r.valid, route: r.route,
        plan: r.valid ? number(r.planned?.risk) : null,
        live: r.valid ? number(r.live?.risk) : null,
        screen: r.valid ? number(r.screenRisk) : null,
        delta: r.valid && Number.isFinite(r.planned?.passAt) ? Math.round((r.at - r.planned.passAt)/1000) : null,
        lux: r.sensor.lightFresh ? number(r.sensor.light?.lux) : null,
        center: r.sensor.imageFresh ? number(r.sensor.image?.centerBright) : null,
        shade: r.valid ? number(r.live?.occlusion) : null,
        label: r.glare ?? null,
        scored: r.valid && r.live?.evidence === true && Number.isFinite(r.live?.risk),
        edge: number(edges.get(r.seq))
    }));
    return {points, paired: summary.paired, miss: summary.live.miss, falseAlarm: summary.live.falseAlarm,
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
    for (const [i,r] of rows.entries()) {
        const notes = [];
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
    slider.value = Math.max(0,rows.findIndex(r=>r.scored && r.label != null && r.label !== (r.live > .45)));
    const luxScale = Math.max(1,...rows.map(p=>Math.log10(1+Math.max(0,p.lux||0))));
    let t0,t1,width;
    function paint() {
        const i = +slider.value, r = rows[i];
        $('elapsed').textContent = fmt(r.t);
        slider.setAttribute('aria-valuetext',fmt(r.t));
        $('plan').textContent = value(r.plan);
        $('live').textContent = value(r.live);
        $('shown').textContent = value(r.screen);
        $('offset').textContent = diff(r.delta,'초');
        $('lux').textContent = r.lux == null ? '—' : Math.round(r.lux).toLocaleString('ko-KR') + ' lx';
        $('camera').textContent = pct(r.center);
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
        g.fillText('주변 조도 · 로그 눈금',0,139);
        g.fillText('카메라 중앙의 밝은 면적',0,213);
        function curve(field,y,h,color,transform=v=>v) {
            g.strokeStyle=color;g.fillStyle=color;g.lineWidth=2;
            let prev=null;
            g.beginPath();
            for (const p of subset) {
                if (p[field] == null) { prev=null; continue; }
                const px = x(p), py = y-h*Math.min(1,Math.max(0,transform(p[field])));
                if (!prev || p.t-prev.t>4000 || prev.route!==p.route) {
                    g.moveTo(px,py);g.fillRect(px-1,py-1,2,2);
                } else g.lineTo(px,py);
                prev=p;
            }
            g.stroke();
        }
        g.setLineDash([5,4]);curve('plan',115,104,'#5954bd');g.setLineDash([]);
        curve('live',115,104,'#00796a');
        curve('lux',200,54,'#b66700',v=>Math.log10(1+Math.max(0,v))/luxScale);
        curve('center',248,32,'#2b69a6');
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
<section class="grid">
<div>예측 비교 / 전체 표본<b id="paired"></b></div><div>채점 가능 / 내 평가<b id="labels"></b></div>
<div>놓친 눈부심<b id="miss"></b></div><div>눈부심 과다 예측<b id="extra"></b></div></section>
<section>
<div class="bar"><strong id="elapsed"></strong><select id="events" aria-label="검토 구간"></select><label><input id="zoom" type="checkbox"> 2분 확대</label></div>
<p><span style="color:#5954bd">┄ 경로 선택 시 예측</span>　<span style="color:#00796a">━ 통과 시각 재계산</span>　<span style="color:#ad3b24">● 눈부셨음</span>　● 없었음</p>
<canvas id="plot" aria-label="눈부심 지수와 조도, 카메라 밝기 추이"></canvas>
<input type="range" min="0" id="position" aria-label="표본 선택">
<div class="grid"><div>경로 선택 시 지수<b id="plan"></b></div><div>통과 시각 지수<b id="live"></b></div>
<div>화면용 지수<b id="shown"></b></div><div>계획 대비 통과 시차<b id="offset"></b></div>
<div>주변 조도<b id="lux"></b></div><div>카메라 중앙 밝은 면적<b id="camera"></b></div>
<div>차광 추정 비율<b id="shade"></b></div><div>내 평가<b id="label"></b></div></div>
</section>
<small>첫 표본부터의 경과 시간입니다. 그래프를 누르거나 막대를 움직여 표본을 살펴보세요. 확대해도 막대로 전체 주행을 탐색할 수 있습니다. 빈 구간은 측정이 없거나 연결할 수 없는 곳입니다.</small>
<p>놓침과 과다 예측은 근거가 충분한 통과 시각 지수와 운전자 평가를 비교한 건수입니다. 수평 점선은 지수 0.45입니다. 센서 밝기는 판단을 돕는 자료입니다. 평가가 없으면 성능을 판단할 수 없습니다.</p></main>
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
