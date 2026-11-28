import { modelBuildFingerprint } from '@openzcad/document-core';
import type { ProjectDocument } from '@openzcad/shared';
import {
  configurationRowsToBuild,
  type ConfigurationRowGeometry
} from '../configurationRowGeometry';

/**
 * AS04: the configuration rows Assemble draws its pinned parts from, as an
 * interference result has to know them. A result is of the model the view
 * shows only while each pinned row the view draws is the one the check
 * built: the viewport builds its rows on its own, so a row it drew while a
 * text font or an imported file was still to come can stay a stand-in after
 * the check has built the real one.
 */
export interface InterferenceRows {
  /**
   * What the viewport draws for each pinned row: whether it is built for
   * the model as it stands, whether that build is a stand-in, and a
   * fingerprint of its geometry (`modelBuildFingerprint`). Part of a
   * result's key, so a result goes out of date when a row is drawn anew.
   */
  key: string;
  /** No build that could change what a pinned row shows is still to come. */
  settled: boolean;
  /**
   * A pinned row is drawn from a build that was not clean: the part on
   * screen may be a stand-in, so no result is final while it is.
   */
  standIn: boolean;
}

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
  let standIn = false;
  const rows = rowIds.map((rowId) => {
    const build = geometry.builds.get(rowId);
    if (!build) return [rowId, geometry.errors.has(rowId) ? 'refused' : null];
    if (build.standIn) standIn = true;
    return [
      rowId,
      build.contentKey === geometry.contentKey,
      build.standIn,
      modelBuildFingerprint(build.document)
    ];
  });
  return {
    key: rows.length > 0 ? JSON.stringify(rows) : '',
    settled: rowIds.length === 0 || geometry.settled,
    standIn
  };
}
