#!/usr/bin/env node
// Preserve original provenance when packaging this incremental, two-release overlay.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
const dir = path.resolve(process.argv[2] || 'dist-release/scene-west-individual-review-20261215-v2');
const baseline = JSON.parse(fs.readFileSync('dist-release/scene-refresh-20261214-west/release-latest/manifest.json'));
const review = JSON.parse(fs.readFileSync(path.join(dir, 'individual-review.json')));
const filename = path.join(dir, 'release/manifest.json');
const manifest = JSON.parse(fs.readFileSync(filename));
if (baseline.manifestHash !== '8f16a4367459af558f35e922d484e35ebea323aeb1a3aaf4e64a145313047ac8' ||
    manifest.packaging.baselineReleaseTag !== baseline.releaseTag || review.reviewed !== 168 || review.retainedRelations !== 33) throw Error('Unexpected input');
manifest.sourceMetadata.multipolygon = baseline.sourceMetadata.multipolygon;
manifest.sourceMetadata.relationFallback = {...baseline.sourceMetadata.relationFallback, relations:review.retainedRelations,
    pieces:review.retainedPieces, updatedRelations:baseline.sourceMetadata.relationFallback.updatedRelations + review.updatedRelations,
    outerHeightAppliedToRelation:review.outerHeightInherited,
    suppressionNote:'79 matching outer ways remain suppressed to preserve relation courtyards. For 13 compatible whole-building relations the outer height or levels are inherited; remaining outer heights are not merged where ambiguous or inapplicable. Source tags are recorded on the updated relations and in the individual review.'};
manifest.sourceMetadata.individualReview = {reviewedAt:review.generatedAt, baselineReleaseTag:review.baselineReleaseTag,
    reviewedRelations:review.reviewed, updatedRelations:review.updatedRelations, removedExplicitlyDemolished:review.explicitDemolitions,
    replacedDeletedRelations:review.exactReplacementWays, legacyRelationsReplacedByWays:review.legacyRelationsReplacedByWays,
    retainedPriorRelations:review.retainedRelations, latestTagsOnRetainedGeometry:review.latestTagsOnRetainedGeometry,
    suppressedOuterWays:review.suppressedOuterWays, outerHeightApplied:review.outerHeightInherited,
    evidence:'docs/data/us-west-individual-review-2026-12-15.json'};
delete manifest.manifestHash;
manifest.manifestHash = crypto.createHash('sha256').update(JSON.stringify({...manifest,generatedAt:null})).digest('hex');
fs.writeFileSync(filename,JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({hash:manifest.manifestHash,packCount:manifest.stats.packCount,releaseAssetCount:manifest.stats.releaseAssetCount}));
