/**
 * Another project, reduced to what inserting its bodies needs: its name, one
 * millimetre STEP of every body it shows (named and coloured), and each
 * body's run of solids, colour and opacity. Run in a disposable worker
 * (`projectInsertWorker.ts`); see `projectInsert.ts` for how the result
 * lands in the open project.
 */
import {
  BODY_OPACITY_METADATA_KEY,
  type MassDensitySelection,
  type UserId
} from '@openzcad/shared';
import {
  assemblyExportRowIds,
  listNodesByKind,
  writtenBodyMaterial
} from '@openzcad/document-core';
import type {
  ExactKernelAdapter,
  StepBodySkipReason
} from '@openzcad/kernel-adapter/exact';

import {
  backupSourceBytes,
  importProjectCopy,
  parseProjectBackup,
  readProjectBackupText
} from './projectBackup';
import { preloadDocumentFonts } from './textFonts';
import { solvedConfigurationRow } from './sketch/parameterResolve';
import { exportFailureReader } from './rowExportScope';

/** One source body as it will be inserted. */
export interface ProjectInsertBody {
  name: string;
  /** How many declared solids it wrote, in file order. */
  solidCount: number;
  /** A colour someone chose for it; null when it is drawn in the default. */
  color: string | null;
  opacity: number | null;
  /** F02: what it is made of there; absent for nothing chosen. */
  material?: MassDensitySelection;
}

/** The other project, reduced to what inserting it needs. */
export interface PreparedProjectInsert {
  projectName: string;
  /**
   * The project the backup was exported from. The insert rekeys it, so the
   * run checks this id for an encryption requirement this device keeps
   * before any of its content lands in the open project (PR #1418).
   */
  sourceProjectId: string;
  /** Millimetre STEP of every written body, named and coloured. */
  stepText: string;
  bodies: ProjectInsertBody[];
  /** Shown bodies with nothing to write, by name. */
  skipped: { name: string; reason: StepBodySkipReason }[];
  /**
   * What the other project's failed steps kept out, named as its own
   * export names them (`exportFailureReader`); null or absent for none.
   */
  failureNote?: string | null;
}

/**
 * Reads another project's backup and rebuilds it in a kernel of its own.
 * Nothing reaches this device's storage: the backup's own sources serve its
 * imported STEP and mesh features from memory.
 */
export async function prepareProjectInsert(
  file: Blob,
  ownerUserId: UserId
): Promise<PreparedProjectInsert> {
  const parsed = await parseProjectBackup(await readProjectBackupText(file));
  const sourceProjectId: string = parsed.document.projectId;
  const backup = importProjectCopy(parsed, ownerUserId);
  const document = backup.document;
  const sources = new Map<string, Uint8Array>();
  for (const source of backup.sources ?? []) {
    sources.set(source.sha256, await backupSourceBytes(source));
  }
  await preloadDocumentFonts(document);
  const { createExactKernelAdapter } =
    await import('@openzcad/kernel-adapter/exact');
  let exact: ExactKernelAdapter | undefined;
  try {
    exact = await createExactKernelAdapter({
      // F06 (#2464): a part pinned to another row is written as that row
      // solves, as the main export writes it.
      solveConfigurationRowSketches: solvedConfigurationRow,
      resolveSourceBytes: (ref, { sourceName }) => {
        const bytes = sources.get(ref.checksumSha256);
        return bytes
          ? Promise.resolve(bytes)
          : Promise.reject(
              new Error(`The backup is missing the source of ${sourceName}.`)
            );
      }
    });
    // F06 (#2464): a part pinned to another row is read as the main export
    // reads it: a part its row draws is named where it is a mesh
    // reference, and a part pinned to a row that fails refuses the insert,
    // as it refuses the export. A project that pins no part to another row
    // is inserted as it always was, a failed step's stand-in included.
    const pinsRows = assemblyExportRowIds(document).length > 0;
    const exported = await exact.exportStepBodies(document, {
      fileName: `${document.name}.step`,
      ...(pinsRows ? { failures: exportFailureReader } : {})
    });
    const bodyNodes = new Map(
      listNodesByKind(document, 'body').map((node) => [node.bodyId, node])
    );
    return {
      projectName: document.name,
      sourceProjectId,
      stepText: exported.text,
      bodies: exported.bodies.map(({ bodyId, solidCount }, index) => {
        const node = bodyNodes.get(bodyId);
        const opacity = node?.metadata?.[BODY_OPACITY_METADATA_KEY];
        const material = writtenBodyMaterial(
          document,
          bodyId,
          exported.rows?.[index]
        );
        return {
          name: node?.name ?? 'Body',
          solidCount,
          // As the file colours it: a part pinned to a row in that row.
          color: exported.colors?.[index] ?? null,
          opacity: typeof opacity === 'number' ? opacity : null,
          ...(material ? { material } : {})
        };
      }),
      skipped: exported.skipped.map(({ bodyId, reason }) => ({
        name: bodyNodes.get(bodyId)?.name ?? 'Body',
        reason
      })),
      failureNote: exported.failureNote ?? null
    };
  } finally {
    exact?.dispose();
  }
}
