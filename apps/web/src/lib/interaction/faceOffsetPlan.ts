import {
  getParameterScope,
  listFeaturesInOrder,
  resolveParamValue
} from '@openzcad/document-core';
import {
  commandFactories,
  composeCommands,
  faceOffsetFoldTarget,
  type AnyCommand
} from '@openzcad/command-system';
import {
  ownEntry,
  isFeatureSuppressed,
  isInPlaceTransform
} from '@openzcad/shared';
import type {
  BodyId,
  FaceTopology,
  FeatureNode,
  FeatureWarning,
  ParamValue,
  ProjectDocument
} from '@openzcad/shared';
import {
  primitiveBoxFaceAncestor,
  primitiveConeCapAncestor,
  primitiveCylinderCapAncestor
} from './cylinderPrimitiveAncestry';
import { extrudeCapAncestor } from './extrudeCapAncestry';
import type { FaceSweepReading } from '../refusalLanguage';
import { planarFaceSweepClear, planarFaceTravel } from './planarFaceTravel';
import { gearCapAncestor } from './gearCapAncestry';
import {
  offsetBeforeBlends,
  type OffsetBeforeBlends,
  type OffsetBeforeBlendsReuse
} from './offsetBeforeBlends';

/**
 * What a planar face offset turns into.
 *
 * A face that resolves back to a primitive side by lineage becomes an edit
 * of that primitive's dimension — the modifiers downstream regenerate at the
 * new extent, which is what "make it taller" means once the rim carries a
 * blend. The far cap of an extrude likewise becomes an edit of its stored
 * distance, which is what keeps the extrude open after it lands: the same
 * handle keeps driving the same feature. Everything unproven becomes the
 * generic exact push/pull, which is still exact, just local to the picked
 * face.
 */
export type FaceOffsetPlan =
  | {
      kind: 'gear-width';
      command: AnyCommand;
      feature: FeatureNode;
      value: number;
      preflightRejection?: string;
    }
  | {
      kind: 'primitive-dimension';
      command: AnyCommand;
      primitive: FeatureNode;
      dimension: string;
      /** The dimension after the edit, evaluated. */
      value: number;
      preflightRejection?: string;
    }
  | {
      kind: 'extrude-distance';
      command: AnyCommand;
      feature: FeatureNode;
      /** The signed distance after the edit, evaluated. */
      value: number;
      preflightRejection?: string;
    }
  | {
      kind: 'direct-edit';
      command: AnyCommand;
      /**
       * What the display mesh shows of the swept path, read only after the
       * exact kernel refuses the move (`withFaceSweepReading`).
       */
      sweepReading?: () => FaceSweepReading | undefined;
      /**
       * The same move placed before the fillets and chamfers that end the
       * picked body's history, for when the kernel refuses to carry them
       * through the local move (`offsetBeforeBlends`). Absent when the body
       * does not end in blends or the face cannot be found before them.
       */
      beforeBlends?: (
        reuse?: OffsetBeforeBlendsReuse
      ) => OffsetBeforeBlends | null;
    };

/** What the handle's "Total" readout adds the drag to, and in which sense. */
export interface FaceOffsetTotal {
  total: number;
  /** +1 when the drag adds to the total, -1 when it subtracts. */
  sense: 1 | -1;
}

export interface FaceOffsetPlanInput {
  document: ProjectDocument;
  bodyId: BodyId;
  face: FaceTopology;
  faceHash: number;
  /** Signed distance along the face's outward normal. */
  offset: number;
  /** A typed expression to keep live in the document instead of the number. */
  exact?: ParamValue;
  ambiguousRim?: 'chamfer' | 'draft';
  /** Explicitly chosen local face extrusion. */
  localOnly?: boolean;
  /**
   * The session's typed warnings for `document.derived`, which a committed
   * document no longer carries (`OffsetBeforeBlendsInput.featureWarnings`).
   * Without them a repeat push/pull appends: only they can say the newest
   * Offset face built (`faceOffsetFoldTarget`).
   */
  featureWarnings?: readonly FeatureWarning[];
}

const DIRECT_EDIT_NAME = 'Offset face';

function dimensionEdit(
  document: ProjectDocument,
  primitive: FeatureNode,
  dimension: string,
  offset: number,
  exact: ParamValue | undefined,
  label: string,
  emptyMessage: string,
  roundDimension = true
): FaceOffsetPlan | null {
  if (primitive.data.featureKind !== 'primitive') {
    return null;
  }
  const dimensions = primitive.data.dimensions;
  const current = dimensions[dimension];
  if (current === undefined) return null;
  let evaluated: number;
  try {
    evaluated = resolveParamValue(
      current,
      getParameterScope(document).scope,
      dimension,
      document.units
    );
  } catch {
    return null;
  }
  if (!Number.isFinite(evaluated)) return null;
  // The drag was measured along the side's outward normal, which is the
  // dimension's own axis whatever rigid placement it sits under, so the
  // gesture is a signed delta on the stored value. Composing a typed
  // expression keeps it live in the document.
  const value = evaluated + offset;
  return {
    kind: 'primitive-dimension',
    command: commandFactories.updateFeature(
      {
        featureId: primitive.featureId,
        data: {
          dimensions: {
            ...dimensions,
            [dimension]:
              typeof current === 'string'
                ? `(${current}) + (${exact ?? offset})`
                : typeof exact === 'string'
                  ? `${current} + (${exact})`
                  : roundDimension
                    ? Math.round(value * 1000) / 1000
                    : value
          }
        }
      },
      label
    ),
    primitive,
    dimension,
    value,
    ...(value <= 0 ? { preflightRejection: emptyMessage } : {})
  };
}

function shiftPrimitiveBase(
  document: ProjectDocument,
  primitive: FeatureNode,
  command: AnyCommand,
  axis: 'x' | 'y' | 'z',
  delta: ParamValue,
  label: string,
  placementName: string
): AnyCommand | null {
  if (!primitive.bodyId) return null;
  const features = listFeaturesInOrder(document);
  const index = features.findIndex(
    (feature) => feature.featureId === primitive.featureId
  );
  const placement = features[index + 1];
  const shift: ParamValue = typeof delta === 'string' ? `-(${delta})` : -delta;
  const commands = [command];
  // A local shift before every modifier and placement keeps the far cap
  // fixed even when the body has subsequently been rotated or scaled.
  if (
    placement &&
    !isFeatureSuppressed(placement) &&
    isInPlaceTransform(placement.data) &&
    placement.data.targetBodyId === primitive.bodyId &&
    (placement.data.transform.scale ?? 1) === 1 &&
    Object.values(placement.data.transform.rotationDeg).every(
      (value) => value === 0
    )
  ) {
    const transform = placement.data.transform;
    const previous = transform.translation[axis];
    commands.push(
      commandFactories.updateFeature(
        {
          featureId: placement.featureId,
          data: {
            transform: {
              ...transform,
              translation: {
                ...transform.translation,
                [axis]:
                  typeof previous === 'number' && typeof shift === 'number'
                    ? previous + shift
                    : `(${previous}) + (${shift})`
              }
            }
          }
        },
        placementName
      )
    );
  } else {
    const move = commandFactories.transformBody({
      name: placementName,
      targetBodyId: primitive.bodyId,
      translation: { x: 0, y: 0, z: 0, [axis]: shift }
    });
    commands.push(
      move,
      commandFactories.moveFeature({
        featureId: move.payload.ids!.featureId,
        toIndex: index + 1
      })
    );
  }
  return composeCommands(label, commands);
}

function roundedLength(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * What the display mesh shows of a refused local face move's path. The mesh
 * cannot decide whether the exact kernel will accept an offset; it can only
 * say whether anything visible is in the way.
 */
function faceSweepReading(
  document: ProjectDocument,
  bodyId: BodyId,
  face: FaceTopology,
  offset: number
): FaceSweepReading | undefined {
  const representation = ownEntry(document.derived.bodyRepresentations, bodyId);
  // Measured on the body the plan edits, never on a stale copy of the face.
  const current = representation?.topology?.faces.find(
    (candidate) =>
      candidate.topologyId === face.topologyId && candidate.hash === face.hash
  );
  if (!representation || !current) return undefined;
  const travel = planarFaceTravel(representation, current);
  const units = document.units;
  // Only past the mesh's own allowance: at the limit itself the kernel is
  // the judge, and its refusal reads the same way.
  if (
    offset < 0 &&
    travel.inward !== null &&
    -offset > travel.inward + travel.tolerance
  ) {
    return {
      kind: 'blocked',
      estimate: `The display mesh suggests about ${roundedLength(travel.inward)} ${units} of material behind this face.`
    };
  }
  if (
    offset > 0 &&
    travel.outward !== null &&
    offset > travel.outward + travel.tolerance
  ) {
    return {
      kind: 'blocked',
      estimate: `The display mesh suggests another part of the body about ${roundedLength(travel.outward)} ${units} in front of this face.`
    };
  }
  // The kernel's false refusals come from the loose bounds of curved faces;
  // an all-planar body has none to blame, so its refusal stands as written.
  const curved = representation.topology?.faces.some(
    (candidate) =>
      candidate.geometry !== undefined &&
      candidate.geometry.surfaceType !== 'plane'
  );
  if (!curved) return undefined;
  return planarFaceSweepClear(representation, current, offset) === true
    ? { kind: 'clear' }
    : undefined;
}

/** Pure. Null when the face is not an exact plane or the offset is a no-op. */
export function planFaceOffset(
  input: FaceOffsetPlanInput
): FaceOffsetPlan | null {
  const { document, bodyId, face, faceHash, offset, exact } = input;
  const geometry = face.geometry;
  if (
    geometry?.surfaceType !== 'plane' ||
    !geometry.normal ||
    !Number.isFinite(offset) ||
    Math.abs(offset) <= 1e-9
  ) {
    return null;
  }

  const gear =
    !input.localOnly &&
    gearCapAncestor(document, bodyId, face.reference, faceHash);
  if (gear && gear.feature.data.featureKind === 'gear') {
    const data = gear.feature.data;
    const localOffset = Math.round(offset * 1000) / 1000 / gear.scale;
    const delta: ParamValue =
      typeof exact === 'string'
        ? gear.scale === 1
          ? exact
          : `(${exact}) / ${gear.scale}`
        : localOffset;
    const value = gear.width + localOffset;
    const add = (current: ParamValue, change: ParamValue): ParamValue =>
      typeof current === 'number' && typeof change === 'number'
        ? current + change
        : `(${current}) + (${change})`;
    // Moving the start cap of a twisted gear would turn the teeth at the far
    // cap, which stays put; only its end cap is a pure width edit.
    const rejection =
      value <= 0
        ? 'That distance would leave the gear with no face width.'
        : gear.side === 'start' && gear.twisted
          ? 'Drag the other cap: moving this end of a helical gear would turn its teeth at the far end.'
          : undefined;
    const moveOrigin = gear.side === 'start' && rejection === undefined;
    const origin = { ...data.origin! };
    if (moveOrigin) {
      for (const axis of ['x', 'y', 'z'] as const) {
        if (gear.axis[axis] === 0) continue;
        origin[axis] = add(
          origin[axis],
          typeof delta === 'number'
            ? -delta * gear.axis[axis]
            : `-(${delta}) * ${gear.axis[axis]}`
        );
      }
    }
    return {
      kind: 'gear-width',
      feature: gear.feature,
      value: value * gear.scale,
      command: commandFactories.updateFeature(
        {
          featureId: gear.feature.featureId,
          data: {
            faceWidth: add(data.faceWidth!, delta),
            ...(moveOrigin ? { origin } : {})
          }
        },
        `Resize ${gear.feature.name} face width`
      ),
      ...(rejection ? { preflightRejection: rejection } : {})
    };
  }

  const extrude =
    !input.localOnly &&
    extrudeCapAncestor(document, bodyId, face.reference, faceHash);
  if (extrude) {
    const { feature, distance, sense } = extrude;
    const value = distance + sense * offset;
    return {
      kind: 'extrude-distance',
      command: commandFactories.updateFeature(
        {
          featureId: feature.featureId,
          data: {
            distance:
              typeof exact === 'string'
                ? `${distance} ${sense === 1 ? '+' : '-'} (${exact})`
                : Math.round(value * 1000) / 1000
          }
        },
        `Edit ${feature.name}`
      ),
      feature,
      value,
      // Through zero the extrusion would flip to the other side of its
      // sketch, which is a different operation, not a shorter one.
      ...(value * distance <= 0
        ? {
            preflightRejection:
              'That distance would leave the extrusion with no depth.'
          }
        : {})
    };
  }

  const coneCap =
    !input.localOnly &&
    primitiveConeCapAncestor(document, bodyId, face.reference, faceHash);
  const cylinder =
    !input.localOnly &&
    (primitiveCylinderCapAncestor(document, bodyId, face.reference, faceHash) ||
      coneCap);
  if (cylinder) {
    const kind = coneCap ? 'Cone' : 'Cylinder';
    // A subtract tool's cap faces back out of the cut: pulling it outward
    // shortens the tool.
    const localOffset =
      (cylinder.sense * Math.round(offset * 1000)) / 1000 / cylinder.scale;
    const signedExact =
      typeof exact === 'string' && cylinder.sense === -1
        ? `-(${exact})`
        : exact;
    const localExact =
      typeof signedExact === 'string' && cylinder.scale !== 1
        ? `(${signedExact}) / ${cylinder.scale}`
        : signedExact;
    const label = `Resize ${kind} Height`;
    const plan = dimensionEdit(
      document,
      cylinder.primitive,
      'height',
      localOffset,
      localExact,
      label,
      `That distance would leave the ${kind.toLowerCase()} with no height.`,
      false
    );
    if (plan?.kind === 'primitive-dimension') {
      if (cylinder.side === 'start' && !plan.preflightRejection) {
        const command = shiftPrimitiveBase(
          document,
          cylinder.primitive,
          plan.command,
          'z',
          typeof localExact === 'string' ? localExact : localOffset,
          label,
          `Move ${kind} Base`
        );
        if (!command) return null;
        plan.command = command;
      }
      return { ...plan, value: plan.value * cylinder.scale };
    }
  }

  const box =
    !input.localOnly &&
    primitiveBoxFaceAncestor(document, bodyId, face.reference, faceHash);
  if (box) {
    const localOffset = Math.round(offset * 1000) / 1000 / box.scale;
    const localExact =
      typeof exact === 'string' && box.scale !== 1
        ? `(${exact}) / ${box.scale}`
        : exact;
    const label = `Resize ${box.primitive.name} ${box.dimension}`;
    const plan = dimensionEdit(
      document,
      box.primitive,
      box.dimension,
      localOffset,
      localExact,
      label,
      `That distance would leave the box with no ${box.dimension}.`,
      false
    );
    if (plan?.kind === 'primitive-dimension') {
      if (box.side === 'min' && !plan.preflightRejection) {
        const command = shiftPrimitiveBase(
          document,
          box.primitive,
          plan.command,
          box.axis,
          typeof localExact === 'string' ? localExact : localOffset,
          label,
          'Move Box Base'
        );
        if (!command) return null;
        plan.command = command;
      }
      return { ...plan, value: plan.value * box.scale };
    }
    // A proven resize must never turn into a different operation on failure.
    return null;
  }

  const storedOffset = exact ?? Math.round(offset * 1000) / 1000;
  return {
    kind: 'direct-edit',
    sweepReading: () => faceSweepReading(document, bodyId, face, offset),
    // An explicitly local extrusion stays local: its answer is the picked
    // body's, never a different place in history.
    ...(input.localOnly
      ? {}
      : {
          beforeBlends: (reuse?: OffsetBeforeBlendsReuse) =>
            offsetBeforeBlends({
              document,
              bodyId,
              face,
              offset: storedOffset,
              name: DIRECT_EDIT_NAME,
              ...(reuse ? { reuse } : {}),
              ...(input.ambiguousRim
                ? { ambiguousRim: input.ambiguousRim }
                : {}),
              ...(input.featureWarnings
                ? { featureWarnings: input.featureWarnings }
                : {})
            })
        }),
    // A repeat drag of the face the newest Offset face moved folds into
    // that feature, only when this session saw it build on `document`; the
    // document the command lands on decides whether it still applies.
    command: commandFactories.offsetFace(
      {
        name: DIRECT_EDIT_NAME,
        targetBodyId: bodyId,
        operation: {
          kind: 'offset-face',
          ...(input.ambiguousRim ? { ambiguousRim: input.ambiguousRim } : {}),
          faceHash,
          ...(face.reference ? { faceReference: face.reference } : {}),
          sourceSurfaceType: 'plane',
          sourceArea: geometry.area,
          sourceCenter: geometry.center,
          sourceNormal: geometry.normal,
          offset: storedOffset
        }
      },
      faceOffsetFoldTarget(document, input.featureWarnings)
    )
  };
}

/**
 * The stored value a face offset would edit, for the handle's "Total …"
 * readout; undefined when the offset is a local push/pull.
 */
export function faceOffsetBaseline(
  document: ProjectDocument,
  bodyId: BodyId,
  face: Pick<FaceTopology, 'reference'>,
  faceHash: number
): FaceOffsetTotal | undefined {
  const gear = gearCapAncestor(document, bodyId, face.reference, faceHash);
  if (gear) return { total: gear.width * gear.scale, sense: 1 };
  const extrude = extrudeCapAncestor(
    document,
    bodyId,
    face.reference,
    faceHash
  );
  if (extrude) {
    return { total: extrude.distance, sense: extrude.sense };
  }
  const cylinder =
    primitiveCylinderCapAncestor(document, bodyId, face.reference, faceHash) ??
    primitiveConeCapAncestor(document, bodyId, face.reference, faceHash);
  const primitive =
    cylinder?.primitive.data.featureKind === 'primitive'
      ? {
          node: cylinder.primitive,
          dimension: 'height',
          scale: cylinder.scale,
          sense: cylinder.sense
        }
      : (() => {
          const box = primitiveBoxFaceAncestor(
            document,
            bodyId,
            face.reference,
            faceHash
          );
          return box
            ? {
                node: box.primitive,
                dimension: box.dimension,
                scale: box.scale,
                sense: 1 as const
              }
            : null;
        })();
  if (!primitive || primitive.node.data.featureKind !== 'primitive') {
    return undefined;
  }
  const value = primitive.node.data.dimensions[primitive.dimension];
  if (value === undefined) return undefined;
  try {
    const total =
      resolveParamValue(
        value,
        getParameterScope(document).scope,
        primitive.dimension,
        document.units
      ) * primitive.scale;
    return Number.isFinite(total)
      ? { total, sense: primitive.sense }
      : undefined;
  } catch {
    return undefined;
  }
}
