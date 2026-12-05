/** Largest accepted source import; archived-source metadata uses this limit too. */
export const MAX_SOURCE_IMPORT_BYTES = 128 * 1024 * 1024;

/** Above this count, imported meshes replay directly as references. */
export const MAX_MESH_SOLID_CONVERSION_TRIANGLES = 200_000;

/** Bounds main-thread body, history and command construction for one STEP import. */
export const MAX_STEP_IMPORT_BODIES = 10_000;

/** Feature metadata explains why an ordinary STEP import fell back to flat solids. */
export const STEP_STRUCTURE_REFUSAL_KEY = 'stepStructureRefusal';

/** Feature metadata groups structure-refusal advisories from one import run. */
export const STEP_STRUCTURE_IMPORT_ID_KEY = 'stepStructureImportId';

export function assertStepImportBodyBudget(count: number): void {
  if (count > MAX_STEP_IMPORT_BODIES)
    throw new Error(
      `STEP import is limited to ${MAX_STEP_IMPORT_BODIES} bodies per file.`
    );
}

/** GLB geometry lives in the binary chunk. Leave 16 MiB for scene metadata. */
export const MAX_GLB_JSON_BYTES = MAX_SOURCE_IMPORT_BYTES / 8;
