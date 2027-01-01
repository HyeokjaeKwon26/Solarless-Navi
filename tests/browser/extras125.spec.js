const {test,expect}=require('@playwright/test');
const {setup,choose}=require('./route-preview-fixture');

async function settings(page,section){
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#settings-all').click();
    await page.locator('#settings-go-'+section).click();
}

async function checkRecenter(page,action){
    test.setTimeout(35000);
    await page.addInitScript(()=>localStorage.setItem('solarless_driving_3d','false'));
    const state=await setup(page);
    await page.locator('#btn-start-free-drive').click();
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    const box=await page.locator('#map').boundingBox();
    await page.mouse.move(box.x+box.width*.32,box.y+box.height*.43);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.57,box.y+box.height*.43,{steps:8});
    await page.mouse.up();
    const gps=page.locator('#btn-recenter-gps');
    await expect(gps).toHaveClass(/panned/);
    const button=page.locator('#btn-recenter-now-toast');
    await expect(button).toBeVisible({timeout:14000});
    await button[action]();
    // The toast also disappears on unrelated taps. Require actual recentering
    // before the three-second automatic countdown could have done the job.
    await expect(gps).not.toHaveClass(/panned/,{timeout:1200});
    await expect(button).toBeHidden();
    expect(state.errors).toEqual([]);
}

for(const action of ['click','tap'])test.describe('Recenter now by '+action,()=>{
    test.use({hasTouch:action==='tap'});
    test('follows the vehicle immediately after dragging the map',async({page})=>checkRecenter(page,action));
});

test('Display toggles and offline area selectors respond to direct input',async({page})=>{
    const state=await setup(page);
    await settings(page,'display');
    const dark=page.locator('#toggle-auto-dark'), initialDark=await dark.isChecked();
    for(const id of ['toggle-auto-dark','junction-auto-zoom','toggle-pip-auto']){
        const field=page.locator('#'+id);
        const initial=await field.isChecked();
        // These switches have a zero-size checkbox and a visible sibling slider.
        await page.locator('#'+id+' + .slider').click();
        await expect(field).toBeChecked({checked:!initial});
        if(id==='toggle-pip-auto')expect(await page.evaluate(()=>PipController.getAutoEnter())).toBe(!initial);
        if(id==='junction-auto-zoom')
            expect(await page.evaluate(()=>localStorage.getItem('solarless_junction_zoom'))).toBe(String(!initial));
    }
    await page.locator('#settings-go-data').click();
    for(const [id,values] of [['offline-area-size',['6','3']],['place-side',['2','loaded','1']]]){
        const select=page.locator('#'+id);
        await select.scrollIntoViewIfNeeded();
        await expect(select).toBeVisible();
        for(const value of values){
            await select.selectOption(value);
            await expect(select).toHaveValue(value);
        }
    }
    await page.reload();
    await expect(dark).toBeChecked({checked:!initialDark});
    expect(state.errors).toEqual([]);
});

test('All three detailed route choices apply to the preview and persist',async({page})=>{
    const state=await setup(page);
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await settings(page,'tools');
    const modes=['fastest','glareFree','shade'];
    const current=await page.locator('.mode-btn.active').getAttribute('data-mode');
    if(current===modes[0])modes.push(modes.shift());
    for(const mode of modes){
        const button=page.locator('.mode-btn[data-mode="'+mode+'"]');
        await button.click();
        await expect(button).toHaveClass(/active/);
        await expect(page.locator('.mode-btn.active')).toHaveCount(1);
        await expect(page.locator('#route-preference')).toHaveValue(mode);
        expect(await page.evaluate(()=>localStorage.getItem('solarless_last_route_mode'))).toBe(mode);
    }
    await page.locator('#btn-close-drawer').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    expect(state.errors).toEqual([]);
});

test('Replay seeks, plays and pauses, records glare and removes that observation',async({page})=>{
    const state=await setup(page);
    await settings(page,'tools');
    await page.locator('#settings-diagnostics summary').first().click();
    await page.locator('#btn-drive-replay').click();
    const at=Date.now()-30000;
    const samples=Array.from({length:20},(_,i)=>({
        lat:42.36,lng:-71.07+i*.00005,accuracy:5,heading:90,reportedSpeedKmh:20,
        timestamp:at+i*1000,receivedAt:at+i*1000,
        glarePrediction:{risk:.8,uncertain:false,computedAt:at+i*1000,weatherModel:'OPEN_METEO_FORECAST',occlusionRatio:0}
    }));
    const events=[{type:'route',recordedAt:at-1000,data:{coordinates:[[-71.07,42.36],[-71.06,42.36]],maneuvers:[]}}];
    await page.locator('#replay-import').setInputFiles({name:'drive.json',mimeType:'application/json',
        buffer:Buffer.from(JSON.stringify({version:2,samples,events}))});
    const slider=page.locator('#replay-position'),play=page.locator('#btn-replay-play');
    await expect(slider).toHaveAttribute('max','19');
    await slider.click();
    await slider.press('Home');
    await slider.press('ArrowRight');
    await expect(slider).toHaveValue('1');
    await play.click();
    await expect(play).toHaveText('Pause');
    await expect(slider).not.toHaveValue('1');
    await play.click();
    await expect(play).toHaveText('Play');
    const selected=Number(await slider.inputValue());
    await page.locator('#btn-glare-yes').click();
    await expect(page.locator('#replay-frame')).toContainText('80%');
    expect(await page.evaluate(()=>DriveLab.feedback())).toMatchObject([{glare:true,timestamp:samples[selected].timestamp}]);
    const clear=page.locator('#btn-glare-clear');
    page.removeAllListeners('dialog');
    page.once('dialog',d=>d.dismiss());
    await clear.click();
    expect(await page.evaluate(()=>DriveLab.feedback())).toHaveLength(1);
    page.on('dialog',d=>d.accept());
    await page.evaluate(()=>{window.__originalRemove=Storage.prototype.removeItem;Storage.prototype.removeItem=()=>{throw new DOMException('blocked','SecurityError');};});
    await clear.click();
    await expect(page.locator('#drive-lab-message')).toContainText('Could not delete');
    expect(await page.evaluate(()=>DriveLab.feedback())).toHaveLength(1);
    await page.evaluate(()=>{Storage.prototype.removeItem=window.__originalRemove;});
    await clear.click();
    await expect(page.locator('#replay-frame')).toContainText('Estimate hidden');
    expect(await page.evaluate(()=>DriveLab.feedback())).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('Both installed voice names, English note and comparison details are usable',async({page})=>{
    await page.addInitScript(()=>{
        const voices=[{id:'ko1',name:'Local Korean',lang:'ko-KR',networkRequired:false},
            {id:'en1',name:'Local English',lang:'en-US',networkRequired:false}];
        const settings={koVoice:'ko1',enVoice:'en1',rate:1,pitch:1};
        window.Capacitor={Plugins:{Pip:{
            getSpeechSettings:async()=>({ready:true,voices,settings}),
            compareSpeechPreview:async()=>({accepted:true,engine:'Test engine',requestedVoice:'ko1',
                reportedVoices:['ko1'],rate:1,pitch:1})
        }}};
    });
    const state=await setup(page);
    await settings(page,'voice');
    for(const lang of ['ko','en']){
        await page.locator('#speech-original-label-'+lang).click();
        const name=page.locator('#speech-original-'+lang);
        await expect(name).toBeVisible();
        await expect(name).toContainText(lang+'1');
    }
    const note=page.locator('#speech-note-en');
    await note.fill('Clear on the highway');
    await note.press('Tab');
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('solarless_voice_notes')))).toMatchObject({en1:'Clear on the highway'});
    await page.locator('#btn-compare-selected').click();
    await page.locator('#speech-comparison-details-label').click();
    await expect(page.locator('#speech-comparison-details')).toBeVisible();
    await expect(page.locator('#speech-comparison-details')).toContainText('Test engine');
    expect(state.errors).toEqual([]);
});

test('small About card wraps values and keeps the source disclosure accessible in either palette',async({page})=>{
    await page.setViewportSize({width:320,height:568});
    const state=await setup(page);
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#settings-go-update').click();
    await page.locator('#btn-about-app').click();
    const card=page.locator('#about-app-modal .about-info-grid');
    await expect(card).toBeVisible();
    await expect(page.locator('#lbl-app-license')).toHaveText('License');
    for(const night of [false,true]){
        await page.evaluate(n=>document.body.classList.toggle('night-ui',n),night);
        const measured=await card.evaluate(el=>{
            const Y=rgb=>rgb.match(/\d+/g).slice(0,3).reduce((s,v,i)=>{
                const c=v/255;
                return s+[.2126,.7152,.0722][i]*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
            },0);
            const bg=Y(getComputedStyle(el).backgroundColor);
            return [...el.querySelectorAll('.about-lbl,.about-val:not(button),a')].map(e=>{
                const fg=Y(getComputedStyle(e).color),r=e.getBoundingClientRect();
                return {inside:r.left>=0&&r.right<=innerWidth,ratio:(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)};
            });
        });
        expect(measured.every(v=>v.inside&&v.ratio>=4.5)).toBe(true);
    }
    const summary=page.locator('#about-app-modal .about-info-grid + details > summary');
    await summary.click();
    await expect(page.locator('#shade-credits')).toBeVisible();
    await summary.click();
    await page.locator('#btn-close-about-modal').click();
    await expect(card).toBeHidden();
    expect(state.errors).toEqual([]);
});

test('switching to an empty GPS source clears all points and disables labels until a fix returns',async({page})=>{
    const state=await setup(page);
    await settings(page,'tools');
    await page.locator('#settings-diagnostics summary').first().click();
    await page.locator('#btn-drive-replay').click();
    const now=Date.now()-1000;
    const samples=[{lat:42.36,lng:-71.07,accuracy:4,heading:90,reportedSpeedKmh:8,
        timestamp:now,receivedAt:now,glarePrediction:{risk:.6,computedAt:now,uncertain:false}}];
    const events=[{type:'route',recordedAt:now-1000,data:{coordinates:[[-71.07,42.36],[-71.06,42.36]],maneuvers:[]}}];
    await page.locator('#replay-source').selectOption('foreground');
    await page.locator('#replay-import').setInputFiles({name:'drive.json',mimeType:'application/json',
        buffer:Buffer.from(JSON.stringify({version:2,samples,events}))});
    const frame=page.locator('#replay-frame'), paths=page.locator('#drive-replay-map .leaflet-overlay-pane path');
    await expect(frame).toContainText('1/1');
    await expect(paths.first()).toBeAttached();
    await page.locator('#drive-truth-editor summary').click();
    await page.locator('#truth-progress').fill('120');
    await page.locator('#replay-source').selectOption('native');
    await expect(frame).toContainText('No GPS');
    await expect(paths).toHaveCount(0);
    await expect(page.locator('#truth-progress')).toHaveValue('');
    for(const id of ['truth-on-route','truth-export-report','btn-glare-yes','btn-glare-no','glare-skip','btn-replay-play','replay-position'])
        await expect(page.locator('#'+id)).toBeDisabled();
    await page.locator('#replay-source').selectOption('foreground');
    await expect(frame).toContainText('1/1');
    await expect(paths.first()).toBeAttached();
    await expect(page.locator('#truth-on-route')).toBeEnabled();
    await expect(page.locator('#btn-glare-yes')).toBeEnabled();
    expect(state.errors).toEqual([]);
});

test('both map cache deletion controls lock when free drive is active',async({page})=>{
    const state=await setup(page);
    await settings(page,'data');
    const buttons=['#storage-clear-map','#map-cache-clear'];
    for(const id of buttons)await expect(page.locator(id)).toBeEnabled();
    await page.locator('#btn-open-search-modal').click();
    await page.locator('#btn-start-free-drive').click();
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#settings-go-data').click();
    for(const id of buttons)await expect(page.locator(id)).toBeDisabled();
    expect(state.errors).toEqual([]);
});
