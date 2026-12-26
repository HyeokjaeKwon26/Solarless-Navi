import { unzipSync, strFromU8 } from 'fflate';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

// Fail before generating any update metadata. Never print a matched value.
const sensitiveName=/(?:^|\/)(?:\.env(?:\..*)?|release-credential\.xml|[^/]+\.(?:jks|keystore|p12|pfx|key))$/i;
const credential=/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,}|AIza[\w-]{35})\b/;
export function checkPublicFile(file,bytes){
    if(sensitiveName.test(file))throw Error('Private file in release: '+file);
    if(/\.(?:html|m?js|json|css|xml|txt|pem|properties|map)$/i.test(file)&&credential.test(strFromU8(bytes))){
        throw Error('Possible credential in release: '+file);
    }
}
export function verifyPackagedWeb(apk,root='www'){
    const packaged=unzipSync(apk,{filter:entry=>{
        if(sensitiveName.test(entry.name))throw Error('Private file in APK: '+entry.name);
        return entry.name.startsWith('assets/');
    }});
    for(const [name,bytes] of Object.entries(packaged))checkPublicFile(name,bytes);
    for(const entry of readdirSync(root,{recursive:true,withFileTypes:true})){
        if(!entry.isFile())continue;
        const file=path.join(entry.parentPath,entry.name);
        const key='assets/public/'+path.relative(root,file).split(path.sep).join('/');
        const actual=packaged[key];
        if(!actual)throw Error('Missing APK asset: '+key);
        const expected=readFileSync(file);
        // Developer checkouts on Windows may materialize CRLF; never normalize binary assets.
        if(expected.equals(actual))continue;
        const normalize=b=>strFromU8(b).replace(/\r\n/g,'\n');
        if(!/\.(?:m?js|css|json|html|txt|svg)$/i.test(file)||normalize(expected)!==normalize(actual))
            throw Error('Stale APK asset: '+key);
    }
}
