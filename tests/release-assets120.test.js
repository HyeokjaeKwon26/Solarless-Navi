const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { zipSync, strToU8 } = require('fflate');

test('release refuses private files and stale web bundles before publishing update metadata',async t=>{
    const { verifyPackagedWeb,checkPublicFile }=await import('../tools/check-apk-assets.mjs');
    const root=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'test-web-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    fs.writeFileSync(root+'/index.html','current');
    const fixture=(text,extra)=>zipSync({'assets/public/index.html':strToU8(text),...extra});
    verifyPackagedWeb(fixture('current'),root);
    assert.throws(()=>verifyPackagedWeb(fixture('old'),root),/Stale/);
    assert.throws(()=>verifyPackagedWeb(zipSync({}),root),/Missing/);
    assert.throws(()=>verifyPackagedWeb(fixture('current',{'file.jks':strToU8('test')}),root),/Private/);
    assert.throws(()=>checkPublicFile('assets/test.js',strToU8('ghp_'+'x'.repeat(40))),/Possible credential/);
});

test('each fresh release job installs the APK inspection dependencies before verification',()=>{
    for(const [file,job] of [['apk-release','publish'],['verify-published-apk','verify']]){
        const workflow=fs.readFileSync(require.resolve('../.github/workflows/'+file+'.yml'),'utf8').replace(/\r\n/g,'\n');
        const section=workflow.split('\n  '+job+':\n')[1]?.split(/\n  [\w-]+:\n/)[0];
        assert.ok(section,job+' job missing');
        const verify=section.indexOf('node tools/verify-existing-apk.mjs');
        const install=section.match(/^      - run: npm ci --include=dev(?: --ignore-scripts)?$/m);
        assert.ok(install&&install.index<verify,job+' must install fflate before opening the APK');
        assert.doesNotMatch(section.slice(install.index+install[0].length).split('\n      - ')[0],/\bif:/);
        if(job==='verify'){
            assert.match(workflow,/contents: read/);
            assert.doesNotMatch(workflow,/contents: write|secrets\.|gh release (create|edit|upload)/);
        }
    }
});
