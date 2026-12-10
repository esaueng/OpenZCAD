import type {
  DrawRowRequest,
  DrawRowResult
} from '@openzcad/kernel-adapter/exact';
import type { ProjectDocument } from '@openzcad/shared';
import {
  NO_COMPONENT_ROWS,
  pendingComponentRows,
  type AssemblyComponentRows
} from './assembly/componentRows';
import type { InterferenceRows } from './assembly/interferenceRows';
import type {
  ConfigurationRowFailure,
  ConfigurationRowHealth
} from './configurationRowHealth';

/**
 * F06 slice 4: configuration rows shown beside the active one. A view or an
 * assembly component that names another row is drawn from that row built on
 * its own (`documentForConfiguration`), while the document's active row stays
 * the model being edited. This hook builds each named row once per geometry
 * content (moving a part, a drawing or a folder does not rebuild it), one at
 * a time, and keeps the last good build of a row on screen until its next
 * one lands, so an edit elsewhere does not blank the part.
 *
 * A build whose own record is not clean (`buildRecordIsClean`: a feature
 * failed, so its input or nothing stands where its result should be) is a
 * stand-in. It is drawn, since it is what the row builds to for now, but it
 * is not taken as the finished build of that content: the same content
 * builds otherwise once a text font or an imported file arrives, so the
 * row is built again when `retry` changes, and whoever needs the row as
 * the model has it (an interference result) reads `standIn`, and `waiting`
 * for whether another try may settle it.
 *
 * A row's build that is under way is never stopped for a retry: only a
 * change to the geometry, or to the rows named, ends it. A retry asks for
 * the rows that have landed as stand-ins (or were refused) and are not
 * being built; one that lands as a stand-in from a build begun before the
 * asking is built once more then.
 */
export interface ConfigurationRowBuild {
  /** The row's document, with the geometry it builds to. */
  document: ProjectDocument;
  /** `geometryContentKey` of the live document it was built from. */
  contentKey: string;
  /** The build's record was not clean: a part in it may be a stand-in. */
  standIn: boolean;
  /**
   * The build ran a feature without a text font or an imported file still
   * to come (`GeometryReadyState.waiting`), so it may yet build otherwise.
   * A stand-in that waited on nothing stays one until its feature is fixed.
   */
  waiting: boolean;
  /** The `retry` this build answered. */
  retry: string;
  /** How often the model had come back built when this build started. */
  epoch: number;
  /**
   * Tries of this row since it was last asked for (named afresh, or a
   * `retry`) that ended with the worker going down while they were out,
   * weighted by whether the worker had started them. A recovery tries a row
   * again for each font that lands or each time the model comes back built,
   * until this reaches the hold (`useConfigurationRowGeometry`), so a row
   * that wedges the worker cannot restart it for ever.
   */
  workerDowns: number;
}

export interface ConfigurationRowGeometry {
  builds: ReadonlyMap<string, ConfigurationRowBuild>;
  /**
   * Rows that could not be built from the document as it now stands, with
   * the reason. An error of an earlier state or another project is not
   * here: the row is built again for this one.
   */
  errors: ReadonlyMap<string, string>;
  /**
   * The rows in `errors` whose row build failed, with the step and the
   * reason (`ConfigurationRowFailure`); a row that failed otherwise (the
   * worker could not take it) is in `errors` alone.
   */
  failures?: ReadonlyMap<string, ConfigurationRowFailure>;
  /**
   * `geometryContentKey` of the live document, or '' while no row is named.
   * A build whose own key differs is the last good one kept on screen.
   */
  contentKey: string;
}

/**
 * A row's build only when it was built from the document as it now stands.
 * The hook keeps the previous build drawn while the next one runs, so an
 * export or any other result that must match the model reads this rather
 * than `builds` directly.
 */
export function currentConfigurationRow(
  geometry: ConfigurationRowGeometry,
  rowId: string
): ProjectDocument | null {
  const entry = geometry.builds.get(rowId);
  return entry &&
    geometry.contentKey !== '' &&
    entry.contentKey === geometry.contentKey
    ? entry.document
    : null;
}

/**
 * #2552: row `rowId` of `document` as the worker's one row build answers it
 * (`drawConfigurationRow`, every body kept): applied, its driven sketches
 * solved, built and classified exactly as STEP export and Draw classify
 * it. Assemble, View and the row's health read this answer, so none of
 * them classifies a row apart from export.
 */
export type ConfigurationRowAnswer =
  | Pick<
      Extract<DrawRowResult, { kind: 'built' | 'stand-in' }>,
      'kind' | 'row' | 'waiting' | 'geometry'
    >
  | Extract<DrawRowResult, { kind: 'failed' }>;

/**
 * Asks for row `rowId` of `document` (`ConfigurationRowAnswer`). Only a
 * cancelled build, or one the worker could not take, rejects.
 */
export type BuildRowGeometry = (
  document: ProjectDocument,
  rowId: string,
  /** `background`: a row's background check, run behind all other work. */
  options: { signal: AbortSignal; background?: boolean }
) => Promise<ConfigurationRowAnswer>;

/**
 * #2552: what a whole row's request asks of the worker's one row build
 * (`drawConfigurationRow`): every body it has, and no drawing tessellation,
 * section or mass, which only Draw reads.
 */
export function wholeRowRequest(): DrawRowRequest {
  return { bodyIds: [], sections: [], everyBody: true };
}

/** The rows to build: named, in the table, not the active one, once each. */
export function configurationRowsToBuild(
  document: ProjectDocument | null,
  rowIds: readonly (string | null | undefined)[]
): string[] {
  const set = document?.configurations;
  if (!set) return [];
  const wanted = new Set<string>();
  for (const rowId of rowIds)
    if (
      rowId &&
      rowId !== set.activeRowId &&
      set.rows.some((row) => row.id === rowId)
    )
      wanted.add(rowId);
  return [...wanted].sort();
}

/**
 * F06: the rows the workspace draws from beside the active one: the row
 * View shows and, in Assemble, each component's own. Nothing else asks for
 * a row build: STEP and IGES read the kernel's plan on demand
 * (`useExactExportPlans`), so an edit in any other workspace builds no row.
 */
export function displayedConfigurationRowIds(
  document: ProjectDocument | null,
  shown: { viewRowId: string | null; assemble: boolean }
): (string | null | undefined)[] {
  return [
    shown.viewRowId,
    ...(shown.assemble
      ? (document?.assembly?.components.map(
          (component) => component.configurationId
        ) ?? [])
      : [])
  ];
}

/**
 * F06 (#2463): what `ConfigurationRowsHost` reports to App: the rows built
 * beside the active one, each row's health, and, while Assemble is open
 * (`assemble`), what it draws for its pinned parts and what an
 * interference result beside them is of; all of `document`.
 */
export interface ConfigurationRowsReport {
  document: ProjectDocument | null;
  geometry: ConfigurationRowGeometry;
  health: ReadonlyMap<string, ConfigurationRowHealth>;
  assemble: boolean;
  componentRows: AssemblyComponentRows;
  interference?: InterferenceRows;
}

export const NO_CONFIGURATION_ROWS: ConfigurationRowGeometry = {
  builds: new Map(),
  errors: new Map(),
  contentKey: ''
};

/**
 * The rows App draws from for `document` (null while no workspace draws
 * another row). A report of another document (the one render before the
 * host reports again) keeps its builds drawn, as the last good ones of
 * their rows, but none of it is current: no build, error or failure is
 * taken as `document`'s.
 */
export function reportedConfigurationRows(
  report: ConfigurationRowsReport | null,
  document: ProjectDocument | null
): ConfigurationRowGeometry {
  if (!report || !document || report.document?.projectId !== document.projectId)
    return NO_CONFIGURATION_ROWS;
  return report.document === document
    ? report.geometry
    : { builds: report.geometry.builds, errors: new Map(), contentKey: '' };
}

const NO_ROW_HEALTH: ReadonlyMap<string, ConfigurationRowHealth> = new Map();

/**
 * What Assemble draws for its pinned parts in `document` (null outside
 * Assemble). Until the host reports for Assemble, every pinned part is
 * left out as still being built. A report of another state of the same
 * model (the one render before the host reports again) is drawn as it
 * stands: each part from its own row, never from the active one.
 */
export function reportedComponentRows(
  report: ConfigurationRowsReport | null,
  document: ProjectDocument | null,
  /** Why the host is not there to report (its chunk did not load). */
  stalled?: string
): AssemblyComponentRows {
  if (!document) return NO_COMPONENT_ROWS;
  return report?.assemble && report.document?.projectId === document.projectId
    ? report.componentRows
    : pendingComponentRows(document, stalled);
}

/**
 * AS04: the pinned rows an interference result in `document` is of (null
 * outside Assemble), only from a report of `document` itself; until then
 * a result beside a pinned part is not final.
 */
export function reportedInterferenceRows(
  report: ConfigurationRowsReport | null,
  document: ProjectDocument | null,
  shown: AssemblyComponentRows
): InterferenceRows | undefined {
  if (!document) return undefined;
  if (report?.assemble && report.document === document)
    return report.interference;
  return { notFinal: shown === NO_COMPONENT_ROWS ? null : 'loading' };
}

/** Each row's health, only from a report of `document` itself. */
export function reportedRowHealth(
  report: ConfigurationRowsReport | null,
  document: ProjectDocument | null
): ReadonlyMap<string, ConfigurationRowHealth> {
  return report && document && report.document === document
    ? report.health
    : NO_ROW_HEALTH;
}
