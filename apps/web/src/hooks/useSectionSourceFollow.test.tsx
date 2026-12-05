import { renderHook, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { BodyId, GeometryBodyRepresentation } from '@openzcad/shared';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import { followSectionSource } from '../lib/sectionSourceFollow';
import {
  bodyId,
  box,
  built,
  onFaces,
  pickedTop
} from '../test/sectionSourceFixture';
import { useSectionSourceFollow } from './useSectionSourceFollow';

/** What the workspace has on screen after a rebuild: its version's bodies. */
interface Model {
  version: number;
  bodies: GeometryBodyRepresentation[];
  /** False mid-drag, or under a preview: nothing settled to read. */
  settled: boolean;
}

/**
 * The hook as the workspace wires it: the cut in state, moved by `move`,
 * which also stands for the one exact section asked for there.
 */
function renderFollow(
  initial: Model,
  lineageDemand: readonly BodyId[] = [],
  { lazy = false }: { lazy?: boolean } = {}
) {
  const move = vi.fn();
  const demandLineage = vi.fn();
  const view = renderHook(
    ({ model }: { model: Model }) => {
      const [section, setSection] = useState<SectionViewSettings>(() =>
        pickedTop(10)
      );
      // A new object every render, as a sync re-mints the document at the
      // same version: only the version and the settling say anything.
      const geometry = { version: model.version, settled: model.settled };
      const note = useSectionSourceFollow({
        projectId: 'project_follow',
        section,
        geometry,
        follow: (kept, follower) =>
          model.settled
            ? follower(kept, onFaces(built(model.bodies)), model.bodies)
            : null,
        ...(lazy ? {} : { follower: followSectionSource }),
        lineageDemand,
        demandLineage,
        move(kept, next) {
          move(next);
          setSection((current) => (current === kept ? next : current));
        }
      });
      return { note, section };
    },
    { initialProps: { model: initial } }
  );
  return { ...view, move, demandLineage };
}

const demanded = [bodyId];

describe('useSectionSourceFollow', () => {
  it('moves the cut and asks for one exact section per rebuild', () => {
    const { result, rerender, move } = renderFollow(
      { version: 1, bodies: [box(10)], settled: true },
      demanded
    );
    expect(move).not.toHaveBeenCalled();
    // A parameter edit makes the box 16 tall; the sync then commits its
    // derived state onto a new document at the same version, twice.
    for (let renders = 0; renders < 3; renders += 1) {
      rerender({ model: { version: 2, bodies: [box(16)], settled: true } });
    }
    expect(move).toHaveBeenCalledTimes(1);
    expect(result.current.section.basis).toEqual({
      origin: [10, 10, 16],
      normal: [0, 0, 1]
    });
    expect(result.current.section.offset).toBe(-0.05);
    expect(result.current.note).toBeNull();
  });

  it('loads its resolver with the first cut that has a source, then follows', async () => {
    const { result, rerender, move } = renderFollow(
      { version: 1, bodies: [box(10)], settled: true },
      demanded,
      { lazy: true }
    );
    rerender({ model: { version: 2, bodies: [box(16)], settled: true } });
    await waitFor(() => expect(move).toHaveBeenCalledTimes(1));
    expect(result.current.section.basis).toEqual({
      origin: [10, 10, 16],
      normal: [0, 0, 1]
    });
  });

  it('waits for the settled model rather than chasing a preview', () => {
    const { rerender, move } = renderFollow(
      { version: 1, bodies: [box(10)], settled: true },
      demanded
    );
    rerender({ model: { version: 2, bodies: [box(16)], settled: false } });
    expect(move).not.toHaveBeenCalled();
    rerender({ model: { version: 2, bodies: [box(16)], settled: true } });
    expect(move).toHaveBeenCalledTimes(1);
  });

  it('notes a lost face, keeps the cut, and clears the note when it resolves again', () => {
    const { result, rerender, move } = renderFollow(
      { version: 1, bodies: [box(10)], settled: true },
      demanded
    );
    const picked = result.current.section;
    rerender({ model: { version: 2, bodies: [], settled: true } });
    expect(result.current.note).toBe(
      'Face 1 · Body 1 is gone · the cut stays where it was.'
    );
    expect(result.current.section).toBe(picked);
    expect(move).not.toHaveBeenCalled();
    // Undo brings the box back.
    rerender({ model: { version: 3, bodies: [box(10)], settled: true } });
    expect(result.current.note).toBeNull();
    expect(move).not.toHaveBeenCalled();
  });

  it('asks for the body’s lineage before calling its face lost', () => {
    const bare = {
      ...box(10),
      topology: { faces: [], edges: [] }
    } as unknown as GeometryBodyRepresentation;
    const { result, rerender, demandLineage } = renderFollow({
      version: 1,
      bodies: [box(10)],
      settled: true
    });
    rerender({ model: { version: 2, bodies: [bare], settled: true } });
    expect(demandLineage).toHaveBeenCalledWith([bodyId]);
    expect(result.current.note).toBeNull();
  });
});
