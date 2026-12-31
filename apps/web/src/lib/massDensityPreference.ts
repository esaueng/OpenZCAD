import {
  normalizeMassDensitySelection,
  UNIT_MASS_DENSITY_SELECTION,
  type MassDensitySelection,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * The one material a project was read with before schema v176, remembered in
 * this browser. A body's material is document content now (F02,
 * `bodyMaterials`), so nothing here is written any more: the remembered
 * choice still shows while the document holds no body's material at all
 * (`unrecordedBodyMaterial`), and the first material chosen in the project
 * drops it (`forgetMassDensitySelection`).
 */

export const MASS_DENSITY_STORAGE_KEY = 'openzcad-mass-density:v1';

const STORAGE_VERSION = 1;

interface StoredMassDensity {
  version: typeof STORAGE_VERSION;
  selections: Record<string, MassDensitySelection>;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function emptyStored(): StoredMassDensity {
  return { version: STORAGE_VERSION, selections: {} };
}

function readStored(storage: StorageLike | null): StoredMassDensity {
  if (!storage) {
    return emptyStored();
  }
  try {
    const raw = storage.getItem(MASS_DENSITY_STORAGE_KEY);
    if (!raw) {
      return emptyStored();
    }
    const parsed = JSON.parse(raw) as Partial<StoredMassDensity>;
    if (
      parsed.version !== STORAGE_VERSION ||
      !parsed.selections ||
      typeof parsed.selections !== 'object'
    ) {
      return emptyStored();
    }
    const selections: Record<string, MassDensitySelection> = {};
    for (const [projectId, selection] of Object.entries(parsed.selections)) {
      if (projectId) {
        selections[projectId] = normalizeMassDensitySelection(selection);
      }
    }
    return { version: STORAGE_VERSION, selections };
  } catch {
    return emptyStored();
  }
}

function writeStored(
  stored: StoredMassDensity,
  storage: StorageLike | null
): void {
  try {
    storage?.setItem(MASS_DENSITY_STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Storage refused: the entry stays, and the document's materials still win.
  }
}

/** The remembered density choice for a project, or unit density when none. */
export function loadMassDensitySelection(
  projectId: string,
  storage: StorageLike | null = defaultStorage()
): MassDensitySelection {
  return (
    readStored(storage).selections[projectId] ?? UNIT_MASS_DENSITY_SELECTION
  );
}

/**
 * What a body the document says nothing about is read with: the remembered
 * choice while the document holds no body's material at all, and unit
 * density once it holds any. Set on another device, that one may not have
 * dropped the choice here.
 */
export function unrecordedBodyMaterial(
  document: Pick<ProjectDocument, 'projectId' | 'bodyMaterials'>
): MassDensitySelection {
  return document.bodyMaterials
    ? UNIT_MASS_DENSITY_SELECTION
    : loadMassDensitySelection(document.projectId);
}

/** Drops the remembered choice: the project's materials are its document's. */
export function forgetMassDensitySelection(
  projectId: string,
  storage: StorageLike | null = defaultStorage()
): void {
  const stored = readStored(storage);
  if (!(projectId in stored.selections)) return;
  delete stored.selections[projectId];
  writeStored(stored, storage);
}
