import type { BodyId, Brand, Vector3 } from './index';
import {
  drawingFaceRefError,
  type DrawingFaceRef
} from './drawing-annotations';

/**
 * L16 slice C (schema v178): simulation studies. A study says how one part
 * is held and loaded; the material is the body's own (F02) and is never
 * copied in here. Meshes and results are derived and are never stored.
 *
 * A study keeps its part, so it follows it through later steps that remake
 * the body (`simulationStudyBody` in document-core). Each support and load
 * names faces of that part by ADR-013 lineage, then ADR-011 hash. A face that
 * no longer resolves to exactly one face leaves its item broken until it is
 * picked again or deleted; nothing rebinds to a nearby face.
 *
 * Every number is in the unit its name says, whatever unit the document
 * stores lengths in. Directions are along the model's axes.
 */

export type SimulationStudyId = Brand<string, 'SimulationStudyId'>;
export type StudyItemId = Brand<string, 'StudyItemId'>;

export const SIMULATION_STUDY_ID_PREFIX = 'study_';
export const STUDY_ITEM_ID_PREFIX = 'item_';

export function createSimulationStudyId(): SimulationStudyId {
  return `${SIMULATION_STUDY_ID_PREFIX}${crypto.randomUUID()}` as SimulationStudyId;
}

export function createStudyItemId(): StudyItemId {
  return `${STUDY_ITEM_ID_PREFIX}${crypto.randomUUID()}` as StudyItemId;
}

/** A face of the study's part. The study names the body, so this does not. */
export type StudyFaceRef = Omit<DrawingFaceRef, 'bodyId'>;

export const STUDY_AXES = ['x', 'y', 'z'] as const;
export type StudyAxis = (typeof STUDY_AXES)[number];

interface StudyFaceItem {
  itemId: StudyItemId;
  /** At least one; the item acts on all of them. */
  faces: StudyFaceRef[];
}

export type StudySupport =
  /** Holds the faces still: in every direction, or only in those listed. */
  | (StudyFaceItem & { kind: 'fixed'; directions?: StudyAxis[] })
  /** Flat faces slide in their own plane and do not leave it. */
  | (StudyFaceItem & { kind: 'sliding' })
  /** Moves the faces by a distance along an axis; free in the other two. */
  | (StudyFaceItem & {
      kind: 'displacement';
      direction: StudyAxis;
      distanceMm: number;
    });

export type StudyLoad =
  /** One force in total, spread over the area of all its faces. */
  | (StudyFaceItem & { kind: 'force'; forceN: Vector3 })
  /** At right angles to the faces: above 0 pushes in, below 0 pulls. */
  | (StudyFaceItem & { kind: 'pressure'; pressureMPa: number })
  /** The part's own weight, along `direction`. */
  | { itemId: StudyItemId; kind: 'weight'; direction: Vector3 };

export interface SimulationStudy {
  studyId: SimulationStudyId;
  name: string;
  type: 'static';
  /** The part's first body: see `simulationStudyBody`. */
  bodyId: BodyId;
  supports: StudySupport[];
  loads: StudyLoad[];
  /** Absent: the app picks the element size. */
  elementSizeMm?: number;
}

/** The document's studies; stored absent rather than empty. */
export interface SimulationStudySet {
  studies: SimulationStudy[];
}

export const MAX_SIMULATION_STUDIES = 50;
export const MAX_STUDY_ITEMS = 50;
export const MAX_STUDY_FACES = 200;
export const MAX_SIMULATION_STUDY_NAME_LENGTH = 80;
/** Far past any part; catches a slip of units. */
const MAX_FORCE_N = 1e12;
const MAX_PRESSURE_MPA = 1e6;
const MAX_LENGTH_MM = 1e6;

const STUDY_KEYS = [
  'studyId',
  'name',
  'type',
  'bodyId',
  'supports',
  'loads',
  'elementSizeMm'
];
/** A stored face name whole: what else it carried would not be a name. */
const REFERENCE_KEYS = [
  'kind',
  'producingFeatureId',
  'lineageName',
  'currentHash',
  'witnessVersion',
  'witness'
];
const WITNESS_KEYS = [
  'surfaceType',
  'perimeter',
  'centroid',
  'analytic',
  'closure'
];
const ANALYTIC_KEYS: Readonly<Record<string, readonly string[]>> = {
  none: ['kind'],
  plane: ['kind', 'normal', 'offset'],
  cylinder: ['kind', 'axis', 'axisFoot', 'radius']
};
const ITEM_KEYS: Readonly<
  Record<'supports' | 'loads', Readonly<Record<string, readonly string[]>>>
> = {
  supports: {
    fixed: ['faces', 'directions'],
    sliding: ['faces'],
    displacement: ['faces', 'direction', 'distanceMm']
  },
  loads: {
    force: ['faces', 'forceN'],
    pressure: ['faces', 'pressureMPa'],
    weight: ['direction']
  }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown, prefix: string): value is string {
  return (
    typeof value === 'string' &&
    value.length > prefix.length &&
    value.length <= 64 &&
    value.startsWith(prefix)
  );
}

function isWithin(value: unknown, limit: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= limit
  );
}

function isAxis(value: unknown): value is StudyAxis {
  return STUDY_AXES.includes(value as StudyAxis);
}

/** Three numbers, not all zero: a zero vector has no direction. */
function isVector(value: unknown, limit: number): value is Vector3 {
  return (
    isRecord(value) &&
    Object.keys(value).length === 3 &&
    STUDY_AXES.every((axis) => isWithin(value[axis], limit)) &&
    STUDY_AXES.some((axis) => value[axis] !== 0)
  );
}

export function isSimulationStudyName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    value !== '' &&
    value.length <= MAX_SIMULATION_STUDY_NAME_LENGTH &&
    // One line, and nothing that hides in a list.
    !/\p{Cc}|\p{Zl}|\p{Zp}/u.test(value)
  );
}

/** One text per stored face: the name when it has one, else its hash. */
export function studyFaceKey(face: StudyFaceRef): string {
  return face.reference
    ? `${face.reference.producingFeatureId} ${face.reference.lineageName}`
    : String(face.hash);
}

function hasOnly(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

/**
 * Why `face` cannot be stored in a study, or null. Stricter than a drawing's
 * reference: a field nobody knows is refused at every depth, so nothing
 * derived can ride into the document on a face.
 */
export function studyFaceRefError(face: unknown): string | null {
  if (!isRecord(face)) return 'names no face';
  if (!hasOnly(face, ['hash', 'reference']))
    return 'has a face with unknown fields';
  const ref = face as unknown as StudyFaceRef;
  // The study names the body, so the face is judged as one on it.
  const error = drawingFaceRefError({ ...ref, bodyId: 'body' as BodyId });
  if (error || !ref.reference) return error;
  const { witness } = ref.reference;
  return hasOnly(ref.reference, REFERENCE_KEYS) &&
    hasOnly(witness, WITNESS_KEYS) &&
    hasOnly(witness.closure, ['u', 'v']) &&
    hasOnly(witness.analytic, ANALYTIC_KEYS[witness.analytic.kind] ?? [])
    ? null
    : 'has a face with unknown fields';
}

function facesError(value: unknown, where: string): string | null {
  if (!Array.isArray(value) || value.length === 0)
    return `${where} names no face.`;
  if (value.length > MAX_STUDY_FACES)
    return `${where} acts on at most ${MAX_STUDY_FACES} faces.`;
  const keys = new Set<string>();
  for (const face of value as unknown[]) {
    const error = studyFaceRefError(face);
    if (error) return `${where} ${error}.`;
    const key = studyFaceKey(face as StudyFaceRef);
    if (keys.has(key)) return `${where} names a face twice.`;
    keys.add(key);
  }
  return null;
}

function itemError(
  value: unknown,
  list: 'supports' | 'loads',
  where: string
): string | null {
  if (!isRecord(value)) return `${where} is not a record.`;
  if (!isId(value.itemId, STUDY_ITEM_ID_PREFIX))
    return `${where} has an invalid id.`;
  const kinds = ITEM_KEYS[list];
  const keys =
    typeof value.kind === 'string' && Object.hasOwn(kinds, value.kind)
      ? kinds[value.kind]
      : undefined;
  if (!keys) return `${where} is of an unknown kind.`;
  const extra = Object.keys(value).find(
    (key) => key !== 'itemId' && key !== 'kind' && !keys.includes(key)
  );
  if (extra !== undefined) return `${where} has no ${extra}.`;
  if (keys.includes('faces')) {
    const error = facesError(value.faces, where);
    if (error) return error;
  }
  switch (value.kind) {
    case 'fixed':
      return value.directions === undefined ||
        (Array.isArray(value.directions) &&
          value.directions.length > 0 &&
          // All three is stored as absent, so one setting has one text.
          value.directions.length < STUDY_AXES.length &&
          value.directions.every(isAxis) &&
          new Set(value.directions).size === value.directions.length)
        ? null
        : `${where} has invalid directions.`;
    case 'displacement':
      if (!isAxis(value.direction)) return `${where} has no direction.`;
      return isWithin(value.distanceMm, MAX_LENGTH_MM)
        ? null
        : `${where} has an invalid distance.`;
    case 'force':
      return isVector(value.forceN, MAX_FORCE_N)
        ? null
        : `${where} has no valid force.`;
    case 'pressure':
      return isWithin(value.pressureMPa, MAX_PRESSURE_MPA) &&
        value.pressureMPa !== 0
        ? null
        : `${where} has no valid pressure.`;
    case 'weight':
      return isVector(value.direction, 1)
        ? null
        : `${where} has no valid direction.`;
    default:
      return null;
  }
}

/** Why `value` is not a stored study, or null. */
export function simulationStudyError(
  value: unknown,
  where = 'The study'
): string | null {
  if (!isRecord(value)) return `${where} is not a record.`;
  if (!isId(value.studyId, SIMULATION_STUDY_ID_PREFIX))
    return `${where} has an invalid id.`;
  const extra = Object.keys(value).find((key) => !STUDY_KEYS.includes(key));
  if (extra !== undefined) return `${where} has no ${extra}.`;
  if (!isSimulationStudyName(value.name))
    return `${where} needs a name of one line, ${MAX_SIMULATION_STUDY_NAME_LENGTH} characters or fewer.`;
  if (value.type !== 'static') return `${where} is of an unknown type.`;
  if (
    typeof value.bodyId !== 'string' ||
    value.bodyId === '' ||
    value.bodyId.length > 128
  )
    return `${where} names no body.`;
  if (
    value.elementSizeMm !== undefined &&
    !(isWithin(value.elementSizeMm, MAX_LENGTH_MM) && value.elementSizeMm > 0)
  )
    return `${where} has an invalid element size.`;
  const ids = new Set<string>();
  for (const list of ['supports', 'loads'] as const) {
    const items = value[list];
    if (!Array.isArray(items)) return `${where} has no list of ${list}.`;
    if (items.length > MAX_STUDY_ITEMS)
      return `${where} holds at most ${MAX_STUDY_ITEMS} ${list}.`;
    for (const [index, item] of items.entries()) {
      const name = `${list === 'supports' ? 'Support' : 'Load'} ${index + 1}`;
      const error = itemError(item, list, name);
      if (error) return error;
      const { itemId } = item as StudySupport | StudyLoad;
      if (ids.has(itemId)) return `${name} repeats the id ${itemId}.`;
      ids.add(itemId);
    }
  }
  if (
    (value.loads as StudyLoad[]).filter((load) => load.kind === 'weight')
      .length > 1
  )
    return `${where} adds the part's own weight twice.`;
  return null;
}

/** Why `value` is not a valid study section, or null. */
export function simulationStudySetError(value: unknown): string | null {
  if (!isRecord(value) || !Array.isArray(value.studies))
    return 'The simulation section is not a list of studies.';
  if (Object.keys(value).length !== 1)
    return 'The simulation section holds only its studies.';
  if (value.studies.length === 0)
    return 'An empty simulation section is stored as absent.';
  if (value.studies.length > MAX_SIMULATION_STUDIES)
    return `A project holds at most ${MAX_SIMULATION_STUDIES} studies.`;
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const [index, entry] of value.studies.entries()) {
    const error = simulationStudyError(entry, `Study ${index + 1}`);
    if (error) return error;
    const study = entry as SimulationStudy;
    if (ids.has(study.studyId))
      return `Study ${study.studyId} is listed twice.`;
    ids.add(study.studyId);
    if (names.has(study.name))
      return `A study is already named "${study.name}".`;
    names.add(study.name);
  }
  return null;
}

/** Fails closed on a malformed study section; absent is valid. */
export function assertSimulationStudySet(value: unknown): void {
  if (value === undefined) return;
  const error = simulationStudySetError(value);
  if (error) throw new Error(error);
}
