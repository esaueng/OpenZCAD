import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { toBodyId } from '@openzcad/shared';
import type { BodyId, TopologySelection } from '@openzcad/shared';
import {
  demandedBodiesForInteraction,
  demandedBodiesForSelections,
  lineageDemandKey,
  mergeLineageDemand,
  normalizeLineageDemand,
  useLineageDemand
} from './lineageDemand';
import { IDLE } from './interaction/machine';

const bodyA = toBodyId('body_a');
const bodyB = toBodyId('body_b');
const NO_PICKS: readonly TopologySelection[] = [];

function edgeOn(bodyId: typeof bodyA, hash = 11): TopologySelection {
  return { bodyId, kind: 'edge', hash };
}

function faceOn(bodyId: typeof bodyA, hash = 21): TopologySelection {
  return { bodyId, kind: 'face', hash };
}

describe('lineageDemand helpers', () => {
  it('normalizes sticky demand: sorted, deduped, empty-safe', () => {
    expect(normalizeLineageDemand(undefined)).toEqual([]);
    expect(normalizeLineageDemand([])).toEqual([]);
    expect(normalizeLineageDemand([bodyB, bodyA, bodyB])).toEqual([
      bodyA,
      bodyB
    ]);
    expect(lineageDemandKey([bodyB, bodyA])).toBe(
      lineageDemandKey([bodyA, bodyB])
    );
    expect(lineageDemandKey([])).toBe('[]');
  });

  it('demands the picked body for face/edge/vertex topology', () => {
    expect(demandedBodiesForSelections(edgeOn(bodyA))).toEqual([bodyA]);
    expect(demandedBodiesForSelections(faceOn(bodyB))).toEqual([bodyB]);
    expect(
      demandedBodiesForSelections([edgeOn(bodyA, 11), faceOn(bodyA, 21)])
    ).toEqual([bodyA]);
    expect(
      demandedBodiesForSelections({ bodyId: bodyA, kind: 'body' })
    ).toEqual([]);
    expect(demandedBodiesForSelections(null)).toEqual([]);
  });

  it('demands command bodies from interaction state', () => {
    expect(demandedBodiesForInteraction(IDLE)).toEqual([]);
    expect(
      demandedBodiesForInteraction({
        mode: 'edges',
        edges: [edgeOn(bodyA, 1), edgeOn(bodyA, 2)],
        op: 'fillet',
        phase: 'armed',
        lastValue: null,
        error: null
      })
    ).toEqual([bodyA]);
  });

  it('merges without shrinking', () => {
    const merged = mergeLineageDemand(new Set([bodyA]), [bodyB]);
    expect([...merged].sort()).toEqual([bodyA, bodyB]);
    expect(mergeLineageDemand(merged, []).size).toBe(2);
  });
});

describe('useLineageDemand', () => {
  it('keeps Project picks sticky without replacing sketch selection', () => {
    const { result, rerender } = renderHook(
      ({ projectId }) =>
        useLineageDemand({ projectId, selections: [], interaction: IDLE }),
      { initialProps: { projectId: 'first' } }
    );
    act(() => result.current.addBodies([bodyB, bodyB]));
    expect(result.current.demand).toEqual([bodyB]);
    rerender({ projectId: 'first' });
    expect(result.current.demand).toEqual([bodyB]);
    rerender({ projectId: 'second' });
    expect(result.current.demand).toEqual([]);
  });

  it('has the bodies the document asks about on the first render', () => {
    const studied: readonly BodyId[] = [bodyB];
    const demands: (readonly BodyId[])[] = [];
    const { result, rerender } = renderHook(
      ({ documentBodies }) => {
        const held = useLineageDemand({
          projectId: 'project-1',
          selections: [],
          interaction: IDLE,
          documentBodies
        });
        demands.push(held.demand);
        return held;
      },
      { initialProps: { documentBodies: studied } }
    );
    expect(demands[0]).toEqual([bodyB]);
    const { demand } = result.current;
    rerender({ documentBodies: studied });
    // The same array: a new one would rebuild the model.
    expect(result.current.demand).toBe(demand);
    act(() => result.current.addBodies([bodyA]));
    expect(result.current.demand).toEqual([bodyA, bodyB].sort());
    // The last study deleted or undone, and put back: nothing to build.
    const held = result.current.demand;
    for (const documentBodies of [[], studied, []] as const) {
      rerender({ documentBodies });
      expect(result.current.demand).toBe(held);
    }
  });

  it('holds a study added and deleted without any pick in between', () => {
    const studied: readonly BodyId[] = [bodyB];
    const none: readonly BodyId[] = [];
    const { result, rerender } = renderHook(
      (input: { projectId: string; documentBodies: readonly BodyId[] }) =>
        useLineageDemand({ ...input, selections: NO_PICKS, interaction: IDLE }),
      { initialProps: { projectId: 'project-1', documentBodies: none } }
    );
    expect(result.current.demand).toEqual([]);
    rerender({ projectId: 'project-1', documentBodies: studied });
    const { demand } = result.current;
    expect(demand).toEqual([bodyB]);
    rerender({ projectId: 'project-1', documentBodies: none });
    expect(result.current.demand).toBe(demand);
    // Another project does not inherit it.
    rerender({ projectId: 'project-2', documentBodies: none });
    expect(result.current.demand).toEqual([]);
  });

  it('keeps a pick made in the render that adds a study', () => {
    const { result, rerender } = renderHook(
      (input: {
        selections: readonly TopologySelection[];
        documentBodies: readonly BodyId[];
      }) =>
        useLineageDemand({
          ...input,
          projectId: 'project-1',
          interaction: IDLE
        }),
      {
        initialProps: {
          selections: NO_PICKS,
          documentBodies: [] as readonly BodyId[]
        }
      }
    );
    rerender({ selections: [faceOn(bodyA)], documentBodies: [bodyB] });
    expect(result.current.demand).toEqual([bodyA, bodyB]);
  });

  it('stays sticky and clears on document change', () => {
    const { result, rerender } = renderHook(
      ({ projectId, selections }) =>
        useLineageDemand({ projectId, selections, interaction: IDLE }),
      {
        initialProps: {
          projectId: 'project-1',
          selections: [] as TopologySelection[]
        }
      }
    );
    expect(result.current.demand).toEqual([]);

    rerender({
      projectId: 'project-1',
      selections: [edgeOn(bodyA)]
    });
    expect(result.current.demand).toEqual([bodyA]);

    // Never shrinks while the document is open.
    rerender({ projectId: 'project-1', selections: [] });
    expect(result.current.demand).toEqual([bodyA]);

    // Grows monotonically.
    rerender({
      projectId: 'project-1',
      selections: [faceOn(bodyB)]
    });
    expect(result.current.demand).toEqual([bodyA, bodyB].sort());

    // Clears when the open document changes.
    rerender({ projectId: 'project-2', selections: [] });
    expect(result.current.demand).toEqual([]);

    // And grows again from empty in the new document.
    rerender({ projectId: 'project-2', selections: [edgeOn(bodyB)] });
    expect(result.current.demand).toEqual([bodyB]);
  });
});
