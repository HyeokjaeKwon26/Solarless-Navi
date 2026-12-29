importScripts('road-atlas-index.js','road-atlas.js');
self.onmessage=async({data:{start,end,blocks,national,line}})=>{
    const options={deadline:Date.now()+1500};
    if(national){
        importScripts('nation-bounds.js','nation-atlas.js');
        self.postMessage(await NationAtlas.advise(start,end,blocks,line,options));
    }else self.postMessage(await RoadAtlas.plan(start,end,a=>blocks[a.name],options));
};
