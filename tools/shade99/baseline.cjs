// Keep the 1.3.98 comparison tools tied to their original tile encoding and model.
'use strict';
const ctx={fflate:require('fflate')};
for(const name of ['shade-index','shade-exposure']){
    const source=require('node:child_process').execFileSync('git',['show','app-v1.3.98:js/'+name+'.js'],{encoding:'utf8'});
    require('node:vm').runInNewContext(source,ctx);
}
module.exports=ctx;
