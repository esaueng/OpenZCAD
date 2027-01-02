import {
  getParameterScope,
  listExposedParameters
} from '@openzcad/document-core';
import { documentDisplayUnits, type ProjectDocument } from '@openzcad/shared';
import { lengthReadout } from './displayUnits';
import { formatNumber } from './model';
import { parameterDisplayName } from './parameterDisplayName';
import { parameterUnit, parametersMeasuringLength } from './parameterUnit';
import {
  prepareThumbnailBodies,
  queuePartThumbnail,
  renderThumbnailFrame
} from './partThumbnail';

export interface WatchHandler {
  postMessage(payload: string): Promise<string>;
}

/** Only presentation values cross the bridge. No expressions or CAD history. */
export function watchReadings(doc: ProjectDocument) {
  const { scope, errors } = getParameterScope(doc);
  if (errors.length) throw new Error('Resolve parameter errors first.');
  const lengths = parametersMeasuringLength(doc);
  const readout = lengthReadout(doc.units, documentDisplayUnits(doc));
  return listExposedParameters(doc)
    .filter((p) => !p.toggle)
    .map((p) => {
      const stored = scope[p.name];
      if (stored === undefined || !Number.isFinite(stored)) {
        throw new Error('A dimension is unavailable.');
      }
      // Match CompactTweakTray. Only explicitly typed lengths are converted.
      const convert = p.quantity === 'length' && readout.shown !== doc.units;
      return {
        label: parameterDisplayName(p.name, p.description),
        value: formatNumber(convert ? readout.length(stored) : stored),
        unit: convert
          ? readout.symbol
          : parameterUnit(p, doc.units, lengths.has(p.name))
      };
    });
}

export async function sendInspection(
  doc: ProjectDocument,
  handler: WatchHandler,
  current: () => boolean
): Promise<string> {
  const readings = watchReadings(doc);
  const bodies = Object.values(doc.derived.bodyRepresentations).filter(
    (body) => !body.consumed
  );
  const config = doc.configurations;
  const configuration = config?.rows.find(
    (row) => row.id === config.activeRowId
  )?.name;
  if (
    bodies.length !== 1 ||
    doc.assembly?.components.length ||
    (config && !configuration)
  ) {
    throw new Error('Open a single part in its active configuration.');
  }
  await prepareThumbnailBodies(bodies);
  const images = await queuePartThumbnail(() => {
    const views: string[] = [];
    const iso = renderThumbnailFrame(bodies, undefined, undefined, views);
    if (!iso || views.length !== 3)
      throw new Error('Could not draw this part.');
    return [iso, ...views].map((url) => {
      const match = /^data:image\/(?:webp|png);base64,/.exec(url);
      if (!match) throw new Error('Could not encode this preview.');
      return url.slice(match[0].length);
    });
  });
  if (!current()) throw new Error('The part changed. Send it again.');
  const payload = JSON.stringify({
    v: 1,
    name: doc.name,
    revision: doc.version,
    configuration,
    readings,
    images
  });
  if (payload.length > 4 * 1024 * 1024 || readings.length > 256) {
    throw new Error('This part is too large for Apple Watch.');
  }
  return handler.postMessage(payload);
}
