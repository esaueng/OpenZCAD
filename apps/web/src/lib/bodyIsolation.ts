import { toBodyId, type ProjectDocument } from '@openzcad/shared';
import { drawingBodyReplacements } from './drawing/bodySuccessors';

/**
 * Isolation is a temporary view over the user's own hidden set: entering it
 * remembers that set, and leaving it puts the set back rather than showing
 * every body, so bodies hidden before isolating stay hidden afterwards.
 *
 * Only the user's own visibility choices persist. While isolation is on, the
 * set saved for this device (and for the account's resume state) is the one
 * from before it began, so a reload never strands bodies isolation hid.
 */
export interface BodyIsolation {
  readonly bodyId: string;
  /** The hidden set as it was before isolation began. */
  readonly priorHidden: ReadonlySet<string>;
  /** The hidden set isolation itself applied. */
  readonly appliedHidden: ReadonlySet<string>;
  /**
   * Bodies this isolation followed to `bodyId`, oldest first: each was
   * replaced one-to-one by the next (a Fillet consumes its body and makes a
   * successor). Undoing that feature brings the earlier body back.
   */
  readonly followed?: readonly string[];
  /**
   * Every body this isolation has been on, the one the user isolated first.
   * Unlike `followed` it keeps the bodies an Undo moved back from, so a
   * Redo finds them as isolation left them.
   */
  readonly visited?: readonly string[];
}

export interface IsolationStep {
  readonly hidden: Set<string>;
  readonly isolation: BodyIsolation | null;
  readonly entered: boolean;
}

/**
 * Where a recorded isolation stands against the view now on screen.
 *
 * - `active`: its body is shown and the hidden set is still the one it
 *   applied. A body made since (a feature created while isolated) is in no
 *   hidden set, so it joins the isolated view instead of ending it: it is
 *   the thing just worked on.
 * - `replaced`: the user's hidden set is no longer the one isolation applied
 *   (a manual Show or Hide, a view reset, a restored view). That choice is
 *   the user's, so the record is dropped and the set left as it is.
 * - `suspended`: a preview stands in for the model and has removed or hidden
 *   the isolated body. A preview is not a change yet, so the record waits.
 * - `moved`: the committed model replaced the isolated body one-to-one (a
 *   Fillet, Chamfer, Hole and the like consume it and make one successor),
 *   or an Undo brought back a body isolation followed from. It is still the
 *   body the user isolated, so isolation carries over to `bodyId` (#2268).
 * - `ended`: the committed model no longer shows the isolated body (deleted,
 *   consumed by a boolean, undone, or switched off by a parameter) and it has
 *   no unambiguous successor. Ending puts back the hidden set from before
 *   isolation began.
 */
export type IsolationState =
  | { readonly kind: 'none' }
  | { readonly kind: 'active'; readonly bodyId: string }
  | { readonly kind: 'replaced' }
  | { readonly kind: 'suspended' }
  | {
      readonly kind: 'moved';
      readonly bodyId: string;
      readonly followed: readonly string[];
      readonly visited: readonly string[];
    }
  | {
      readonly kind: 'ended';
      readonly reason: 'removed' | 'hidden';
      readonly hidden: Set<string>;
    };

export function bodyIsolationState(
  bodyIds: readonly string[],
  hidden: ReadonlySet<string>,
  localHidden: ReadonlySet<string>,
  recorded: BodyIsolation | null,
  previewing: boolean,
  /**
   * The one body that replaced `bodyId` through one-to-one features in the
   * committed model, or null when it has none or more than one. Never
   * guessed from names or geometry.
   */
  successorOf: (bodyId: string) => string | null = () => null
): IsolationState {
  if (!recorded) return { kind: 'none' };
  if (!sameSet(recorded.appliedHidden, localHidden))
    return { kind: 'replaced' };
  const removed = !bodyIds.includes(recorded.bodyId);
  if (!removed && !hidden.has(recorded.bodyId))
    return { kind: 'active', bodyId: recorded.bodyId };
  if (previewing) return { kind: 'suspended' };
  if (removed) {
    const followed = recorded.followed ?? [];
    const visited = recorded.visited ?? [recorded.bodyId];
    const move = (bodyId: string, path: readonly string[]): IsolationState => ({
      kind: 'moved',
      bodyId,
      followed: path,
      visited: visited.includes(bodyId) ? visited : [...visited, bodyId]
    });
    const successor = successorOf(recorded.bodyId);
    if (successor !== null && bodyIds.includes(successor))
      return move(successor, [...followed, recorded.bodyId]);
    // An Undo, a rollback or a deleted Fillet brings back a body isolation
    // followed from, or another one-to-one result of it.
    for (let index = followed.length - 1; index >= 0; index -= 1) {
      const from = followed[index]!;
      const at = bodyIds.includes(from) ? from : successorOf(from);
      if (at !== null && bodyIds.includes(at))
        return move(at, followed.slice(0, at === from ? index : index + 1));
    }
  }
  return {
    kind: 'ended',
    reason: removed ? 'removed' : 'hidden',
    hidden: new Set(restoredHidden(recorded))
  };
}

/** The isolated body while its isolation is active, otherwise null. */
export function activeIsolatedBodyId(
  bodyIds: readonly string[],
  hidden: ReadonlySet<string>,
  localHidden: ReadonlySet<string>,
  recorded: BodyIsolation | null
): string | null {
  const state = bodyIsolationState(
    bodyIds,
    hidden,
    localHidden,
    recorded,
    false
  );
  return state.kind === 'active' ? state.bodyId : null;
}

/**
 * The hidden set to save for this device: the user's own, never the one an
 * isolation applied over it.
 */
export function persistedHiddenBodyIds(
  localHidden: ReadonlySet<string>,
  recorded: BodyIsolation | null
): ReadonlySet<string> {
  return recorded && sameSet(recorded.appliedHidden, localHidden)
    ? restoredHidden(recorded)
    : localHidden;
}

/**
 * Isolate `bodyId`, or leave its recorded isolation when it is alone.
 * `hidden` is the effective hidden set (it decides whether the body is
 * already alone); `localHidden` is the user-owned set being replaced.
 */
export function toggleBodyIsolation(
  bodyIds: readonly string[],
  bodyId: string,
  hidden: ReadonlySet<string>,
  localHidden: ReadonlySet<string>,
  recorded: BodyIsolation | null
): IsolationStep {
  // A snapshot belongs only to the hidden set it applied. Anything else that
  // replaced that set since (a manual toggle, a view reset, a restored view)
  // ends the isolation session, so its stale prior set is never resurrected.
  const isolation =
    recorded && sameSet(recorded.appliedHidden, localHidden) ? recorded : null;
  if (
    isolation &&
    activeIsolatedBodyId(bodyIds, hidden, localHidden, isolation) === bodyId
  ) {
    return {
      hidden: new Set(restoredHidden(isolation)),
      isolation: null,
      entered: false
    };
  }
  const hiddenNow = new Set(bodyIds.filter((id) => id !== bodyId));
  return {
    hidden: hiddenNow,
    // Isolating a second body keeps the set from before the first.
    isolation: {
      bodyId,
      priorHidden: new Set(isolation ? restoredHidden(isolation) : localHidden),
      appliedHidden: hiddenNow
    },
    entered: true
  };
}

/**
 * Hands `bodyIds` to a toggle parameter: the caller drops them from the
 * user's hidden set, so the isolation record drops them too and stays in
 * step with it. Without this, a parameter that switches the isolated body
 * off together with another body changed the user's set out from under the
 * record, which read as `replaced`: isolation was dropped silently and the
 * bodies it hid stayed hidden, through a reload.
 */
export function releaseIsolationToParameter<T extends BodyIsolation>(
  recorded: T | null,
  bodyIds: readonly string[]
): T | null {
  if (!recorded) return recorded;
  const keep = (set: ReadonlySet<string>, drop: readonly string[]) =>
    new Set([...set].filter((id) => !drop.includes(id)));
  // The user's hide of the body they isolated spreads to every body
  // isolation followed (`restoredHidden`). A parameter taking over any of
  // them takes over that one choice, so it is released for all of them, as
  // it would be for one id. A body isolated while shown spreads nothing, so
  // the other ids keep the choices the user made for them.
  const visited = recorded.visited ?? [recorded.bodyId];
  const released =
    recorded.priorHidden.has(visited[0]!) &&
    visited.some((id) => bodyIds.includes(id))
      ? [...bodyIds, ...visited]
      : bodyIds;
  return {
    ...recorded,
    priorHidden: keep(recorded.priorHidden, released),
    appliedHidden: keep(recorded.appliedHidden, bodyIds)
  };
}

/**
 * The successor `bodyIsolationState` follows in `document`: the one body a
 * chain of one-to-one features (Fillet, Chamfer, Hole, Shell, Draft and the
 * like) made from it, as a drawing's Update proposes. A boolean, split,
 * pattern or copy has no single successor, so isolating its input still ends.
 */
export function isolatedBodySuccessor(
  document: ProjectDocument
): (bodyId: string) => string | null {
  return (bodyId) => {
    const replacements = drawingBodyReplacements(
      document,
      document.derived.bodyRepresentations,
      [toBodyId(bodyId)]
    );
    return replacements?.length === 1 ? replacements[0]!.to : null;
  };
}

const restoredBySession = new WeakMap<BodyIsolation, ReadonlySet<string>>();

/**
 * The hidden set leaving `recorded` puts back: the one from before it began,
 * adjusted for the bodies isolation followed (#2268). When the user had
 * hidden the body they isolated, every body isolation has been on is hidden
 * again, so an Undo or a Redo brings each back hidden. When it was shown,
 * the body isolated now is shown and every other id keeps its own choice,
 * so a result the user had hidden stays hidden when a Redo brings it back.
 */
function restoredHidden(recorded: BodyIsolation): ReadonlySet<string> {
  const visited = recorded.visited ?? [recorded.bodyId];
  if (visited.length < 2) return recorded.priorHidden;
  // The view's save effect re-runs when this set's identity changes, and a
  // record is never changed in place, so each record keeps one.
  const cached = restoredBySession.get(recorded);
  if (cached) return cached;
  const hidden = new Set(recorded.priorHidden);
  if (hidden.has(visited[0]!)) for (const id of visited) hidden.add(id);
  else hidden.delete(recorded.bodyId);
  restoredBySession.set(recorded, hidden);
  return hidden;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}
