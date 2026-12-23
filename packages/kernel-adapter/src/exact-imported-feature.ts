/**
 * Remus's feature model on imported bodies: `featureAt` reads the feature a
 * face belongs to (a fillet, chamfer, hole, boss, pocket, slot or pad, with
 * its dimensions) from exact topology alone, and `editFeature` deletes it or
 * changes one dimension. The `edit-feature` direct edit records the reading
 * it was made against, and the kernel refuses the replay (`feature:stale`)
 * when the rebuilt body no longer reads that way.
 *
 * Both bindings arrived in Remus 2026.3.31. They are reached through a
 * `typeof` check so a build pinned to an older kernel refuses by name
 * instead of failing to load.
 */
import { resolveParamValue } from '@openzcad/document-core';
import type {
  DirectEditOperation,
  ImportedFeatureKind,
  ImportedFeatureParameterName,
  ImportedFeatureParameterValue,
  ImportedFeatureReading
} from '@openzcad/shared';
import { KernelRefusal, type KernelRefusalCategory } from './kernel-refusal';
import { resizeBlendRefusalOf } from './exact-resize-blend-refusal';
import type { RemusKernel } from './remus-runtime';

type FeatureAtBinding = (solid: number, face: number) => string;
type EditFeatureBinding = (solid: number, specJson: string) => string;

/** What the kernel's `featureAt` returns, as far as OpenZCAD reads it. */
interface KernelFeatureReading {
  kind: ImportedFeatureKind;
  faces: number[];
  parameters: {
    name: ImportedFeatureParameterName;
    stage?: number;
    value: number;
    editable: boolean;
    reason?: string;
  }[];
  deletable: boolean;
  notDeletableReason?: string;
  quality:
    | { kind: 'exact' }
    | {
        kind: 'approximate';
        maxDeviation: number;
        tier: 'recognized' | 'approximate';
      };
  volume: number;
  detail?: {
    declines?: { recognizer?: unknown; reason?: unknown }[];
  };
}

const RECOGNIZERS: ReadonlySet<unknown> = new Set([
  'blend',
  'axial',
  'prismatic'
]);

const FEATURE_KINDS: ReadonlySet<string> = new Set<ImportedFeatureKind>([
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

const PARAMETER_NAMES: ReadonlySet<string> =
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

/** The kernel's refusal codes for the feature model and the delete it runs. */
const FEATURE_REFUSAL_CATEGORIES: Readonly<
  Record<string, KernelRefusalCategory>
> = {
  'feature:foreign_face': 'invalid_input',
  'feature:stale': 'invalid_input',
  'feature:unknown_parameter': 'invalid_input',
  'feature:invalid_value': 'invalid_input',
  'feature:collision': 'invalid_input',
  'feature:not_editable': 'unsupported',
  'feature:not_deletable': 'unsupported',
  'feature:unsupported_edit': 'unsupported',
  'feature:check_failed': 'quality_refused',
  'delete_faces:invalid_selection': 'invalid_input',
  'delete_faces:ambiguous_closure': 'unsupported',
  'delete_faces:unsupported_neighbour': 'unsupported',
  'delete_faces:blend_consumed_face': 'unsupported',
  'delete_faces:check_failed': 'quality_refused',
  'delete_faces:witness_disagrees': 'quality_refused'
};

/**
 * A typed refusal for an error the feature model threw (`"<code>:
 * <message>"`, where the code itself may hold a colon), or `null`.
 */
export function importedFeatureRefusalOf(error: unknown): KernelRefusal | null {
  if (!(error instanceof Error) || error instanceof KernelRefusal) {
    return null;
  }
  const message = error.message.trim();
  const prefix = message.match(/^((?:feature|delete_faces):[a-z_]+): /);
  if (!prefix) return resizeBlendRefusalOf(error);
  const code = prefix[1]!;
  const category = FEATURE_REFUSAL_CATEGORIES[code];
  if (!category) return null;
  const detail = message.slice(prefix[0].length).trim();
  return new KernelRefusal({
    family: 'direct-edit',
    category,
    kernelCode: code,
    kernelMessage: detail,
    message: featureRefusalSentence(code, detail),
    reason: detail,
    cause: error
  });
}

function featureRefusalSentence(code: string, detail: string): string {
  switch (code) {
    case 'feature:stale':
      return `The selected face no longer reads as the feature this edit was made on (${detail}). Select the feature again.`;
    case 'feature:collision':
      return `The feature would run into the rest of the part: ${detail}.`;
    case 'feature:not_deletable':
      return `This feature cannot be deleted: ${detail}.`;
    case 'feature:not_editable':
      return `That dimension cannot be changed: ${detail}.`;
    default:
      return `The feature edit was refused: ${detail}.`;
  }
}

function binding<T>(kernel: RemusKernel, name: string): T | undefined {
  const value = (kernel as unknown as Record<string, unknown>)[name];
  if (typeof value !== 'function') return undefined;
  const bound: unknown = value.bind(kernel);
  return bound as T;
}

/** Whether the loaded kernel has the feature model's bindings. */
export function kernelReadsFeatures(kernel: RemusKernel): boolean {
  return (
    binding<FeatureAtBinding>(kernel, 'featureAt') !== undefined &&
    binding<EditFeatureBinding>(kernel, 'editFeature') !== undefined
  );
}

function parseReading(raw: string): KernelFeatureReading {
  const value = JSON.parse(raw) as KernelFeatureReading;
  if (
    !value ||
    typeof value !== 'object' ||
    !FEATURE_KINDS.has(value.kind) ||
    !Array.isArray(value.parameters) ||
    !Array.isArray(value.faces) ||
    !value.quality
  ) {
    throw new Error('The kernel returned an unreadable feature reading.');
  }
  for (const parameter of value.parameters) {
    if (
      !PARAMETER_NAMES.has(parameter.name) ||
      typeof parameter.value !== 'number' ||
      !Number.isFinite(parameter.value)
    ) {
      throw new Error('The kernel returned an unreadable feature dimension.');
    }
  }
  return value;
}

/**
 * The feature the kernel reads at `face` of `solid`, for display: kind,
 * dimensions with their editability, deletability and quality. Dimensions
 * are in the body's units (document units). Throws a typed refusal when
 * the kernel refuses the reading.
 */
export function readImportedFeature(
  kernel: RemusKernel,
  solid: number,
  face: number
): ImportedFeatureReading {
  const featureAt = binding<FeatureAtBinding>(kernel, 'featureAt');
  if (!featureAt) {
    return {
      kind: 'unavailable',
      message: 'This kernel build cannot read features of imported bodies.'
    };
  }
  let reading: KernelFeatureReading;
  try {
    reading = parseReading(featureAt(solid, face));
  } catch (error) {
    throw importedFeatureRefusalOf(error) ?? error;
  }
  const parameters = reading.parameters.map((parameter) => ({
    name: parameter.name,
    ...(parameter.stage === undefined ? {} : { stage: parameter.stage }),
    value: parameter.value,
    editable: parameter.editable,
    ...(parameter.reason === undefined ? {} : { reason: parameter.reason })
  }));
  return {
    kind: 'read',
    featureKind: reading.kind,
    faceCount: reading.faces.length,
    parameters,
    deletable: reading.deletable,
    ...(reading.notDeletableReason === undefined
      ? {}
      : { notDeletableReason: reading.notDeletableReason }),
    quality:
      reading.quality.kind === 'exact'
        ? { kind: 'exact' }
        : {
            kind: 'approximate',
            maxDeviation: reading.quality.maxDeviation,
            tier: reading.quality.tier
          },
    volume: reading.volume,
    ...(reading.kind === 'faces' ? { declines: declinesOf(reading) } : {}),
    expect: {
      featureKind: reading.kind,
      parameters: parameters.map(
        ({ name, stage, value }): ImportedFeatureParameterValue => ({
          name,
          ...(stage === undefined ? {} : { stage }),
          value
        })
      )
    }
  };
}

function declinesOf(
  reading: KernelFeatureReading
): NonNullable<Extract<ImportedFeatureReading, { kind: 'read' }>['declines']> {
  const declines = reading.detail?.declines;
  if (!Array.isArray(declines)) return [];
  return declines.flatMap((decline) =>
    RECOGNIZERS.has(decline.recognizer) && typeof decline.reason === 'string'
      ? [
          {
            recognizer: decline.recognizer as 'blend' | 'axial' | 'prismatic',
            reason: decline.reason
          }
        ]
      : []
  );
}

/**
 * Run an `edit-feature` direct edit on `solid` at its resolved `face`:
 * the kernel reads the feature again, refuses it if it no longer matches
 * the recorded expectation, and checks its own result (strict validation,
 * a closed mesh, the volume changed by exactly the feature's). A dimension
 * set to the value it has keeps the input solid. A fitted blend resize also
 * identifies the journal entry and the source patches it replaced.
 */
export function editImportedFeature(
  kernel: RemusKernel,
  solid: number,
  face: number,
  operation: Extract<DirectEditOperation, { kind: 'edit-feature' }>,
  scope: Record<string, number>
): { solid: number; fittedBand?: { op: number; sources: number[] } } {
  const editFeature = binding<EditFeatureBinding>(kernel, 'editFeature');
  if (!editFeature) {
    throw new Error(
      'This kernel build cannot edit features of imported bodies. Update OpenZCAD to replay this edit.'
    );
  }
  const { edit, expect } = operation;
  let kernelEdit: Record<string, unknown>;
  let unchanged = false;
  if (edit.kind === 'delete') {
    kernelEdit = { kind: 'delete' };
  } else {
    const value = resolveParamValue(edit.value, scope, 'feature dimension');
    const current = expect.parameters.find(
      (parameter) =>
        parameter.name === edit.parameter && parameter.stage === edit.stage
    );
    unchanged = current !== undefined && current.value === value;
    kernelEdit = {
      kind: 'set_parameter',
      parameter: edit.parameter,
      ...(edit.stage === undefined ? {} : { stage: edit.stage }),
      value
    };
  }
  const spec = {
    face,
    expect: {
      kind: expect.featureKind,
      parameters: expect.parameters.map(({ name, stage, value }) => ({
        name,
        ...(stage === undefined ? {} : { stage }),
        value
      }))
    },
    edit: kernelEdit
  };
  let raw: string;
  try {
    raw = editFeature(solid, JSON.stringify(spec));
  } catch (error) {
    const refusal = importedFeatureRefusalOf(error);
    // A dimension set to the size the reading already has is no edit. The
    // kernel checks the reading before it refuses the value as unchanged,
    // so a stale reading still refuses as stale.
    if (unchanged && refusal?.kernelCode === 'feature:invalid_value') {
      return { solid };
    }
    throw refusal ?? error;
  }
  const result = JSON.parse(raw) as {
    solid?: unknown;
    op?: number;
    route?: string;
    quality?: { kind?: string; sources?: number[] };
  };
  if (typeof result.solid !== 'number') {
    throw new Error('The kernel returned no solid for the feature edit.');
  }
  const { op, quality } = result;
  if (
    expect.featureKind === 'fillet' &&
    edit.kind === 'set-parameter' &&
    edit.parameter === 'radius' &&
    result.route === 'resize_blend' &&
    typeof op === 'number' &&
    Number.isSafeInteger(op) &&
    op >= 0 &&
    quality?.kind === 'approximate' &&
    Array.isArray(quality.sources) &&
    quality.sources.includes(face)
  ) {
    return {
      solid: result.solid,
      fittedBand: { op, sources: quality.sources }
    };
  }
  return { solid: result.solid };
}

/**
 * The reading of a face the feature model refused or could not read, with
 * the kernel's own code and message when it refused.
 */
export function unavailableFeatureReading(
  error: unknown
): ImportedFeatureReading {
  const refusal =
    error instanceof KernelRefusal ? error : importedFeatureRefusalOf(error);
  if (refusal) {
    return {
      kind: 'unavailable',
      message: refusal.kernelMessage,
      kernelCode: refusal.kernelCode
    };
  }
  return {
    kind: 'unavailable',
    message:
      error instanceof Error
        ? error.message
        : 'The kernel could not read this feature.'
  };
}
