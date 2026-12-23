import {
  isFeatureSuppressed,
  suppressedFeatureMessage,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import {
  blockedByLabel,
  isStalePickWarning,
  type BlockedFailure
} from './featureRepair';
import {
  blendSizesWithUnit,
  gearAdviceWithUnit,
  withoutFeatureLead,
  type RefusalSizeUnit
} from './inPlace/sizeRefusal';
import { plainRefusal } from './refusalLanguage';

export interface DiagnosticRow {
  /**
   * A React key, unique within one list: the raw warning text, and for a
   * text the list repeats, that text with the occurrence's ordinal after a
   * NUL (`rowKey`). The first occurrence keeps the bare text, so a lookup
   * by the warning still finds it.
   */
  key: string;
  featureName: string | null;
  /**
   * The plain sentence, never the kernel's own wording or an internal id;
   * except for a saved warning whose lead several feature names fit, which
   * is listed as saved (less its internal ids), since no part of it can be
   * told apart as the kernel's.
   */
  message: string;
  /** The kernel text the sentence stands for, when it was translated. */
  detail?: string;
  /**
   * The kernel's own classification, when the rebuild recorded one. A row
   * that carries it is one a reader can group or filter by cause without
   * matching the sentence.
   */
  category?: string;
  /**
   * For a row that stands for the failed picks an earlier failure blocks
   * (`blockedFailures`): how many steps it stands for. Absent otherwise.
   */
  blockedCount?: number;
}

/**
 * A lead the rebuild did not attribute. The name ends at the first `": `,
 * where the writer closes it, so a name holding quotes (`Worm "Fine"`, or
 * `Worm "Fine":Mk II`) is read whole (#3199); a name without one ends
 * where it always did.
 */
const FEATURE_PREFIX = /^Feature "((?:[^"]|"(?!:\s))+)":\s+/u;
/**
 * The row key for the `occurrence`th (0-based) appearance of `warning` in
 * one list. Two features can push the same sentence, and two rows under one
 * key leave React unable to tell them apart: clearing both while another
 * warning remains could keep a stale row on screen. NUL never appears in a
 * warning, so a suffixed key cannot equal another warning's text.
 */
function rowKey(warning: string, occurrence: number): string {
  return occurrence === 0 ? warning : `${warning}\u0000${occurrence + 1}`;
}

const INTERNAL_ID = /\s*\b(?:body|feat|feature|sketch|node)_[0-9a-f-]{8,}\b/gi;

/** `text` without internal ids, its spacing closed up. */
function withoutInternalIds(text: string): string {
  return text
    .replace(INTERNAL_ID, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const REWRITES: { pattern: RegExp; sentence: string }[] = [
  {
    pattern: /^Stored cut target .*is unavailable\.?$/i,
    sentence: 'The body this feature cuts into no longer exists.'
  },
  {
    pattern: /^Stored add target .*is unavailable\.?$/i,
    sentence: 'The body this feature adds to no longer exists.'
  },
  {
    // Also what a suppressed or failed earlier feature leaves behind.
    pattern: /^Boolean target .*is unavailable\.?$/i,
    sentence:
      'A body this feature combines is not built at this point in history.'
  }
];

/**
 * The typed warnings that describe `derived`, the derived state on screen.
 *
 * A committed document's `derived` has its `featureWarnings` stripped
 * (`attachDerivedState`), so after a rebuild settles they live only in the
 * session's attribution record. That record applies only to the exact
 * `derived` object it was taken from: commands share `derived` by reference,
 * so identity says whether it still describes what is shown.
 */
export function shownFeatureWarnings<D extends object>(
  derived: (D & { featureWarnings?: readonly FeatureWarning[] }) | undefined,
  attribution: {
    derived: object;
    featureWarnings: readonly FeatureWarning[];
  } | null
): readonly FeatureWarning[] | undefined {
  if (!derived) return undefined;
  if (derived.featureWarnings) return derived.featureWarnings;
  return attribution?.derived === derived
    ? attribution.featureWarnings
    : undefined;
}

/**
 * The `suppressed` records `document` itself implies for `warnings`, for
 * derived state the session holds no typed record of (#2248). Reopening a
 * project whose geometry is still ready reuses it without a rebuild, so the
 * saved `warnings` arrive with no attribution; each note a feature the
 * document marks suppressed would record is still a state, not a warning.
 * Any other warning stays untyped and is listed as before.
 */
export function documentSuppressionRecords(
  document: Pick<ProjectDocument, 'nodes'>,
  warnings: readonly string[]
): FeatureWarning[] {
  const listed = new Set(warnings);
  return Object.values(document.nodes).flatMap((node) => {
    if (node.kind !== 'feature' || !isFeatureSuppressed(node)) return [];
    const message = suppressedFeatureMessage(node);
    return listed.has(message)
      ? [
          {
            featureId: node.featureId,
            featureName: node.name,
            message,
            kind: 'suppressed' as const
          }
        ]
      : [];
  });
}

/**
 * The Diagnostics list as a person should read it.
 *
 * `warnings` is the rebuild's channel to the commit gate and the tests, and
 * it carries three things that do not belong in front of a user: features
 * they paused on purpose ("Suppressed; skipped during exact rebuild"), the
 * kernel's own sentences, and internal ids such as `body_cd3e…`. Suppression
 * is a state the history row already shows, so it is dropped here rather than
 * counted; the rest keeps the feature name and gets the same plain sentence
 * the tool card would show, with the original text kept as detail.
 *
 * `unit` is the document on screen (or a bare unit name): a size the
 * sentence quotes is then written in its display unit with the unit after
 * it, as the command bar and History write it (`blendSizesWithUnit`). As
 * there, only the adapter's own words get units: a lead that is not the
 * attributed feature name, removed exactly, leaves the sizes bare.
 *
 * `blocked` names the failed picks an earlier failure on the same body
 * explains (`blockedFailures`). Each "re-select the face" of theirs is the
 * same problem, so they are said once, as one row after the failure that
 * blocks them, instead of one row each.
 *
 * `leads` reads a lead the rebuild did not attribute against the names the
 * document's features have (`documentWarningLeads`): the name a lead fits,
 * or null when several fit. A known name is removed exactly, as an
 * attributed one is; a lead several names fit leaves the warning as it is,
 * because the text after any one of them may be part of another's name.
 * Without `leads` such a lead is read by `FEATURE_PREFIX`, as before.
 */
export function presentedDiagnostics(
  warnings: readonly string[],
  featureWarnings?: readonly FeatureWarning[],
  unit?: RefusalSizeUnit | null,
  blocked?: ReadonlyMap<FeatureId, BlockedFailure>,
  leads?: ReadonlyMap<string, { readonly name: string | null }>
): DiagnosticRow[] {
  const suppressed = new Set(
    (featureWarnings ?? [])
      .filter((entry) => entry.kind === 'suppressed')
      .map((entry) => entry.message)
  );
  // The rebuild's attribution carries the kernel's category alongside the
  // string it pushed, so the row this loop builds can be classified without
  // reading its words. Keyed by the message because that is what `warnings`
  // holds. It is only the fallback for an occurrence the records do not
  // reach: a message that repeats across features can stand for records
  // that differ (`refusalSource.ts` gives each edit its face's source), so
  // a row with its own occurrence's record reads that record alone.
  const refusals = new Map(
    (featureWarnings ?? []).flatMap((entry) =>
      entry.kernelRefusal ? [[entry.message, entry.kernelRefusal] as const] : []
    )
  );
  const attributed = new Map(
    (featureWarnings ?? []).map(
      (entry) => [entry.message, entry.featureName] as const
    )
  );
  // The typed records for each warning string, in order: one string can
  // stand for several features (the same name and reason), and the queue
  // gives each occurrence its own record.
  const records = new Map<string, FeatureWarning[]>();
  for (const entry of featureWarnings ?? []) {
    const queue = records.get(entry.message);
    if (queue) queue.push(entry);
    else records.set(entry.message, [entry]);
  }
  const rowFeatures: (FeatureId | undefined)[] = [];
  const blockedBy = new Map<
    FeatureId,
    { root: BlockedFailure; steps: Set<FeatureId> }
  >();
  const rows: DiagnosticRow[] = [];
  const seen = new Map<string, number>();
  for (const warning of warnings) {
    const record = records.get(warning)?.shift();
    // Counted before any row is skipped, so an occurrence's key does not
    // shift with whether an earlier one was folded or suppressed.
    const occurrence = seen.get(warning) ?? 0;
    seen.set(warning, occurrence + 1);
    const key = rowKey(warning, occurrence);
    if (suppressed.has(warning)) continue;
    // Only the blocked step's missing-pick warning folds: any other
    // warning of the same step (a history fork, say) is its own problem
    // and keeps its row (review of #2803).
    const root =
      record && isStalePickWarning(record)
        ? blocked?.get(record.featureId)
        : undefined;
    if (root && record) {
      const group = blockedBy.get(root.root.featureId);
      if (group) group.steps.add(record.featureId);
      else
        blockedBy.set(root.root.featureId, {
          root,
          steps: new Set([record.featureId])
        });
      continue;
    }
    rowFeatures[rows.length] = record?.featureId;
    // The attributed name is removed as its exact text, as the command bar
    // removes it (`withoutFeatureLead`): a name holding quotes or `": `
    // defeats the pattern, which left the whole warning as the body and
    // its sizes without a unit. The pattern reads only a lead the rebuild
    // did not attribute, and text it leaves is never given units.
    const attributedName = attributed.get(warning);
    const lead = withoutFeatureLead(warning, attributedName);
    const exact =
      attributedName != null && lead.adapterText && lead.text !== warning;
    // A saved warning has no attribution: its lead is read against the
    // document's own feature names, never cut at the first `": `, which a
    // name can hold ("QA "note": partial-wall supports must be planar"),
    // leaving the rest of the name to be read as the kernel's cause.
    const known = exact ? undefined : leads?.get(warning);
    if (known && known.name === null) {
      rows.push({
        key,
        featureName: null,
        message: withoutInternalIds(warning)
      });
      continue;
    }
    const knownName = known?.name ?? null;
    const match =
      exact || knownName !== null ? null : FEATURE_PREFIX.exec(warning);
    const featureName = exact
      ? attributedName
      : (knownName ?? match?.[1] ?? null);
    const body = (
      exact
        ? lead.text
        : knownName !== null
          ? warning.slice(`Feature "${knownName}":`.length).trim() ||
            'This operation does not produce valid geometry.'
          : match
            ? warning.slice(match[0].length)
            : warning
    ).trim();
    // The adapter's own words: the lead was removed as a known name, or
    // there was none.
    const adapterText = lead.adapterText || knownName !== null;
    // This occurrence's own record first: one sentence can come from two
    // edits whose records differ (an imported wall and one a feature made
    // word the same refusal for different ways out, `refusalSource.ts`).
    const refusal = record ? record.kernelRefusal : refusals.get(warning);
    const category = refusal?.category;
    const classified = category ? { category } : {};
    const rewrite = REWRITES.find(({ pattern }) => pattern.test(body));
    if (rewrite) {
      rows.push({
        key,
        featureName,
        message: rewrite.sentence,
        detail: body,
        ...classified
      });
      continue;
    }
    const plain = plainRefusal(body, refusal);
    // A lead neither the record nor the document's names read is not
    // removed as a known name; a gear's thickness advice still takes
    // its unit (`gearAdviceWithUnit`), but only when it is the whole body:
    // a name holding a newline would otherwise leave its own text as the
    // sentence `plainRefusal` keeps.
    const sized = !unit
      ? plain.message
      : adapterText
        ? blendSizesWithUnit(plain.message, unit)
        : plain.message === body
          ? gearAdviceWithUnit(plain.message, unit)
          : plain.message;
    const message = withoutInternalIds(sized);
    rows.push({
      key,
      featureName,
      message,
      // A body that differs only in the units its sizes gained is no detail:
      // the tooltip would repeat the sentence with bare numbers (#3199).
      ...(plain.detail || withoutInternalIds(plain.message) !== body
        ? { detail: plain.detail ?? body }
        : {}),
      ...classified
    });
  }
  if (blockedBy.size === 0) return rows;
  // Each group after the last row of the failure it hangs on, or at the end
  // when that failure has no row here.
  const after = new Map<number, DiagnosticRow[]>();
  const unplaced: DiagnosticRow[] = [];
  for (const [rootId, { root, steps }] of blockedBy) {
    const count = steps.size;
    const label = blockedByLabel(root);
    const row: DiagnosticRow = {
      key: `blocked:${rootId}`,
      featureName: null,
      message: `${count} later ${count === 1 ? 'step is' : 'steps are'} blocked by ${label}: ${count === 1 ? 'its pick was' : 'their picks were'} made on the model it built. Repair ${label} first.`,
      detail: `${count === 1 ? 'This step reports its' : 'Each of these steps reports its'} face or edge pick as missing because ${label} did not build.`,
      blockedCount: count
    };
    const index = rowFeatures.lastIndexOf(rootId);
    if (index < 0) unplaced.push(row);
    else after.set(index, [...(after.get(index) ?? []), row]);
  }
  return [
    ...rows.flatMap((row, index) => [row, ...(after.get(index) ?? [])]),
    ...unplaced
  ];
}
