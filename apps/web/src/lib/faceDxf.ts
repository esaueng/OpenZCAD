import type { DxfFaceSelector } from '@openzcad/kernel-adapter/exact';
import type { BodyId, ProjectDocument, UnitSystem } from '@openzcad/shared';
import type { GeometryWorkerApi } from '../hooks/useGeometryWorker';
import { sampledCurvesNote } from './dxfSampledCurves';

/**
 * Write one planar face's outline as a DXF for laser cutting, narrating both
 * ends of it through `announce` (the status line). An edge the file can only
 * hold as straight segments (an ellipse, a spline) is written as them, and
 * the announcement says so (#2833). A failure is thrown for the caller to
 * word, as it words every export failure.
 */
export async function writeFaceDxf(input: {
  geometry: Pick<GeometryWorkerApi, 'exportModel'>;
  /** The document the face was picked on: the row View shows (F06). */
  document: ProjectDocument;
  bodyId: BodyId;
  face: DxfFaceSelector;
  units: UnitSystem;
  stem: string;
  save: (fileName: string, format: 'dxf', text: string) => Promise<boolean>;
  announce: (message: string) => void;
}): Promise<void> {
  const fileName = `${input.stem}-face.dxf`;
  input.announce('Exporting face outline as DXF…');
  const result = await input.geometry.exportModel(
    'dxf',
    input.document,
    [input.bodyId],
    { units: input.units, face: input.face }
  );
  if (!('text' in result)) {
    throw new Error('The DXF export returned no text.');
  }
  const saved = await input.save(fileName, 'dxf', result.text);
  input.announce(
    saved
      ? `Exported face outline to ${fileName}.${sampledCurvesNote(result.sampledCurves)}`
      : 'DXF export cancelled.'
  );
}
