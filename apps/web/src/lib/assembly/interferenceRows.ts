import type { ProjectDocument } from '@openzcad/shared';
import {
  configurationRowsToBuild,
  type ConfigurationRowGeometry
} from '../configurationRowGeometry';

/**
 * AS04: the configuration rows Assemble draws its pinned parts from, as an
 * interference result has to know them. A check builds its own rows and
 * never waits for the view's; the view builds its rows on its own, so a row
 * it drew while a text font or an imported file was still to come can stay
 * a stand-in after the check has built the real one. A result is therefore
 * final only when every pinned row on screen was the clean build of the
 * model as it stood, which is the row the check built. The rows are read
 * once for a result, as they stand when it is posted: what lands on screen
 * afterwards never makes that result final, only another check does.
 */
export interface InterferenceRows {
  /**
   * Why a result posted beside these rows is not final, or null when every
   * pinned row drawn is the clean build of the model as it stands.
   * `loading`: a row's build for the model as it stands has not landed, or
   * the build drawn ran without a text font or an imported file still to
   * come, so the part on screen may yet be drawn otherwise and checking
   * again may settle it. `unbuilt`: a row was refused (its sketches did
   * not solve, say), or is drawn from a build in which a feature failed
   * with nothing still to come (a fillet too large for its edge), so the
   * part of the model as it stands is not on screen until that is fixed.
   */
  notFinal: 'loading' | 'unbuilt' | null;
}

/** No part is pinned to another row: nothing of the view's to read. */
export const NO_INTERFERENCE_ROWS: InterferenceRows = { notFinal: null };

/** The pinned rows of `document`'s assembly, as `geometry` draws them. */
export function interferenceRows(
  document: ProjectDocument,
  geometry: ConfigurationRowGeometry
): InterferenceRows {
  const rowIds = configurationRowsToBuild(
    document,
    document.assembly?.components.map(
      (component) => component.configurationId
    ) ?? []
  );
  let loading = false;
  let unbuilt = false;
  for (const rowId of rowIds) {
    // Refused for the model as it stands: the view lists no older refusal.
    if (geometry.errors.has(rowId)) {
      unbuilt = true;
      continue;
    }
    const build = geometry.builds.get(rowId);
    if (!build || build.contentKey !== geometry.contentKey) loading = true;
    // A stand-in that waited on nothing is what the row builds to: the
    // same row again gives the same part, so it is not called loading.
    else if (build.standIn) {
      if (build.waiting) loading = true;
      else unbuilt = true;
    }
  }
  // Anything still to come leads: it may settle by itself.
  return { notFinal: loading ? 'loading' : unbuilt ? 'unbuilt' : null };
}
