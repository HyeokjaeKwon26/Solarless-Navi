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
