const {test,expect}=require('@playwright/test');
const {setup,choose}=require('./route-preview-fixture');

async function launch(page) {
    await page.addInitScript(()=>{
        localStorage.setItem('solarless_compact_controls','true');
        localStorage.setItem('solarless_driving_3d','false');
        window.prompts=[];
        window.confirm=message=>{window.prompts.push(message);return !!window.acceptExit;};
        window.exits=0;
        window.Capacitor={isNativePlatform:()=>false,Plugins:{App:{
            async addListener(name,callback){
                if(name==='backButton')window.androidBack=callback;
                return {remove:async()=>{}};
            },
            async exitApp(){window.exits++;}
        }}};
    });
    const state=await setup(page);
    await page.waitForFunction(()=>typeof window.androidBack==='function');
    return state;
}
const back=page=>page.evaluate(()=>window.androidBack());
const prompts=page=>page.evaluate(()=>window.prompts);

test('Back and Escape return from About to the settings drawer',async({page})=>{
    const state=await launch(page);
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#settings-go-update').click();
    await page.locator('#btn-about-app').click();
    await back(page);
    await expect(page.locator('#about-app-modal')).toHaveClass(/hidden/);
    await expect(page.locator('#btn-about-app')).toBeFocused();
    await expect(page.locator('#sidebar-panel')).toHaveClass(/active/);
    await page.locator('#btn-about-app').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#about-app-modal')).toHaveClass(/hidden/);
    expect(await prompts(page)).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('Settings before selecting a destination returns to a translated browse map without empty route controls',async({page})=>{
    await page.setViewportSize({width:360,height:800});
    await page.addInitScript(()=>localStorage.setItem('solarless_ui_language','en-US'));
    const state=await launch(page);
    for(const [language,label,drive] of [['en-US','Search destination','Free drive'],['ko-KR','목적지 검색','자유 주행']]){
        await page.locator('#mobile-toggle-panel').click();
        if(language==='en-US'){
            await page.locator('#settings-go-update').click();
            await page.locator('#btn-about-app').click();
            await back(page);
            await expect(page.locator('#sidebar-panel')).toHaveClass(/active/);
            await back(page);
        }else{
            await page.locator('#btn-toggle-lang').click();
            await page.locator('#btn-close-drawer').click();
        }
        await expect(page.locator('#browse-search')).toBeVisible();
        await expect(page.locator('#browse-search-label')).toHaveText(label);
        await expect(page.locator('#browse-free-drive')).toHaveText(drive);
        await expect(page.locator('#bar-dest-text')).toBeHidden();
        await expect(page.locator('#route-summary-box')).toBeHidden();
        await expect(page.locator('body')).not.toHaveClass(/live-driving/);
        await page.locator('#browse-search').click();
        await expect(page.locator('#destination-input')).toBeVisible();
    }
    expect(state.errors).toEqual([]);
    expect(await prompts(page)).toEqual([]);
});

test('Back dismisses drive replay before Escape closes settings',async({page})=>{
    const state=await launch(page);
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#settings-all').click();
    await page.locator('#settings-go-tools').click();
    await page.locator('#settings-diagnostics summary').first().click();
    await page.locator('#btn-drive-replay').click();
    await expect(page.locator('#drive-lab-modal')).toBeVisible();
    await back(page);
    await expect(page.locator('#drive-lab-modal')).toHaveClass(/hidden/);
    await expect(page.locator('#btn-drive-replay')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#mobile-toggle-panel')).toHaveAttribute('aria-expanded','false');
    await expect(page.locator('#mobile-toggle-panel')).toBeFocused();
    expect(await prompts(page)).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('Escape closes only the legend and Back then collapses map tools',async({page})=>{
    const state=await launch(page);
    await page.locator('#btn-start-free-drive').click();
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    await page.locator('#btn-map-tools').click();
    await page.locator('#btn-route-legend').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#route-legend-modal')).toHaveClass(/hidden/);
    await expect(page.locator('#btn-map-tools')).toHaveAttribute('aria-expanded','true');
    await expect(page.locator('#btn-route-legend')).toBeFocused();
    await back(page);
    await expect(page.locator('#btn-map-tools')).toHaveAttribute('aria-expanded','false');
    await expect(page.locator('#btn-map-tools')).toBeFocused();
    await expect(page.locator('#start-search-modal')).toHaveClass(/hidden/);
    expect(await prompts(page)).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('Back cancels pending autocomplete, then leaves address editing before asking to exit',async({page})=>{
    const state=await launch(page);
    const input=page.locator('#destination-input');
    await input.fill('Slow');
    await expect.poll(()=>!!state.held).toBe(true);
    await back(page);
    await expect(input).toHaveAttribute('aria-expanded','false');
    await expect(page.locator('#start-search-modal')).toHaveClass(/editing-address/);
    await state.held.fulfill({json:{features:[{geometry:{coordinates:[-71.065,42.37]},properties:{name:'Slow'}}]}});
    await page.keyboard.press('Escape');
    await expect(page.locator('#start-search-modal')).not.toHaveClass(/editing-address/);
    await expect(input).not.toBeFocused();
    await expect(input).toHaveValue('Slow');
    await expect(page.locator('#destination-results')).toBeHidden();
    expect(await prompts(page)).toEqual([]);
    await back(page);
    expect(await prompts(page)).toHaveLength(1);
    expect(await page.evaluate(()=>window.exits)).toBe(0);
    await page.evaluate(()=>{window.acceptExit=true;});
    await back(page);
    expect(await page.evaluate(()=>window.exits)).toBe(1);
    expect(state.errors).toEqual([]);
});

test('Back returns from search to the same preview without offering app exit',async({page})=>{
    const state=await launch(page);
    await choose(page,'Alpha');
    const start=page.locator('#btn-map-start-nav');
    await expect(start).toBeEnabled();
    await page.locator('#btn-header-home').click();
    await back(page);
    await expect(page.locator('#start-search-modal')).toHaveClass(/hidden/);
    await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
    await expect(start).toBeEnabled();
    expect(await prompts(page)).toEqual([]);
    // Back from preview reaches home. A second Back there must not loop.
    await back(page);
    await expect(page.locator('#start-search-modal')).toBeVisible();
    await back(page);
    expect(await prompts(page)).toHaveLength(1);
    await expect(page.locator('#start-search-modal')).toBeVisible();
    expect(state.errors).toEqual([]);
});

test('Leaving a stop search cancels its intent without changing the trip',async({page})=>{
    const state=await launch(page);
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#quick-trip').click();
    await page.locator('#destination-input').fill('Beta');
    await page.locator('#destination-results [role=option]').first().click();
    await expect(page.locator('#btn-review-confirm')).toHaveText('Review stop');
    await back(page);
    await expect(page.locator('#search-modal-title')).toHaveText('Find a stop');
    await back(page);
    await expect(page.locator('#search-modal-title')).not.toHaveText('Find a stop');
    await back(page);
    await expect(page.locator('#start-search-modal')).toHaveClass(/hidden/);
    await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
    expect(await page.evaluate(()=>TripTools.get())).toBeFalsy();
    expect(await prompts(page)).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('Back skips an unfinished favorite and the next search reviews a destination',async({page})=>{
    const state=await launch(page);
    await page.evaluate(()=>{window.prompt=()=> 'Alpha';});
    await page.locator('.fav-chip-btn').first().click();
    await expect(page.locator('#destination-results [role=option]').first()).toBeVisible();
    await back(page);
    await expect(page.locator('#destination-results')).toBeHidden();
    await page.locator('#destination-input').fill('Beta');
    await page.locator('#destination-results [role=option]').first().click();
    await expect(page.locator('#destination-save-favorite')).toBeVisible();
    // An update can appear over the review while the selection is pending.
    await page.evaluate(()=>document.getElementById('update-modal').classList.remove('hidden'));
    await back(page);
    await expect(page.locator('#update-modal')).toHaveClass(/hidden/);
    await expect(page.locator('#destination-review-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#destination-review-modal')).toHaveClass(/hidden/);
    expect(await prompts(page)).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('Back dismisses settings before guidance exit and honors both exit answers',async({page})=>{
    const state=await launch(page);
    await choose(page,'Alpha');
    const start=page.locator('#btn-map-start-nav');
    await start.click();
    await expect(start).toHaveClass(/active/);
    await page.locator('#mobile-toggle-panel').click();
    await back(page);
    await expect(page.locator('#sidebar-panel')).not.toHaveClass(/active/);
    await expect(start).toHaveClass(/active/);
    expect(await prompts(page)).toEqual([]);
    await back(page);
    expect(await prompts(page)).toHaveLength(1);
    await expect(start).toHaveClass(/active/);
    await page.evaluate(()=>{window.acceptExit=true;});
    await back(page);
    await expect(start).not.toHaveClass(/active/);
    await expect(page.locator('#start-search-modal')).toBeVisible();
    expect(state.errors).toEqual([]);
});

test('Free drive stays active when Back dismisses destination entry',async({page})=>{
    const state=await launch(page);
    await page.locator('#btn-start-free-drive').click();
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    await page.locator('#free-destination').click();
    await back(page);
    await expect(page.locator('#start-search-modal')).toHaveClass(/hidden/);
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    expect(await prompts(page)).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('History Back closes arrival details without prompting to stop free drive',async({page})=>{
    const state=await launch(page);
    await page.locator('#btn-start-free-drive').click();
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    // Isolate dismissal from the arrival detector and its GPS timing requirements.
    await page.evaluate(()=>document.getElementById('arrival-modal').classList.remove('hidden'));
    await page.evaluate(()=>window.dispatchEvent(new PopStateEvent('popstate')));
    await expect(page.locator('#arrival-modal')).toHaveClass(/hidden/);
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    expect(await prompts(page)).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('rapid Back while the cancelled review fades never asks to quit',async({page})=>{
    const state=await launch(page);
    await page.locator('#destination-input').fill('Alpha');
    await page.locator('#destination-results [role=option]').first().click();
    await expect(page.locator('#destination-review-modal')).toHaveCSS('opacity','1');
    await page.evaluate(()=>{
        document.getElementById('btn-review-cancel').click();
        window.androidBack();
    });
    expect(await prompts(page)).toEqual([]);
    await expect(page.locator('#destination-review-modal')).toBeHidden();
    await back(page);
    expect(await prompts(page)).toHaveLength(1);
    expect(state.errors).toEqual([]);
});
