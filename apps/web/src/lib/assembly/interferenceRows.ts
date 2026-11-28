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
 * final only while every pinned row on screen is the clean build of the
 * model as it stands, which is the row the check built: read as the rows
 * stand, when a result is posted and whenever it is shown.
 */
export interface InterferenceRows {
  /**
   * Why a result read beside these rows is not final, or null when every
   * pinned row drawn is the clean build of the model as it stands.
   * `loading`: a row is drawn from a build that was not clean, or its build
   * for the model as it stands has not landed, so the part on screen may be
   * a stand-in and may yet be drawn otherwise. `unbuilt`: a row was refused
   * (its sketches did not solve, say), so no part of the model as it stands
   * is on screen for it until that is fixed.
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
  let refused = false;
  for (const rowId of rowIds) {
    // A refusal is the row's last word until its next build lands.
    if (geometry.errors.has(rowId)) {
      refused = true;
      continue;
    }
    const build = geometry.builds.get(rowId);
    if (!build || build.standIn || build.contentKey !== geometry.contentKey)
      loading = true;
  }
  return { notFinal: loading ? 'loading' : refused ? 'unbuilt' : null };
}
