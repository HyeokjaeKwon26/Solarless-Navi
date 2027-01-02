(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.RoutePresentation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const colors = Object.freeze({ glare: '#f59e0b', uncertain: '#eab308', shade: '#7c3aed', estimated: '#0e7490', normal: '#0284c7', alternative: '#64748b' });
    const roadInk = {
        day:{normal:'#0B57D0',edge:'#FFFFFF'}, night:{normal:'#2F95FF',edge:'#081B33'},
        satellite:{normal:colors.normal,edge:'#FFFFFF'}
    };
    function guidanceInk(dark,satellite){return roadInk[satellite?'satellite':dark?'night':'day'];}
    // Only the departure comparison has a separate shielding overlay.
    const screenedColor = '#0d9488';
    function assessment(segment) {
        const risk = Number(segment?.glareRisk) || 0;
        const knownShade = typeof segment?.occlusionRatio === 'number' && Number.isFinite(segment.occlusionRatio);
        const forecast = segment?.irradiance?.model === 'OPEN_METEO_FORECAST';
        const high = risk > .45;
        const uncertain = high && (!knownShade || !forecast || segment.shadeFresh === false ||
            !!segment.irradiance?.weather?.volatile || !!segment.peripheralGlare || !!segment.shadeBoundary);
        return { risk, uncertain, warningRisk: high && !uncertain ? risk : 0 };
    }
    function segmentColor(segment) {
        const state = assessment(segment);
        return state.uncertain ? colors.uncertain : state.warningRisk > .45 ? colors.glare : segment.confirmedShade ? colors.shade
            : segment.shadeState === 'estimated-shade' && segment.shadeScore > 0.5 ? colors.estimated : colors.normal;
    }
    function segmentStyle(segment) {
        const color = segmentColor(segment);
        return { color, dashArray: color === colors.uncertain ? '7 7' : null };
    }
    function segmentRuns(segments, from = 0, limit = Infinity, departureMask = null, shield = null) {
        const runs = [];
        let run;
        for (let i = from; i < segments.length; i++) {
            const segment = segments[i];
            if (departureMask && !departureMask[i] && !shield?.[i]) { run=null; continue; }
            const style = shield?.[i] ? {color:screenedColor,dashArray:null}
                : departureMask ? {color:colors.uncertain,dashArray:'7 7'} : segmentStyle(segment);
            const end = run?.points.at(-1);
            if (!run || i - run.start >= limit || run.style.color !== style.color ||
                end[0] !== segment.p1[0] || end[1] !== segment.p1[1]) {
                run = { start: i, points: [segment.p1], style };
                runs.push(run);
            }
            run.points.push(segment.p2);
        }
        return runs;
    }
    function elapsedLabel(seconds, language) {
        const ko = String(language).startsWith('ko');
        const rounded = Math.max(0, Math.round(seconds));
        const minutes = Math.floor(rounded / 60), rest = rounded % 60;
        if (seconds > 0 && !rounded) return ko ? '1초 미만' : '<1 s';
        return [minutes ? minutes + (ko ? '분' : ' min') : '',
            rest || !minutes ? rest + (ko ? '초' : ' s') : ''].filter(Boolean).join(' ');
    }
    function glareTimeline(segments, departureMask = null, shield = null) {
        const samples = [];
        const screenedRuns = [];
        let screened = null;
        let elapsed = 0, strongSeconds = 0, uncertainSeconds = 0, longest = null, run = null;
        for (const [index, segment] of segments.entries()) {
            const seconds = segment.segmentDurationSec;
            if (!Number.isFinite(seconds) || seconds <= 0) continue;
            const state = departureMask ? {uncertain:!!departureMask[index],warningRisk:0} : assessment(segment);
            const high = state.uncertain || state.warningRisk > 0;
            const source=shield?.[index] || 0;
            samples.push({ index, start: elapsed, end: elapsed + seconds, high, uncertain: state.uncertain, source });
            if (source) {
                if (!screened || screened.source!==source) {
                    screened={start:elapsed,first:index,seconds:0,source};
                    screenedRuns.push(screened);
                }
                screened.last=index;
                screened.seconds+=seconds;
            } else screened=null;
            if (high) {
                strongSeconds += seconds;
                if (state.uncertain) uncertainSeconds += seconds;
                if (!run) run = { start: elapsed, first: index, seconds: 0 };
                run.seconds += seconds;
                run.last = index;
                if (!longest || run.seconds > longest.seconds) longest = run;
            } else run = null;
            elapsed += seconds;
        }
        return { samples, total: elapsed, strongSeconds, uncertainSeconds, longest, screenedRuns };
    }
    function sampleAt(timeline, seconds) {
        if (!timeline.samples.length || !Number.isFinite(seconds)) return null;
        const at = Math.min(timeline.total, Math.max(0, seconds));
        let low = 0, high = timeline.samples.length - 1;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (timeline.samples[mid].end <= at) low = mid + 1;
            else high = mid;
        }
        const sample = timeline.samples[low];
        return { ...sample, fraction: (at - sample.start) / (sample.end - sample.start) };
    }
    function fallbackText(reason, language) {
        const ko = String(language).startsWith('ko');
        const text = ko ? {
            'no-candidates': '비교 가능한 다른 경로를 받지 못했습니다.',
            incomparable: '후보는 있지만 같은 기준의 기상·차폐 자료가 부족해 비교할 수 없습니다.',
            'glare-reversal': '진행 방향이나 햇빛 조건이 달라지면 우회 시 역광이 더 길어질 수 있습니다.',
            'glare-sensitive': '조건에 따라 역광 감소 효과가 작아 우회를 추천하지 않습니다.',
            'glare-insufficient': '우회 시 역광이 줄어드는지 판단할 자료가 부족합니다.',
            budget: '눈부심 감소 후보가 설정한 추가 시간 한도를 넘었습니다.',
            'over-limit': '다른 경로는 모두 설정한 우회 시간 한도를 넘었습니다.',
            ratio: '받은 우회 후보가 최단시간 대비 35% 한도를 넘었습니다.',
            'no-improvement': '비교 가능한 후보 중 눈부심 감소 기준과 우회 한도를 함께 충족한 경로가 없습니다.'
        } : {
            'no-candidates': 'No comparable alternative was returned.',
            incomparable: 'Alternatives exist, but compatible weather/shade data is missing.',
            'glare-reversal': 'The detour could increase glare if the heading or sunlight changes.',
            'glare-sensitive': 'Too few scenarios showed a clear reduction in glare.',
            'glare-insufficient': 'Insufficient data to verify the glare benefit of a detour.',
            budget: 'Glare-reducing alternatives exceed your extra-time limit.',
            'over-limit': 'All other routes exceed your detour limit.',
            ratio: 'Returned alternatives exceed the 35% detour limit.',
            'no-improvement': 'No comparable alternative met both the glare-reduction and detour limits.'
        };
        return reason === 'alternative' ? '' : (ko ? '최단시간 경로와 동일 · ' : 'Same as fastest · ') + text[reason];
    }
    function glareCheckText(check,language,detail=false){
        if(!check)return '';
        const ko=String(language).startsWith('ko');
        if(check.status==='insufficient')return ko?'역광 감소 효과를 비교할 자료 부족':'Glare sensitivity unavailable';
        if(check.status==='reversal'){
            const loss=elapsedLabel(-check.worstSec,language);
            return ko?'참고용 · 모의 조건에서 역광이 최대 '+loss+' 늘어남':
                'For comparison only · up to '+loss+' more glare in tested scenarios';
        }
        const summary=check.status==='sensitive'?(ko?'참고용 · 역광 감소 불확실':'For comparison only · glare benefit uncertain'):
            check.weakSun?(ko?'햇빛이 약하면 차이가 줄어들 수 있음':'Less benefit in weak sunlight'):
            (ko?'여러 조건에서 역광 감소 예상':'Less glare across multiple scenarios');
        if(!detail)return summary;
        return summary+' · '+(ko?'진행 방향·시각·일사량을 바꾼 '+check.scenarios+'개 조건 중 '+check.supporting+'개에서 10초 이상 감소':
            'At least 10 s less in '+check.supporting+' of '+check.scenarios+' tests varying heading, time and sunlight');
    }
    function shadeCheckText(check,language){
        const ko=String(language).startsWith('ko');
        if(!check||check.status==='missing')return ko?'수목·지붕 그늘 비교 자료 없음':'No comparable tree and roof shade data';
        if(check.status==='limited')return ko?'수목·지붕 자료 범위가 부족하거나 서로 다름':'Limited or unequal tree and roof coverage';
        if(check.status==='uncertain')return ko?'차로 차이와 미확인 구간을 고려하면 그늘 이득 불확실':
            'Shade benefit uncertain after allowing for lane differences and unknown areas';
        if(check.tier==='seat')return ko?'수목·지붕 자료 제한 · 운전석 가림만 반영':'Limited tree and roof coverage · seat estimate only';
        return '';
    }
    function shadeFallbackText(data,language){
        const ko=String(language).startsWith('ko'),base=data.routes.fastest;
        const prefix=ko?'최단시간 경로와 동일 · ':'Same as fastest · ';
        if(data.enrichmentPending)return prefix+(ko?'그늘 분석 중':'Checking shade');
        if(base.isNight)return prefix+(ko?'야간':'Night');
        const cap=(data.preferenceBudgetMinutes??5)*60;
        const candidates=(data.routes.all||[]).filter(r=>r.id!==base.id&&!r.traffic?.blocked&&
            (!data.comparisonIds||data.comparisonIds.includes(r.id))&&r.tradeoff?.extraDurationSec<=cap+.001);
        if(candidates.some(r=>r.tradeoff.shadeGuard==='strong-glare'))
            return prefix+(ko?'그늘 우회로에서 강한 역광이 더 길어집니다.':'A shadier detour adds strong glare.');
        if(candidates.some(r=>r.tradeoff.shadeGuard==='timing'))
            return prefix+(ko?'통과 시각에 따라 직사광이 더 길어질 수 있습니다.':'A delay could mean more direct sun.');
        const checks=candidates.map(r=>r.tradeoff?.shadeCheck).filter(Boolean);
        const uncertain=checks.find(c=>c.status==='uncertain');
        if(uncertain)return prefix+shadeCheckText(uncertain,language);
        if(candidates.some(r=>r.tradeoff.shadeCheck?.status==='stable'&&r.tradeoff.timingShade?.worstDelta< -5))
            return prefix+(ko?'통과 시각에 따라 그늘 이득이 달라집니다.':'Shade benefit varies with crossing time.');
        if(checks.length&&checks.every(c=>!c.tier))
            return prefix+shadeCheckText(checks.find(c=>c.status==='limited')||checks[0],language);
        return prefix+(ko?'우회 한도 안에서 햇빛 노출이 뚜렷하게 줄어드는 경로가 없습니다.':
            'No clear sun reduction within the detour limit.');
    }
    function labels(language) {
        return String(language).startsWith('ko') ? {
            title: '경로 색상 범례', button: '범례', close: '닫기',
            items: ['주황 · 기상·차폐 분석상 눈부심 가능성이 높은 구간', '노랑 점선 · 낮은 해의 측면 눈부심, 그늘 경계 또는 차폐·기상 미확인', '보라 · 건물·지형 분석에서 그늘로 계산된 구간',
                '청록 · 간이 추정으로 그늘 가능성이 높은 구간', '파랑 · 기본 구간 (그늘·눈부심 없음의 보장은 아님)', '회색 점선 · 선택하지 않은 후보 경로'],
            note: '교통 정체 표시가 아닙니다. 예상 통과 시각과 지도·기상 데이터를 이용한 추정이며 현장 측정이 아닙니다. 나무·차량·실제 구름은 다를 수 있습니다. 노랑 점선은 눈부심이 없다는 뜻이 아닙니다.',
            saver: '절전모드에서는 지도가 흑백으로 표시됩니다.',
            previewGps: '경로 미리보기 · 안내 시작 시 현재 GPS를 재확인합니다.',
            previewAddress: '지정한 출발지의 미리보기 · 실제 안내는 현재 GPS에서 시작합니다.'
        } : {
            title: 'Route colors', button: 'Colors', close: 'Close',
            items: ['Orange · Higher glare potential using weather and occlusion estimates', 'Yellow dashed · Possible glare from low side sun, shade edges or unverified shade/weather', 'Purple · Shade calculated from buildings or terrain',
                'Teal · Shade suggested by a simpler estimate', 'Blue · Default segment (does not guarantee shade or no glare)', 'Gray dashed · Unselected alternative route'],
            note: 'These colors do not show traffic congestion. Estimates use expected passing time, map and weather data, not field-verified shade. Trees, vehicles and actual clouds may differ. Yellow dashed does not mean glare-free.',
            saver: 'Battery saver displays the map in grayscale.',
            previewGps: 'Route preview · Current GPS will be checked when guidance starts.',
            previewAddress: 'Preview from your selected origin · Guidance starts from current GPS.'
        };
    }
    return { colors, guidanceInk, screenedColor, segmentColor, segmentStyle, segmentRuns, assessment, fallbackText, labels,
        glareCheckText,shadeCheckText,shadeFallbackText,
        elapsedLabel, glareTimeline, sampleAt };
});
