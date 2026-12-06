import type { FeatureWarning } from '@openzcad/shared';
import {
  blendSizesWithUnit,
  withoutFeatureLead,
  type RefusalSizeUnit
} from './inPlace/sizeRefusal';
import { plainRefusal } from './refusalLanguage';

export interface DiagnosticRow {
  /** Stable enough for a React key: the raw warning text. */
  key: string;
  featureName: string | null;
  /** The plain sentence, never the kernel's own wording or an internal id. */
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
   * The rebuild typed it `advisory`: the result is real and usable, only
   * approximate (a fillet fitted as a NURBS surface). Counted and listed like
   * any warning, but no step needs repair for it, so the header says how
   * many of its count are such notes (`warningNoteCount`).
   */
  advisory?: true;
}

/** How many of `rows` are advisory notes rather than problems. */
export function warningNoteCount(rows: readonly DiagnosticRow[]): number {
  return rows.filter((row) => row.advisory).length;
}

/**
 * The header warning count's name and tooltip.
 *
 * The count is every Diagnostics row, advisory notes included, while the
 * History header counts steps that need repair: a model with 64 broken steps
 * and one approximate fillet read ⚠65 in the header and ⚠64 in History, with
 * nothing to say why (beta recording, 2026-12). The notes are named here.
 */
export function warningCountText(
  count: number,
  notes: number
): { label: string; title: string } {
  const warnings = `${count} ${count === 1 ? 'warning' : 'warnings'}`;
  if (notes <= 0) {
    return {
      label: `${warnings}: show Diagnostics`,
      title: `${warnings} on this model. Show Diagnostics.`
    };
  }
  const shown = Math.min(notes, count);
  const noteWords =
    shown === count
      ? count === 1
        ? 'It is a note'
        : 'All are notes'
      : `${shown} ${shown === 1 ? 'is a note' : 'are notes'}`;
  return {
    label: `${warnings}, ${shown} ${shown === 1 ? 'note' : 'notes'}: show Diagnostics`,
    title: `${warnings} on this model. ${noteWords} on a usable, approximate result, not a step that needs repair. Show Diagnostics.`
  };
}

const FEATURE_PREFIX = /^Feature "([^"]+)":\s*/;
const INTERNAL_ID = /\s*\b(?:body|feat|feature|sketch|node)_[0-9a-f-]{8,}\b/gi;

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
 */
export function presentedDiagnostics(
  warnings: readonly string[],
  featureWarnings?: readonly FeatureWarning[],
  unit?: RefusalSizeUnit | null
): DiagnosticRow[] {
  const suppressed = new Set(
    (featureWarnings ?? [])
      .filter((entry) => entry.kind === 'suppressed')
      .map((entry) => entry.message)
  );
  // The rebuild's attribution carries the kernel's category alongside the
  // string it pushed, so the row this loop builds can be classified without
  // reading its words. Keyed by the message because that is what `warnings`
  // holds; a message that repeats across features shares one category, which
  // is true by construction — the same sentence came from the same refusal.
  const refusals = new Map(
    (featureWarnings ?? []).flatMap((entry) =>
      entry.kernelRefusal ? [[entry.message, entry.kernelRefusal] as const] : []
    )
  );
  const advisories = new Set(
    (featureWarnings ?? [])
      .filter((entry) => entry.kind === 'advisory')
      .map((entry) => entry.message)
  );
  const attributed = new Map(
    (featureWarnings ?? []).map(
      (entry) => [entry.message, entry.featureName] as const
    )
  );
  const rows: DiagnosticRow[] = [];
  for (const warning of warnings) {
    if (suppressed.has(warning)) continue;
    // The attributed name is removed as its exact text, as the command bar
    // removes it (`withoutFeatureLead`): a name holding quotes or `": `
    // defeats the pattern, which left the whole warning as the body and
    // its sizes without a unit. The pattern reads only a lead the rebuild
    // did not attribute, and text it leaves is never given units.
    const attributedName = attributed.get(warning);
    const lead = withoutFeatureLead(warning, attributedName);
    const exact =
      attributedName != null && lead.adapterText && lead.text !== warning;
    const match = exact ? null : FEATURE_PREFIX.exec(warning);
    const featureName = exact ? attributedName : (match?.[1] ?? null);
    const body = (
      exact ? lead.text : match ? warning.slice(match[0].length) : warning
    ).trim();
    const refusal = refusals.get(warning);
    const category = refusal?.category;
    const classified = {
      ...(category ? { category } : {}),
      ...(advisories.has(warning) ? { advisory: true as const } : {})
    };
    const rewrite = REWRITES.find(({ pattern }) => pattern.test(body));
    if (rewrite) {
      rows.push({
        key: warning,
        featureName,
        message: rewrite.sentence,
        detail: body,
        ...classified
      });
      continue;
    }
    const plain = plainRefusal(body, refusal);
    const sized =
      unit && lead.adapterText
        ? blendSizesWithUnit(plain.message, unit)
        : plain.message;
    const message = sized
      .replace(INTERNAL_ID, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    rows.push({
      key: warning,
      featureName,
      message,
      ...(plain.detail || message !== body
        ? { detail: plain.detail ?? body }
        : {}),
      ...classified
    });
  }
  return rows;
}
