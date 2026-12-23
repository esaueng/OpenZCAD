import type { ProjectDocument } from '@openzcad/shared';
import { describe, expect, it } from 'vitest';
import {
  activeIsolatedBodyId,
  bodyIsolationState,
  isolatedBodySuccessor,
  persistedHiddenBodyIds,
  releaseIsolationToParameter,
  toggleBodyIsolation
} from './bodyIsolation';

const bodies = ['a', 'b', 'c', 'd'];

describe('toggleBodyIsolation', () => {
  it('restores bodies hidden before isolating instead of showing all', () => {
    const before = new Set(['c']);
    const enter = toggleBodyIsolation(bodies, 'a', before, before, null);
    expect(enter.entered).toBe(true);
    expect([...enter.hidden].sort()).toEqual(['b', 'c', 'd']);

    const leave = toggleBodyIsolation(
      bodies,
      'a',
      enter.hidden,
      enter.hidden,
      enter.isolation
    );
    expect(leave.entered).toBe(false);
    expect(leave.isolation).toBeNull();
    expect([...leave.hidden]).toEqual(['c']);
  });

  it('keeps the original hidden set when isolation moves to another body', () => {
    const before = new Set(['d']);
    const first = toggleBodyIsolation(bodies, 'a', before, before, null);
    const second = toggleBodyIsolation(
      bodies,
      'b',
      first.hidden,
      first.hidden,
      first.isolation
    );
    expect([...second.hidden].sort()).toEqual(['a', 'c', 'd']);
    const leave = toggleBodyIsolation(
      bodies,
      'b',
      second.hidden,
      second.hidden,
      second.isolation
    );
    expect([...leave.hidden]).toEqual(['d']);
  });

  it('isolates a hidden body and hides it again on leaving', () => {
    const before = new Set(['a']);
    const enter = toggleBodyIsolation(bodies, 'a', before, before, null);
    expect(enter.hidden.has('a')).toBe(false);
    const leave = toggleBodyIsolation(
      bodies,
      'a',
      enter.hidden,
      enter.hidden,
      enter.isolation
    );
    expect([...leave.hidden]).toEqual(['a']);
  });

  it('drops the snapshot once something else replaced the hidden set', () => {
    // Isolate with C hidden, then a view reset clears every hidden body.
    const before = new Set(['c']);
    const enter = toggleBodyIsolation(bodies, 'a', before, before, null);
    const reset = new Set<string>();
    // Isolating again starts a new session from the reset state, so leaving
    // it does not bring back C from before the reset.
    const again = toggleBodyIsolation(
      bodies,
      'a',
      reset,
      reset,
      enter.isolation
    );
    expect(again.entered).toBe(true);
    const leave = toggleBodyIsolation(
      bodies,
      'a',
      again.hidden,
      again.hidden,
      again.isolation
    );
    expect(leave.hidden.size).toBe(0);
  });

  it('ignores a stale snapshot when the body is alone for another reason', () => {
    const before = new Set(['c']);
    const enter = toggleBodyIsolation(bodies, 'a', before, before, null);
    // A restored view happens to hide every other body, but not through
    // this isolation: its set differs from the one isolation applied.
    const restored = new Set(['b', 'c', 'd', 'e']);
    const enterAgain = toggleBodyIsolation(
      bodies,
      'a',
      restored,
      restored,
      enter.isolation
    );
    expect(enterAgain.entered).toBe(true);
    expect(enterAgain.isolation?.priorHidden).toEqual(restored);
  });

  it('does not unhide other bodies when isolating one already alone', () => {
    // A body that is alone for another reason (e.g. after a reload) has no
    // prior set to restore.
    const alone = new Set(['b', 'c', 'd']);
    const enter = toggleBodyIsolation(bodies, 'a', alone, alone, null);
    expect(enter.entered).toBe(true);
    expect(enter.hidden).toEqual(alone);
    const leave = toggleBodyIsolation(
      bodies,
      'a',
      enter.hidden,
      enter.hidden,
      enter.isolation
    );
    expect(leave.hidden).toEqual(alone);
  });

  it('reports an active isolation only while its body is alone in its own view', () => {
    const start = new Set<string>();
    const step = toggleBodyIsolation(bodies, 'a', start, start, null);
    expect(
      activeIsolatedBodyId(bodies, step.hidden, step.hidden, step.isolation)
    ).toBe('a');
    // A manual Show, an off parameter or a removed body must not leave an
    // Exit isolation control attached to the wrong view.
    expect(
      activeIsolatedBodyId(
        bodies,
        new Set(['c', 'd']),
        new Set(['c', 'd']),
        step.isolation
      )
    ).toBeNull();
    // A body created while isolated joins the view; isolation goes on.
    expect(
      activeIsolatedBodyId(
        [...bodies, 'new'],
        step.hidden,
        step.hidden,
        step.isolation
      )
    ).toBe('a');
    expect(
      activeIsolatedBodyId(bodies, new Set(bodies), step.hidden, step.isolation)
    ).toBeNull();
    expect(
      activeIsolatedBodyId(
        ['b', 'c', 'd'],
        step.hidden,
        step.hidden,
        step.isolation
      )
    ).toBeNull();
  });
});

// QA 2026-11-14 #17: isolating, then creating or editing a feature, ended
// isolation silently and left every other body hidden, through a reload.
describe('isolation across model changes', () => {
  const before = new Set(['c']);
  const enter = toggleBodyIsolation(bodies, 'a', before, before, null);

  it('keeps isolating when a feature adds a body, and Exit restores the earlier set', () => {
    const withNew = [...bodies, 'new'];
    expect(
      bodyIsolationState(
        withNew,
        enter.hidden,
        enter.hidden,
        enter.isolation,
        false
      )
    ).toEqual({ kind: 'active', bodyId: 'a' });
    const leave = toggleBodyIsolation(
      withNew,
      'a',
      enter.hidden,
      enter.hidden,
      enter.isolation
    );
    expect(leave.entered).toBe(false);
    expect([...leave.hidden]).toEqual(['c']);
  });

  it('puts back the earlier hidden set when the model takes the isolated body away', () => {
    const state = bodyIsolationState(
      ['b', 'c', 'd'],
      enter.hidden,
      enter.hidden,
      enter.isolation,
      false
    );
    expect(state).toEqual({
      kind: 'ended',
      reason: 'removed',
      hidden: new Set(['c'])
    });
    // A parameter switching the body off ends it the same way.
    expect(
      bodyIsolationState(
        bodies,
        new Set([...enter.hidden, 'a']),
        enter.hidden,
        enter.isolation,
        false
      )
    ).toMatchObject({ kind: 'ended', reason: 'hidden' });
  });

  it('ends, restoring the earlier set, when one parameter switches off the isolated body and another', () => {
    // App's toggle handler drops the parameter's bodies from the user's set
    // and hands the same bodies to the record.
    const toggleBodies = ['a', 'b'];
    const local = new Set(
      [...enter.hidden].filter((id) => !toggleBodies.includes(id))
    );
    const recorded = releaseIsolationToParameter(enter.isolation, toggleBodies);
    const state = bodyIsolationState(
      bodies,
      new Set([...local, ...toggleBodies]),
      local,
      recorded,
      false
    );
    expect(state).toEqual({
      kind: 'ended',
      reason: 'hidden',
      hidden: new Set(['c'])
    });
    expect(persistedHiddenBodyIds(local, recorded)).toEqual(new Set(['c']));
    expect(releaseIsolationToParameter(null, toggleBodies)).toBeNull();
  });

  it('waits out a preview that drops the isolated body', () => {
    expect(
      bodyIsolationState(
        ['b', 'c', 'd'],
        enter.hidden,
        enter.hidden,
        enter.isolation,
        true
      )
    ).toEqual({ kind: 'suspended' });
  });

  it('leaves a hidden set the user replaced as it is', () => {
    expect(
      bodyIsolationState(
        bodies,
        new Set(['c', 'd']),
        new Set(['c', 'd']),
        enter.isolation,
        false
      )
    ).toEqual({ kind: 'replaced' });
    expect(bodyIsolationState(bodies, before, before, null, false)).toEqual({
      kind: 'none'
    });
  });

  it('saves the hidden set from before isolating, never the isolated one', () => {
    expect(persistedHiddenBodyIds(enter.hidden, enter.isolation)).toEqual(
      before
    );
    // Once the user replaced the set, theirs is what is saved.
    const manual = new Set(['b', 'c']);
    expect(persistedHiddenBodyIds(manual, enter.isolation)).toBe(manual);
    expect(persistedHiddenBodyIds(before, null)).toBe(before);
  });
});

// #2268: filleting an isolated body consumed it and made one successor under
// a new id; isolation ended and said the body was no longer in the model.
describe('isolation through a feature that replaces its body', () => {
  const before = new Set(['c']);
  const enter = toggleBodyIsolation(bodies, 'a', before, before, null);
  /** Only what a successor walk reads: feature nodes and body records. */
  const documentWith = (
    features: { bodyId: string; featureKind: string; targetBodyId: string }[],
    present: readonly string[],
    consumed: readonly string[]
  ) =>
    ({
      nodes: Object.fromEntries(
        features.map(({ bodyId, featureKind, targetBodyId }, index) => [
          `f${index}`,
          { kind: 'feature', bodyId, data: { featureKind, targetBodyId } }
        ])
      ),
      derived: {
        bodyRepresentations: Object.fromEntries<{
          bodyId: string;
          consumed?: boolean;
        }>([
          ...present.map((id) => [id, { bodyId: id }] as const),
          ...consumed.map((id) => [id, { bodyId: id, consumed: true }] as const)
        ])
      }
    }) as unknown as ProjectDocument;
  const filleted = ['a-fillet', 'b', 'c', 'd'];
  const fillet = documentWith(
    [{ bodyId: 'a-fillet', featureKind: 'fillet', targetBodyId: 'a' }],
    filleted,
    ['a']
  );

  it('follows a fillet to its one result and keeps the hidden sets', () => {
    const state = bodyIsolationState(
      filleted,
      enter.hidden,
      enter.hidden,
      enter.isolation,
      false,
      isolatedBodySuccessor(fillet)
    );
    expect(state).toEqual({
      kind: 'moved',
      bodyId: 'a-fillet',
      followed: ['a'],
      visited: ['a', 'a-fillet']
    });
    const moved = { ...enter.isolation!, bodyId: 'a-fillet', followed: ['a'] };
    expect(
      bodyIsolationState(
        filleted,
        enter.hidden,
        enter.hidden,
        moved,
        false,
        isolatedBodySuccessor(fillet)
      )
    ).toEqual({ kind: 'active', bodyId: 'a-fillet' });
    // Exit puts back the set from before isolating, as it did for `a`.
    const leave = toggleBodyIsolation(
      filleted,
      'a-fillet',
      enter.hidden,
      enter.hidden,
      moved
    );
    expect(leave.entered).toBe(false);
    expect([...leave.hidden]).toEqual(['c']);
    expect(persistedHiddenBodyIds(enter.hidden, moved)).toEqual(before);
  });

  it('follows a chain of finishing features and an Undo back along it', () => {
    const chamfered = ['a-chamfer', 'b', 'c', 'd'];
    const chain = documentWith(
      [
        { bodyId: 'a-fillet', featureKind: 'fillet', targetBodyId: 'a' },
        {
          bodyId: 'a-chamfer',
          featureKind: 'chamfer',
          targetBodyId: 'a-fillet'
        }
      ],
      chamfered,
      ['a', 'a-fillet']
    );
    expect(
      bodyIsolationState(
        chamfered,
        enter.hidden,
        enter.hidden,
        enter.isolation,
        false,
        isolatedBodySuccessor(chain)
      )
    ).toMatchObject({ kind: 'moved', bodyId: 'a-chamfer', followed: ['a'] });
    // Undoing the fillet brings `a` back; the document no longer has it.
    const undone = documentWith([], bodies, []);
    expect(
      bodyIsolationState(
        bodies,
        enter.hidden,
        enter.hidden,
        { ...enter.isolation!, bodyId: 'a-chamfer', followed: ['a'] },
        false,
        isolatedBodySuccessor(undone)
      )
    ).toMatchObject({ kind: 'moved', bodyId: 'a', followed: [] });
    // Rolling back to the fillet: `a` stays consumed, its fillet is shown.
    expect(
      bodyIsolationState(
        filleted,
        enter.hidden,
        enter.hidden,
        { ...enter.isolation!, bodyId: 'a-chamfer', followed: ['a'] },
        false,
        isolatedBodySuccessor(fillet)
      )
    ).toMatchObject({ kind: 'moved', bodyId: 'a-fillet', followed: ['a'] });
  });

  /** Applies a `moved` state to its record, as App does. */
  const follow = (
    recorded: NonNullable<ReturnType<typeof toggleBodyIsolation>['isolation']>,
    ids: readonly string[],
    document: ProjectDocument
  ) => {
    const state = bodyIsolationState(
      ids,
      recorded.appliedHidden,
      recorded.appliedHidden,
      recorded,
      false,
      isolatedBodySuccessor(document)
    );
    if (state.kind !== 'moved')
      throw new Error(`expected a move: ${state.kind}`);
    return {
      ...recorded,
      bodyId: state.bodyId,
      followed: state.followed,
      visited: state.visited
    };
  };
  const unfilleted = documentWith([], bodies, []);
  /** The set Exit puts back from `recorded`. */
  const exit = (
    recorded: NonNullable<ReturnType<typeof toggleBodyIsolation>['isolation']>,
    ids: readonly string[]
  ) =>
    toggleBodyIsolation(
      ids,
      recorded.bodyId,
      recorded.appliedHidden,
      recorded.appliedHidden,
      recorded
    ).hidden;

  it('keeps a body hidden before isolating hidden under its new id', () => {
    // Plate was hidden, then isolated: Exit hides it again, filleted or not.
    const hiddenFirst = new Set(['a', 'c']);
    const isolated = toggleBodyIsolation(
      bodies,
      'a',
      hiddenFirst,
      hiddenFirst,
      null
    ).isolation!;
    const filletedPlate = follow(isolated, filleted, fillet);
    // A reload while isolated saves it hidden under the id it now has, and
    // `a` keeps its own choice for when an Undo brings it back.
    const saved = persistedHiddenBodyIds(
      filletedPlate.appliedHidden,
      filletedPlate
    );
    expect(saved).toEqual(new Set(['a', 'c', 'a-fillet']));
    // The view's save effect keys on this set's identity.
    expect(
      persistedHiddenBodyIds(filletedPlate.appliedHidden, filletedPlate)
    ).toBe(saved);
    // Exit, then Undo the fillet: `a` comes back hidden, as it was left.
    expect(exit(filletedPlate, filleted)).toEqual(
      new Set(['a', 'c', 'a-fillet'])
    );
    // Undoing the fillet while isolated, then Exit, hides it again too,
    // and keeps the fillet's id hidden for a Redo.
    const undone = follow(filletedPlate, bodies, unfilleted);
    expect(undone).toMatchObject({ bodyId: 'a', followed: [] });
    expect(exit(undone, bodies)).toEqual(new Set(['a', 'c', 'a-fillet']));
  });

  it('keeps every other body its own choice while isolation follows one', () => {
    // The fillet result was hidden; rolled back before the fillet, `a` was
    // shown and isolated.
    const hiddenResult = new Set(['a-fillet', 'c']);
    const isolated = toggleBodyIsolation(
      bodies,
      'a',
      hiddenResult,
      hiddenResult,
      null
    ).isolation!;
    // Resuming follows it to the fillet, shown as `a` was.
    const resumed = follow(isolated, filleted, fillet);
    expect(exit(resumed, filleted)).toEqual(new Set(['c']));
    // Rolled back again, `a` is still the visible body the user isolated,
    // and the fillet result keeps the choice the user made for it: Exit
    // there, resume once more, and the result is hidden again.
    const rolledBack = follow(resumed, bodies, unfilleted);
    expect(rolledBack).toMatchObject({ bodyId: 'a', followed: [] });
    const left = exit(rolledBack, bodies);
    expect(left).toEqual(hiddenResult);
    expect(left.has('a')).toBe(false);
    expect(left.has('a-fillet')).toBe(true);
  });

  it('hides every body a hidden isolated body was followed through', () => {
    const hiddenFirst = new Set(['a', 'c']);
    const isolated = toggleBodyIsolation(
      bodies,
      'a',
      hiddenFirst,
      hiddenFirst,
      null
    ).isolation!;
    const chamfered = ['a-chamfer', 'b', 'c', 'd'];
    const chain = documentWith(
      [
        { bodyId: 'a-fillet', featureKind: 'fillet', targetBodyId: 'a' },
        {
          bodyId: 'a-chamfer',
          featureKind: 'chamfer',
          targetBodyId: 'a-fillet'
        }
      ],
      chamfered,
      ['a', 'a-fillet']
    );
    // Fillet, then chamfer, then Exit: undoing the chamfer brings back the
    // filleted Plate hidden, as the user had Plate.
    const chamferedPlate = follow(
      follow(isolated, filleted, fillet),
      chamfered,
      chain
    );
    expect(exit(chamferedPlate, chamfered)).toEqual(
      new Set(['a', 'c', 'a-fillet', 'a-chamfer'])
    );
    // Fillet, Undo while isolated, Exit: a Redo brings the fillet back hidden.
    const undoneWhileIsolated = follow(
      follow(isolated, filleted, fillet),
      bodies,
      unfilleted
    );
    expect(undoneWhileIsolated).toMatchObject({ bodyId: 'a', followed: [] });
    expect(exit(undoneWhileIsolated, bodies)).toEqual(
      new Set(['a', 'c', 'a-fillet'])
    );
  });

  it('hands every id of a followed body to a parameter that takes it over', () => {
    // Plate was hidden, isolated and filleted; a parameter then takes over
    // the filleted Plate and switches it off. The parameter owns its
    // visibility now, as it would for a body isolation never followed.
    const hiddenFirst = new Set(['a', 'c']);
    const filletedPlate = follow(
      toggleBodyIsolation(bodies, 'a', hiddenFirst, hiddenFirst, null)
        .isolation!,
      filleted,
      fillet
    );
    const local = new Set(
      [...filletedPlate.appliedHidden].filter((id) => id !== 'a-fillet')
    );
    const released = releaseIsolationToParameter(filletedPlate, ['a-fillet'])!;
    const state = bodyIsolationState(
      filleted,
      new Set([...local, 'a-fillet']),
      local,
      released,
      false,
      isolatedBodySuccessor(fillet)
    );
    // Undoing the parameter edit then shows Plate: no local choice is left.
    expect(state).toEqual({
      kind: 'ended',
      reason: 'hidden',
      hidden: new Set(['c'])
    });
    // A parameter taking another body leaves Plate's choices alone.
    expect(
      releaseIsolationToParameter(filletedPlate, ['b'])!.priorHidden
    ).toEqual(hiddenFirst);
  });

  it('releases only its own body to a parameter when the isolated body was shown', () => {
    // The fillet result was hidden by hand; `a`, shown and bound to a
    // parameter, was isolated before the fillet, followed to it and back.
    const hiddenResult = new Set(['a-fillet', 'c']);
    const back = follow(
      follow(
        toggleBodyIsolation(bodies, 'a', hiddenResult, hiddenResult, null)
          .isolation!,
        filleted,
        fillet
      ),
      bodies,
      unfilleted
    );
    expect(back).toMatchObject({ bodyId: 'a', visited: ['a', 'a-fillet'] });
    // The parameter switches `a` off: the result keeps the user's hide.
    const released = releaseIsolationToParameter(back, ['a'])!;
    expect(released.priorHidden).toEqual(hiddenResult);
    const local = new Set([...back.appliedHidden].filter((id) => id !== 'a'));
    expect(
      bodyIsolationState(
        bodies,
        new Set([...local, 'a']),
        local,
        released,
        false,
        isolatedBodySuccessor(unfilleted)
      )
    ).toEqual({ kind: 'ended', reason: 'hidden', hidden: hiddenResult });
  });

  it('still ends when the body has no single successor', () => {
    const ended = {
      kind: 'ended',
      reason: 'removed',
      hidden: new Set(['c'])
    };
    // A boolean consuming the body is not a one-to-one replacement.
    const union = documentWith(
      [{ bodyId: 'ab', featureKind: 'boolean', targetBodyId: 'a' }],
      ['ab', 'c', 'd'],
      ['a', 'b']
    );
    expect(
      bodyIsolationState(
        ['ab', 'c', 'd'],
        enter.hidden,
        enter.hidden,
        enter.isolation,
        false,
        isolatedBodySuccessor(union)
      )
    ).toEqual(ended);
    // Two features replacing one body leave no unambiguous successor.
    const twice = documentWith(
      [
        { bodyId: 'a1', featureKind: 'fillet', targetBodyId: 'a' },
        { bodyId: 'a2', featureKind: 'chamfer', targetBodyId: 'a' }
      ],
      ['a1', 'a2', 'b', 'c', 'd'],
      ['a']
    );
    expect(
      bodyIsolationState(
        ['a1', 'a2', 'b', 'c', 'd'],
        enter.hidden,
        enter.hidden,
        enter.isolation,
        false,
        isolatedBodySuccessor(twice)
      )
    ).toEqual(ended);
    // A preview of the fillet is not a change yet.
    expect(
      bodyIsolationState(
        filleted,
        enter.hidden,
        enter.hidden,
        enter.isolation,
        true,
        isolatedBodySuccessor(fillet)
      )
    ).toEqual({ kind: 'suspended' });
  });
});
