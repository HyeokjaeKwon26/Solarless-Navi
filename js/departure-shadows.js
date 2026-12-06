/* Read-only, worker-side refinement of potential strong glare. Process one
 * road tile at a time. A missed obstruction must never create a shade credit. */
(function(root) {
    'use strict';
    const S=root.SceneShadow;
    const limit=8, maxRays=12000;
    const probes=[250,600,1200,2400];
    const radians=Math.PI/180;

    function indexTile(tile, origin, group) {
        const project=([lat,lng])=>S.projectPoint(lat,lng,origin);
        const terrain=(tile.terrain||[]).filter(p=>p && Number.isFinite(p[2]))
            .map(p=>({...project(p),elevation:p[2]}));
        if (!terrain.length) return null;
        const grid=S.buildTerrainGrid(terrain,100);
        const error=Math.max(0,Number.isFinite(group.errorM)?group.errorM:10,
            Number(tile.uncertaintyModel?.terrainRelativeVerticalErrorM)||0);
        const buildings=[];
        let roof=-Infinity;
        for (const b of tile.buildings || []) {
            if (!Number.isFinite(b.ground) || !Number.isFinite(b.heightLower) ||
                !Number.isFinite(b.minHeightUpper) || !(b.polygon?.length>=3)) continue;
            const polygon=b.polygon.map(project);
            if (polygon.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y))) continue;
            const xs=polygon.map(p=>p.x), ys=polygon.map(p=>p.y);
            const bounds={minX:Math.min(...xs),maxX:Math.max(...xs),minY:Math.min(...ys),maxY:Math.max(...ys)};
            if (bounds.maxX-bounds.minX>5000 || bounds.maxY-bounds.minY>5000) continue;
            roof=Math.max(roof,b.ground+b.heightLower);
            buildings.push({polygon,bounds,ground:b.ground,heightLower:b.heightLower,heightUpper:b.heightUpper,
                minHeightLower:b.minHeightLower,minHeightUpper:b.minHeightUpper,
                groundVerticalErrorM:Math.max(error,Number(b.groundVerticalErrorM)||0)});
        }
        return {origin,buildings,roof,error,cells:S.buildBuildingGrid(buildings,60),
            near:point=>S.findNearestTerrainSample(point,terrain,120,grid)?.sample};
    }

    // Walk only cells touched by the ray. The grid contains the full bounding
    // box of each polygon. The shared scene model makes the exact hit decision.
    function candidates(index, point, dx, dy, distance) {
        const {cellSize:size,cells}=index.cells;
        let x=Math.floor(point.x/size),y=Math.floor(point.y/size);
        const sx=Math.sign(dx),sy=Math.sign(dy);
        let nextX=dx ? ((x+(sx>0?1:0))*size-point.x)/dx : Infinity;
        let nextY=dy ? ((y+(sy>0?1:0))*size-point.y)/dy : Infinity;
        const found=new Set();
        for (let d=0;d<=distance;) {
            for (const id of cells[x+':'+y]||[]) found.add(index.buildings[id]);
            if (nextX<nextY) { d=nextX; nextX+=size/Math.abs(dx); x+=sx; }
            else { d=nextY; nextY+=size/Math.abs(dy); y+=sy; }
        }
        return [...found];
    }

    function obstruction(index, point, road, sun, position) {
        const dx=Math.sin(sun.azimuth*radians),dy=Math.cos(sun.azimuth*radians);
        const distance=Math.min(4500,(index.roof-road.elevation)/Math.tan(sun.altitude*radians));
        const buildings=candidates(index,point,dx,dy,distance);
        const elevations=probes.map(m=>index.near({x:point.x+dx*m,y:point.y+dy*m})?.elevation);
        const scene={origin:index.origin,buildings,terrainSamples:[road],
            terrainProfiles:[{anchor:point,direction:sun.azimuth,coordinateIndex:0,distances:probes,elevations}],
            coverage:{buildings:true,terrain:true},uncertaintyModel:{terrain:{relativeVerticalErrorM:index.error}}};
        // Incomplete DEM profiles are never filled by carrying adjacent heights.
        const hit=S.getSegmentOcclusion(position,position,sun,scene,0);
        return (hit?.buildingBlocked ? 1 : 0) | (hit?.terrainBlocked ? 2 : 0);
    }

    function jobsFor(input, rows) {
        const jobs=new Map();
        const groups=input.departureTiles || [];
        input.samples.forEach((s,i)=>{
            const affected=rows.filter(row=>row.high[i]);
            if (!affected.length) return;
            for (const group of groups) {
                const key=S.sceneTileKeyForCoordinate(s.lat,s.lng,group);
                if (!group.files[key]) continue;
                const id=group.identity+':'+key;
                if (!jobs.has(id)) jobs.set(id,{group,key,sites:[],weight:0});
                const job=jobs.get(id);
                job.sites.push({s,i,affected});
                job.weight+=s.seconds*affected.length;
                break;
            }
        });
        return [...jobs.values()].sort((a,b)=>b.weight-a.weight).slice(0,limit);
    }

    function screen(tile,job,remaining) {
        const first=job.sites[0].s;
        const index=indexTile(tile,{lat:first.lat,lng:first.lng},job.group);
        if (!index) return [];
        const checks=[];
        // Keep or skip a whole road position across all departure times.
        for (const {s,i,affected} of job.sites) {
            if (checks.length+affected.length>remaining) break;
            const point=S.projectPoint(s.lat,s.lng,index.origin), road=index.near(point);
            if (!road) continue;
            for (const row of affected) {
                const ray=row.rays.get(i);
                const source=obstruction(index,point,road,ray,[s.lat,s.lng]);
                checks.push({row,i,source});
            }
        }
        return checks;
    }

    async function refine(input, result, read=S.readDepartureTile) {
        const {samples}=input, {rows}=result;
        let remaining=maxRays;
        for (const job of jobsFor(input,rows)) {
            if (remaining<=0) break;
            try {
                const tile=await read(job.group,job.key);
                if (!tile) continue;
                const checks=screen(tile,job,remaining);
                remaining-=checks.length;
                for (const {row,i,source} of checks) {
                    row.checked+=samples[i].seconds;
                    if (!source) continue;
                    row.shield[i]=source;
                    row.high[i]=0;
                    row.weighted-=row.rays.get(i).risk*samples[i].seconds;
                }
            } catch { /* Evicted or malformed tiles retain the open-sky estimate. */ }
        }
        for (const row of rows) {
            let run=0;
            row.openStrong=row.strong;
            row.openLongest=row.longest;
            row.openBurden=row.burden;
            row.strong=row.longest=0;
            samples.forEach((sample,i)=>{
                if (!sample.seconds) return;
                if (row.high[i]) {
                    row.strong+=sample.seconds;
                    run+=sample.seconds;
                    row.longest=Math.max(row.longest,run);
                } else run=0;
            });
            row.burden=Math.max(0,row.weighted)+row.strong+row.longest;
            delete row.rays;
            delete row.weighted;
        }
        return result;
    }
    root.DepartureShadows={refine};
})(typeof self!=='undefined'?self:globalThis);
