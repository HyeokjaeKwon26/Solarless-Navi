#!/usr/bin/env node
// Manual desktop test. Requires npm dependencies, Playwright Chromium, and
// the exact assets corresponding to the app's pinned js/road-atlas-index.js.
// node tools/test-atlas-cache-123.cjs ASSETS CASES
'use strict';
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const assert=require('node:assert/strict'),{chromium}=require('playwright');
const [assets,cases]=process.argv.slice(2);
const lines=JSON.parse(fs.readFileSync(cases,'utf8')).filter(a=>a.expectedM)
    .slice(0,12).map(({start,end})=>[start,end]);
assert.equal(lines.length,12);
const server=http.createServer((req,res)=>{
    const file=req.url.slice(1);
    if(!file){
        res.setHeader('content-type','text/html');
        res.end('<!doctype html><script src=road-atlas-index.js></script>'+
            '<script src=road-atlas.js></script><script src=atlas-cache.js></script>');
        return;
    }
    const script=/^(road-atlas(-index)?|atlas-(cache|worker))\.js$/.test(file);
    if(!script&&!/^atlas-ma-1(-[0-9]{3})?\.gz$/.test(file)){
        res.statusCode=404;res.end();return;
    }
    const root=script?path.join(__dirname,'../js'):assets;
    fs.readFile(path.join(root,file),(err,b)=>{
        if(err){res.statusCode=404;res.end();return;}
        res.setHeader('content-type',script?'text/javascript':'application/gzip');
        res.end(b);
    });
});
const exercise=require('./atlas-webview-exercise.cjs');
server.listen(0,'127.0.0.1',async()=>{
    let browser;
    try{
        browser=await chromium.launch({headless:true});
        const page=await browser.newPage(),errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        const origin='http://127.0.0.1:'+server.address().port;
        await page.route('**/*',route=>new URL(route.request().url()).origin===origin?
            route.continue():route.abort());
        await page.goto(origin);
        const result=await page.evaluate(exercise,lines);
        assert.deepEqual(errors,[]);
        assert.equal(result.fresh,12);
        assert.equal(result.hits,12);
        assert.equal(result.ready,24);
        assert(result.maxBytes>0&&result.maxBytes<=2*1048576);
        console.log(JSON.stringify(result,null,2));
    }catch(e){console.error(e);process.exitCode=1;}
    finally{await browser?.close();server.close();}
});
