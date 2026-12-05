/**
 * S06: where a sketch starts and re-opens from the viewport.
 *
 * With no command running, the Sketch tool (its key, its tile, command
 * search, the selection chip) follows the pick: a selected planar face or a
 * selected datum plane is the plane, entered at once and normal to it, and
 * the plane prompt opens only when nothing usable is picked. A double-click
 * on a finished sketch's curves or regions re-opens that sketch, as its
 * History row's double-click does.
 */

/** What the Sketch tool does with the current pick. */
export type IdleSketchStart =
  | { kind: 'face' }
  | { kind: 'datum'; featureId: string; name: string }
  | { kind: 'wait'; reason: string }
  | { kind: 'prompt' };

export interface IdleSketchPick {
  /**
   * A command card or in-place command is open: the Sketch tool replaces it
   * and asks for a plane, as it always has, rather than taking its pick.
   */
  commandRunning: boolean;
  /** A planar face is picked (selected, or its drag handle armed). */
  planarFace: boolean;
  /** A datum plane is picked (its row or its quad), earlier than the tip. */
  datum: { featureId: string; name: string; resolved: boolean } | null;
  /** The exact build matches the document version on screen. */
  exactReady: boolean;
}

export const SKETCH_START_WAIT =
  'Edit not applied — the model is still preparing. Try again when it is ready.';

export function idleSketchStart(pick: IdleSketchPick): IdleSketchStart {
  if (pick.commandRunning) return { kind: 'prompt' };
  if (pick.planarFace) {
    // A face sketch is attached to the face's lineage, which the build on
    // screen must already hold; the prompt would only ask for it again.
    return pick.exactReady
      ? { kind: 'face' }
      : { kind: 'wait', reason: SKETCH_START_WAIT };
  }
  if (pick.datum) {
    const { featureId, name, resolved } = pick.datum;
    // As the prompt's datum buttons: a frame from the previous build would
    // put the sketch on a plane that is about to move.
    return resolved && pick.exactReady
      ? { kind: 'datum', featureId, name }
      : {
          kind: 'wait',
          reason: `Waiting for exact geometry before sketching on ${name}.`
        };
  }
  return { kind: 'prompt' };
}

/** The pick a double-click landed on, as the viewport's picker reports it. */
export interface SketchReentryCandidate {
  kind: string;
  sketchId?: string;
  region?: { sketchId: string };
}

/**
 * The finished sketch a viewport double-click re-opens, or null when the
 * double-click keeps its other meaning (an edge run, the body, fit view).
 * Inside a sketch a double-click belongs to that sketch's own tools.
 */
export function sketchReentryId(
  candidate: SketchReentryCandidate | null | undefined,
  sketching: boolean
): string | null {
  if (sketching || !candidate) return null;
  if (candidate.kind === 'region') return candidate.region?.sketchId ?? null;
  if (candidate.kind === 'sketch') return candidate.sketchId ?? null;
  return null;
}
