'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const res = path.resolve(__dirname, '../android/app/src/main/res');
const xml = file => fs.readFileSync(path.join(res,file),'utf8');
const web = file => fs.readFileSync(path.resolve(__dirname,'../www',file),'utf8');
function bitmap(file, size, transparent) {
    const data=fs.readFileSync(path.join(res,file));
    assert.equal(data.toString('hex',0,8),'89504e470d0a1a0a',file);
    assert.deepEqual([data.readUInt32BE(16),data.readUInt32BE(20)],[size,size],file);
    if(transparent)assert.equal(data[25],6,file);
}

test('launcher assets cover regular, round and adaptive density buckets',()=>{
    for(const [folder,factor] of Object.entries({mdpi:1,hdpi:1.5,xhdpi:2,xxhdpi:3,xxxhdpi:4})){
        const name='mipmap-'+folder+'/ic_launcher';
        bitmap(name+'.png',48*factor,true);
        bitmap(name+'_round.png',48*factor,true);
        bitmap(name+'_foreground.png',108*factor,true);
    }
    bitmap('drawable-nodpi/ic_launcher_background.png',432,false);
});
test('both launcher shapes share their artwork and support monochrome on Android 13+',()=>{
    const base='mipmap-anydpi-v26/ic_launcher';
    const icon=xml(base+'.xml');
    assert.equal(icon,xml(base+'_round.xml'));
    assert.match(icon,/@drawable\/ic_launcher_background/);
    assert.match(icon,/@mipmap\/ic_launcher_foreground/);
    assert.match(icon,/<monochrome[^>]+@drawable\/ic_launcher_monochrome/);
    assert.match(xml('drawable/ic_launcher_monochrome.xml'),/<path /);
    assert.match(xml('values/styles.xml'),/windowSplashScreenAnimatedIcon">@mipmap\/ic_launcher_foreground/);
    assert.doesNotMatch(xml('values/styles.xml'),/@drawable\/splash/);
    const sky = xml('values/ic_launcher_background.xml').match(/#[A-Fa-f0-9]{6}/)[0];
    assert.equal(require('../capacitor.config.json').android.backgroundColor, sky);
});
test('header and tab use a packaged, self-contained icon',()=>{
    const html=web('index.html');
    assert.match(html,/<img class="logo-icon" src="css\/images\/solarless.svg"/);
    assert.match(html,/<link rel="icon" href="css\/images\/solarless.svg"/);
    const svg=web('css/images/solarless.svg');
    assert.match(svg,/viewBox="0 0 1024 1024"/);
    assert.doesNotMatch(svg,/<script|<image|onload=|href=/i);
});
