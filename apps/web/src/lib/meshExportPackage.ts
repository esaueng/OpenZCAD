/**
 * I04: several mesh files from one export, as one ZIP: more than one format
 * (a batch of the export scope), one file per body, or an OBJ with its MTL.
 */
import { unzipSync, zipSync } from 'fflate';

import {
  saveCadBinaryFile,
  saveCadTextFile,
  type CadBinaryExportFormat
} from './desktopBridge';
import { exportFileStem } from './model';
import { PER_BODY_ROW_MESSAGE } from './modelExportScope';
import { saveFile } from './saveFile';
import {
  MESH_PACKAGE_UNITS_MANIFEST,
  meshPackageUnitsManifest
} from './meshExportUnits';

import {
  avoidWindowsReservedName,
  type BodyId,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';
import type { ExactExportFailures } from '@openzcad/kernel-adapter/exact';
import {
  substitutableOf,
  type ActiveRowOverride,
  type RowSubstitution
} from '@openzcad/kernel-adapter/row-substitution';
import type { MeshExportDialogFormat } from '../components/ExportDialog';
import type { MeshToleranceOverrun } from './meshTolerance';
import type { GeometryWorkerApi } from '../hooks/useGeometryWorker';
import type { GeometryWorkerState } from '../worker/geometryWorker';

/** What the export dialog asks for beyond one file of one format. */
export interface MeshExportPackage {
  /** One file per body in the scope, named after the body. */
  perBody?: boolean;
  /** More formats of the same scope and quality, beside the chosen one. */
  extraFormats?: MeshExportDialogFormat[];
  /** OBJ: write its body colours as an MTL beside it. */
  objMaterials?: boolean;
}

const EXTENSIONS: Record<MeshExportDialogFormat, string> = {
  '3mf': '3mf',
  'stl-binary': 'stl',
  stl: 'ascii.stl',
  obj: 'obj',
  glb: 'glb',
  ply: 'ply'
};

/**
 * #2370: the longest name of a package entry, in UTF-8 bytes, extension and
 * copy number included. The same bound the desktop save dialog puts on one
 * export's name, well inside the 255 bytes a filesystem allows.
 */
export const MAX_PACKAGE_ENTRY_NAME_BYTES = 160;

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * #2368: how an extracting filesystem tells names apart. Windows and macOS
 * fold case and macOS folds normalization, so two names that differ only
 * there land on one file.
 */
function entryKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/**
 * `stem` cut so it and `suffix` fit in `bytes`, by whole code points, so
 * the copy number and the extension always survive.
 */
function fitStem(stem: string, suffix: string, bytes: number): string {
  const room = bytes - utf8Bytes(suffix);
  if (utf8Bytes(stem) <= room) return `${stem}${suffix}`;
  let cut = '';
  let used = 0;
  for (const char of stem) {
    const size = utf8Bytes(char);
    if (used + size > room) break;
    cut += char;
    used += size;
  }
  // #2508: trimming the cut can leave a bare device name (`NUL---…X` cut
  // to `NUL`). The trim freed at least a byte, so the `_` still fits.
  return `${avoidWindowsReservedName(cut.replace(/[-. ]+$/, '') || cut)}${suffix}`;
}

export interface MeshPackageResult {
  zip: Uint8Array;
  /** Every entry's name, in the order written. */
  names: string[];
  warnings: number;
}

type Written = { data: Uint8Array } | { text: string };

export async function packageMeshExport<Id>(input: {
  formats: readonly MeshExportDialogFormat[];
  scopes: readonly { bodyIds: Id[]; stem: string }[];
  objMaterials: boolean;
  /**
   * The export unit. When given, the package also carries a units manifest
   * naming each file's unit, because STL, OBJ and PLY record none of their
   * own and a 3MF or glTF beside them must not seem to speak for them (#2369).
   */
  units?: UnitSystem;
  write(
    format: MeshExportDialogFormat,
    bodyIds: Id[],
    extra: { objMaterials?: { stem: string } }
  ): Promise<Written & { warnings: readonly unknown[] }>;
}): Promise<MeshPackageResult> {
  const entries: Record<string, Uint8Array> = {};
  const names: string[] = [];
  const meshFiles: { name: string; format: MeshExportDialogFormat }[] = [];
  let warnings = 0;
  const entryKeys = new Set<string>();
  const add = (name: string, data: Uint8Array) => {
    let unique = name;
    for (let copy = 2; entryKeys.has(entryKey(unique)); copy += 1) {
      unique = name.replace(/(\.[^.]+)$/, ` ${copy}$1`);
    }
    entryKeys.add(entryKey(unique));
    entries[unique] = data;
    names.push(unique);
    return unique;
  };
  const formats = [...new Set(input.formats)];
  // Every file one scope writes, by extension: each format's, and an OBJ's
  // MTL beside it.
  const extensions = formats.flatMap((format) =>
    format === 'obj' && input.objMaterials
      ? ['.obj', '.mtl']
      : [`.${EXTENSIONS[format]}`]
  );
  // A stem's share of an entry name: what the longest of those leaves.
  const stemBytes =
    MAX_PACKAGE_ENTRY_NAME_BYTES -
    Math.max(0, ...extensions.map((extension) => utf8Bytes(extension)));
  // Unique stems before anything is written: an OBJ names its MTL by stem,
  // so renaming a file after the fact would point it at another's library.
  // A stem is taken only when every file it names is free, compared as an
  // extracting filesystem compares them (#2368): `Pin.ASCII.stl` is
  // another body's `Pin.ascii.stl` there. Within the length one allows
  // (#2370), so each body keeps one stem in every format and companion file.
  const taken = new Set<string>();
  const filesOf = (stem: string) =>
    extensions.map((extension) => entryKey(`${stem}${extension}`));
  const scopes = input.scopes.map((scope) => {
    let stem = fitStem(scope.stem, '', stemBytes);
    for (let copy = 2; filesOf(stem).some((file) => taken.has(file)); copy += 1)
      stem = fitStem(scope.stem, ` ${copy}`, stemBytes);
    for (const file of filesOf(stem)) taken.add(file);
    return { ...scope, stem };
  });
  for (const scope of scopes) {
    for (const format of formats) {
      const withMaterials = format === 'obj' && input.objMaterials;
      const result = await input.write(
        format,
        scope.bodyIds,
        withMaterials ? { objMaterials: { stem: scope.stem } } : {}
      );
      warnings += result.warnings.length;
      const data =
        'data' in result ? result.data : new TextEncoder().encode(result.text);
      if (withMaterials) {
        // The OBJ arrives with its MTL as a ZIP of its own.
        for (const [name, file] of Object.entries(unzipSync(data))) {
          const added = add(name, file);
          if (added.endsWith('.obj')) meshFiles.push({ name: added, format });
        }
      } else {
        meshFiles.push({
          name: add(`${scope.stem}.${EXTENSIONS[format]}`, data),
          format
        });
      }
    }
  }
  if (input.units) {
    add(
      MESH_PACKAGE_UNITS_MANIFEST,
      new TextEncoder().encode(meshPackageUnitsManifest(meshFiles, input.units))
    );
  }
  return { zip: zipSync(entries), names, warnings };
}

/** One export job, as the activity pill runs it. */
export interface MeshExportJob {
  fileName: string;
  label: string;
  /**
   * What the job writes: the bodies, or (F06) every body another
   * configuration row shows, which only the kernel can list. The job is
   * stopped as empty by this, never by the active row's own scope.
   */
  target: { bodyIds: BodyId[]; allShownBodies: boolean };
  completed?(bodies: string): string;
  produce(options: {
    signal: AbortSignal;
    onState(state: GeometryWorkerState): void;
  }): Promise<{
    save(): Promise<boolean>;
    warnings: number;
    /**
     * #2080: the mesh's measured deviation over the limit chosen, which the
     * user accepted in the dialog before exporting. Said after the outcome.
     */
    overLimit?: MeshToleranceOverrun;
    /**
     * #2097, #2102: the mesh references an exact (STEP or IGES) file left
     * out, by name, and what the export says of them, from the kernel's
     * plan of the file.
     */
    omittedMeshReferences?: readonly string[];
    meshReferenceNote?: string;
    /** How many bodies the file writes, as the worker counted them. */
    bodyCount?: number;
    /**
     * #2254, #2255: what the failures of the build the file was written
     * from keep out of it or mark in it, as the worker read them: an exact
     * file's from the kernel's plan, a configuration row's mesh file from
     * that row's own build.
     */
    scope?: ExactExportFailures;
    /** An exact file's bodies written with a shell in separate parts. */
    shellWarnings?: readonly string[];
    /** #2463: the parts written using the active configuration. */
    substitutions?: readonly RowSubstitution[] | undefined;
  }>;
  /** #2463: hears the export's refusal, to offer a substitution. */
  refused?(error: unknown): void;
}

/**
 * What a worker export says of its own file beyond the bytes: how many
 * bodies it holds and what its build's failures keep out of it, for a
 * configuration row built for the file alone.
 */
function fileScope(result: {
  bodyCount?: number;
  scope?: ExactExportFailures;
}): { bodyCount?: number; scope?: ExactExportFailures } {
  return {
    ...(result.bodyCount !== undefined ? { bodyCount: result.bodyCount } : {}),
    ...(result.scope ? { scope: result.scope } : {})
  };
}

/** What the workspace hands over for one mesh export. */
export interface MeshExportRequest {
  format: MeshExportDialogFormat;
  deflection: number;
  options: {
    angularTolerance?: number;
    /** #2080: the accepted over-limit deviation, for the summary only. */
    overLimit?: MeshToleranceOverrun;
  } & MeshExportPackage;
  target: {
    document: ProjectDocument;
    bodyIds: BodyId[];
    allShownBodies: boolean;
    /** F06 (#2464): the row the worker builds from `document`. */
    rowId?: string;
    rowName: string | null;
  };
  /** How files of this format are named, labelled and saved. */
  info: {
    extension: string;
    label: string;
    binaryFormat: CadBinaryExportFormat;
  };
  /** The unit to write. */
  units: ProjectDocument['units'];
  stemOf(name: string | null): string;
  setStatus(message: string): void;
  runExportJob(job: MeshExportJob): Promise<void>;
  exportModel: GeometryWorkerApi['exportModel'];
  /**
   * #2463: the parts the user chose, for this one file, to write using the
   * active configuration. A package of files never substitutes.
   */
  activeRowFor?: ActiveRowOverride[] | undefined;
  /** #2463: offers the parts a refusal names to substitute. */
  offer?(refusal: string, parts: readonly RowSubstitution[]): void;
}

/**
 * Mesh export from the dialog, on this lazy module so the workspace's entry
 * chunk carries none of it: one file of one format, or (I04) several files
 * as one ZIP.
 */
export function exportMesh(input: MeshExportRequest): void {
  const { perBody, extraFormats, objMaterials, angularTolerance, overLimit } =
    input.options;
  if (perBody || extraFormats || objMaterials) {
    exportMeshPackage(input);
    return;
  }
  const { format, deflection, info, target } = input;
  const { rowName } = target;
  const fileName = `${input.stemOf(rowName)}.${info.extension}`;
  void input.runExportJob({
    fileName,
    target,
    label: rowName ? `${info.label} of ${rowName}` : info.label,
    ...(rowName
      ? {
          completed: () => `Exported configuration ${rowName} to ${fileName}.`
        }
      : {}),
    ...(input.offer
      ? {
          refused: (error: unknown) =>
            input.offer!(
              error instanceof Error ? error.message : String(error),
              substitutableOf(error)
            )
        }
      : {}),
    produce: async (options) => {
      const result = await input.exportModel(
        format,
        target.document,
        target.bodyIds,
        {
          deflection,
          angularTolerance,
          ...(target.allShownBodies ? { allShownBodies: true } : {}),
          ...(target.rowId !== undefined ? { rowId: target.rowId } : {}),
          ...(input.activeRowFor ? { activeRowFor: input.activeRowFor } : {}),
          units: input.units,
          ...options
        }
      );
      return 'data' in result
        ? {
            save: () =>
              saveCadBinaryFile(fileName, info.binaryFormat, result.data),
            warnings: result.warnings.length,
            ...fileScope(result),
            ...(overLimit ? { overLimit } : {}),
            substitutions: result.substitutions
          }
        : {
            save: () => saveCadTextFile(fileName, 'stl', result.text),
            warnings: result.warnings.length,
            ...fileScope(result),
            ...(overLimit ? { overLimit } : {})
          };
    }
  });
}

/**
 * Mesh export of several files (I04): one scope per body (named after the
 * project and the body) or one for the whole selection, every format of
 * each, as one `<project>.zip`. The bodies of a configuration not on screen
 * are only known once it is built, so splitting one is refused.
 */
function exportMeshPackage(input: MeshExportRequest): void {
  // `overLimit` is the dialog's note for the summary, never a writer option.
  const { perBody, extraFormats, objMaterials, overLimit, ...tolerances } =
    input.options;
  const { target } = input;
  if (perBody && target.allShownBodies) {
    input.setStatus(PER_BODY_ROW_MESSAGE);
    return;
  }
  const stem = input.stemOf(target.rowName);
  const names = new Map<BodyId, string>();
  for (const node of Object.values(target.document.nodes)) {
    if (node.kind === 'body') names.set(node.bodyId, node.name);
  }
  void input.runExportJob({
    fileName: `${stem}.zip`,
    target: input.target,
    label: 'Mesh package',
    produce: async (jobOptions) => {
      // Every file of one scope is the same scope: the first says it.
      let scope: ReturnType<typeof fileScope> | null = null;
      const files = await packageMeshExport({
        formats: [input.format, ...(extraFormats ?? [])],
        scopes: perBody
          ? target.bodyIds.map((bodyId) => ({
              bodyIds: [bodyId],
              // `stem` already names the project: the body's name is
              // cleaned on its own and joined to it once (#2370).
              stem: `${stem}-${exportFileStem(names.get(bodyId) ?? bodyId)}`
            }))
          : [{ bodyIds: target.bodyIds, stem }],
        objMaterials: Boolean(objMaterials),
        units: input.units,
        write: async (format, ids, extra) => {
          const result = await input.exportModel(format, target.document, ids, {
            deflection: input.deflection,
            ...tolerances,
            ...(target.allShownBodies ? { allShownBodies: true } : {}),
            ...(target.rowId !== undefined ? { rowId: target.rowId } : {}),
            units: input.units,
            ...extra,
            ...jobOptions
          });
          // #2825: so does every file of the active row's one scope, read
          // from its own builds; one file per body is said as on screen.
          if (!perBody) scope ??= fileScope(result);
          return result;
        }
      });
      const body = new Blob([files.zip.slice()], { type: 'application/zip' });
      return {
        save: async () => (await saveFile(`${stem}.zip`, body)) !== 'cancelled',
        warnings: files.warnings,
        ...(scope ?? {}),
        ...(overLimit ? { overLimit } : {})
      };
    }
  });
}
