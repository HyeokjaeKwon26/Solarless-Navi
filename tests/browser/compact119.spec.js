const { test, expect } = require('@playwright/test');
const {setup,choose} = require('./route-preview-fixture');

test('language survives a full reload and home credits stay clear of portrait search',async({page})=>{
    await page.setViewportSize({width:320,height:580});
    await setup(page);
    const label=page.locator('#lang-text');
    await expect(label).toHaveText('EN');
    await page.locator('#btn-toggle-lang').click();
    await expect(label).toHaveText('KO');
    await page.reload();
    await expect.poll(()=>page.evaluate(()=>window.I18n?.getLanguage?.())).toBe('ko-KR');
    await expect(label).toHaveText('KO');
    await expect(page.locator('#home-map-sources')).toContainText('OpenStreetMap');
    for(const size of [{width:320,height:580},{width:390,height:844}]){
        await page.setViewportSize(size);
        const sources=page.locator('#home-map-sources');
        await expect(sources).toBeInViewport({ratio:1});
        const a=await sources.boundingBox(),b=await page.locator('#start-search-modal .start-search-card').boundingBox();
        expect(a.y+a.height).toBeLessThanOrEqual(b.y);
        await expect(page.locator('#launch-map-sources')).toBeHidden();
    }
    await page.locator('#btn-toggle-lang').click();
    await page.reload();
    await expect(label).toHaveText('EN');
});

test('short Korean landscape keeps start and stop reachable and credits out of the way',async({page})=>{
    await page.setViewportSize({width:360,height:345});
    const state=await setup(page);
    await page.locator('#btn-toggle-lang').click();
    await expect(page.locator('#lang-text')).toHaveText('KO');
    await choose(page,'Alpha');
    const action=page.locator('#btn-map-start-nav');
    for(const drive of [false,true]){
        await expect(action).toBeEnabled();
        if(drive)await expect(action).toContainText('안내 종료');
        if(!drive)await page.locator('#route-preview-status').evaluate(el=>{
            el.hidden=false;
            el.textContent='경로 미리보기 · 안내 시작 시 현재 GPS를 재확인합니다.';
        });
        await expect(action).toBeInViewport({ratio:1});
        const rect=await action.boundingBox();
        expect(rect.width).toBeGreaterThanOrEqual(84);
        expect(rect.height).toBeGreaterThanOrEqual(44);
        await action.click();
    }
    expect(state.errors).toEqual([]);
});
