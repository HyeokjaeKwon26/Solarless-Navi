const { test, expect } = require('@playwright/test');
const { setup, choose } = require('./route-preview-fixture');

test.use({ isMobile:true, hasTouch:true, viewport:{ width:320, height:568 } });
const sizes = [{width:320,height:568}, {width:360,height:640}, {width:640,height:360}];

async function expectTargets(page, selectors) {
    // Ordinary visibility passes even when an overflow container clips a control.
    await expect.poll(() => page.evaluate(selectors => selectors.filter(selector => {
        const el = document.querySelector(selector);
        const box = el.getBoundingClientRect();
        return box.width < 44 || box.height < 44 || box.top < 0 || box.bottom > innerHeight ||
            box.left < 0 || box.right > innerWidth ||
            !el.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2));
    }), selectors)).toEqual([]);
}

for (const language of ['en','ko']) test('compact preview keeps pins and controls clear through rotation in '+language, async ({page}) => {
    const state = await setup(page);
    if (language === 'ko') await page.locator('#btn-toggle-lang').click();
    await page.evaluate(() => document.documentElement.style.webkitTextSizeAdjust = '130%');
    await expectTargets(page, ['#origin-input-search','#btn-use-gps','#destination-input-search','#btn-voice-destination']);
    const search = await page.locator('#origin-input-search').boundingBox();
    const gps = await page.locator('#btn-use-gps').boundingBox();
    expect(search.x + search.width).toBeLessThanOrEqual(gps.x);
    const credits = await page.locator('#home-map-sources').boundingBox();
    expect(credits.y + credits.height).toBeLessThanOrEqual((await page.locator('#start-search-modal .start-search-card').boundingBox()).y);
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    for (const size of sizes) {
        await page.setViewportSize(size);
        await expectTargets(page, ['#btn-top-bar-change','#btn-map-start-nav','#btn-route-legend',
            '#btn-toggle-compass','#btn-toggle-battery-saver','#btn-recenter-gps']);
        await expect.poll(() => page.evaluate(() => {
            const box = selector => document.querySelector(selector).getBoundingClientRect();
            const pins = [box('#map .custom-map-marker.end'),box('#map .vehicle-marker-core')];
            return pins.every(pin => pin.top >= box('#map-top-bar').bottom &&
                pin.bottom <= box('#map-bottom-overlay-stack').top &&
                pin.right <= box('.map-controls-group').left && pin.left >= box('#speedometer-bottom-left').right);
        })).toBe(true);
    }
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('body')).toHaveClass(/live-driving/);
    for (const size of sizes) {
        await page.setViewportSize(size);
        await expectTargets(page, ['#btn-map-start-nav','#mobile-toggle-panel','#btn-recenter-gps']);
    }
    expect(state.errors).toEqual([]);
});

test('short landscape update and destination review keep the card and its actions in view', async ({page}) => {
    await page.setViewportSize(sizes[2]);
    const state = await setup(page);
    await page.evaluate(() => document.documentElement.style.webkitTextSizeAdjust = '130%');
    await page.locator('#mobile-toggle-panel').click();
    await page.locator('#btn-check-update').click();
    await expect(page.locator('#update-modal .update-card')).toBeInViewport({ratio:1});
    const headingColor = await page.locator('#update-modal-title').evaluate(el => getComputedStyle(el).color);
    await expect(page.locator('#update-info-msg')).toHaveCSS('color',headingColor);
    await page.locator('#btn-close-update-modal').click();
    await page.locator('#btn-header-home').click();
    await page.locator('#destination-input').fill('Alpha');
    await page.locator('#destination-results [role=option]').first().click();
    await expect(page.locator('#destination-review-modal .destination-review-card')).toBeInViewport({ratio:1});
    await expectTargets(page, ['#btn-review-cancel','#btn-review-confirm']);
    const map = await page.locator('#destination-review-map').boundingBox();
    expect(map.y + map.height).toBeLessThanOrEqual((await page.locator('#review-actions').boundingBox()).y);
    expect(state.errors).toEqual([]);
});
