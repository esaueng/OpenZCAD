import { useEffect, useMemo } from 'react';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import {
  assemblyRuntime,
  getAssemblyRuntime,
  useAssemblyRuntime
} from './assemblyRuntime';
import { drivenBlock, showAssemblyDocument } from './loopDrive';
import {
  assemblyViewParts,
  buildAssemblyView,
  type AssemblyOwnRowParts,
  type AssemblyViewModel
} from './assemblyView';

/**
 * The assembly view the viewport draws (AS02): null unless the Assemble
 * workspace (or a playing View) is active. Read where the viewer is
 * rendered, so a playback frame re-renders the viewer and not the whole
 * workspace shell around it.
 */
export function useAssemblyView(
  document: ProjectDocument | null,
  /** #2808: parts drawn as their own row body (`assemblyViewParts`). */
  own?: AssemblyOwnRowParts
): AssemblyViewModel | null {
  const active = useAssemblyRuntime((s) => s.active);
  const overrides = useAssemblyRuntime((s) => s.overrides);
  const drivers = useAssemblyRuntime((s) => s.drivers);
  const placementOverrides = useAssemblyRuntime((s) => s.placementOverrides);
  const selectedJointId = useAssemblyRuntime((s) => s.selectedJointId);
  const jointTool = useAssemblyRuntime((s) => s.jointTool);
  const motionSetup = useAssemblyRuntime((s) => s.motionSetup);
  const exploded = useAssemblyRuntime((s) => s.exploded);
  const explodeOverrides = useAssemblyRuntime((s) => s.explodeOverrides);
  const parts = useMemo(() => {
    if (!active || !document) return null;
    const representations = document.derived.bodyRepresentations;
    // Live: the body is built and no later boolean consumed it.
    const isLive = (bodyId: BodyId) => {
      const representation = representations[bodyId];
      return !!representation && !representation.consumed;
    };
    return assemblyViewParts(document, isLive, own);
  }, [active, document, own]);
  const model = useMemo(() => {
    if (!document || !parts) return null;
    return buildAssemblyView(
      document,
      {
        overrides,
        drivers,
        placementOverrides,
        selectedJointId,
        jointTool,
        motionSetup,
        exploded,
        explodeOverrides
      },
      undefined,
      parts
    );
  }, [
    parts,
    document,
    overrides,
    drivers,
    placementOverrides,
    selectedJointId,
    jointTool,
    motionSetup,
    exploded,
    explodeOverrides
  ]);
  // AS09: loop edits read the parts this view builds. Keyed on the
  // document, not the model a playback frame rebuilds, so subscribers
  // (the timeline) are told only when it changes.
  const shownDocument = model ? document : null;
  useEffect(() => {
    showAssemblyDocument(shownDocument);
    return () => showAssemblyDocument(null);
  }, [shownDocument]);
  // AS09: a sweep sets one motion. When the shown joint is in a loop the
  // solver drives (a coupling removed, a part rebuilt, a pinned row built),
  // stop it rather than open the loop on the next frame.
  const loops = model?.loops;
  useEffect(() => {
    const playback = getAssemblyRuntime().playback;
    if (
      loops &&
      playback?.kind === 'joint' &&
      drivenBlock(loops, playback.jointId)
    )
      assemblyRuntime.stop();
  }, [loops]);
  return model;
}
