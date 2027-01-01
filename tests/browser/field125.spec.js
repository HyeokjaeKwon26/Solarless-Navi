const {test,expect}=require('@playwright/test');
const {setup}=require('./route-preview-fixture');

// Fresh Playwright storage. No real camera, location, file picker or outgoing traffic.
async function fieldSetup(page,enabled=false) {
    await page.addInitScript(on=>{
        localStorage.setItem('solarless_field_unlocked_v1','1');
        if(on)localStorage.setItem('solarless_field_optin_v1','on');
        window.Capacitor={Plugins:{FieldValidation:{
            enableRear:async()=>({granted:true}),
            read:async()=>({lightAvailable:false}),
            stop:async()=>{}
        }}};
    },enabled);
    return setup(page);
}

async function openField(page) {
    await page.locator('#mobile-toggle-panel').click();
    if(!await page.locator('#settings-go-update').isVisible())await page.locator('#settings-all').click();
    await page.locator('#settings-go-update').click();
    await page.locator('#btn-about-app').click();
    await page.locator('#field-open').click();
    await expect(page.locator('#field-panel')).toBeVisible();
}

test('consent, bus trial and manual camera angle obey recording state and stopping preserves the trip',async({page})=>{
    const state=await fieldSetup(page);
    await openField(page);
    const transit=page.locator('#field-transit'),camera=page.locator('#field-camera');
    const yaw=page.locator('#field-yaw'),stop=page.locator('#field-stop');
    await expect(stop).toBeHidden();
    await expect(transit).toBeDisabled();
    await expect(camera).toBeDisabled();
    await page.locator('#field-enable').click();
    await transit.click();
    expect(await page.evaluate(()=>FieldJournal.transitEnabled())).toBe(true);
    await transit.click();
    expect(await page.evaluate(()=>FieldJournal.transitEnabled())).toBe(false);
    await camera.click();
    for(const angle of [-30,-15,0,15,30]){
        await yaw.selectOption(String(angle));
        expect(await page.evaluate(()=>FieldJournal.status())).toMatchObject({yaw:angle,alignment:'manual'});
    }
    const id=await page.evaluate(()=>{
        FieldJournal.begin(null,'free');
        FieldJournal.sample({at:Date.now(),lat:42.36,lng:-71.07,accuracy:4,speed:0,heading:0,route:null});
        return FieldJournal.status().started;
    });
    // Opening the panel mid-drive should omit the active trip until it is stopped.
    await page.locator('#field-back').click();
    await page.locator('#field-open').click();
    await expect(page.locator('#field-message')).toContainText('No saved trips yet');
    await expect(page.locator('#field-trips')).toBeHidden();
    for(const item of [transit,camera,yaw,page.locator('#field-preview')])await expect(item).toBeDisabled();
    page.removeAllListeners('dialog');
    page.once('dialog',dialog=>dialog.dismiss());
    await stop.click();
    expect(await page.evaluate(()=>FieldJournal.running())).toBe(true);
    page.once('dialog',dialog=>dialog.accept());
    await stop.click();
    await expect(stop).toBeHidden();
    await expect(transit).toBeEnabled();
    await expect(yaw).toBeEnabled();
    const trip=await page.evaluate(async id=>(await FieldJournal.load(id)).trip,id);
    expect(trip).toMatchObject({count:1,camera:true,cameraYaw:30,reason:'manual'});
    await expect(page.locator('#field-enable')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#field-trips')).toHaveValue(String(id));
    await expect(page.locator('#field-message')).not.toContainText('No saved trips yet');
    await expect(page.locator('#field-result')).toBeVisible();
    expect(state.errors).toEqual([]);
});

test('the recording chip ignores a short press and a hold stops logging without ending free drive',async({page})=>{
    const state=await fieldSetup(page,true);
    await page.locator('#btn-start-free-drive').click();
    const chip=page.locator('#field-chip');
    await chip.click();
    expect(await page.evaluate(()=>FieldJournal.running())).toBe(true);
    await chip.click({delay:1700});
    await expect(chip).toBeHidden();
    await expect(page.locator('body')).toHaveClass(/free-drive-active/);
    expect(await page.evaluate(async()=>(await FieldJournal.list())[0].reason)).toBe('manual');
    expect(state.errors).toEqual([]);
});

test('marks, slider, direct sun, shade and prediction mismatch navigation update the intended sample',async({page})=>{
    const state=await fieldSetup(page,true);
    const id=await page.evaluate(async()=>{
        const j=FieldJournal,real=Date.now,base=real()-90000;
        let time=base;
        try{
            Date.now=()=>time;
            j.begin(null,'free');
            await j.markGlare(); // time only
            for(let i=0;i<=10;i++){
                time+=4000;
                j.sample({at:time,lat:42.36+i*.0001,lng:-71.07,speed:12,accuracy:4,heading:0,route:null});
                if(i===1||i===9)await j.markGlare();
            }
            j.finish('stopped');
            const {rows}=await j.load(base);
            // Inject a deterministic low prediction in the synthetic marked row only.
            const row=rows[9];
            await j.label({...row,live:{...row.live,evidence:true,risk:.1,sunAltitude:20}},true,'live','manual');
            return base;
        }finally{Date.now=real;}
    });
    await openField(page);
    const mark=page.locator('#field-mark-select'),slider=page.locator('#field-point');
    await expect(mark).toHaveValue('1');
    await page.locator('#field-detail-title').click();
    await expect(page.locator('#field-stats')).toContainText('Valid fixes 11/11');
    await page.locator('#field-detail-title').click();
    await mark.selectOption('0');
    await expect(page.locator('#field-review')).toBeHidden();
    await expect(page.locator('#field-mark-detail')).toContainText('Excluded from scoring');
    await mark.selectOption('2');
    await expect(slider).toHaveValue('9');
    await page.locator('#field-sun').click();
    await expect(page.locator('#field-sun')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#field-judgement')).toContainText('Missed glare');
    await page.locator('#field-events button').nth(1).click();
    await expect(mark).toHaveValue('1');
    await expect(slider).toHaveValue('1');
    await page.locator('#field-shadow').click();
    await expect(page.locator('#field-shadow')).toHaveAttribute('aria-pressed','true');
    await slider.click();
    await expect(slider).toHaveValue('5');
    await expect(mark).toHaveValue('');
    await page.locator('#field-disagreement').click();
    await expect(slider).toHaveValue('9');
    const labels=await page.evaluate(async id=>(await FieldJournal.load(id)).rows
        .filter(r=>r.sunLabel).map(r=>[r.seq,r.sunLabel]),id);
    expect(labels).toEqual([[1,'shadow'],[9,'sun']]);
    expect(state.errors).toEqual([]);
});
