import { useMemo } from 'react';
import type {
  BodyId,
  DerivedBodyRepresentation,
  ProjectDocument
} from '@openzcad/shared';
import { boxPreviewProfile } from '../lib/interaction/boxPreviewProfile';
import { capPreviewProfile } from '../lib/interaction/capPreviewProfile';
import { cylinderPreviewProfile } from '../lib/interaction/cylinderRadius';
import {
  primitiveBoxFaceAncestor,
  primitiveCylinderHeightAncestor
} from '../lib/interaction/cylinderPrimitiveAncestry';
import { faceOffsetBaseline } from '../lib/interaction/faceOffsetPlan';
import { gearHeightPreviewProfile } from '../lib/interaction/gearHeightPreviewProfile';
import type { InteractionState } from '../lib/interaction/machine';
import { stepPreviewProfile } from '../lib/interaction/stepPreviewProfile';

/** Keep source-mesh recognition independent of changing drag values and phases. */
export function useOffsetFaceHandle(
  document: ProjectDocument | null,
  representations: ProjectDocument['derived']['bodyRepresentations'],
  interaction: InteractionState,
  previewValue: number | null | undefined,
  exactFaceDrag: boolean,
  entryValue: number | null = null
) {
  const target =
    interaction.mode === 'face' &&
    interaction.op === 'offset-face' &&
    interaction.target.surfaceType === 'planar'
      ? interaction.target
      : null;
  const body: DerivedBodyRepresentation | undefined = target
    ? representations[target.bodyId as BodyId]
    : undefined;
  const profile = useMemo(() => {
    if (!target) return null;
    // A face set's offset (M07) moves every face of the set: a mesh preview
    // of the handle's face alone would show one face moving. Only the exact
    // preview draws it.
    const single = !target.offsetFaceSet;
    const total =
      document && target.hash !== undefined && !target.localFaceOffset
        ? faceOffsetBaseline(
            document,
            target.bodyId as BodyId,
            { reference: target.reference },
            target.hash
          )
        : undefined;
    const profile =
      single &&
      document &&
      target.hash !== undefined &&
      primitiveCylinderHeightAncestor(
        document,
        target.bodyId as BodyId,
        target.reference,
        target.hash
      )
        ? cylinderPreviewProfile(body)
        : null;
    const boxProfile =
      single &&
      document &&
      !target.localFaceOffset &&
      target.hash !== undefined &&
      primitiveBoxFaceAncestor(
        document,
        target.bodyId as BodyId,
        target.reference,
        target.hash
      )
        ? boxPreviewProfile(body, {
            x: target.normal[0],
            y: target.normal[1],
            z: target.normal[2]
          })
        : null;
    const pickedFace = body?.topology?.faces.find(
      (face) =>
        face.topologyId === target.topologyId && face.hash === target.hash
    );
    // A cached pick must still name the exact face installed for this revision.
    if (!pickedFace?.geometry) return null;
    const gearProfile =
      single && !profile && !boxProfile && document
        ? gearHeightPreviewProfile(document, body, pickedFace)
        : null;
    const terminalProfile =
      single && !profile && !boxProfile && !gearProfile
        ? capPreviewProfile(body, pickedFace)
        : null;
    const linearProfile = boxProfile ?? terminalProfile;
    // Any other planar face: move it with its blends and stretch the walls
    // they meet, when that is what the exact move would do.
    const stepProfile =
      single && !profile && !linearProfile && !gearProfile && !exactFaceDrag
        ? stepPreviewProfile(body, pickedFace)
        : null;
    return {
      ...(gearProfile ? { gearHeightProfilePreview: gearProfile } : {}),
      ...(linearProfile ? { linearProfilePreview: linearProfile } : {}),
      ...(stepProfile ? { stepProfilePreview: stepProfile } : {}),
      ...(profile ? { profilePreview: profile } : {}),
      bodyId: target.bodyId,
      topologyId: target.topologyId,
      ...(target.movedFrom === undefined
        ? {}
        : { movedFrom: target.movedFrom }),
      point: {
        x: target.point[0],
        y: target.point[1],
        z: target.point[2]
      },
      normal: {
        x: target.normal[0],
        y: target.normal[1],
        z: target.normal[2]
      },
      ...(total === undefined
        ? {}
        : { totalBaseline: total.total, totalSense: total.sense })
    };
  }, [document, target, body, exactFaceDrag]);
  const phase = interaction.mode === 'face' ? interaction.phase : null;
  const lastValue = interaction.mode === 'face' ? interaction.lastValue : null;
  const inputValue =
    phase === 'exact-entry' ? (entryValue ?? lastValue) : lastValue;
  return useMemo(
    () =>
      profile
        ? {
            ...profile,
            // previewValue describes the displayed projection; lastValue is
            // only the editable input, which may have been refused.
            initialValue: previewValue ?? 0,
            ...((phase === 'failed' || phase === 'exact-entry') &&
            inputValue !== null
              ? { inputValue }
              : {}),
            ...(phase === 'validating' ? { locked: true } : {}),
            ...(phase === 'exact-entry' ? { entry: true } : {})
          }
        : null,
    [profile, previewValue, inputValue, phase]
  );
}
