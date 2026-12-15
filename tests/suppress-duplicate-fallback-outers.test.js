const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');

test('only an exclusive, verified outer is suppressed and original tiles are backed up', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-fallback-'));
    try {
        const loose = path.join(root, 'loose'), audit = path.join(root, 'audit'), backup = path.join(root, 'backup');
        fs.mkdirSync(loose); fs.mkdirSync(audit);
        const polygon = [[0,0],[0,2],[2,2],[2,0],[0,0]], oldTime = '2026-10-27T21:23:59Z';
        const relation = {id:'relation/1/piece/0', polygon, ground:0, relationFallbackExtractTimestamp:oldTime};
        const way = {id:'way/100', polygon, ground:0};
        const tile = {key:'0:0', buildings:[relation,way], sceneCoverage:{buildingGround:true}};
        fs.writeFileSync(path.join(loose,'0_0.json'), JSON.stringify(tile));
        const manifest = {osmPbfSha256:'source', tiles:[{key:'0:0',path:'0_0.json'}], sourceMetadata:{relationFallback:{osmExtractTimestamp:oldTime,sourceManifestHash:'baseline'}}};
        fs.writeFileSync(path.join(loose,'manifest.json'), JSON.stringify(manifest));
        fs.writeFileSync(path.join(audit,'source-manifest.json'), JSON.stringify({osmPbfSha256:'source'}));
        fs.writeFileSync(path.join(audit,'baseline-relation-comparison.json'), JSON.stringify({rows:[{id:1,status:'assembly_rejected:conflicting_tagged_outer'}]}));
        fs.writeFileSync(path.join(audit,'overlay-blocked.jsonl'), '');
        fs.writeFileSync(path.join(audit,'fallback-overlap-audit.json'), JSON.stringify({details:[{relation:1,way:100,closed:true,relativeExteriorDifference:0,wayTileKey:'0:0',wayPolygon:polygon,wayTags:{building:'yes'}}]}));
        fs.writeFileSync(path.join(audit,'way-relation-memberships.json'), JSON.stringify({pbfSha256:'source',ways:{100:[{relation:1,role:'outer',type:'multipolygon'}]}}));
        const dbPath = path.join(root,'index.sqlite'), db = new DatabaseSync(dbPath);
        db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE relation_pieces(id TEXT,relation_id INTEGER,tile_key TEXT,payload TEXT)');
        db.prepare('INSERT INTO meta VALUES (?,?)').run('releaseHash','baseline');
        db.prepare('INSERT INTO relation_pieces VALUES (?,?,?,?)').run(relation.id,1,'0:0',JSON.stringify(relation)); db.close();
        const tool = path.resolve(__dirname,'../tools/suppress-duplicate-fallback-outers.cjs');
        const result = spawnSync(process.execPath,[tool,loose,audit,dbPath,backup],{encoding:'utf8'});
        assert.equal(result.status,0,result.stderr);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(loose,'0_0.json'))).buildings.map(b=>b.id),[relation.id]);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(backup,'0_0.json'))).buildings.map(b=>b.id),[relation.id,way.id]);
        assert.equal(JSON.parse(fs.readFileSync(path.join(audit,'fallback-suppressed-outers.json'))).removed,1);
        fs.copyFileSync(path.join(backup,'0_0.json'),path.join(loose,'0_0.json'));
        fs.copyFileSync(path.join(backup,'manifest.json'),path.join(loose,'manifest.json'));
        fs.unlinkSync(path.join(audit,'fallback-suppressed-outers.json'));
        fs.writeFileSync(path.join(audit,'way-relation-memberships.json'), JSON.stringify({pbfSha256:'source',ways:{100:[{relation:1,role:'outer'},{relation:2,role:'outer'}]}}));
        const shared = spawnSync(process.execPath,[tool,loose,audit,dbPath,path.join(root,'backup-shared')],{encoding:'utf8'});
        assert.equal(shared.status,0,shared.stderr);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(loose,'0_0.json'))).buildings.map(b=>b.id),[relation.id,way.id]);
        assert.equal(JSON.parse(fs.readFileSync(path.join(audit,'fallback-suppressed-outers.json'))).skippedSharedWays,1);
        fs.unlinkSync(path.join(audit,'fallback-suppressed-outers.json'));
        fs.writeFileSync(path.join(audit,'way-relation-memberships.json'), JSON.stringify({pbfSha256:'source',ways:{100:[{relation:1,role:'outer'},{relation:1,role:'outer'}]}}));
        const evidence = JSON.parse(fs.readFileSync(path.join(audit,'fallback-overlap-audit.json')));
        evidence.details.push(evidence.details[0]);
        fs.writeFileSync(path.join(audit,'fallback-overlap-audit.json'),JSON.stringify(evidence));
        const repeated = spawnSync(process.execPath,[tool,loose,audit,dbPath,path.join(root,'backup-repeated')],{encoding:'utf8'});
        assert.equal(repeated.status,0,repeated.stderr);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(loose,'0_0.json'))).buildings.map(b=>b.id),[relation.id]);
    } finally {
        assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
        fs.rmSync(root,{recursive:true,force:true});
    }
});
