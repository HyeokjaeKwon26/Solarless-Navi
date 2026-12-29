'use strict';
// Run solar-cases.cjs with --audit121 --before and --audit121 --final first.
// Keep raw geometries local. Match each plan by coordinate digest, never rank.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=process.argv[2]||'dist-release/qa121';
const audit122=process.argv.includes('--audit122');
const read=(folder,name)=>JSON.parse(fs.readFileSync(path.join(dir,folder,name+'.json'),'utf8'));
const cases=new Set(),groups=new Set(),paths=new Set();
const summary={cases:0,groups:0,uniquePaths:0,candidates:0,fastChanged:0,
    before:{glareDetours:0,shadeDetours:0},after:{glareDetours:0,shadeDetours:0},
    glareChecks:{},shadeChecks:{},oldSelections:{},changed:[]};
function add(counts,key){if(key)counts[key]=(counts[key]||0)+1;}
const planList=r=>r.all.map(p=>[p.id,p.seconds]).sort();
for(const region of ['NE','SO','WE','MW','KR']){
    const before=read('solar',(audit122?'121-':'120-')+region),after=read('final',(audit122?'122-':'121-')+region);
    assert.equal(before.length,18);assert.equal(after.length,before.length);
    for(const a of before){
        const b=after.find(r=>r.id===a.id&&r.when===a.when);
        const key=a.id+' '+a.when;
        assert.ok(b&&!cases.has(key),key);
        cases.add(key);groups.add(a.id);
        assert.deepEqual(planList(a),planList(b),key);
        summary.candidates+=a.all.length;
        for(const p of b.all){
            if(audit122){
                const old=a.all.find(q=>q.id===p.id);
                assert.ok(Number.isFinite(old.quoted)&&Number.isFinite(p.quoted));
                summary.quoteChanges=(summary.quoteChanges||0)+Number(p.quoted!==old.quoted);
            }
            paths.add(p.id);
            add(summary.glareChecks,p.glareCheck?.status);
            add(summary.shadeChecks,p.shadeCheck?.status||p.shadeCheck?.tier);
        }
        if(a.fast.id!==b.fast.id)summary.fastChanged++;
        for(const [tot,r] of [[summary.before,a],[summary.after,b]]){
            if(r.choice.id!==r.fast.id)tot.glareDetours++;
            if(r.shade.id!==r.fast.id)tot.shadeDetours++;
        }
        const test=b.all.find(p=>p.id===a.choice.id).glareCheck;
        if(a.choice.id!==a.fast.id)add(summary.oldSelections,test?.status||'notEvaluated');
        if(a.choice.id!==b.choice.id||a.shade.id!==b.shade.id){
            // Separate the cost of changing paths from the effect of a new
            // passage clock on the same geometry. Both options use B's clock.
            const previousGlare=b.all.find(p=>p.id===a.choice.id);
            const previousShade=b.all.find(p=>p.id===a.shade.id);
            summary.changed.push({key,glareChanged:a.choice.id!==b.choice.id,shadeChanged:a.shade.id!==b.shade.id,
                secondsSaved:a.choice.seconds-b.choice.seconds,extraNominalGlareSec:b.choice.glare-a.choice.glare,
                ...(audit122?{sameClock:{
                    glareQuotedSecSaved:previousGlare.quoted-b.choice.quoted,
                    extraStrongSec:b.choice.glare-previousGlare.glare,
                    shadeQuotedSecSaved:previousShade.quoted-b.shade.quoted,
                    extraSunlitSec:b.shade.sun-previousShade.sun,
                    previousShadeStatus:previousShade.shadeCheck?.status
                }}:{}),
                previousGlareCheck:test,nowFastest:b.choice.id===b.fast.id});
        }
    }
}
Object.assign(summary,{cases:cases.size,groups:groups.size,uniquePaths:paths.size});
assert.equal(cases.size,90);assert.equal(groups.size,15);assert.equal(summary.candidates,209);
assert.equal(summary.fastChanged,0);
console.log(JSON.stringify(summary,null,2));
