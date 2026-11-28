import type { BodyId, ProjectDocument, UnitSystem } from '@openzcad/shared';
import type { GeometryWorkerApi } from '../hooks/useGeometryWorker';
import { rowExportScope } from './rowExportScope';

/**
 * L09: File › CNC cut layout — the export's bodies laid flat on their
 * largest flat faces, their upward faces as exact DXF outlines, one layer
 * per face height, arranged apart in rows and labelled. Lazy, so the
 * workspace's entry chunk carries none of it. Parts that cannot lie flat
 * are named in the status; with none left the adapter refuses by name and
 * that refusal is the status.
 *
 * The layout is an export of the same scope as STEP, so it owes the same
 * notes once it is saved: the bodies a failed feature keeps out of it and
 * the ones laid out from last-valid sketch geometry (#2254, #2255). The
 * model on screen brings its own (`scopeNote`); another configuration row
 * (`allShownBodies`) is scoped from its own build, which also holds its
 * failed bodies out of the layout (`rowExportScope`).
 */
export async function writeCncLayoutDxf(input: {
  geometry: Pick<GeometryWorkerApi, 'exportModel' | 'exportBuild'>;
  target: {
    document: ProjectDocument;
    bodyIds: BodyId[];
    allShownBodies: boolean;
  };
  units: UnitSystem;
  stem: string;
  /** The active scope's notes; a row's are read from its own build. */
  scopeNote: string | null;
  save: (fileName: string, format: 'dxf', text: string) => Promise<boolean>;
  announce: (message: string) => void;
}): Promise<void> {
  const fileName = `${input.stem}-cnc.dxf`;
  input.announce('Laying the parts flat for a CNC cut layout…');
  try {
    const row = input.target.allShownBodies
      ? rowExportScope(
          input.target.document,
          await input.geometry.exportBuild(input.target.document)
        )
      : null;
    const result = await input.geometry.exportModel(
      'dxf',
      input.target.document,
      input.target.bodyIds,
      {
        units: input.units,
        cncLayout: {},
        ...(input.target.allShownBodies ? { allShownBodies: true } : {}),
        ...(row && row.excludedBodyIds.length > 0
          ? { excludeBodyIds: row.excludedBodyIds }
          : {})
      }
    );
    if (!('text' in result)) {
      throw new Error('The CNC layout export returned no text.');
    }
    const saved = await input.save(fileName, 'dxf', result.text);
    if (!saved) {
      input.announce('CNC layout export cancelled.');
      return;
    }
    const leftOut = result.warnings.length
      ? ` Left out: ${result.warnings.join('; ')}.`
      : '';
    const note = row ? row.note : input.scopeNote;
    input.announce(
      `Exported the CNC cut layout to ${fileName}, one layer per face height.${leftOut}${note ? ` ${note}` : ''}`
    );
  } catch (error) {
    input.announce(
      error instanceof Error ? error.message : 'CNC layout export failed.'
    );
  }
}
