#!/usr/bin/env node
// node tools/ui-agents125.cjs PORT OUTPUT_DIR [FIRST] [LAST] [WORKERS]
// Serve either the old or current build on loopback. External services are mocked.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const {setup}=require('../tests/browser/route-preview-fixture');
const [, ,port,output,first='1',last='100',workers='2']=process.argv;
const sizes=[[360,777],[320,568],[412,915],[640,360],[844,390],[375,667],[393,852],[768,1024],[360,640],[568,320]];
const goals=[
 'btn-toggle-lang btn-toggle-voice btn-voice-destination voice-search-language btn-use-gps origin-input origin-input-search @back',
 '@prefs settings-go-route navigation-units toggle-toll-free route-budget glare-weight @back',
 '@prefs settings-go-display toggle-driving-focus toggle-auto-dark toggle-pip-auto btn-pip-settings toggle-satellite-view junction-auto-zoom',
 '@prefs settings-go-voice speech-voice-ko speech-voice-en speech-rate speech-pitch btn-preview-ko btn-preview-en btn-reset-voices btn-refresh-voices',
 '@prefs settings-go-data auto-route-roads offline-area-size offline-simpler btn-road-pack btn-road-pack-clear place-side save-places delete-places remember-places clear-place-cache',
 '@prefs settings-go-tools #settings-diagnostics>summary btn-drive-record btn-drive-record btn-drive-report @back',
 '@prefs settings-go-update btn-about-app @back @back',
 'btn-start-free-drive btn-map-tools btn-route-legend @back @back btn-map-tools btn-toggle-compass btn-driving-view btn-recenter-gps',
 'btn-start-free-drive mobile-toggle-panel settings-go-alerts @back @back',
 '@type @choose btn-review-adjust btn-review-adjust destination-save-favorite btn-review-cancel @back',
 '@route btn-map-start-nav btn-map-tools btn-recenter-gps drive-mic @back',
 '@route @prefs settings-go-route btn-add-stop @second @choose btn-review-confirm @back',
 '@route btn-top-bar-change @second @choose btn-review-cancel @back',
 '@prefs settings-go-update btn-check-update @back @back',
 '@prefs settings-go-update btn-about-app @unlock field-enable field-hide @back',
 '@route @prefs settings-go-tools time-slider btn-sunrise-time btn-noon-time btn-sunset-time btn-now-time',
 'btn-start-free-drive btn-map-tools btn-toggle-battery-saver btn-driving-view btn-toggle-battery-saver @rotate @back',
 '@prefs settings-go-voice btn-compare-default btn-compare-selected speech-comparison-rating btn-preview-voice btn-speech-playback @back',
 '@prefs settings-go-alerts alert-mode-glare settings-go-data eta-learning-enabled btn-eta-clear settings-basic @back',
 '@route btn-map-start-nav @rotate mobile-toggle-panel btn-open-search-modal @back @back'
];
function init({id,ko,fault}){
    localStorage.setItem('solarless_ui_language',ko?'ko-KR':'en-US');
    localStorage.setItem('solarless_driving_3d','false');
    if(fault==='malformed'){
        localStorage.setItem('solaris_dest_history',JSON.stringify([null,{},'bad',{coords:null,name:1}]));
        localStorage.setItem('solarless_route_budget','NaN');
    }
    if(fault==='quota')Storage.prototype.setItem=()=>{throw new DOMException('test quota','QuotaExceededError');};
    if(fault==='denied')Object.defineProperty(window,'localStorage',{get(){throw new DOMException('test storage','SecurityError');}});
    window.__qa=[];
    for(const type of ['click','input','change'])addEventListener(type,e=>{
        const el=e.target.closest?.('button,input,select,summary,[role="button"],[role="option"],a');
        if(el&&e.isTrusted)window.__qa.push(el.id||el.closest('[id]')?.id||el.tagName);
        if(el?.matches('a[href]'))e.preventDefault();
    },true);
    // Sample the blocking layer synchronously at the exit request. A previous
    // snapshot can still contain a sheet that was fading out 50 ms earlier.
    window.__exitLayers=[];
    function captureExit(){
        const dialog=document.querySelector('.start-search-overlay:not(.hidden,#start-search-modal),#route-compare-modal');
        const drawer=document.querySelector('#sidebar-panel.active');
        window.__exitLayers.push(dialog?.id||drawer?.id||null);
    }
    const noop=async()=>({remove:async()=>{}});
    const voice={ready:true,settings:{rate:1,pitch:1},voices:[{id:'ko1',lang:'ko-KR',name:'KO'},{id:'en1',lang:'en-US',name:'EN'}]};
    window.Capacitor={isNativePlatform:()=>true,Plugins:{
        App:{addListener:async(k,f)=>{if(k==='backButton')window.__back=f;return noop();},exitApp:captureExit},
        Pip:{getSpeechSettings:async()=>voice,setSpeechSettings:async({settings})=>({...voice,settings}),
             speakFocused:async()=>({accepted:true}),stopFocusedSpeech:noop,compareSpeechPreview:async()=>({accepted:true})}
    }};
    if(id%5===0)document.addEventListener('DOMContentLoaded',()=>document.documentElement.style.fontSize='130%');
}
function survey(){
    const shown=e=>e.getClientRects().length&&getComputedStyle(e).visibility==='visible';
    const dialogs=[...document.querySelectorAll('.start-search-overlay,[role="dialog"]')].filter(shown);
    const visible=e=>{
        const b=e.getBoundingClientRect(),x=b.left+b.width/2,y=b.top+b.height/2;
        return b.width>1&&b.height>1&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y));
    };
    const top=dialogs.filter(e=>[...e.querySelectorAll('button')].some(visible)).at(-1);
    const near=[...document.querySelectorAll('button,input,select,summary,[role="button"],[role="option"]')].filter(e=>shown(e)&&!e.disabled&&visible(e));
    return {view:top?.id||near.some(e=>e.classList.contains('settings-shortcut'))&&'settings'||'map',
        exitLayers:window.__exitLayers,controls:near.filter(e=>e.id&&e.type!=='file').map(e=>e.id),
        clipped:near.filter(e=>{const b=e.getBoundingClientRect();return !e.closest('[role=listbox],.favorites-list,.settings-shortcuts')&&(b.left<-2||b.right>innerWidth+2);}).map(e=>e.id).filter(Boolean),
        over:document.documentElement.scrollWidth-innerWidth,events:window.__qa||[]};
}
async function explore(browser,id){
    const role=(id-1)%goals.length,round=Math.floor((id-1)/goals.length);
    const [width,height]=sizes[(role+round*3)%sizes.length];
    const ko=(id+round)%2===0;
    const fault=round===4?['denied','quota','malformed','clean','clean'][role%5]:round===3&&role%4===0?'malformed':'clean';
    const r={id,role,ko,width,height,fault,visits:[],trace:[],skips:[],errors:[],clipped:[],crashed:false,earlyExit:[],maxOverflow:0,hits:[]};
    let seed=id*3767;
    const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
    const context=await browser.newContext({baseURL:'http://127.0.0.1:'+port+'/',viewport:{width,height},hasTouch:true,locale:ko?'ko-KR':'en-US',
        permissions:['geolocation'],serviceWorkers:'block',timezoneId:'America/New_York'});
    try{
        const page=await context.newPage();page.setDefaultTimeout(1400);page.setDefaultNavigationTimeout(13000);
        page.on('pageerror',e=>r.errors.push(String(e.stack||e).split('\n').slice(0,3).join('\n')));
        page.on('crash',()=>r.crashed=true);
        await page.addInitScript(init,{id,ko,fault});
        await setup(page);
        await page.waitForTimeout(160);
        const goalsLeft=goals[role].replace('@prefs','mobile-toggle-panel settings-all').replace('@route','@type @choose btn-review-confirm @preview').split(' ');
        if(round===1)goalsLeft.push('@rotate','@back','@escape');
        if(round===2)goalsLeft.push('@escape','@back','@back');
        if(round===3)goalsLeft.push('@rapid','@back');
        const seen=new Map(),snapshot=async()=>{
            const s=await page.evaluate(survey);
            r.visits.push(s.view);r.maxOverflow=Math.max(r.maxOverflow,s.over);
            r.clipped.push(...s.clipped);r.hits=s.events;
            return s;
        };
        async function control(action){
            const l=page.locator(action.startsWith('#')?action:'#'+action).first();
            if(!await l.isVisible()||!await l.isEnabled())throw Error('not actionable');
            const kind=await l.evaluate(e=>[e.tagName,e.type,e.options?.length,e.selectedIndex]);
            if(kind[0]==='SELECT'&&kind[2]>1)await l.selectOption({index:(kind[3]+1)%kind[2]});
            else if(kind[1]==='range'){await l.focus();await l.press(random()<.5?'ArrowRight':'ArrowLeft');}
            else if(['text','search'].includes(kind[1]))await l.fill('Beta');
            else await l.click({timeout:860});
        }
        let s=await snapshot();
        r.boot=await page.evaluate(()=>typeof window.__back==='function'&&!!document.querySelector('#destination-input'));
        for(let n=0;n<32&&(goalsLeft.length||n<21);n++){
            const rank=s.controls.sort().map(k=>({k,v:random()+2*(seen.get(k)||0)})).sort((a,b)=>a.v-b.v);
            const action=goalsLeft.shift()||(random()<.16?'@back':rank[0]?.k||'@escape');
            seen.set(action,(seen.get(action)||0)+1);
            const before=s;
            try{
                if(action==='@type'||action==='@second')await page.locator('#destination-input').fill(action==='@type'?'Alpha':'Beta');
                else if(action==='@choose')await page.locator('#destination-results [role=option]').first().click({timeout:2300});
                else if(action==='@preview')await page.locator('#btn-map-start-nav:visible:enabled').waitFor({timeout:3100});
                else if(action==='@rotate')await page.setViewportSize({width:page.viewportSize().height,height:page.viewportSize().width});
                else if(action==='@back')await page.evaluate(()=>window.__back?window.__back({canGoBack:false}):Promise.reject(Error('back listener missing')));
                else if(action==='@escape')await page.keyboard.press('Escape');
                else if(action==='@unlock'){for(let i=0;i<7;i++)await control('about-app-version');}
                else if(action==='@rapid'){
                    const k=s.controls.find(x=>x==='btn-toggle-voice'||x==='btn-toggle-lang'||x==='btn-map-tools');
                    if(k)await page.locator('#'+k).dblclick({delay:10});else await page.keyboard.press('Escape');
                }else await control(action);
                r.trace.push(action);
            }catch(e){r.skips.push([action,e.message.split('\n')[0].slice(0,98)]);}
            await page.waitForTimeout(50);
            s=await snapshot();
            for(const layer of s.exitLayers.slice(before.exitLayers.length))if(layer)r.earlyExit.push(layer);
            if(!r.boot&&r.errors.length&&n>2)break;
        }
        if(id<=20||r.errors.length||r.earlyExit.length)await page.screenshot({path:path.join(output,id+'.png'),timeout:4000});
    }catch(e){r.failure=e.message.split('\n')[0];}
    finally{await context.close().catch(()=>{});}
    for(const field of ['visits','hits','errors','clipped','earlyExit'])r[field]=[...new Set(r[field])];
    fs.writeFileSync(path.join(output,id+'.json'),JSON.stringify(r,null,2));
    console.log(id,r.boot,r.hits.length,r.trace.length,r.errors[0]?.split('\n')[0]||r.failure||'');
    return r;
}
async function main(){
    if(![port,first,last,workers].every(n=>Number.isInteger(+n)&&+n>0)||+last<+first||!output)throw Error('Expected PORT OUTPUT_DIR [FIRST] [LAST] [WORKERS]');
    const records=[];
    fs.mkdirSync(output,{recursive:true});
    let next=Number(first);
    await Promise.all(Array.from({length:+workers},async()=>{
        const browser=await chromium.launch({args:['--disable-gpu','--disable-background-timer-throttling']});
        try{while(next<=+last)records.push(await explore(browser,next++));}
        finally{await browser.close();}
    }));
    const failed=records.filter(r=>r.crashed||!r.boot||r.errors.length||r.failure||r.maxOverflow>1||r.earlyExit.length);
    console.log({sessions:records.length,failed:failed.map(r=>r.id),actions:records.reduce((sum,r)=>sum+r.trace.length,0)});
    if(failed.length||records.length!==+last-+first+1)process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1;});
