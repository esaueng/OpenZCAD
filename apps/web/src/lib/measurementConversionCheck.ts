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
 * row ({@link applyKeptMeasurementCheck}) on the refreshes against the
 * converted bodies (and back, on the source unit's), so the result no
 * longer depends on what the workspace happened to have cached.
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
   * Each row as it was checked, the same row re-measured on the source
   * build (`resolved`; a refresh there can rename a target, a face named by
   * lineage whose fingerprint changed, say) and on the converted build, in
   * `to` (`after`): re-attached when its status is `current`.
   */
  rows: { before: Measurement; resolved?: Measurement; after: Measurement }[];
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
    rows: rows.map((row, index) => ({
      before: row,
      resolved: before[index]!,
      after: after[index]!
    })),
    lost
  };
}

/**
 * What names each of a row's measured entities: the target's identity with
 * the unit it was captured in. A rescale to another stored unit keeps each
 * identity's own unit, so a row rescaled since the check still matches.
 */
function targetIdentities(row: Measurement): string[] {
  return row.targets.map((target) => {
    const named =
      target.topologyId !== undefined ||
      target.hash !== undefined ||
      target.reference !== undefined;
    return JSON.stringify([
      target.bodyId,
      target.kind,
      target.semantic,
      target.topologyId ?? null,
      target.hash ?? null,
      target.reference ?? null,
      named ? (target.identityUnit ?? row.sourceUnit) : null
    ]);
  });
}

/**
 * Whether `row` names, target by target, only what one of `forms` (the same
 * row as the check saw it, in one unit or another) names there. Per target:
 * a refresh can re-attach one target of a row (a face named by lineage) and
 * leave another (a Boolean's, named by fingerprint) as it was (#2999).
 */
function namesOneOf(
  row: Measurement,
  forms: readonly (Measurement | undefined)[]
): boolean {
  const shaped = forms.filter(
    (form): form is Measurement =>
      form !== undefined &&
      form.id === row.id &&
      form.kind === row.kind &&
      form.targets.length === row.targets.length
  );
  if (shaped.length === 0) return false;
  const known = shaped.map(targetIdentities);
  return targetIdentities(row).every((identity, index) =>
    known.some((form) => form[index] === identity)
  );
}

/**
 * Whether `now`, the kept list as it is when the conversion commits, names
 * only what the check read (`read`, and `check`'s rows as re-measured on
 * the source build): a row added or re-picked since (a newer cloud record,
 * say) carries an identity the check never saw, so nothing would re-attach
 * it without the old-unit bodies (#2999). A row deleted, renamed or
 * re-measured since still counts as checked.
 */
export function keptMeasurementsChecked(
  read: readonly Measurement[],
  check: KeptMeasurementConversionCheck | undefined,
  now: readonly Measurement[]
): boolean {
  const resolved = check?.rows.map((row) => row.resolved) ?? [];
  return now.every((row) => namesOneOf(row, [...read, ...resolved]));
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
 * `current`, as the workbench refreshes it against `bodies` (stored in
 * `unit`, the document at `revision`), with each row the check re-attached
 * given the identity it has in that unit:
 *
 * - in the converted unit, a row still naming what it named when checked
 *   becomes its converted self;
 * - back in the source unit (an undo, a restored safety checkpoint), a row
 *   naming its converted self becomes the row it was when checked.
 *
 * Either way the row is measured again on `bodies` before it is installed,
 * so its reading and revision are those of the model on screen, not of
 * the build the check ran on (an edit since that kept a face's
 * fingerprint changes the reading, #2999). A row is installed only while
 * `bodies` have every entity it would name, once each; otherwise it keeps
 * the identity it has, for a later refresh to try again (the face edited
 * away and back, #2999). The workbench applies this on every refresh of
 * the project in either unit, so neither direction depends on it still
 * holding the bodies of the other unit. A row is matched target by target,
 * so one a refresh re-attached only partly (a named face re-attached, a
 * Boolean face not yet) still installs. A row re-picked or deleted since
 * is left alone, and what the user set on a row (title, note, visibility)
 * is kept. Returns `current` itself when nothing changes.
 */
export function applyKeptMeasurementCheck(
  current: Measurement[],
  check: KeptMeasurementConversionCheck,
  unit: UnitSystem,
  revision: number,
  bodies: readonly DerivedBodyRepresentation[]
): Measurement[] {
  const forward = unit === check.to;
  if (!forward && unit !== check.from) return current;
  const checked = new Map<string, (typeof check.rows)[number]>();
  for (const row of check.rows)
    if (row.after.status === 'current') checked.set(row.before.id, row);
  if (checked.size === 0) return current;
  const liveBodies = live(bodies);
  let changed = false;
  const next = current.map((row) => {
    const forms = checked.get(row.id);
    if (!forms) return row;
    const { before, resolved, after } = forms;
    // Already kept in this unit and named as it is here: the refresh
    // measures it. The unit matters as well as the names: a body target
    // is named the same in every unit.
    const home = forward ? [after] : [before, resolved];
    if (row.sourceUnit === unit && namesOneOf(row, home)) return row;
    // Named, target by target, only as the check saw it: not re-picked.
    if (!namesOneOf(row, [before, resolved, after])) return row;
    // Back in the source unit, the row as re-measured on the checked build
    // first, then as it was read: an older checkpoint may have only that.
    const swaps = forward ? [after] : [resolved, before];
    for (const swap of swaps) {
      if (!swap || !namesPresent(swap, liveBodies)) continue;
      const [measured] = refreshMeasurements([swap], liveBodies, revision, {
        force: true,
        unit
      });
      if (measured?.status !== 'current') continue;
      changed = true;
      return withUserFields(measured, row);
    }
    return row;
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
