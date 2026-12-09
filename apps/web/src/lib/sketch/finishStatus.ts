/**
 * What the status line says when a sketch session ends with Finish Sketch
 * (#2471). A sketch edit whose downstream rebuild fails is refused and the
 * previous model stays; History files it as "Edit not saved". Finishing
 * that sketch afterwards must not read as a completion: the status says the
 * sketch closed without that edit, with the same reason History gives.
 */

/** The last edit of a sketch session that was refused (rolled back). */
export interface SketchEditRefusalRecord {
  /** The sketch session it was refused in (`sketchSessionGenerationRef`). */
  generation: number;
  /** The sketch the edit was to; moving to another keeps the session. */
  sketchId: string;
  projectId: string;
  /** The document version the refusal left in place. */
  version: number;
  /** The reason, as History's "Edit not saved" card shows it. */
  message: string;
}

export interface SketchFinishStatus {
  text: string;
  /** True when the status carries a refused edit forward. */
  refusal: boolean;
}

/**
 * The refusal describes this Finish only when it was an edit to the sketch
 * being finished, in this session, and the document is still the one it
 * left: the same project at the same version. A later edit that saved (any
 * saved change moves the version, so Finish then falls back to "finished"),
 * another sketch opened in between, or an earlier session says nothing
 * about this Finish.
 */
export function currentSketchRefusal(
  record: SketchEditRefusalRecord | null,
  finishing: {
    generation: number;
    sketchId: string | null | undefined;
    document: { projectId: string; version: number } | null | undefined;
  }
): SketchEditRefusalRecord | null {
  const { generation, sketchId, document } = finishing;
  if (!record || !document || !sketchId) return null;
  return record.generation === generation &&
    record.sketchId === sketchId &&
    record.projectId === document.projectId &&
    record.version === document.version
    ? record
    : null;
}

export function sketchFinishStatus(
  sketchName: string | null,
  refusal: SketchEditRefusalRecord | null
): SketchFinishStatus {
  if (!refusal) {
    return {
      text: sketchName ? `${sketchName} finished.` : 'Sketch closed.',
      refusal: false
    };
  }
  const closed = `${sketchName ?? 'Sketch'} closed · edit not saved`;
  const reason = refusal.message.trim();
  if (!reason) return { text: `${closed}.`, refusal: true };
  const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  return { text: `${closed}: ${sentence}`, refusal: true };
}
