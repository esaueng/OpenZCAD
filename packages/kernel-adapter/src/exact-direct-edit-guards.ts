/**
 * Structural validation of direct-edit operations before any kernel work:
 * finite numbers, well-formed vectors, and per-kind field checks. Throwing
 * here keeps malformed payloads out of replayable history.
 */
import type {
  DirectEditOperation,
  ImportedFeatureKind,
  ImportedFeatureParameterName
} from '@openzcad/shared';

export function assertFiniteDirectEditNumber(
  value: unknown,
  label: string
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Direct-edit ${label} must be finite.`);
  }
  return value;
}

export function assertDirectEditVector(value: unknown, label: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Direct-edit ${label} must be a vector.`);
  }
  const vector = value as Record<string, unknown>;
  assertFiniteDirectEditNumber(vector.x, `${label}.x`);
  assertFiniteDirectEditNumber(vector.y, `${label}.y`);
  assertFiniteDirectEditNumber(vector.z, `${label}.z`);
}

export function assertDirectEditParam(value: unknown, label: string): void {
  if (
    (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= 500)
  ) {
    return;
  }
  throw new Error(`Direct-edit ${label} must be a finite value or expression.`);
}

/** A face set this large is a sweep of the whole body, not a feature. */
export const MAX_REMOVED_FACES = 64;

function assertRemovedFaceSnapshot(
  value: Record<string, unknown>,
  label: string
): void {
  if (typeof value.sourceSurfaceType !== 'string' || !value.sourceSurfaceType) {
    throw new Error(`Direct-edit ${label} surface type is invalid.`);
  }
  if (assertFiniteDirectEditNumber(value.sourceArea, `${label} area`) <= 0) {
    throw new Error(`Direct-edit ${label} area must be greater than zero.`);
  }
  assertDirectEditVector(value.sourceCenter, `${label} center`);
}

/** A face an `offset-faces` edit moves: a pinned plane with its normal. */
function assertOffsetFaceSnapshot(
  value: Record<string, unknown>,
  label: string
): void {
  if (value.sourceSurfaceType !== 'plane') {
    throw new Error(`Direct-edit offset ${label} must be planar.`);
  }
  assertRemovedFaceSnapshot(value, label);
  assertDirectEditVector(value.sourceNormal, `${label} normal`);
  // A reference resolves before the hash, and a lineage-resolved face skips
  // the measurement pins, so a reference naming another face's hash would
  // move that face. Authoring refuses the pair; so does replay.
  const reference = value.faceReference;
  if (reference !== undefined) {
    const named = reference as Record<string, unknown> | null;
    if (
      !named ||
      typeof named !== 'object' ||
      named.kind !== 'face' ||
      named.currentHash !== value.faceHash
    ) {
      throw new Error(
        `Direct-edit offset ${label} reference does not match its face hash.`
      );
    }
  }
}

export function assertDirectEditOperation(
  operation: DirectEditOperation
): void {
  if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
    throw new Error('Direct-edit operation must be an object.');
  }
  const value = operation as unknown as Record<string, unknown>;
  if (
    typeof value.faceHash !== 'number' ||
    !Number.isSafeInteger(value.faceHash)
  ) {
    throw new Error('Direct-edit face hash must be a safe integer.');
  }
  switch (value.kind) {
    case 'resize-through-hole':
      if (
        assertFiniteDirectEditNumber(value.sourceDiameter, 'source diameter') <=
        0
      ) {
        throw new Error(
          'Direct-edit source diameter must be greater than zero.'
        );
      }
      assertDirectEditVector(value.sourceAxisStart, 'source axis start');
      assertDirectEditVector(value.sourceAxisEnd, 'source axis end');
      assertDirectEditParam(value.diameter, 'diameter');
      if (
        value.parameterBinding !== undefined &&
        value.parameterBinding !== true
      ) {
        throw new Error('Direct-edit parameter binding is invalid.');
      }
      return;
    case 'resize-imported-blind-hole':
      assertDirectEditVector(value.sourceOpeningPoint, 'source opening point');
      assertDirectEditVector(
        value.sourceAxisDirection,
        'source axis direction'
      );
      if (
        assertFiniteDirectEditNumber(value.sourceDiameter, 'source diameter') <=
          0 ||
        assertFiniteDirectEditNumber(value.sourceDepth, 'source depth') <= 0
      ) {
        throw new Error(
          'Direct-edit imported blind-hole source dimensions must be greater than zero.'
        );
      }
      assertDirectEditParam(value.diameter, 'diameter');
      assertDirectEditParam(value.depth, 'depth');
      if (
        value.parameterBinding !== undefined &&
        value.parameterBinding !== true
      ) {
        throw new Error('Direct-edit parameter binding is invalid.');
      }
      return;
    case 'resize-imported-counterbore':
      assertDirectEditVector(value.sourceOpeningPoint, 'source opening point');
      assertDirectEditVector(
        value.sourceAxisDirection,
        'source axis direction'
      );
      for (const [source, label] of [
        [value.sourceBoreDiameter, 'source bore diameter'],
        [value.sourceCounterboreDiameter, 'source counterbore diameter'],
        [value.sourceCounterboreDepth, 'source counterbore depth'],
        [value.sourceTotalDepth, 'source total depth']
      ] as const) {
        if (assertFiniteDirectEditNumber(source, label) <= 0) {
          throw new Error(`Direct-edit ${label} must be greater than zero.`);
        }
      }
      if (typeof value.sourceEntryChamfered !== 'boolean') {
        throw new Error(
          'Direct-edit source entry-chamfer state must be boolean.'
        );
      }
      assertDirectEditParam(value.boreDiameter, 'bore diameter');
      assertDirectEditParam(value.counterboreDiameter, 'counterbore diameter');
      assertDirectEditParam(value.counterboreDepth, 'counterbore depth');
      if (
        value.parameterBinding !== undefined &&
        value.parameterBinding !== true
      ) {
        throw new Error('Direct-edit parameter binding is invalid.');
      }
      return;
    case 'resize-imported-countersink':
      assertDirectEditVector(value.sourceOpeningPoint, 'source opening point');
      assertDirectEditVector(
        value.sourceAxisDirection,
        'source axis direction'
      );
      for (const [source, label] of [
        [value.sourceBoreDiameter, 'source bore diameter'],
        [value.sourceSinkDiameter, 'source sink diameter'],
        [value.sourceAngleRadians, 'source included angle'],
        [value.sourceCountersinkDepth, 'source countersink depth'],
        [value.sourceTotalDepth, 'source total depth']
      ] as const) {
        if (assertFiniteDirectEditNumber(source, label) <= 0) {
          throw new Error(`Direct-edit ${label} must be greater than zero.`);
        }
      }
      assertDirectEditParam(value.boreDiameter, 'bore diameter');
      assertDirectEditParam(value.sinkDiameter, 'sink diameter');
      assertDirectEditParam(value.angleRadians, 'included angle');
      if (
        value.parameterBinding !== undefined &&
        value.parameterBinding !== true
      ) {
        throw new Error('Direct-edit parameter binding is invalid.');
      }
      return;
    case 'remove-face-feature': {
      if (
        typeof value.sourceSurfaceType !== 'string' ||
        !value.sourceSurfaceType
      ) {
        throw new Error('Direct-edit source surface type is invalid.');
      }
      if (assertFiniteDirectEditNumber(value.sourceArea, 'source area') <= 0) {
        throw new Error('Direct-edit source area must be greater than zero.');
      }
      assertDirectEditVector(value.sourceCenter, 'source center');
      const throughHoleSnapshot = [
        value.sourceDiameter,
        value.sourceAxisStart,
        value.sourceAxisEnd
      ];
      if (throughHoleSnapshot.some((entry) => entry !== undefined)) {
        if (throughHoleSnapshot.some((entry) => entry === undefined)) {
          throw new Error('Direct-edit through-hole snapshot is incomplete.');
        }
        if (
          assertFiniteDirectEditNumber(
            value.sourceDiameter,
            'source diameter'
          ) <= 0
        ) {
          throw new Error(
            'Direct-edit source diameter must be greater than zero.'
          );
        }
        assertDirectEditVector(value.sourceAxisStart, 'source axis start');
        assertDirectEditVector(value.sourceAxisEnd, 'source axis end');
      }
      return;
    }
    case 'offset-face':
      if (value.sourceSurfaceType !== 'plane') {
        throw new Error('Direct-edit offset source must be planar.');
      }
      if (assertFiniteDirectEditNumber(value.sourceArea, 'source area') <= 0) {
        throw new Error('Direct-edit source area must be greater than zero.');
      }
      assertDirectEditVector(value.sourceCenter, 'source center');
      assertDirectEditVector(value.sourceNormal, 'source normal');
      assertDirectEditParam(value.offset, 'offset');
      return;
    case 'set-face-distance':
      if (
        typeof value.oppositeFaceHash !== 'number' ||
        !Number.isSafeInteger(value.oppositeFaceHash) ||
        value.oppositeFaceHash === value.faceHash
      ) {
        throw new Error(
          'Direct-edit opposite face hash must identify a distinct safe integer.'
        );
      }
      if (
        assertFiniteDirectEditNumber(value.sourceDistance, 'source distance') <=
        0
      ) {
        throw new Error(
          'Direct-edit source distance must be greater than zero.'
        );
      }
      if (
        value.moveMode !== 'symmetric' &&
        value.moveMode !== 'one-sided-first' &&
        value.moveMode !== 'one-sided-second'
      ) {
        throw new Error('Direct-edit face-distance move mode is invalid.');
      }
      assertDirectEditParam(value.distance, 'distance');
      if (
        value.parameterBinding !== undefined &&
        value.parameterBinding !== true
      ) {
        throw new Error('Direct-edit parameter binding is invalid.');
      }
      return;
    case 'resize-cylindrical-face':
      if (
        assertFiniteDirectEditNumber(value.sourceRadius, 'source radius') <= 0
      ) {
        throw new Error('Direct-edit source radius must be greater than zero.');
      }
      assertDirectEditVector(value.sourceAxisStart, 'source axis start');
      assertDirectEditVector(value.sourceAxisEnd, 'source axis end');
      if (value.concavity !== 'hole' && value.concavity !== 'boss') {
        throw new Error('Direct-edit cylinder concavity is invalid.');
      }
      assertDirectEditParam(value.radius, 'radius');
      return;
    case 'resize-blend':
      if (value.surfaceClass !== 'torus' && value.surfaceClass !== 'cylinder') {
        throw new Error('Direct-edit blend surface class is invalid.');
      }
      if (
        assertFiniteDirectEditNumber(value.recordedRadius, 'recorded radius') <=
        0
      ) {
        throw new Error(
          'Direct-edit recorded radius must be greater than zero.'
        );
      }
      assertDirectEditVector(value.recordedCenter, 'recorded center');
      assertDirectEditVector(value.recordedAxis, 'recorded axis');
      assertDirectEditParam(value.newRadius, 'new radius');
      if (
        value.parameterBinding !== undefined &&
        value.parameterBinding !== true
      ) {
        throw new Error('Direct-edit parameter binding is invalid.');
      }
      return;
    case 'remove-blends':
      if (!Array.isArray(value.blends) || value.blends.length === 0) {
        throw new Error('Direct-edit blend list must not be empty.');
      }
      for (const [index, entry] of (value.blends as unknown[]).entries()) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`Direct-edit blend ${index + 1} is invalid.`);
        }
        const blend = entry as Record<string, unknown>;
        if (
          blend.surfaceClass !== 'torus' &&
          blend.surfaceClass !== 'cylinder'
        ) {
          throw new Error('Direct-edit blend surface class is invalid.');
        }
        if (assertFiniteDirectEditNumber(blend.radius, 'blend radius') <= 0) {
          throw new Error(
            'Direct-edit blend radius must be greater than zero.'
          );
        }
        assertDirectEditVector(blend.center, 'blend center');
        assertDirectEditVector(blend.axis, 'blend axis');
      }
      return;
    case 'remove-faces': {
      assertRemovedFaceSnapshot(value, 'face 1');
      if (
        !Array.isArray(value.additionalFaces) ||
        value.additionalFaces.length === 0
      ) {
        throw new Error('Direct-edit face removal needs at least two faces.');
      }
      if (value.additionalFaces.length + 1 > MAX_REMOVED_FACES) {
        throw new Error(
          `Direct-edit face removal takes at most ${MAX_REMOVED_FACES} faces.`
        );
      }
      const hashes = new Set<unknown>([value.faceHash]);
      for (const [index, entry] of (
        value.additionalFaces as unknown[]
      ).entries()) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`Direct-edit face ${index + 2} is invalid.`);
        }
        const face = entry as Record<string, unknown>;
        if (
          typeof face.faceHash !== 'number' ||
          !Number.isSafeInteger(face.faceHash)
        ) {
          throw new Error('Direct-edit face hash must be a safe integer.');
        }
        assertRemovedFaceSnapshot(face, `face ${index + 2}`);
        hashes.add(face.faceHash);
      }
      if (hashes.size !== value.additionalFaces.length + 1) {
        throw new Error('Direct-edit face removal names a face twice.');
      }
      return;
    }
    case 'offset-faces': {
      assertOffsetFaceSnapshot(value, 'face 1');
      assertDirectEditParam(value.offset, 'offset');
      if (
        !Array.isArray(value.additionalFaces) ||
        value.additionalFaces.length === 0
      ) {
        throw new Error(
          'Direct-edit face set offset needs at least two faces.'
        );
      }
      if (value.additionalFaces.length + 1 > MAX_REMOVED_FACES) {
        throw new Error(
          `Direct-edit face set offset takes at most ${MAX_REMOVED_FACES} faces.`
        );
      }
      const hashes = new Set<unknown>([value.faceHash]);
      for (const [index, entry] of (
        value.additionalFaces as unknown[]
      ).entries()) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`Direct-edit face ${index + 2} is invalid.`);
        }
        const face = entry as Record<string, unknown>;
        if (
          typeof face.faceHash !== 'number' ||
          !Number.isSafeInteger(face.faceHash)
        ) {
          throw new Error('Direct-edit face hash must be a safe integer.');
        }
        assertOffsetFaceSnapshot(face, `face ${index + 2}`);
        hashes.add(face.faceHash);
      }
      if (hashes.size !== value.additionalFaces.length + 1) {
        throw new Error('Direct-edit face set offset names a face twice.');
      }
      return;
    }
    case 'edit-feature':
      assertEditFeature(value);
      return;
    default:
      throw new Error('Direct-edit operation kind is not supported.');
  }
}

const IMPORTED_FEATURE_KINDS: ReadonlySet<unknown> =
  new Set<ImportedFeatureKind>([
    'fillet',
    'chamfer',
    'through_hole',
    'blind_hole',
    'counterbore',
    'countersink',
    'boss',
    'pocket',
    'through_slot',
    'pad',
    'faces'
  ]);

const IMPORTED_FEATURE_PARAMETERS: ReadonlySet<unknown> =
  new Set<ImportedFeatureParameterName>([
    'radius',
    'distance',
    'depth',
    'height',
    'width',
    'length',
    'stage_radius',
    'stage_depth'
  ]);

/** Most dimensions one feature reading carries (a deep stepped hole). */
const MAX_FEATURE_PARAMETERS = 64;

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A parameter name with the stage it needs: staged names take one, others none. */
function assertFeatureParameterName(
  name: unknown,
  stage: unknown,
  label: string
): void {
  if (!IMPORTED_FEATURE_PARAMETERS.has(name)) {
    throw new Error(`Direct-edit feature ${label} names an unknown dimension.`);
  }
  const staged = name === 'stage_radius' || name === 'stage_depth';
  if (staged) {
    if (
      typeof stage !== 'number' ||
      !Number.isSafeInteger(stage) ||
      stage < 0
    ) {
      throw new Error(`Direct-edit feature ${label} needs a stage index.`);
    }
  } else if (stage !== undefined) {
    throw new Error(`Direct-edit feature ${label} takes no stage.`);
  }
}

function assertEditFeature(value: Record<string, unknown>): void {
  const expect = plainRecord(value.expect);
  if (!expect || !IMPORTED_FEATURE_KINDS.has(expect.featureKind)) {
    throw new Error('Direct-edit feature expectation is invalid.');
  }
  if (
    !Array.isArray(expect.parameters) ||
    expect.parameters.length > MAX_FEATURE_PARAMETERS
  ) {
    throw new Error('Direct-edit feature dimensions are invalid.');
  }
  for (const [index, entry] of (expect.parameters as unknown[]).entries()) {
    const parameter = plainRecord(entry);
    if (!parameter) {
      throw new Error(`Direct-edit feature dimension ${index + 1} is invalid.`);
    }
    assertFeatureParameterName(
      parameter.name,
      parameter.stage,
      `dimension ${index + 1}`
    );
    assertFiniteDirectEditNumber(parameter.value, `dimension ${index + 1}`);
  }
  const edit = plainRecord(value.edit);
  if (edit?.kind === 'delete') {
    if (Object.keys(edit).length !== 1) {
      throw new Error('Direct-edit feature delete takes no other fields.');
    }
    return;
  }
  if (edit?.kind !== 'set-parameter') {
    throw new Error('Direct-edit feature edit is invalid.');
  }
  assertFeatureParameterName(edit.parameter, edit.stage, 'edit');
  assertDirectEditParam(edit.value, 'feature dimension');
  // The kernel refuses a dimension the reading does not carry; checking
  // here keeps a corrupt document from reaching it.
  const carried = (expect.parameters as Record<string, unknown>[]).some(
    (parameter) =>
      parameter.name === edit.parameter && parameter.stage === edit.stage
  );
  if (!carried) {
    throw new Error(
      'Direct-edit feature edit names a dimension the feature does not have.'
    );
  }
}
