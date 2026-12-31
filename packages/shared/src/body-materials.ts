import type { BodyId } from './index';
import { isReservedRecordKey } from './document-validation';
import {
  massDensitySelectionError,
  type MassDensitySelection
} from './mass-density';

/**
 * F02 body materials (schema v176): what each body is made of, by body id.
 * A mass is read through them and nothing else is: no rebuild reads them.
 *
 * A body listed here has that material; `unit` says it has none even though
 * the body it was made from has one. A body absent here takes the material
 * of the body it was made from, so a part keeps its material as features
 * remake it under new ids (`bodyMaterialReader` in document-core).
 */
export type BodyMaterials = Partial<Record<BodyId, MassDensitySelection>>;

const MAX_BODY_ID_LENGTH = 128;

/** The most bodies the section, and so one change, can name. */
export const MAX_BODY_MATERIALS = 10_000;

/** Whether the section can hold an entry for `value`; a change asks it too. */
function namesBody(value: unknown): value is BodyId {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_BODY_ID_LENGTH &&
    !isReservedRecordKey(value)
  );
}

/** Why a stored `bodyMaterials` section cannot be kept, or null. */
export function bodyMaterialsError(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return 'The body materials are not a list by body.';
  const entries = Object.entries(value);
  if (entries.length > MAX_BODY_MATERIALS)
    return `A project holds the material of at most ${MAX_BODY_MATERIALS} bodies.`;
  for (const [bodyId, material] of entries) {
    if (!namesBody(bodyId)) return 'A body material names no body.';
    const error = massDensitySelectionError(material);
    if (error) return `Body ${bodyId} ${error}`;
  }
  return null;
}

/** The `bodyMaterial.set` payload: what every listed body is made of. */
export interface BodyMaterialSetInput {
  bodyIds: BodyId[];
  /** `unit` clears the material: the bodies are then made of none. */
  material: MassDensitySelection;
}

/** Why a `bodyMaterial.set` payload cannot be applied, or null. */
export function bodyMaterialPayloadProblem(value: unknown): string | null {
  const payload = value as Partial<BodyMaterialSetInput> | null | undefined;
  if (typeof payload !== 'object' || payload === null)
    return 'A body material change is malformed.';
  if (
    !Array.isArray(payload.bodyIds) ||
    payload.bodyIds.length === 0 ||
    payload.bodyIds.length > MAX_BODY_MATERIALS ||
    !payload.bodyIds.every(namesBody)
  )
    return 'A body material change names no body.';
  const error = massDensitySelectionError(payload.material);
  return error ? `The change ${error}` : null;
}
