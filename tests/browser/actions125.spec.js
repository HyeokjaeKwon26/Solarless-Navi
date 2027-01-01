const {test,expect}=require('@playwright/test');
const {setup,choose}=require('./route-preview-fixture');

function expectOnlyBetaRoute(routes){
    // A delayed three-point detour probe may follow the direct request.
    // Require one direct request and check both ends of every probe.
    expect(routes.filter(points=>points.length===2)).toHaveLength(1);
    for(const points of routes){
        expect(points[0]).toEqual([-71.07,42.36]);
        expect(points.at(-1)).toEqual([-71.06,42.375]);
    }
}

async function review(page,name) {
    await page.locator('#destination-input').fill(name);
    await page.locator('#destination-results [role=option]').filter({hasText:name}).first().click();
    await expect(page.locator('#destination-review-address')).toContainText(name);
}

async function beginFavorite(page,nickname) {
    const answers=[nickname,'Alpha'];
    page.removeAllListeners('dialog');
    page.on('dialog',dialog=>dialog.accept(answers.shift()));
    await page.locator('.fav-chip-btn.add-btn').click();
    await expect(page.locator('#destination-results [role=option]').first()).toContainText('Alpha');
}

test('returning from stop review keeps the original destination and inserts the new choice',async({page})=>{
    const state=await setup(page);
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.locator('#quick-trip').click();
    await review(page,'Beta');
    await page.locator('#btn-review-cancel').click();
    await expect(page.locator('#search-modal-title')).toHaveText('Find a stop');
    await review(page,'Beta');
    expect(await page.locator('#btn-review-confirm').textContent()).toBe('Review stop');
    await page.locator('#btn-review-confirm').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    const trip=await page.evaluate(()=>TripTools.get());
    expect(trip.current.name).toContain('Beta');
    expect(trip.pending[0].name).toContain('Alpha');
    expect(state.errors).toEqual([]);
});

test('correcting a favorite address after cancelling review only saves the final pin',async({page})=>{
    const state=await setup(page);
    await beginFavorite(page,'Cafe');
    await page.locator('#destination-results [role=option]').first().click();
    await page.locator('#btn-review-cancel').click();
    await review(page,'Beta');
    expect(await page.locator('#btn-review-confirm').textContent()).toMatch(/Save .*favorite/);
    await page.locator('#btn-review-confirm').click();
    const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('solaris_favorites')));
    expect(saved.at(-1)).toMatchObject({name:'⭐ Cafe',coords:{lat:42.375,lng:-71.06}});
    await expect(page.locator('.fav-chip-btn')).toHaveCount(5);
    expect(state.routes).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('favorite nicknames containing a default label survive rendering in both languages',async({page})=>{
    const state=await setup(page);
    const nickname='Homework Cafe';
    await beginFavorite(page,nickname);
    await page.locator('#destination-results [role=option]').first().click();
    await page.locator('#btn-review-confirm').click();
    const favorite=page.locator('.fav-chip-btn').nth(3);
    expect(await favorite.textContent()).toContain(nickname);
    await page.locator('#btn-toggle-lang').click();
    await expect(favorite).toContainText(nickname);
    await expect(page.locator('.fav-chip-btn').first()).toContainText('집');
    expect(state.errors).toEqual([]);
});

test('late voice input never replaces a newer typed query',async({page})=>{
    const state=await setup(page);
    await page.evaluate(()=>{
        window.Capacitor={Plugins:{VoiceInput:{recognize:()=>new Promise(resolve=>{window.finishVoice=resolve;})}}};
    });
    const button=page.locator('#btn-voice-destination');
    await button.click();
    await expect(button).toBeDisabled();
    const input=page.locator('#destination-input');
    await input.fill('Beta');
    await page.evaluate(()=>finishVoice({text:'Alpha'}));
    await expect(button).toBeEnabled();
    expect(await input.inputValue()).toBe('Beta');
    await expect(page.locator('#destination-results [role=option]').first()).toContainText('Beta');
    expect(state.submitted).toEqual([]);
    expect(state.errors).toEqual([]);
});

test('late reverse geocoding leaves the manual origin and route consistent',async({page})=>{
    const state=await setup(page);
    const origin=page.locator('#origin-input');
    await expect(origin).toHaveValue(/Test Road/);
    await page.evaluate(()=>{
        Geocoder.reverseGeocode=()=>new Promise(resolve=>{window.finishAddress=resolve;});
    });
    await page.locator('#btn-use-gps').click();
    await page.waitForFunction(()=>!!window.finishAddress);
    await origin.fill('Beta');
    await page.locator('#origin-results [role=option]').first().click();
    await page.evaluate(()=>finishAddress('Outdated GPS label'));
    expect(await origin.inputValue()).toContain('Beta');
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    expect(state.routes[0][0]).toEqual([-71.06,42.375]);
    expect(state.errors).toEqual([]);
});

async function delayedGPS(page) {
    await page.addInitScript(()=>{
        navigator.geolocation.getCurrentPosition=success=>{
            window.finishGPS=()=>success({timestamp:Date.now(),coords:{latitude:42.36,longitude:-71.07,accuracy:5}});
        };
    });
    const state=await setup(page);
    await page.waitForFunction(()=>!!window.finishGPS);
    return state;
}

test('selecting an origin before the first GPS fix wins until GPS is requested again',async({page})=>{
    const state=await delayedGPS(page);
    await page.locator('#origin-input').fill('Beta');
    await page.locator('#origin-results [role=option]').first().click();
    await page.evaluate(()=>finishGPS());
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    expect(state.routes[0][0]).toEqual([-71.06,42.375]);
    expect(state.errors).toEqual([]);
});

test('a first GPS fix cannot dismiss a newer destination search',async({page})=>{
    const state=await delayedGPS(page);
    await choose(page,'Alpha');
    const input=page.locator('#destination-input');
    await input.fill('Beta');
    await expect(page.locator('#destination-results [role=option]').first()).toContainText('Beta');
    await page.evaluate(()=>finishGPS());
    await expect(page.locator('#origin-input')).toHaveValue(/Test Road/);
    expect(await input.isVisible()).toBe(true);
    await page.locator('#destination-results [role=option]').first().click();
    await page.locator('#btn-review-confirm').click();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    expectOnlyBetaRoute(state.routes);
    expect(state.errors).toEqual([]);
});

test('a second confirmed destination while waiting for GPS starts only the replacement route',async({page})=>{
    const state=await delayedGPS(page);
    await choose(page,'Alpha');
    await choose(page,'Beta');
    await page.evaluate(()=>finishGPS());
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    expectOnlyBetaRoute(state.routes);
    expect(state.errors).toEqual([]);
});

test('rapid destination changes and repeated Enter use the latest search and one route',async({page})=>{
    const state=await setup(page);
    const input=page.locator('#destination-input');
    await input.fill('Slow');
    await expect.poll(()=>state.typed).toEqual(['Slow']);
    await input.fill('Alpha');
    await input.fill('Beta');
    await input.press('Enter');
    await input.press('Enter');
    await state.held.abort().catch(()=>{});
    await expect(page.locator('#destination-results [role=option]').first()).toContainText('Beta');
    await input.press('ArrowDown');
    await input.press('Enter');
    await page.locator('#btn-review-confirm').dblclick();
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    expectOnlyBetaRoute(state.routes);
    expect(state.submitted.filter(q=>q!=='Beta')).toEqual([]);
    expect(state.errors).toEqual([]);
});
