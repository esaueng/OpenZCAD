import type { BodyId, ProjectDocument, UnitSystem } from '@openzcad/shared';
import type { GeometryWorkerApi } from '../hooks/useGeometryWorker';
import { sampledCurvesNote } from './dxfSampledCurves';

/**
 * L09: File › CNC cut layout — the export's bodies laid flat on their
 * largest flat faces, their upward faces as DXF outlines (an ellipse or a
 * spline as straight segments, which the status says), one layer per face
 * height, arranged apart in rows and labelled. Lazy, so the
 * workspace's entry chunk carries none of it. Parts that cannot lie flat
 * are named in the status; with none left the adapter refuses by name and
 * that refusal is the status.
 *
 * The layout is an export of the same scope as STEP, so the worker scopes
 * it the same way, from the kernel's plan of `target`: another
 * configuration row (`rowId`) is applied there, a part Assemble draws from
 * its own row refuses the layout by name, and the bodies a failed feature
 * keeps out are left out. What the layout owes a note for (#2254, #2255)
 * comes back with the file (`scope`), read over the bodies it laid out, so
 * a body left out as unable to lie flat is never also said to be exported.
 */
export async function writeCncLayoutDxf(input: {
  geometry: Pick<GeometryWorkerApi, 'exportModel'>;
  target: {
    document: ProjectDocument;
    /** The active row's scope, as asked for; ignored for another row. */
    bodyIds: BodyId[];
    /** Another configuration row of `document`, or null for the model. */
    rowId: string | null;
  };
  units: UnitSystem;
  stem: string;
  save: (fileName: string, format: 'dxf', text: string) => Promise<boolean>;
  announce: (message: string) => void;
}): Promise<void> {
  const fileName = `${input.stem}-cnc.dxf`;
  input.announce('Laying the parts flat for a CNC cut layout…');
  try {
    const result = await input.geometry.exportModel(
      'dxf',
      input.target.document,
      input.target.bodyIds,
      {
        units: input.units,
        cncLayout: {},
        ...(input.target.rowId !== null ? { rowId: input.target.rowId } : {})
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
    const note = result.scope?.note ?? null;
    input.announce(
      `Exported the CNC cut layout to ${fileName}, one layer per face height.${sampledCurvesNote(result.sampledCurves)}${leftOut}${note ? ` ${note}` : ''}`
    );
  } catch (error) {
    input.announce(
      error instanceof Error ? error.message : 'CNC layout export failed.'
    );
  }
}
