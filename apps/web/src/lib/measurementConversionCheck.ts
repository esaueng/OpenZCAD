/**
 * I03 (#2361): kept Measure rows checked as part of a stored-unit
 * conversion's preflight.
 *
 * Kept measurements live beside the document, so the kernel's reference
 * re-capture never sees them, and a conversion gives every hash-named face
 * and edge (a Boolean result's, say) a new ADR-011 identity. The workbench
 * re-attaches a row after the conversion from the bodies it last saw in the
 * old unit; without those (they are held only while the project stays
 * open) the row came back Unresolved, and the preflight never said so.
 *
 * The preflight already builds the source document and the verified
 * converted one. {@link checkKeptMeasurementsAcrossConversion} re-attaches
 * every kept row between exactly those two builds, by the workbench's own
 * rule (`refreshMeasurements` with the source bodies as the old-unit
 * evidence: a unique match under the conversion's scale, never proximity).
 * The review screen lists each row that resolves before the conversion and
 * would not after it, and applying the conversion keeps each re-attached
 * row ({@link applyKeptMeasurementCheck}) on the first refresh against the
 * converted bodies, so the result no longer depends on what the workspace
 * happened to have cached.
 */
import type { DerivedBodyRepresentation, UnitSystem } from '@openzcad/shared';
import { refreshMeasurements, type Measurement } from './measurements';

/** One build's bodies, in the unit its document stores. */
export interface MeasurementCheckBuild {
  unit: UnitSystem;
  bodies: readonly DerivedBodyRepresentation[];
  /** The document version the build is of. */
  revision: number;
}

/** A kept row the conversion would leave unresolved. */
export interface LostKeptMeasurement {
  id: string;
  label: string;
}

/** What the preflight found for the open project's kept rows. */
export interface KeptMeasurementConversionCheck {
  /** The project whose rows were checked. */
  projectId: string;
  from: UnitSystem;
  to: UnitSystem;
  /**
   * Each row as it was checked, and the same row re-measured on the
   * converted build, in `to`: re-attached when its status is `current`.
   */
  rows: { before: Measurement; after: Measurement }[];
  /**
   * Rows that resolve on the source build but not on the converted one.
   * Each keeps its last reading, converted, and shows Unresolved.
   */
  lost: LostKeptMeasurement[];
}

const live = (bodies: readonly DerivedBodyRepresentation[]) =>
  bodies.filter((body) => !body.consumed);

/**
 * Re-attaches `rows` from `source` to `converted`; see the module comment.
 * A row that does not resolve on the source build either (already stale or
 * unresolved) is not the conversion's doing, so it is never listed as lost.
 */
export function checkKeptMeasurementsAcrossConversion(
  projectId: string,
  rows: readonly Measurement[],
  source: MeasurementCheckBuild,
  converted: MeasurementCheckBuild
): KeptMeasurementConversionCheck {
  const sourceBodies = live(source.bodies);
  const before = refreshMeasurements(rows, sourceBodies, source.revision, {
    force: true,
    unit: source.unit
  });
  const after = refreshMeasurements(
    rows,
    live(converted.bodies),
    converted.revision,
    {
      force: true,
      unit: converted.unit,
      previous: [{ unit: source.unit, bodies: sourceBodies }]
    }
  );
  const lost: LostKeptMeasurement[] = [];
  rows.forEach((row, index) => {
    if (
      before[index]?.status === 'current' &&
      after[index]?.status !== 'current'
    )
      lost.push({ id: row.id, label: row.label });
  });
  return {
    projectId,
    from: source.unit,
    to: converted.unit,
    rows: rows.map((row, index) => ({ before: row, after: after[index]! })),
    lost
  };
}

/**
 * What names a row's measured entities: its id, the unit it is kept in and
 * each target's identity. A refresh changes none of it (status, reading,
 * annotation and revisions are all it rewrites, an unresolved target keeping
 * its identity), so a row the workbench re-measured since the check still
 * matches; a re-pick does change it.
 */
function identityKey(row: Measurement): string {
  return JSON.stringify([
    row.id,
    row.kind,
    row.sourceUnit,
    row.targets.map((target) => [
      target.bodyId,
      target.kind,
      target.semantic,
      target.topologyId ?? null,
      target.hash ?? null,
      target.reference ?? null,
      target.identityUnit ?? null
    ])
  ]);
}

/**
 * `installed` carrying what the user set on `row` since the check: its
 * visibility and note, and its title only when they renamed it (a
 * generated title names the reading in the unit it was taken in).
 */
function withUserFields(installed: Measurement, row: Measurement): Measurement {
  const { renamed: _renamed, note: _note, ...rest } = installed;
  return {
    ...rest,
    ...(row.renamed ? { label: row.label, renamed: true } : {}),
    visible: row.visible,
    ...(row.note !== undefined ? { note: row.note } : {})
  };
}

/**
 * Whether every entity `row` names is in `bodies`, once: each target's
 * body, and exactly one face or edge with the identity the row carries.
 */
function namesPresent(
  row: Measurement,
  bodies: readonly DerivedBodyRepresentation[]
): boolean {
  return row.targets.every((target) => {
    const body = bodies.find((candidate) => candidate.bodyId === target.bodyId);
    if (!body) return false;
    if (target.kind === 'body') return true;
    const entries =
      (target.kind === 'face' ? body.topology?.faces : body.topology?.edges) ??
      [];
    // Exactly one: two entities sharing a fingerprint would leave the row
    // ambiguous there, and its original identity is what an undo (or a
    // restored checkpoint) resolves it by.
    if (target.hash !== undefined)
      return entries.filter((entry) => entry.hash === target.hash).length === 1;
    if (target.topologyId !== undefined)
      return (
        entries.filter((entry) => entry.topologyId === target.topologyId)
          .length === 1
      );
    return true;
  });
}

/**
 * `current` with each row the check re-attached, and that still names what
 * it named when checked, replaced by its converted self measured at
 * `revision` (with what the user set on it since). The workbench applies it
 * once, on the first refresh against the converted document's own
 * `bodies`, so those bodies are held when the row next needs them (an undo
 * then re-attaches it back from them, as any converted row). A converted
 * row is installed only while `bodies` still have every entity it names:
 * one edited away first (a suppressed Boolean, say) keeps the identity it
 * was kept with, which an undo resolves again. A row re-picked or deleted
 * since is left to that refresh too. Returns `current` itself when nothing
 * changes.
 */
export function applyKeptMeasurementCheck(
  current: Measurement[],
  check: KeptMeasurementConversionCheck,
  revision: number,
  bodies: readonly DerivedBodyRepresentation[]
): Measurement[] {
  const installs = new Map<string, Measurement>();
  for (const { before, after } of check.rows) {
    if (after.status !== 'current' || !namesPresent(after, bodies)) continue;
    const { checkedRevision: _checkedRevision, ...converted } = after;
    installs.set(identityKey(before), {
      ...converted,
      sourceRevision: revision
    });
  }
  let changed = false;
  const next = current.map((row) => {
    const installed = installs.get(identityKey(row));
    if (!installed) return row;
    changed = true;
    return withUserFields(installed, row);
  });
  return changed ? next : current;
}

/**
 * The outcome's sentence for rows the conversion left unresolved, with a
 * leading space, or '' when there are none (or no check ran).
 */
export function lostKeptMeasurementsSentence(
  check: KeptMeasurementConversionCheck | undefined
): string {
  const lost = check?.lost ?? [];
  if (lost.length === 0) return '';
  const names = lost.map((row) => `“${row.label}”`).join(', ');
  return lost.length === 1
    ? ` The kept measurement ${names} could not be re-attached and shows Unresolved; measure it again.`
    : ` ${lost.length} kept measurements could not be re-attached and show Unresolved (${names}); measure them again.`;
}

/**
 * The outcome's sentence for a check whose kept rows never loaded, with a
 * leading space, or ''.
 */
export function uncheckedKeptMeasurementsSentence(unchecked: boolean): string {
  return unchecked
    ? ' Kept measurements could not be read, so they were not checked; any on a Boolean result may show Unresolved.'
    : '';
}
