importScripts('road-atlas-index.js','road-atlas.js');
self.onmessage=async({data:{start,end,blocks}})=>{
    const hint=await RoadAtlas.plan(start,end,a=>blocks[a.name],{deadline:Date.now()+1500});
    self.postMessage(hint);
};
