/**
 * #2444: the one tone an export's outcome takes, read by both the activity
 * card and the status line (and so the activity log). The card was coloured
 * from these caveats while the status line was left to read its own text,
 * so an AP242 export that left out a frame naming a deleted datum, or wrote
 * Cylindricity on a freeform face unchecked, stood in warning on the card
 * and was logged as Info.
 */
export interface ExportOutcomeCaveats {
  /** A part written as in the active configuration. */
  substituted: boolean;
  /** The PMI the AP242 file left out or wrote unchecked. */
  pmiNote: string | null;
  /** A body with a shell in separate parts. */
  shellNote: string | null;
  meshesLeftOut: number;
  heldOut: number;
  stale: number;
  /** A mesh written past its tolerance budget. */
  overLimit: boolean;
}

export function exportOutcomeTone(
  caveats: ExportOutcomeCaveats
): 'ok' | 'warning' {
  return caveats.substituted ||
    caveats.pmiNote ||
    caveats.shellNote ||
    caveats.meshesLeftOut > 0 ||
    caveats.heldOut > 0 ||
    caveats.stale > 0 ||
    caveats.overLimit
    ? 'warning'
    : 'ok';
}

/**
 * The status line's tone for that outcome, set explicitly either way: a
 * clean export of a project named "Error Check" read as a warning from its
 * text while its card said it succeeded.
 */
export function exportStatusTone(tone: 'ok' | 'warning'): 'ready' | 'warning' {
  return tone === 'warning' ? 'warning' : 'ready';
}
