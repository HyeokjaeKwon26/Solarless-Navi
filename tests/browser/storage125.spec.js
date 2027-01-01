const {test,expect}=require('@playwright/test');
const {setup,choose}=require('./route-preview-fixture');

for(const fault of ['blocked','get','full','invalid','mixed'])test('navigation tolerates '+fault+' local storage',async({page})=>{
    await page.addInitScript(fault=>{
        localStorage.setItem('solarless_driving_3d','false');
        localStorage.setItem('solarless_settings_view','all');
        const bad=[null,{},'bad',{name:5,coords:null},{name:'Outside',coords:{lat:95,lng:5}}];
        if(fault==='mixed')localStorage.setItem('solaris_dest_history',JSON.stringify([...bad,{name:'Allowed',coords:{lat:42.34,lng:-71.09}}]));
        if(fault==='invalid')localStorage.setItem('solaris_dest_history','{"name":"not an array"}');
        if(fault==='blocked')Object.defineProperty(window,'localStorage',{get(){throw new DOMException('storage disabled','SecurityError');}});
        if(fault==='get')Storage.prototype.getItem=()=>{throw new DOMException('access denied','SecurityError');};
        if(fault==='full')Storage.prototype.setItem=()=>{throw new DOMException('quota exceeded','QuotaExceededError');};
    },fault);
    const state=await setup(page);
    await page.waitForTimeout(180);
    expect(state.errors).toEqual([]);
    if(fault==='mixed'){
        await expect(page.locator('.history-item')).toHaveCount(1);
        await expect(page.locator('.history-item')).toContainText('Allowed');
    }
    if(fault==='full'){
        await page.locator('#voice-search-language').selectOption({index:0});
        await page.locator('#mobile-toggle-panel').click();
        await page.locator('#settings-all').click();
        for(const id of ['junction-auto-zoom','offline-simpler']){
            const checkbox=page.locator('#'+id);
            const previous=await checkbox.isChecked();
            await checkbox.evaluate(e=>e.click());
            expect(await checkbox.isChecked()).toBe(previous);
        }
        await page.locator('#btn-open-search-modal').click();
        expect(state.errors).toEqual([]);
    }
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled({timeout:6000});
    await page.locator('#btn-map-start-nav').click();
    await expect(page.locator('#live-gps-nav-btn')).toHaveClass(/active/);
    expect(state.errors).toEqual([]);
});

test('quota failure adding a stop cannot replace the original destination',async({page})=>{
    const state=await setup(page);
    await choose(page,'Alpha');
    await expect(page.locator('#btn-map-start-nav')).toBeEnabled();
    await page.evaluate(()=>{
        const write=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,val){
            if(key==='solarless_stop_plan'){
                window.refusedTrip=true;
                throw new DOMException('full','QuotaExceededError');
            }
            return write.call(this,key,val);
        };
    });
    await page.locator('#quick-trip').click();
    await choose(page,'Beta');
    await page.waitForFunction(()=>window.refusedTrip);
    await expect(page.locator('#bar-dest-text')).toContainText('Alpha');
    expect(await page.evaluate(()=>TripTools.get())).toBeNull();
    expect(state.errors).toEqual([]);
});
