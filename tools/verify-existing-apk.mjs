// Verify a pre-published release without restoring any signing material.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

const input=process.argv[2];
if(!input)throw Error('Pass a downloaded release directory');
const version=JSON.parse(fs.readFileSync('app-release.json','utf8')).versionName;
const output=fs.mkdtempSync(path.join(os.tmpdir(),'solarless-verify-'));
const load=folder=>{
    const data=JSON.parse(fs.readFileSync(path.join(folder,'update.json'),'utf8'));
    data.releaseNotes=data.releaseNotes.replace(/\r\n/g,'\n');
    return data;
};
try{
    execFileSync(process.execPath,['tools/generate-update.mjs',
        path.join(input,'SolarLessNavi-'+version+'.apk'),output],{stdio:'inherit'});
    assert.deepEqual(load(input),load(output));
    assert.deepEqual(fs.readFileSync(path.join(input,'SHA256SUMS.txt')),fs.readFileSync(path.join(output,'SHA256SUMS.txt')));
    console.log('Existing signed release and manifest verified. No asset changes.');
}finally{
    fs.rmSync(output,{recursive:true,force:true});
}
