// Run from the repository root. Isolate the released modules and feed each build the same fixes.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const replay=require('../tests/fixtures/fork-replay.cjs');
const motion=require('../tests/fixtures/fork-motion.cjs');
const baseline=process.argv[2]==='1.3.65'?'app-v1.3.65':'app-v1.3.63';
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'solarless-fork-'));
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
    console.log('Baseline',baseline);
    console.table([8,12,14,15,45,90].map(angle=>{
        const old=replay(previous,angle),now=replay(current,angle);
        return {angle,previousSeconds:old.first,currentSeconds:now.first,previousArms:old.arms,currentArms:now.arms};
    }));
    if(baseline==='app-v1.3.65'){
        const angles=[8,10,12,15,20,30].flatMap(a=>[-a,a]);
        const compare=(scenario,cases)=>{
            const before=cases.map(c=>motion(previous,c)),after=cases.map(c=>motion(current,c));
            const median=values=>{
                const v=values.filter(Number.isFinite).sort((a,b)=>a-b);
                return v.length?(v[Math.floor(v.length/2)]+v[Math.floor((v.length-1)/2)])/2:null;
            };
            return {scenario,total:cases.length,before:before.filter(Number.isFinite).length,after:after.filter(Number.isFinite).length,
                medianBefore:median(before),medianAfter:median(after),earlier:after.filter((t,i)=>t!=null&&t<before[i]).length,
                later:after.filter((t,i)=>before[i]!=null&&t!=null&&t>before[i]).length};
        };
        console.table([
            compare('straight with bias',angles.flatMap(angle=>[14,16,18,20].flatMap(drift=>[true,false].map(useHeading=>({angle,drift,useHeading}))))),
            compare('straight exit',angles.map(angle=>({angle}))),
            ...[1000,250].map(step=>compare('curved exit '+1000/step+' Hz',angles.flatMap(angle=>[10,20,30,45].map(bend=>({angle,bend,step})))))
        ]);
        const controls=require('./replay-fork-controls.cjs');
        console.table({previous:controls(previous,true),current:controls(current,true)});
    }
}finally{
    for(const file of fs.readdirSync(temp))fs.unlinkSync(path.join(temp,file));
    fs.rmdirSync(temp);
}
