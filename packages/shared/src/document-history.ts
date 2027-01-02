import type { ProjectDocument, UserId } from './index';
import { drawingSetError } from './drawings';
import { objectFolderSetError } from './object-folders';
import { printClearanceError } from './print-clearance';
import { displayUnitsError } from './display-units';
import { assemblySetError } from './assembly';
import { configurationSetError } from './configurations';
import { bodyMaterialsError } from './body-materials';
import { modelPmiSetError } from './model-pmi';
import { simulationStudySetError } from './simulation-study';
import {
  documentFeatureKinds,
  historyChangeIdentifierError,
  isReservedRecordKey,
  nodeIdentityError,
  nodeMapKeyError,
  type FeatureKinds
} from './document-validation';
import {
  referenceImageSetError,
  type ReferenceImage
} from './reference-images';

export const MAX_UNDO_STEPS = 100;
export const MAX_UNDO_BYTES = 8_000_000;
export const MAX_HISTORY_COMMAND_KINDS = 100;
export const HISTORY_FIELDS = [
  'rootNodeId',
  'rootAssemblyId',
  'activePartId',
  'name',
  'units',
  'nodes',
  'featureOrder',
  'bodyOrder',
  'sketchOrder',
  'parameterOrder',
  'commandLog',
  'assets',
  'shaprImports',
  'shaprImportOrder',
  'drawings',
  'objectFolders',
  'referenceImages',
  'assembly',
  'printClearance',
  'configurations',
  'pmi',
  'displayUnits',
  'bodyMaterials',
  'simulation'
] as const;
export type HistoryField = (typeof HISTORY_FIELDS)[number];

/** Exact document values, never executable commands or kernel handles. */
export type DocumentChange =
  | {
      kind: 'value';
      field: HistoryField;
      key?: string;
      before?: unknown;
      after?: unknown;
    }
  | {
      kind: 'splice';
      field: HistoryField;
      index: number;
      before: unknown[];
      after: unknown[];
    };

export interface DocumentHistoryEntry {
  id: string;
  label: string;
  changes: DocumentChange[];
  /**
   * Distinct command kinds the entry applied (e.g. `parameter.set`), in the
   * order first applied. Lets Tweak mode allow undo when the entry touched
   * parameters only. Absent on histories recorded before it existed, and on an
   * entry whose kinds {@link isHistoryCommandKinds} would refuse — treated as
   * unknown, not as parameter-only.
   */
  commandKinds?: string[];
}

export interface DocumentHistory {
  schemaVersion: 1;
  projectId: string;
  actorUserId: UserId;
  entries: DocumentHistoryEntry[];
  cursor: number;
  trimmed: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The one rule for an entry's `commandKinds`, shared by the validator and the
 * writer: a writer that stores a list this refuses makes the whole project
 * unopenable and every account save a 400.
 */
export function isHistoryCommandKinds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_HISTORY_COMMAND_KINDS &&
    value.every((kind) => typeof kind === 'string' && kind.length <= 64)
  );
}

/**
 * F06: the history kind of a sketch write the parameter re-solve stored
 * beside a value edit or row switch. It admits the entry into Tweak's undo,
 * so only the recording `CommandManager` may write it (from a mark that never
 * travels in a payload); history from anywhere else cannot prove it.
 */
export const PARAMETER_RESOLVED_SKETCH_UPDATE_KIND =
  'sketch.object.update.parameter-resolve';

/**
 * History that becomes another owner's, as an imported backup or a copy of
 * a shared project does: a recorded kind that grants Tweak more than the
 * entry's commands can show is read as the plain kind it stands for, so the
 * entry stays Build's. Unchanged when there is none.
 */
export function withUnverifiedHistoryKinds(
  history: DocumentHistory
): DocumentHistory {
  if (
    !history.entries.some((entry) =>
      entry.commandKinds?.includes(PARAMETER_RESOLVED_SKETCH_UPDATE_KIND)
    )
  )
    return history;
  return {
    ...history,
    entries: history.entries.map((entry) =>
      entry.commandKinds?.includes(PARAMETER_RESOLVED_SKETCH_UPDATE_KIND)
        ? {
            ...entry,
            commandKinds: entry.commandKinds.map((kind) =>
              kind === PARAMETER_RESOLVED_SKETCH_UPDATE_KIND
                ? 'sketch.object.update'
                : kind
            )
          }
        : entry
    )
  };
}

/** Validate before traversing data received from disk, a backup, or a peer. */
export function isDocumentHistory(
  value: unknown,
  projectId: string
): value is DocumentHistory {
  if (
    !record(value) ||
    value.schemaVersion !== 1 ||
    value.projectId !== projectId ||
    typeof value.actorUserId !== 'string' ||
    !value.actorUserId ||
    !Array.isArray(value.entries) ||
    value.entries.length > MAX_UNDO_STEPS ||
    !Number.isSafeInteger(value.cursor) ||
    Number(value.cursor) < 0 ||
    Number(value.cursor) > value.entries.length ||
    !Number.isSafeInteger(value.trimmed) ||
    Number(value.trimmed) < 0
  )
    return false;
  const ids = new Set<string>();
  let features: FeatureKinds | undefined;
  for (const entry of value.entries) {
    if (
      !record(entry) ||
      typeof entry.id !== 'string' ||
      !entry.id ||
      ids.has(entry.id) ||
      typeof entry.label !== 'string' ||
      entry.label.length > 256 ||
      !Array.isArray(entry.changes) ||
      entry.changes.length > 100_000 ||
      (entry.commandKinds !== undefined &&
        !isHistoryCommandKinds(entry.commandKinds))
    )
      return false;
    ids.add(entry.id);
    for (const change of entry.changes) {
      if (
        !record(change) ||
        !HISTORY_FIELDS.includes(change.field as HistoryField)
      )
        return false;
      if (change.kind === 'splice') {
        if (
          ![
            'featureOrder',
            'bodyOrder',
            'sketchOrder',
            'parameterOrder',
            'commandLog',
            'shaprImportOrder'
          ].includes(String(change.field)) ||
          !Number.isSafeInteger(change.index) ||
          Number(change.index) < 0 ||
          !Array.isArray(change.before) ||
          !Array.isArray(change.after)
        )
          return false;
      } else if (change.kind === 'value') {
        if (
          change.key !== undefined &&
          (typeof change.key !== 'string' ||
            isReservedRecordKey(change.key) ||
            !['nodes', 'assets', 'shaprImports'].includes(String(change.field)))
        )
          return false;
        // Undo and redo restore a whole node map verbatim as well.
        if (
          change.field === 'nodes' &&
          (change.key === undefined
            ? [change.before, change.after].some(
                (side) => nodeMapKeyError(side) !== null
              )
            : [change.before, change.after].some(
                (side) => record(side) && nodeIdentityError(side) !== null
              ))
        )
          return false;
        if (!Object.hasOwn(change, 'before') && !Object.hasOwn(change, 'after'))
          return false;
        // Undo and redo restore these snapshots verbatim, so a drawing
        // section in history must be as valid as a current one (D01).
        if (
          change.field === 'drawings' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) => side !== undefined && drawingSetError(side) !== null
            ))
        )
          return false;
        // The same holds for the U06 folder section.
        if (
          change.field === 'objectFolders' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) =>
                side !== undefined && objectFolderSetError(side) !== null
            ))
        )
          return false;
        // The same holds for the model's PMI (D07).
        if (
          change.field === 'pmi' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) => side !== undefined && modelPmiSetError(side) !== null
            ))
        )
          return false;
        // The same holds for the L16 simulation studies.
        if (
          change.field === 'simulation' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) =>
                side !== undefined && simulationStudySetError(side) !== null
            ))
        )
          return false;
        // The same holds for reference images (I05).
        if (
          change.field === 'referenceImages' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) =>
                side !== undefined && referenceImageSetError(side) !== null
            ))
        )
          return false;
        // The same holds for the print clearance (L09): one value, no key.
        if (
          change.field === 'printClearance' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) => side !== undefined && printClearanceError(side) !== null
            ))
        )
          return false;
        // The same holds for the I03 display units: one unit, no key.
        if (
          change.field === 'displayUnits' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) => side !== undefined && displayUnitsError(side) !== null
            ))
        )
          return false;
        // The same holds for the F02 body materials.
        if (
          change.field === 'bodyMaterials' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) => side !== undefined && bodyMaterialsError(side) !== null
            ))
        )
          return false;
        // The same holds for the assembly section (AS01).
        if (
          change.field === 'assembly' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) => side !== undefined && assemblySetError(side) !== null
            ))
        )
          return false;
        // The same holds for the F06 configuration table.
        if (
          change.field === 'configurations' &&
          (change.key !== undefined ||
            [change.before, change.after].some(
              (side) =>
                side !== undefined && configurationSetError(side) !== null
            ))
        )
          return false;
      } else return false;
      // Undo and redo publish these values as they are: a root reference,
      // an id list, a node snapshot or a whole map. None may use a reserved
      // name as an id or key; the change's field and key say which it is.
      // A stored feature.update is judged by its feature's kind, which any
      // entry may restore.
      features ??= documentFeatureKinds({ editHistory: value });
      if (historyChangeIdentifierError(change, features) !== null) return false;
    }
  }
  try {
    return (
      new TextEncoder().encode(JSON.stringify(value)).byteLength <=
      MAX_UNDO_BYTES
    );
  } catch {
    return false;
  }
}

export function assertDocumentHistory(document: ProjectDocument): void {
  if (
    document.editHistory !== undefined &&
    !isDocumentHistory(document.editHistory, document.projectId)
  ) {
    throw new Error('Invalid or unsupported project undo history.');
  }
}

/** Imports referenced only by undo or redo still own their source bytes. */
export function* documentNodesWithHistory(
  document: ProjectDocument
): Generator<ProjectDocument['nodes'][string]> {
  yield* Object.values(document.nodes);
  for (const entry of document.editHistory?.entries ?? []) {
    for (const change of entry.changes) {
      if (change.kind !== 'value' || change.field !== 'nodes') continue;
      for (const value of [change.before, change.after]) {
        if (!record(value)) continue;
        const nodes = change.key === undefined ? Object.values(value) : [value];
        for (const node of nodes) {
          if (record(node) && typeof node.kind === 'string')
            yield node as unknown as ProjectDocument['nodes'][string];
        }
      }
    }
  }
}

/**
 * Reference images in the document and in undo/redo snapshots (I05): an
 * image a user deleted still owns its bytes while undo can bring it back.
 */
export function* referenceImagesWithHistory(
  document: ProjectDocument
): Generator<ReferenceImage> {
  const images: unknown = document.referenceImages?.images;
  if (Array.isArray(images))
    for (const image of images)
      if (record(image)) yield image as unknown as ReferenceImage;
  for (const entry of document.editHistory?.entries ?? []) {
    for (const change of entry.changes) {
      if (change.kind !== 'value' || change.field !== 'referenceImages')
        continue;
      for (const value of [change.before, change.after]) {
        if (!record(value) || !Array.isArray(value.images)) continue;
        for (const image of value.images) {
          if (record(image)) yield image as unknown as ReferenceImage;
        }
      }
    }
  }
}

export function* documentAssetsWithHistory(
  document: ProjectDocument
): Generator<ProjectDocument['assets'][keyof ProjectDocument['assets']]> {
  if (record(document.assets))
    for (const asset of Object.values(document.assets))
      if (record(asset)) yield asset;
  for (const entry of document.editHistory?.entries ?? []) {
    for (const change of entry.changes) {
      if (change.kind !== 'value' || change.field !== 'assets') continue;
      for (const value of [change.before, change.after]) {
        if (!record(value)) continue;
        const assets =
          change.key === undefined ? Object.values(value) : [value];
        for (const asset of assets) {
          if (record(asset))
            yield asset as unknown as ProjectDocument['assets'][keyof ProjectDocument['assets']];
        }
      }
    }
  }
}
