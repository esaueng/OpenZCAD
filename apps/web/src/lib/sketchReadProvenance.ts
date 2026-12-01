// Moved to @openzcad/document-core (F06, #2464), where the kernel adapter
// reads the same provenance for a pinned row's dependents.
export {
  featureReadsStaleSketch,
  featureSketchReads,
  featureStaleSketchReads,
  linkedProjectionBody,
  sketchEntitiesFollowing,
  staleSketchEntities,
  staleSketchEntitySources
} from '@openzcad/document-core';
