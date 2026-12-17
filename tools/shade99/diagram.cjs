// Reproduce a map of changed tree-ray predictions from public Cambridge GIS samples.
'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const {readAssets,Shade,Sun}=require('../canopy99/replay.cjs');
const pointsFile=JSON.parse(fs.readFileSync('dist-release/shade99/ma/raw/cambridge-road-samples.json'));
const summary=require('../../docs/data/cambridge-shade-1.3.99.json');
assert.equal(pointsFile.sourceSha256,summary.sourceSha256);
const a=readAssets('dist-release/shade98/assets'),b=readAssets('dist-release/shade99/ma/assets');
const route=pointsFile.points,places=route.map(([lon,lat])=>[(lon+71.162)*82300,(42.405-lat)*111195]);
function markers(row){
    const time=new Date(row.when),groups={before:[],after:[]};
    let valid=0;
    for(const [i,[lon,lat,heading]] of route.entries()){
        const sun=Sun.getPosition(time,lat,lon);
        const hit=m=>Shade.ray(m.read,m.index,lon,lat,heading,sun,1.2,null,6);
        const was=hit(a),now=hit(b);
        if(!was||!now)continue;
        valid++;
        if(was.kind!==now.kind)groups[now.kind==='tree'?'after':'before'].push(places[i]);
    }
    assert.equal(valid,row.bothValid);
    assert.equal(groups.after.length,row.gainedTreeRay);
    assert.equal(groups.before.length,row.lostTreeRay);
    return {...groups,row};
}
const data=[0,2].map(i=>markers(summary.results[i]));
(async()=>{
    const browser=await require('playwright').chromium.launch({headless:true});
    try{
        const page=await browser.newPage({viewport:{width:1200,height:726},deviceScaleFactor:1.5});
        await page.setContent('<body style="margin:0;background:#f6faf9"><canvas width="1800" height="1089" style="width:1200px;height:726px"></canvas></body>');
        await page.evaluate(({data,places})=>{
            const c=document.querySelector('canvas').getContext('2d');
            c.scale(1.5,1.5);
            const primary='#103e40',secondary='#415e63',gain='#007562',loss='#b5460e';
            const text=(str,x,y,size,weight=500,color=primary)=>{
                c.fillStyle=color;c.font=weight+' '+size+'px "Segoe UI","Malgun Gothic",sans-serif';
                c.fillText(str,x,y);
            };
            const dot=(x,y,r,col)=>{c.fillStyle=col;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();};
            const diamond=(x,y,r,col)=>{c.fillStyle=col;c.beginPath();c.moveTo(x-r,y);c.lineTo(x,y-r);c.lineTo(x+r,y);c.lineTo(x,y+r);c.fill();};
            text('CAMBRIDGE   /   MASSACHUSETTS                                        2026. 06. 21    EDT',36,34,16,700,secondary);
            text('수목 자료를 갱신한 뒤 달라진 그늘 예측',36,80,32,700);
            dot(797,69,6,gain);text('새로 예측한 그늘',812,75,17,600);
            diamond(988,69,7,loss);text('사라진 그늘 예측',1003,75,17,600);
            data.forEach(({before,after,row},idx)=>{
                const x=32+idx*578,y=105;
                c.fillStyle='#ffffff';c.beginPath();c.roundRect(x,y,558,530,16);c.fill();
                c.strokeStyle='#d2e2df';c.lineWidth=1;c.stroke();
                text(idx?'오후 6시':'오전 8시',x+20,y+39,24,700);
                dot(x+306,y+31,5,gain);text(after.length+'곳 추가',x+318,y+38,18,700,gain);
                diamond(x+428,y+31,6,loss);text(before.length+'곳 제외',x+441,y+38,18,700,loss);
                const scale=.065;
                function chart(list,r,color,f){
                    for(const [a,b] of list)f(x+27+a*scale,y+69+b*scale,r,color);
                }
                chart(places,1.4,'#cedbdf',dot);
                chart(before,3.45,loss,diamond);chart(after,2.9,gain,dot);
                text('N ↑',x+488,y+100,17,700,secondary);
                c.fillStyle=secondary;c.fillRect(x+25,y+445,65,2.5);text('1 km',x+39,y+437,14,600,secondary);
                text('수목 가림 예측',x+20,y+502,17,600,secondary);
                text(row.treeBefore.toLocaleString('en-US')+' → '+row.treeAfter.toLocaleString('en-US')+'곳',x+157,y+503,23,700);
                text('비교 가능 '+row.bothValid.toLocaleString('en-US')+'곳',x+385,y+501,16,500,secondary);
            });
            text('도로 표본 10,523곳에서 같은 시각과 눈높이로 계산했습니다. 점은 예측이 바뀐 위치이며 실제 그늘은 주행 검증이 필요합니다.',35,672,17,500,secondary);
            text('SolarLess Navi   /   USGS 3DEP 2021  +  City of Cambridge GIS 2024  ·  MassGIS   /   6 m grid, eye height 1.20 m',35,702,15,500,secondary);
        },{data,places});
        fs.mkdirSync('docs/screenshots/ui99',{recursive:true});
        await page.screenshot({path:'docs/screenshots/ui99/cambridge.png'});
    }finally{await browser.close();}
})();
