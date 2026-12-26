const {test,expect}=require('@playwright/test');
const {setup}=require('./route-preview-fixture');

async function failWrites(page){
    const state=await setup(page);
    await page.evaluate(()=>{
        const put=Storage.prototype.setItem;
        window.failFavorites=true;
        window.favoriteWrites=0;
        Storage.prototype.setItem=function(key,value){
            if(key==='solaris_favorites'){
                window.favoriteWrites++;
                if(window.failFavorites)throw new DOMException('Storage full','QuotaExceededError');
            }
            return put.call(this,key,value);
        };
    });
    return state;
}

async function confirmFavorite(page,selector,answers){
    page.removeAllListeners('dialog');
    page.on('dialog',dialog=>dialog.accept(answers.shift()));
    await page.locator(selector).first().click();
    await page.locator('#destination-results [role=option]').first().click();
    await expect(page.locator('#destination-review-address')).toContainText('Alpha');
    await page.locator('#btn-review-confirm').click();
}

test('failed custom favorite retains the reviewed pin for explicit retry without mutating defaults',async({page})=>{
    await page.setViewportSize({width:320,height:580});
    const state=await failWrites(page);
    await confirmFavorite(page,'.fav-chip-btn.add-btn',['Coffee <b>Place</b>','Alpha']);
    const panel=page.locator('#favorite-recovery');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Coffee <b>Place</b>');
    await expect(panel).toContainText('Alpha');
    await expect(panel.locator('b')).toHaveCount(0);
    await expect(page.locator('.fav-chip-btn')).toHaveCount(4);
    await panel.locator('.retry-favorite').click();
    await expect(panel).toBeVisible();
    expect(await page.evaluate(()=>localStorage.getItem('solaris_favorites'))).toBeNull();
    await page.locator('#btn-toggle-lang').click();
    await expect(panel.locator('.retry-favorite')).toHaveText('다시 저장');
    await expect(page.locator('.fav-chip-btn')).toHaveCount(4);
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await page.evaluate(()=>{window.failFavorites=false;});
    await panel.locator('.retry-favorite').click();
    await expect(panel).toBeHidden();
    await expect(page.locator('.fav-chip-btn')).toHaveCount(5);
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('solaris_favorites')));
    expect(saved).toHaveLength(4);
    expect(saved.at(-1).coords).toMatchObject({lat:42.37,lng:-71.065});
    expect(saved.at(-1).name).toContain('Coffee');
    expect(state.routes).toHaveLength(0);
    expect(state.errors).toEqual([]);
});

test('failed Home registration allows navigation, retry only saves and merges with a newer list',async({page})=>{
    const state=await failWrites(page);
    await confirmFavorite(page,'.fav-chip-btn',['Alpha']);
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    expect(await page.evaluate(()=>window.favoriteWrites)).toBe(1);
    const before=state.routes.length;
    expect(before).toBeGreaterThan(0);
    await page.locator('#btn-top-bar-change').click();
    const retry=page.locator('#favorite-recovery .retry-favorite');
    await expect(retry).toBeVisible();
    await page.evaluate(()=>{
        window.failFavorites=false;
        localStorage.setItem('solaris_favorites',JSON.stringify([
            {id:'work',name:'Work',address:'Elsewhere',coords:{lat:41,lng:-71}},
            {id:'home',name:'Home',coords:null}
        ]));
    });
    await retry.click();
    await expect(retry).toBeHidden();
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('solaris_favorites')));
    expect(saved).toHaveLength(2);
    expect(saved[0].address).toBe('Elsewhere');
    expect(saved[1].address).toContain('Alpha');
    expect(state.routes).toHaveLength(before);
    expect(state.errors).toEqual([]);
});

test('destination checkbox preserves an unreadable previous list and allows discarding only the failed change',async({page})=>{
    const state=await setup(page);
    await page.evaluate(()=>localStorage.setItem('solaris_favorites','[corrupt]'));
    await page.locator('#destination-input').fill('Alpha');
    await page.locator('#destination-results [role=option]').first().click();
    await page.locator('#destination-save-favorite').check();
    await page.locator('#btn-review-confirm').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#btn-top-bar-change').click();
    const panel=page.locator('#favorite-recovery');
    await expect(panel).toContainText('Alpha');
    await panel.getByRole('button',{name:'Discard'}).click();
    await expect(panel).toBeHidden();
    expect(await page.evaluate(()=>localStorage.getItem('solaris_favorites'))).toBe('[corrupt]');
    expect(state.errors).toEqual([]);
});
