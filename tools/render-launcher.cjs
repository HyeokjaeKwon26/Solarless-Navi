// Compile the same SVG used in the search header into Android launcher layers.
// Run with the project's installed Playwright Chromium: node tools/render-launcher.cjs
'use strict';
const { chromium } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const res = path.join(root, 'android/app/src/main/res');
const source = fs.readFileSync(path.join(root, 'css/images/solarless.svg'), 'utf8');

async function main() {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        const files = await page.evaluate(async source => {
            const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
            const foreground = svg.cloneNode(true);
            foreground.querySelector('rect').remove();
            foreground.querySelector('circle[fill="url(#a_sun_halo)"]').remove();
            const background = svg.cloneNode(true);
            for (const node of [...background.children]) {
                if (!['defs','rect'].includes(node.tagName) && node.getAttribute('fill') !== 'url(#a_sun_halo)') node.remove();
            }
            // Android exposes the middle 72 dp of each 108 dp layer. Extend the
            // sky into the 18 dp margin to keep parallax from revealing a seam.
            background.setAttribute('viewBox','-256 -256 1536 1536');
            const rect = background.querySelector('rect');
            for (const [name,value] of Object.entries({x:-256,y:-256,width:1536,height:1536})) rect.setAttribute(name,value);
            const gradient = background.querySelector('#a_bg');
            for (const key of ['cx','cy','fx','fy','r']) gradient.setAttribute(key,parseFloat(gradient.getAttribute(key))*10.24);
            gradient.setAttribute('gradientUnits','userSpaceOnUse');

            async function decode(art) {
                const img = new Image();
                img.src = 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(art.outerHTML);
                await img.decode();
                return img;
            }
            const [full,mark,sky] = await Promise.all([svg,foreground,background].map(decode));
            function render(img, size, shape) {
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = size;
                const ctx = canvas.getContext('2d');
                ctx.imageSmoothingQuality = 'high';
                const inset = shape==='mark' ? size/6 : shape==='sky' ? 0 : size/24;
                const side = size-2*inset;
                if (shape==='round' || shape==='soft') {
                    ctx.beginPath();
                    ctx.roundRect(inset,inset,side,side,side*(shape==='round'?0.5:0.265));
                    ctx.clip();
                }
                ctx.drawImage(img,inset,inset,side,side);
                return canvas.toDataURL('image/png').split(',')[1];
            }
            const output={'drawable-nodpi/ic_launcher_background.png':render(sky,432,'sky')};
            for (const [bucket,scale] of Object.entries({mdpi:1,hdpi:1.5,xhdpi:2,xxhdpi:3,xxxhdpi:4})) {
                const prefix='mipmap-'+bucket+'/ic_launcher';
                output[prefix+'.png']=render(full,48*scale,'soft');
                output[prefix+'_round.png']=render(full,48*scale,'round');
                output[prefix+'_foreground.png']=render(mark,108*scale,'mark');
            }
            return output;
        }, source);
        for (const [name,content] of Object.entries(files)) {
            const file = path.join(res,name);
            fs.mkdirSync(path.dirname(file),{recursive:true});
            fs.writeFileSync(file,Buffer.from(content,'base64'));
        }
        console.log('Generated '+Object.keys(files).length+' launcher resources.');
    } finally {
        await browser.close();
    }
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
