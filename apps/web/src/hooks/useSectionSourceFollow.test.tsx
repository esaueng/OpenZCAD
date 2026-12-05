import { act, renderHook, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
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
      const shown = useRef(section);
      shown.current = section;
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
        shown: () => shown.current,
        move(kept, next) {
          move(next);
          shown.current = next;
          setSection((current) => (current === kept ? next : current));
        }
      });
      return { note, section, setSection };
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

  it.each(['source change', 'online'] as const)(
    'retries a failed resolver load on %s',
    async (trigger) => {
      const fail = vi.fn(() => {
        throw new TypeError('Failed to fetch dynamically imported module');
      });
      vi.doMock('../lib/sectionSourceFollow', fail);
      const { result, rerender, move } = renderFollow(
        { version: 1, bodies: [box(16)], settled: true },
        demanded,
        { lazy: true }
      );
      try {
        await act(() => vi.dynamicImportSettled());
        expect(fail).toHaveBeenCalledTimes(1);
        expect(move).not.toHaveBeenCalled();
        for (let frame = 1; frame <= 5; frame += 1) {
          await act(async () => {
            result.current.setSection({
              ...result.current.section,
              offset: -frame
            });
          });
          await act(() => vi.dynamicImportSettled());
        }
        expect(fail).toHaveBeenCalledTimes(1);
      } finally {
        vi.doUnmock('../lib/sectionSourceFollow');
      }
      // A render with a new geometry identity is not a retry trigger.
      rerender({ model: { version: 2, bodies: [box(16)], settled: true } });
      await act(() => vi.dynamicImportSettled());
      expect(move).not.toHaveBeenCalled();

      act(() => {
        if (trigger === 'online') window.dispatchEvent(new Event('online'));
        else {
          const section = result.current.section;
          const source = section.source;
          if (source?.kind !== 'reference' || source.ref.type !== 'face') {
            throw new Error('Expected a face pick.');
          }
          result.current.setSection({
            ...section,
            source: { ...source, ref: { ...source.ref, faceHash: 99 } }
          });
        }
      });
      await waitFor(() => expect(move).toHaveBeenCalledTimes(1));
      expect(result.current.section.basis?.origin[2]).toBe(16);
    }
  );

  it('defers the first import while offline, then tries once when online', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const load = vi.fn(() => ({ followSectionSource }));
    vi.doMock('../lib/sectionSourceFollow', load);
    try {
      const { result, move } = renderFollow(
        { version: 1, bodies: [box(16)], settled: true },
        demanded,
        { lazy: true }
      );
      for (let frame = 1; frame <= 5; frame += 1) {
        act(() => {
          result.current.setSection({
            ...result.current.section,
            offset: -frame
          });
        });
      }
      await act(() => vi.dynamicImportSettled());
      expect(load).not.toHaveBeenCalled();
      online.mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      await waitFor(() => expect(move).toHaveBeenCalledTimes(1));
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      online.mockRestore();
      vi.doUnmock('../lib/sectionSourceFollow');
    }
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

  it('never moves a cut a closing revision preview is putting away', () => {
    // A revision is previewed over a project with Section off, and cut on
    // the box's top there (10 tall in the revision, 16 in the project).
    const persist = vi.fn();
    const { result, rerender } = renderHook(
      ({ previewing }: { previewing: boolean }) => {
        const [section, setSection] = useState<SectionViewSettings | undefined>(
          () => pickedTop(10)
        );
        const shown = useRef(section);
        shown.current = section;
        const bodies = previewing ? [box(10)] : [box(16)];
        const note = useSectionSourceFollow({
          projectId: 'project_follow',
          section,
          geometry: { previewing },
          follow: (kept, follower) =>
            follower(kept, onFaces(built(bodies)), bodies),
          follower: followSectionSource,
          lineageDemand: demanded,
          demandLineage: vi.fn(),
          shown: () => shown.current,
          move(kept, next) {
            // Stands for the remembered cut and the exact section asked for.
            persist(next);
            shown.current = next;
            setSection((current) => (current === kept ? next : current));
          }
        });
        // Closing the preview puts the project's own view back (here,
        // Section off): on screen at once, in state on the next render.
        useEffect(() => {
          if (!previewing) return;
          return () => {
            shown.current = undefined;
            setSection(undefined);
          };
        }, [previewing]);
        return { note, section };
      },
      { initialProps: { previewing: true } }
    );
    rerender({ previewing: false });
    expect(persist).not.toHaveBeenCalled();
    expect(result.current.section).toBeUndefined();
  });
});
