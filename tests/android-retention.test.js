const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,readdirSync}=require('node:fs');
const {join}=require('node:path');
const main=join(__dirname,'../android/app/src/main');
const read=path=>readFileSync(join(main,path),'utf8');

test('app data stays out of both automatic backups and device transfers',()=>{
    const app=read('AndroidManifest.xml').match(/<application\b[^>]*>/)[0];
    assert.match(app,/android:allowBackup="false"/);
    assert.match(app,/android:fullBackupContent="false"/);
    assert.match(app,/android:dataExtractionRules="@xml\/data_extraction_rules"/);
    const rules=read('res/xml/data_extraction_rules.xml');
    for(const target of ['cloud-backup','device-transfer']){
        const policy=rules.split('<'+target+'>')[1].split('</'+target+'>')[0];
        const domains=Array.from(policy.matchAll(/<exclude domain="(\w+)" path="\." \/>/g),m=>m[1]);
        assert.deepEqual(domains.sort(),['database','external','file','root','sharedpref']);
    }
    // Device-protected storage needs a separate review of the device_* domains.
    assert.doesNotMatch(app,/android:defaultToDeviceProtectedStorage="true"/);
    for(const file of readdirSync(join(main,'java'),{recursive:true}).filter(f=>/\.(java|kt)$/.test(f))){
        assert.doesNotMatch(read(join('java',file)),/createDeviceProtectedStorageContext/,file);
    }
});

test('Cordova config loaded by name survives resource shrinking',()=>{
    assert.match(read('res/raw/solarless_keep.xml'),/tools:keep="@xml\/config"/);
});
