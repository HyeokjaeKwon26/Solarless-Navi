#!/usr/bin/env node
// Offline Android WebView exercise using an isolated package, no network
// permission and an ephemeral test key. Targets an explicitly named emulator.
// node tools/test-atlas-webview-123.cjs emulator-XXXX ASSETS CASES
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict'),{execFileSync:exec}=require('node:child_process');
const [serial,assets,cases]=process.argv.slice(2);
assert(/^emulator-\d+$/.test(serial));
const sdk=process.env.ANDROID_HOME, tools=path.join(sdk,'build-tools','34.0.0');
const library=path.join(sdk,'platforms','android-34','android.jar');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'solarless-atlas-check-'));
const name='org.solarless.atlascheck'+process.pid;
const run=(bin,...args)=>exec(bin,args,{cwd:temp,encoding:'utf8',timeout:90000}).trim();
const adb=(...args)=>run('adb','-s',serial,...args);
const write=(f,s)=>fs.writeFileSync(path.join(temp,f),s);
const root=path.resolve(__dirname,'..');
const national=cases==='--national';
const lines=national?require('./nation-probes124.cjs').sample():
    JSON.parse(fs.readFileSync(cases)).filter(a=>a.expectedM).slice(0,12).map(({start,end})=>[start,end]);
assert.equal(lines.length,12);
assert.equal(adb('shell','getprop','ro.kernel.qemu'),'1');
const exercise=require('./atlas-webview-exercise.cjs').toString();
let installed=false;
try {
    for(const dir of ['assets','classes'])fs.mkdirSync(path.join(temp,dir));
    const scripts=['road-atlas-index.js','road-atlas.js','atlas-cache.js'];
    if(national)scripts.push('nation-bounds.js','nation-index.js','nation-atlas.js');
    for(const f of [...scripts,'atlas-worker.js'])
        fs.copyFileSync(path.join(root,'js',f),path.join(temp,'assets',f));
    // AAPT transparently inflates assets ending in .gz. Preserve original pinned bytes.
    for(const f of fs.readdirSync(assets).filter(a=>/^(atlas|feeder|nation)-[a-z0-9-]+\.gz$/.test(a)))
        fs.copyFileSync(path.join(assets,f),path.join(temp,'assets',f+'.bin'));
    write('assets/test.html','<!doctype html>'+scripts.map(f=>'<script src='+f+'></script>').join('')+
        '<script>'+exercise+'\nexercise('+JSON.stringify(lines)+
        ').then(x=>console.log("RESULT "+JSON.stringify(x))).catch(e=>console.error(String(e)))</script>');
    write('AndroidManifest.xml','<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="'+name+'">'+
        '<uses-sdk android:minSdkVersion="26" android:targetSdkVersion="34"/><application><activity android:name=".Check" android:exported="true"/></application></manifest>');
    write('Check.java',[
        'package '+name+'; import android.webkit.*; import java.io.*;',
        'public class Check extends android.app.Activity {',
        'public void onCreate(android.os.Bundle b){super.onCreate(b);',
        'WebView view=new WebView(this); setContentView(view);',
        'view.getSettings().setJavaScriptEnabled(true); view.getSettings().setDomStorageEnabled(true);',
        'view.setWebChromeClient(new WebChromeClient(){public boolean onConsoleMessage(ConsoleMessage m){android.util.Log.i("Atlas123",m.message());return true;}});',
        'view.setWebViewClient(new WebViewClient(){public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){',
        'String f=r.getUrl().getLastPathSegment(); try { if(f!=null && f.matches("[a-z0-9.-]+"))',
        'return new WebResourceResponse(f.endsWith(".js")?"text/javascript":f.endsWith(".gz")?"application/gzip":"text/html",null,getAssets().open(f.endsWith(".gz")?f+".bin":f));',
        '} catch(IOException ignored){android.util.Log.i("Atlas123",ignored.toString());} return new WebResourceResponse("text/plain",null,null);}});',
        'view.loadUrl("https://atlas.invalid/test.html");}}'].join('\n'));
    const tool=b=>path.join(tools,b+(process.platform==='win32'?'.exe':''));
    run('javac','--release','8','-classpath',library,'-d','classes','Check.java');
    run('jar','cf','classes.jar','-C','classes','.');
    run('java','-cp',path.join(tools,'lib','d8.jar'),'com.android.tools.r8.D8','--min-api','26','--lib',library,'classes.jar');
    run(tool('aapt'),'package','-f','-M','AndroidManifest.xml','-A','assets','-I',library,'-F','check.apk');
    const list=run(tool('aapt'),'list','check.apk');
    assert(list.includes('assets/'+(national?'nation-us.gz':require('../js/road-atlas-index').index.name)+'.bin'),list.slice(0,240));
    run(tool('aapt'),'add','check.apk','classes.dex');
    run(tool('zipalign'),'-f','4','check.apk','aligned.apk');
    run('keytool','-genkeypair','-keyalg','RSA','-keystore','temp.p12','-storepass','android','-alias','test','-dname','CN=LocalTest','-validity','1');
    run('java','-jar',path.join(tools,'lib','apksigner.jar'),'sign','--ks','temp.p12','--ks-pass','pass:android','aligned.apk');
    assert(adb('install','aligned.apk').includes('Success'));installed=true;
    adb('shell','am','start','-W','-n',name+'/.Check');
    const pid=adb('shell','pidof',name);
    assert(/^\d+$/.test(pid));
    let log='';
    for(let i=0;i<75;i++){
        log=adb('logcat','-d','--pid='+pid,'-v','raw','Atlas123:I','*:S');
        if(log.includes('RESULT '))break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1000);
    }
    const row=log.match(/RESULT (.+)/);
    if(!log.includes('"fresh":12'))console.error(log.slice(0,700));
    assert(row,log||'No WebView result');
    const result=JSON.parse(row[1]);
    console.log(JSON.stringify(result,null,2));
    assert.equal(result.fresh,12);assert.equal(result.hits,12);assert.equal(result.ready,24);
    assert(result.maxBytes>0&&result.maxBytes<=2*1048576);
} finally {
    if(installed)adb('uninstall',name);
    fs.rmSync(temp,{recursive:true,force:true});
}
