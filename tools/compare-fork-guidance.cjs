// Run from the repository root. Isolate the released modules and feed each build the same fixes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const replay=require('../tests/fixtures/fork-replay.cjs');
const baseline='app-v1.3.63', temp=fs.mkdtempSync(path.join(os.tmpdir(),'solarless-fork-'));
function api(dir){
    return {guidance:require(path.join(dir,'navigation-guidance')),junction:require(path.join(dir,'junction-preview')),
        state:require(path.join(dir,'route-state'))};
}
try{
    for(const name of ['road-network','navigation-guidance','junction-preview','route-state']){
        const file=name+'.js';
        fs.writeFileSync(path.join(temp,file),execFileSync('git',['show',baseline+':js/'+file]));
    }
    const previous=api(temp),current=api(path.resolve('js'));
    console.table([8,12,14,15,45,90].map(angle=>{
        const old=replay(previous,angle),now=replay(current,angle);
        return {angle,previousSeconds:old.first,currentSeconds:now.first,previousArms:old.arms,currentArms:now.arms};
    }));
}finally{
    for(const file of fs.readdirSync(temp))fs.unlinkSync(path.join(temp,file));
    fs.rmdirSync(temp);
}
