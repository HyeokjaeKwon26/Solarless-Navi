const { test, expect } = require('@playwright/test');
const config = require('../../app-release.json');

async function updater(page, options = {}) {
    const prefix = 'https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/';
    const manifest = { ...config, versionName: '9.0.0', versionCode: 900, schemaVersion: 1, sizeBytes: 400,
        sha256: 'a'.repeat(64), apkUrl: `${prefix}app-v9.0.0/SolarLessNavi-9.0.0.apk`,
        releaseNotes: '<img src=x onerror="window.injected=true">Test release', ...options.manifest };
    await page.route('https://api.github.com/**', route => {
        const path = new URL(route.request().url()).pathname;
        if (options.limit && (!options.limitAfterRefs || path.includes('/releases/tags/')))
            return route.fulfill({ status: options.limit, json: {message: 'rate limit exceeded'} });
        if (path.endsWith('/git/matching-refs/tags/app-v')) return route.fulfill({ json: options.refs || [
            { ref: 'refs/tags/app-v9.0.0' }, { ref: 'refs/tags/app-v1.0.0' }
        ] });
        if (path.endsWith('/releases/tags/app-v10.0.0')) return route.fulfill({ status: 404, json: { message: 'Not Found' } });
        if (path.endsWith('/releases/tags/app-v11.0.0')) return route.fulfill({ json: { tag_name: 'app-v11.0.0', prerelease: true, assets: [] } });
        if (path.endsWith('/releases/tags/app-v9.0.0')) return route.fulfill({ json:
            { tag_name: 'app-v9.0.0', assets: [{ name: 'update.json', browser_download_url: `${prefix}app-v9.0.0/update.json` }] } });
        // The real repository has a multi-megabyte catalog of scene tile assets.
        // Any regression to broad release discovery must fail instead of passing a tiny mock.
        return route.fulfill({ json: [{ tag_name: 'scene-2099', body: 'x'.repeat(6 * 1024 * 1024) }] });
    });
    await page.route('https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/latest/download/update.json', route =>
        options.noLatest ? route.fulfill({status:404,body:'no manifest'}) :
            route.fulfill({contentType:'application/octet-stream',body:JSON.stringify(manifest)}));
    await page.route(`${prefix}**`, route => options.networkError ? route.fulfill({ status: 503, body: 'offline' })
        : route.fulfill({ contentType: 'application/octet-stream', body: JSON.stringify(manifest) }));
    await page.addInitScript(({ config, options }) => {
        window.calls = { download: 0, install: 0, cancel: 0, removed: 0 };
        window.driving = !!options.driving;
        localStorage.setItem('solarless_update_checked_at', String(Date.now()));
        let progress, rejectDownload;
        window.Capacitor = { isNativePlatform: () => true, Plugins: { AppUpdate: {
            getInstalledInfo: async () => options.pendingInfo ? new Promise(resolve => { window.finishInfo = () => resolve({ ...config, versionCode: 1, sdkInt: 34 }); }) : ({ ...config, versionCode: 1, sdkInt: 34 }),
            addListener: async (_, callback) => { progress = callback; return { remove: async () => { window.calls.removed++; } }; },
            downloadUpdate: async () => {
                window.calls.download++;
                progress({ totalBytes: 400, receivedBytes: 200 });
                if (options.downloadError) throw new Error(options.downloadError);
                if (options.pendingDownload) return new Promise((resolve, reject) => { rejectDownload = reject; window.finishDownload = () => resolve({ verified: true }); });
                return { verified: true };
            },
            cancelDownload: async () => { window.calls.cancel++; rejectDownload(new Error('CANCELLED')); },
            installUpdate: async () => {
                window.calls.install++;
                return window.calls.install === 1 ? { permissionGranted: true } : { installerOpened: true };
            }
        } } };
    }, { config, options });
    await page.route('**/__update_test__', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
        <style>.hidden,[hidden]{display:none}</style>
        <span id="about-certificate"></span><button id="btn-check-update">Check</button><p id="update-check-status"></p>
        <div id="update-modal" class="hidden">
        <h2 id="update-modal-title"></h2><p id="update-driving-status" hidden></p><button id="btn-retry-update" hidden>Retry</button><p id="update-info-msg"></p><pre id="update-release-notes"></pre><p id="update-status"></p>
        <progress id="update-progress" max="100" hidden></progress><button id="btn-cancel-update" hidden>Cancel</button>
        <button id="btn-download-update"><span id="update-download-btn-text"></span></button>
        <button id="btn-close-update-modal"><span id="update-later-btn-text">Later</span></button></div>
        <script src="js/app-version.js"></script><script src="js/app-updater.js"></script>
        <script>window.updater=SolarlessUpdater.create({language:()=> 'en',isMoving:()=>window.driving,session:()=>window.activeSession,timeoutMs:${options.timeoutMs || 15000}});${options.autoCheck ? 'window.updater.check(false);' : ''}</script>` }));
    await page.goto('__update_test__');
    if (!options.autoCheck) await page.locator('#btn-check-update').click();
}

test('verified download requires explicit installation and permission retry; notes are plain text', async ({ page }) => {
    await updater(page);
    await expect(page.locator('#update-modal')).toBeVisible();
    await expect(page.locator('#about-certificate')).toHaveText('SHA-256 '+config.certificateSha256.slice(0,8)+'…'+config.certificateSha256.slice(-8));
    await expect(page.locator('#update-release-notes')).toContainText('<img');
    expect(await page.evaluate(() => window.injected)).toBeUndefined();
    await page.locator('#btn-download-update').click();
    await expect(page.locator('#update-modal')).toHaveAttribute('data-update-state', 'ready');
    expect(await page.evaluate(() => window.calls.install)).toBe(0);
    await page.locator('#btn-download-update').click();
    await expect(page.locator('#update-status')).toContainText('Tap Install update again');
    await page.locator('#btn-download-update').click();
    await expect(page.locator('#update-status')).toContainText('Android installer');
    expect(await page.evaluate(() => window.calls)).toEqual({ download: 1, install: 2, cancel: 0, removed: 1 });
});
for (const limit of [403,429]) test(`API ${limit} uses a single public manifest and retains user confirmation`, async ({ page }) => {
    const assets=[];
    page.on('request',r=>{if(r.url().startsWith('https://github.com/')) assets.push(r.url());});
    await updater(page,{autoCheck:true,limit,limitAfterRefs:limit===429});
    await expect(page.locator('#update-modal')).toHaveAttribute('data-update-state','available');
    expect(assets).toEqual(['https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/latest/download/update.json']);
    expect(await page.evaluate(()=>window.calls.install+window.calls.download)).toBe(0);
    await page.locator('#btn-download-update').click();
    await expect(page.locator('#update-modal')).toHaveAttribute('data-update-state','ready');
});
test('a data release without a manifest during an API limit remains retryable', async ({page})=>{
    await updater(page,{limit:403,noLatest:true});
    await expect(page.locator('#update-check-status')).toContainText('limited update checks');
    await expect(page.locator('#btn-retry-update')).toBeEnabled();
    await expect(page.locator('#btn-download-update')).toBeHidden();
});
test('public manifest still requires the installed certificate', async ({page})=>{
    await updater(page,{limit:403,manifest:{certificateSha256:'b'.repeat(64)}});
    await expect(page.locator('#update-status')).toContainText('signing certificates differ');
    await expect(page.locator('#btn-download-update')).toBeHidden();
});
test('public manifest rejects an APK URL on a different host', async ({page})=>{
    await updater(page,{limit:403,manifest:{apkUrl:'https://example.org/releases/download/app-v9.0.0/SolarLessNavi-9.0.0.apk'}});
    await expect(page.locator('#update-status')).toContainText('Invalid update information');
    await expect(page.locator('#btn-download-update')).toBeHidden();
});
test('mismatched signing key prevents download', async ({ page }) => {
    await updater(page, { manifest: { certificateSha256: 'b'.repeat(64) } });
    await expect(page.locator('#update-check-status')).toContainText('signing certificates differ');
    await expect(page.locator('#update-modal')).toBeVisible();
    await expect(page.locator('#btn-download-update')).toBeHidden();
    expect(await page.evaluate(() => window.calls.download)).toBe(0);
});
test('cancelled download restores controls and never opens installer', async ({ page }) => {
    await updater(page, { pendingDownload: true });
    await page.locator('#btn-download-update').click();
    await expect(page.locator('#update-progress')).toHaveJSProperty('value', 50);
    await page.locator('#btn-cancel-update').click();
    await expect(page.locator('#update-status')).toContainText('Download cancelled');
    await expect(page.locator('#btn-download-update')).toBeEnabled();
    expect(await page.evaluate(() => window.calls)).toEqual({ download: 1, install: 0, cancel: 1, removed: 1 });
});
test('corrupt download cannot enter install state and can be retried', async ({ page }) => {
    await updater(page, { downloadError: 'HASH_MISMATCH' });
    await page.locator('#btn-download-update').click();
    await expect(page.locator('#update-status')).toContainText('File verification failed');
    await expect(page.locator('#update-modal')).toHaveAttribute('data-update-state', 'available');
    await page.locator('#btn-download-update').click();
    await expect.poll(() => page.evaluate(() => window.calls.download)).toBe(2);
    expect(await page.evaluate(() => window.calls.install)).toBe(0);
});
test('manual version check works in motion but download waits for a confirmed stop', async ({ page }) => {
    await updater(page, { driving: true });
    await expect(page.locator('#update-modal')).toBeVisible();
    await expect(page.locator('#update-info-msg')).toContainText('9.0.0');
    await expect(page.locator('#update-driving-status')).toContainText('10-second stop');
    await expect(page.locator('#btn-download-update')).toBeDisabled();
    expect(await page.evaluate(() => window.calls.download)).toBe(0);
    await page.evaluate(() => { window.driving = false; });
    await expect(page.locator('#btn-download-update')).toBeEnabled();
});

test('resuming motion dismisses a pending download without cancelling it or starting an install', async ({page})=>{
    await updater(page,{pendingDownload:true});
    await page.locator('#btn-download-update').click();
    await expect(page.locator('#update-progress')).toHaveJSProperty('value',50);
    await page.evaluate(()=>{window.driving=true;});
    await expect(page.locator('#update-modal')).toBeHidden();
    await page.evaluate(()=>window.finishDownload());
    await expect(page.locator('#update-modal')).toHaveAttribute('data-update-state','ready');
    await expect(page.locator('#update-modal')).toBeHidden();
    await page.evaluate(()=>{window.driving=false;});
    await page.locator('#btn-check-update').click();
    await expect(page.locator('#btn-download-update')).toContainText('Install update');
    expect(await page.evaluate(()=>window.calls)).toEqual({download:1,install:0,cancel:0,removed:1});
});

test('automatic available update waits until navigation ends', async ({ page }) => {
    await updater(page, { driving: true, autoCheck: true });
    await expect(page.locator('#update-check-status')).toContainText('new version');
    await expect(page.locator('#update-modal')).toBeHidden();
    await page.evaluate(() => { window.driving = false; });
    await expect(page.locator('#update-modal')).toBeVisible();
    await page.evaluate(() => { window.driving = true; });
    await expect(page.locator('#update-modal')).toBeHidden();
    expect(await page.evaluate(() => window.calls.install)).toBe(0);
});

test('network failure unlocks manual retry', async ({ page }) => {
    await updater(page, { networkError: true });
    await expect(page.locator('#update-check-status')).toContainText('Could not reach');
    await expect(page.locator('#btn-check-update')).toBeEnabled();
    await expect(page.locator('#update-modal')).toBeVisible();
    await page.locator('#btn-retry-update').click();
    await expect(page.locator('#update-modal')).toHaveAttribute('data-update-state', 'error');
});
test('same or older version is never offered', async ({ page }) => {
    await updater(page, { manifest: { versionCode: 1 } });
    await expect(page.locator('#update-check-status')).toContainText('Up to date');
    await expect(page.locator('#update-modal')).toBeVisible();
    await expect(page.locator('#btn-download-update')).toBeHidden();
});

test('app-only discovery skips scene catalogs, unpublished tags and prereleases in semantic order', async ({ page }) => {
    const requests = [];
    page.on('request', request => { if (request.url().startsWith('https://api.github.com/')) requests.push(new URL(request.url()).pathname); });
    await updater(page, { refs: [
        { ref: 'refs/tags/app-v9.0.0' }, { ref: 'refs/tags/app-v11.0.0' },
        { ref: 'refs/tags/app-v10.0.0' }, { ref: 'refs/tags/scene-2099' },
        { ref: 'refs/tags/app-v99.0.0-beta' }, { ref: 'refs/tags/app-v1.0.0' }
    ] });
    await expect(page.locator('#update-status')).toContainText('new version');
    expect(requests.map(path => path.split('/Solarless-Navi/')[1])).toEqual([
        'git/matching-refs/tags/app-v', 'releases/tags/app-v11.0.0',
        'releases/tags/app-v10.0.0', 'releases/tags/app-v9.0.0'
    ]);
    expect(await page.evaluate(() => window.calls.download)).toBe(0);
});

test('no published app tags reports no update without downloading scene releases', async ({ page }) => {
    await updater(page, { refs: [] });
    await expect(page.locator('#update-status')).toContainText('No app update has been published');
    await expect(page.locator('#btn-download-update')).toBeHidden();
});

test('fresh launch checks despite a recent cached timestamp and Continue does not install or re-prompt', async ({ page }) => {
    await updater(page, { autoCheck: true });
    await expect(page.locator('#update-modal')).toBeVisible();
    await expect(page.locator('#update-later-btn-text')).toHaveText('Continue for now');
    await page.locator('#btn-close-update-modal').click();
    await page.evaluate(() => window.updater.check(false));
    await expect(page.locator('#update-modal')).toBeHidden();
    expect(await page.evaluate(() => window.calls.install + window.calls.download)).toBe(0);
    await page.reload();
    await expect(page.locator('#update-modal')).toBeVisible();
});

test('manual check shows progress immediately and a stalled native bridge times out with retry', async ({ page }) => {
    await updater(page, { pendingInfo: true, timeoutMs: 1200 });
    await expect(page.locator('#update-modal')).toBeVisible();
    await expect(page.locator('#update-status')).toContainText('Checking for updates');
    await expect(page.locator('#update-status')).toContainText('timed out');
    await expect(page.locator('#btn-retry-update')).toBeEnabled();
    await expect(page.locator('#btn-check-update')).toBeEnabled();
});

test('Continue while a version check is pending does not reopen the modal on completion', async ({ page }) => {
    await updater(page, { pendingInfo: true, timeoutMs: 600 });
    await page.locator('#btn-close-update-modal').click();
    await expect(page.locator('#update-check-status')).toContainText('timed out');
    await expect(page.locator('#update-modal')).toBeHidden();
});

test('manual button opens an ongoing launch check and Continue suppresses its eventual offer', async ({ page }) => {
    await updater(page, {pendingInfo:true, autoCheck:true});
    await expect(page.locator('#btn-check-update')).toBeEnabled();
    await page.locator('#btn-check-update').click();
    await expect(page.locator('#update-modal')).toBeVisible();
    await expect(page.locator('#update-status')).toContainText('Checking for updates');
    await page.locator('#btn-close-update-modal').click();
    await page.evaluate(()=>window.finishInfo());
    await expect(page.locator('#update-check-status')).toContainText('new version');
    await expect(page.locator('#update-modal')).toBeHidden();
    expect(await page.evaluate(()=>window.calls.download+window.calls.install)).toBe(0);
});
