const {test,expect}=require('@playwright/test');

const {setup,choose}=require('./route-preview-fixture');

test('slow suggestions surface direct search, coalesce Enter and release a partial result immediately',async({page})=>{
    const state=await setup(page);
    const input=page.locator('#destination-input'),list=page.locator('#destination-results');
    await input.fill('Slow');
    await expect(list).toHaveClass(/search-delayed/);
    expect(state.submitted).toEqual([]);
    await list.locator('.search-address-action').click();
    await input.press('Enter');
    await expect(list.getByRole('option')).toContainText('Slow, Boston');
    await expect(list).toHaveAttribute('aria-busy','false');
    expect(state.typed).toEqual(['Slow']);
    expect(state.submitted).toEqual(['Slow']);
    await input.fill('Beta');
    await state.held.abort().catch(()=>{});
    await expect(list.getByRole('option')).toContainText('Beta');
    await expect(list).not.toHaveClass(/search-delayed/);
    expect(state.errors).toEqual([]);
});

test('a slow empty search offers an area refinement, then the next query clears it',async({page})=>{
    const state=await setup(page);
    const input=page.locator('#destination-input');
    await input.fill('Unknown');
    await input.press('Enter');
    await expect(page.locator('.search-recovery-actions input')).toBeVisible();
    expect(state.submitted).toEqual(['Unknown']);
    await input.fill('Beta');
    await state.held.abort().catch(()=>{});
    await expect(page.locator('.search-recovery-actions')).toHaveCount(0);
    await expect(page.locator('#destination-results [role=option]')).toContainText('Beta');
    expect(state.errors).toEqual([]);
});

test('preview failure retains retry, language, destination and remaining stops until a verified response',async({page})=>{
    const state=await setup(page);
    state.holdFirst=true;
    await choose(page,'Alpha');
    const panel=page.locator('#preview-request');
    await expect(panel).toContainText('Finding a route');
    await expect(page.locator('#btn-map-start-nav')).toBeDisabled();
    await expect.poll(()=>state.routes.length).toBe(1);
    await state.pending.abort();
    await expect(panel).toContainText('Could not reach');
    await page.locator('#btn-toggle-lang').click();
    await expect(page.locator('#preview-retry')).toHaveText('다시 시도');
    await page.evaluate(()=>TripTools.set(TripTools.planFor([
        {name:'Alpha',coords:{lat:42.37,lng:-71.065}},
        {name:'Beta',coords:{lat:42.375,lng:-71.06}}])));
    await page.locator('#preview-retry').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(panel).toBeHidden();
    expect(state.routes[1]).toEqual(state.routes[0]);
    expect(await page.evaluate(()=>TripTools.get().pending[0].name)).toBe('Beta');
    expect(state.errors).toEqual([]);
});

test('offline preview failure and destination change never revive the old failure',async({page})=>{
    const state=await setup(page);
    state.holdFirst=true;
    await choose(page,'Alpha');
    await expect.poll(()=>state.routes.length).toBe(1);
    await page.evaluate(()=>Object.defineProperty(navigator,'onLine',{configurable:true,value:false}));
    await state.pending.abort();
    await expect(page.locator('#preview-request')).toContainText('Offline');
    await page.evaluate(()=>delete navigator.onLine);
    await page.locator('#preview-change').click();
    await choose(page,'Beta');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await expect(page.locator('#preview-request')).toBeHidden();
    expect(state.routes[1].at(-1)).toEqual([-71.06,42.375]);
    expect(state.errors).toEqual([]);
});
