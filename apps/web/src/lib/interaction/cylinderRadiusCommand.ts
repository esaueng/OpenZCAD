import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import {
  affectedFeatureTargets,
  type AffectedFeatureTarget
} from '@openzcad/document-core';
import {
  ownEntry,
  type BodyId,
  type DerivedBodyRepresentation,
  type FeatureId,
  type ParamValue,
  type ProjectDocument
} from '@openzcad/shared';

import { supportsBlendGroupEdits } from '../kernelBuild';
import { primitiveCylinderRadiusEdit } from './cylinderPrimitiveAncestry';
import type { CylinderRadiusEdit } from './cylinderRadius';
import { cylinderResizeFold } from './cylinderResizeFold';
import { radialFaceOperationName, type FaceTarget } from './machine';

/** What the commit says when a radius is refused before the kernel sees it. */
export const CYLINDER_RADIUS_TOO_SMALL =
  'Radius is too small to form valid geometry at this scale.';

/**
 * A boss wall on a blended body, which a kernel with blend group edits can
 * resize in place carrying those blends (see `primitiveCylinderRadiusEdit`
 * for when that local edit wins over the source primitive's radius).
 */
export function localBlendGroupBoss(
  body: DerivedBodyRepresentation | undefined,
  concavity: 'hole' | 'boss' | undefined,
  kernelVersion: string
): boolean {
  return (
    supportsBlendGroupEdits(kernelVersion) &&
    concavity === 'boss' &&
    Boolean(
      body?.topology?.faces.some((f) => f.geometry?.featureType === 'blend')
    )
  );
}

/** The held wall fields a radius edit reads. */
export type CylinderRadiusTarget = Pick<
  FaceTarget,
  | 'bodyId'
  | 'hash'
  | 'reference'
  | 'radius'
  | 'axisStart'
  | 'axisEnd'
  | 'concavity'
  | 'featureType'
  | 'diameter'
>;

export interface CylinderRadiusCommand {
  command: AnyCommand;
  edit: CylinderRadiusEdit;
  sourceFeatureId?: FeatureId;
}

/**
 * The command a cylinder radius drag commits: a through-hole resize, the
 * source primitive's radius parameter, or the generic exact cylindrical-face
 * resize (folded into the last feature when it resized the same wall).
 * Null when the held wall lacks what the edit needs.
 */
export function cylinderRadiusCommand(
  base: ProjectDocument,
  target: CylinderRadiusTarget,
  radius: ParamValue,
  kernelVersion: string
): CylinderRadiusCommand | null {
  if (
    target.hash === undefined ||
    target.radius === undefined ||
    !target.axisStart ||
    !target.axisEnd ||
    !target.concavity
  ) {
    return null;
  }
  // A second drag of the wall the last feature resized rewrites that
  // feature, so one hole adjusted in several drags stays one history row.
  const fold =
    typeof radius === 'number'
      ? cylinderResizeFold(
          base,
          {
            bodyId: target.bodyId,
            radius: target.radius,
            axisStart: {
              x: target.axisStart[0],
              y: target.axisStart[1],
              z: target.axisStart[2]
            },
            axisEnd: {
              x: target.axisEnd[0],
              y: target.axisEnd[1],
              z: target.axisEnd[2]
            },
            concavity: target.concavity,
            ...(target.reference ? { reference: target.reference } : {})
          },
          radius
        )
      : null;
  // The fold names the feature it rewrites (`CommandDefinition.amends`), as
  // a push folded into an Offset face does: the rebuild attributes its
  // records to that feature, so the held preview, the rest check and
  // release judge that feature's records, and word its refusal for where
  // its face came from (`refusalSource.ts`), as Save reproduction does.
  const foldedCommand = (name: string): AnyCommand | null =>
    fold
      ? {
          ...commandFactories.updateFeature(
            {
              featureId: fold.featureId,
              data: { featureKind: 'direct-edit', operation: fold.operation }
            },
            name
          ),
          amends: fold.featureId
        }
      : null;

  if (target.featureType === 'through-hole' && target.diameter !== undefined) {
    const diameter: ParamValue =
      typeof radius === 'number' ? radius * 2 : `(${radius}) * 2`;
    return {
      edit: 'through-hole',
      command:
        foldedCommand('Resize Through Hole') ??
        commandFactories.directEditBody({
          name: 'Resize Through Hole',
          targetBodyId: target.bodyId as BodyId,
          operation: {
            kind: 'resize-through-hole',
            faceHash: target.hash,
            ...(target.reference ? { faceReference: target.reference } : {}),
            sourceDiameter: target.diameter,
            sourceAxisStart: {
              x: target.axisStart[0],
              y: target.axisStart[1],
              z: target.axisStart[2]
            },
            sourceAxisEnd: {
              x: target.axisEnd[0],
              y: target.axisEnd[1],
              z: target.axisEnd[2]
            },
            diameter
          }
        })
    };
  }

  // Preserve the parametric source edit through any uninterrupted chain of
  // fillet/chamfer result bodies and across one union or subtract that
  // consumed the cylinder. Their stored lineage regenerates the exact
  // downstream B-reps; arbitrary result features and direct edits remain on
  // the strict generic cylindrical-face path.
  // A filleted boss that reaches its cylinder only across a boolean is
  // resized locally instead, carrying its blends as one kernel group.
  const source = primitiveCylinderRadiusEdit(
    base,
    target.bodyId as BodyId,
    target.reference,
    target.hash,
    {
      localBlendGroup: localBlendGroupBoss(
        ownEntry(base.derived.bodyRepresentations, target.bodyId as BodyId),
        target.concavity,
        kernelVersion
      )
    }
  );
  const primitive = source?.primitive;
  if (primitive?.data.featureKind === 'primitive') {
    const scale = source!.scale;
    const localRadius =
      typeof radius === 'number'
        ? radius / scale
        : scale === 1
          ? radius
          : `(${radius}) / ${scale}`;
    return {
      edit: 'primitive-parameter',
      command: commandFactories.updateFeature(
        {
          featureId: primitive.featureId,
          data: {
            dimensions: {
              ...primitive.data.dimensions,
              radius: localRadius
            }
          }
        },
        radialFaceOperationName(target)
      ),
      sourceFeatureId: primitive.featureId
    };
  }

  return {
    edit: 'cylindrical-face',
    command:
      foldedCommand(radialFaceOperationName(target)) ??
      commandFactories.directEditBody({
        // The history row and the command card read the same name, so a
        // feature is called the same thing while it runs and afterwards.
        name: radialFaceOperationName(target),
        targetBodyId: target.bodyId as BodyId,
        operation: {
          kind: 'resize-cylindrical-face',
          faceHash: target.hash,
          ...(target.reference ? { faceReference: target.reference } : {}),
          sourceRadius: target.radius,
          sourceAxisStart: {
            x: target.axisStart[0],
            y: target.axisStart[1],
            z: target.axisStart[2]
          },
          sourceAxisEnd: {
            x: target.axisEnd[0],
            y: target.axisEnd[1],
            z: target.axisEnd[2]
          },
          concavity: target.concavity,
          radius
        }
      })
  };
}

/**
 * The candidate a held radius drag builds for `radius` (the live preview's
 * and the rest check's, `RadiusPreviewCandidate` in App): `plan` applied to
 * `base`, with what its verdict judges. A fold carries the feature it
 * amends, so the preview's records are that feature's, as release reads
 * them (`directEditVerdict`); a plan that edits its source feature is
 * judged by that feature's targets instead.
 */
export function cylinderRadiusPreviewCandidate(
  base: ProjectDocument,
  plan: CylinderRadiusCommand,
  radius: number,
  held: { selectionKey: string; bodyId: BodyId }
): {
  selectionKey: string;
  document: ProjectDocument;
  command: AnyCommand;
  radius: number;
  bodyId: BodyId;
  label: string;
  baseProjectId: ProjectDocument['projectId'];
  baseVersion: number;
  amends?: FeatureId;
  validationTargets?: AffectedFeatureTarget[];
} {
  return {
    selectionKey: held.selectionKey,
    document: plan.command.apply(base),
    command: plan.command,
    radius,
    bodyId: held.bodyId,
    label: plan.command.label,
    baseProjectId: base.projectId,
    baseVersion: base.version,
    ...(plan.command.amends ? { amends: plan.command.amends } : {}),
    ...(plan.sourceFeatureId
      ? {
          validationTargets: affectedFeatureTargets(base, plan.sourceFeatureId)
        }
      : {})
  };
}
