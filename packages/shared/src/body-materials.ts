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

/** Why a stored `bodyMaterials` section cannot be kept, or null. */
export function bodyMaterialsError(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return 'The body materials are not a list by body.';
  for (const [bodyId, material] of Object.entries(value)) {
    if (
      !bodyId ||
      bodyId.length > MAX_BODY_ID_LENGTH ||
      isReservedRecordKey(bodyId)
    )
      return 'A body material names no body.';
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

export const MAX_BODY_MATERIAL_TARGETS = 10_000;

/** Why a `bodyMaterial.set` payload cannot be applied, or null. */
export function bodyMaterialPayloadProblem(value: unknown): string | null {
  const payload = value as Partial<BodyMaterialSetInput> | null | undefined;
  if (typeof payload !== 'object' || payload === null)
    return 'A body material change is malformed.';
  if (
    !Array.isArray(payload.bodyIds) ||
    payload.bodyIds.length === 0 ||
    payload.bodyIds.length > MAX_BODY_MATERIAL_TARGETS ||
    payload.bodyIds.some((bodyId) => typeof bodyId !== 'string' || !bodyId)
  )
    return 'A body material change names no body.';
  const error = massDensitySelectionError(payload.material);
  return error ? `The change ${error}` : null;
}
