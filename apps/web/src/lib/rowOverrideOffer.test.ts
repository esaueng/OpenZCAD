import { describe, expect, it, vi } from 'vitest';
import type { RowSubstitution } from '@openzcad/kernel-adapter/row-substitution';
import type { ProjectDocument } from '@openzcad/shared';
import {
  activeRowPairs,
  consentHolds,
  rowOverrideOffer
} from './rowOverrideOffer';

const part = (
  componentId: string,
  rowId: string,
  componentName = componentId
): RowSubstitution => ({
  componentId,
  componentName,
  rowId,
  rowName: rowId,
  activeRowName: 'Small',
  activeRowId: 'row_small',
  kind: 'failed',
  reason: 'It cannot be built.'
});

/** A project with `activeRowId` active and each part pinned as `pins` says. */
function project(
  pins: Record<string, string>,
  activeRowId = 'row_small',
  projectId = 'project_a'
): ProjectDocument {
  return {
    projectId,
    configurations: { activeRowId, rows: [] },
    assembly: {
      components: Object.entries(pins).map(([id, configurationId]) => ({
        id,
        configurationId
      }))
    }
  } as unknown as ProjectDocument;
}

describe('the offer a refusal makes (#2463, review P1)', () => {
  it('makes none when the refusal offers no part', () => {
    const rerun = vi.fn();
    for (const parts of [undefined, []])
      expect(
        rowOverrideOffer({
          format: '3MF',
          refusal: 'Export refused.',
          parts,
          document: null,
          runner: () => ({ document: null, rerun })
        })
      ).toBeNull();
  });

  it('confirms through the caller’s rerun, never an export of its own', () => {
    const rerun = vi.fn();
    const boss = part('c_boss', 'row_large');
    const pinned = project({ c_boss: 'row_large' });
    const offer = rowOverrideOffer({
      format: '3MF',
      refusal: 'Export refused.',
      parts: [boss],
      document: pinned,
      runner: () => ({ document: pinned, rerun })
    })!;
    expect(rerun).not.toHaveBeenCalled();
    offer.confirm();
    expect(rerun).toHaveBeenCalledExactlyOnceWith([boss]);
    expect(activeRowPairs([boss])).toEqual([
      { componentId: 'c_boss', rowId: 'row_large' }
    ]);
  });

  it('offers a refusal after a choice afresh, with every part the next export would substitute', () => {
    const rerun = vi.fn();
    const boss = part('c_boss', 'row_large');
    const peg = part('c_peg', 'row_wide');
    // Boss was confirmed; the export ran again and was refused for Peg,
    // and for Boss, now pinned to another row that fails.
    const bossNow = part('c_boss', 'row_tall');
    const now = project({ c_boss: 'row_large', c_peg: 'row_wide' });
    const offer = rowOverrideOffer({
      format: 'STEP',
      refusal: 'Export refused.',
      parts: [peg, bossNow],
      chosen: [boss],
      document: now,
      runner: () => ({ document: now, rerun })
    })!;
    expect(offer.parts).toEqual([peg, bossNow]);
    // A part not refused again stays named, so the dialog says it.
    const again = rowOverrideOffer({
      format: 'STEP',
      refusal: 'Export refused.',
      parts: [peg],
      chosen: [boss],
      document: now,
      runner: () => ({ document: now, rerun })
    })!;
    expect(again.parts).toEqual([boss, peg]);
    again.confirm();
    expect(rerun).toHaveBeenCalledExactlyOnceWith([boss, peg]);
  });
});

describe('a consent is bound to what the dialog named (#2463, re-check P1)', () => {
  const boss = part('c_boss', 'row_large');
  const offered = project({ c_boss: 'row_large' });

  it('holds while the project, the pin and the active row are as named', () => {
    expect(consentHolds([boss], offered, project({ c_boss: 'row_large' }))).toBe(
      true
    );
  });

  it('lapses when another row became active, a pin moved, or another project is open', () => {
    // Medium made active while the refused export built.
    expect(
      consentHolds([boss], offered, project({ c_boss: 'row_large' }, 'row_medium'))
    ).toBe(false);
    expect(
      consentHolds([boss], offered, project({ c_boss: 'row_wide' }))
    ).toBe(false);
    expect(consentHolds([boss], offered, project({}))).toBe(false);
    expect(
      consentHolds(
        [boss],
        offered,
        project({ c_boss: 'row_large' }, 'row_small', 'project_b')
      )
    ).toBe(false);
    expect(consentHolds([boss], offered, null)).toBe(false);
  });

  it('does nothing when confirmed in another project: never exports it (dc45055 re-check P2)', () => {
    const rerun = vi.fn();
    let now: ProjectDocument | null = offered;
    const offer = rowOverrideOffer({
      format: '3MF',
      refusal: 'Export refused.',
      parts: [boss],
      document: offered,
      runner: () => ({ document: now, rerun })
    })!;
    // Project B opened while A's refused export was still in the worker.
    now = project({}, 'row_small', 'project_b');
    offer.confirm();
    // No project open at all.
    now = null;
    offer.confirm();
    expect(rerun).not.toHaveBeenCalled();
  });

  it('decides and exports from one snapshot of the handler: the manager back on A, the handler still on B, exports nothing (b9e44b3 re-check P2)', () => {
    // As App holds them: the command manager's document, and the export
    // handlers with the document each render bound them to.
    const projectA = offered;
    const projectB = project({}, 'row_small', 'project_b');
    const exported: string[] = [];
    // Hydration has switched the manager back to A ...
    const manager: ProjectDocument = projectA;
    const handlers = {
      document: projectB as ProjectDocument | null,
      mesh: (parts: readonly RowSubstitution[] | undefined) =>
        exported.push(`${handlers.document!.projectId}:${parts ? 'substituted' : 'plain'}`)
    };
    const offer = rowOverrideOffer({
      format: '3MF',
      refusal: 'Export refused.',
      parts: [boss],
      document: projectA,
      runner: () => {
        const run = { ...handlers };
        return { document: run.document, rerun: (parts) => run.mesh(parts) };
      }
    })!;
    // ... but React has not rendered the handlers again: they export B.
    expect(manager.projectId).toBe('project_a');
    expect(handlers.document!.projectId).toBe('project_b');
    offer.confirm();
    expect(exported).toEqual([]);
    // Once the handlers are A's again, the confirmation exports A.
    handlers.document = project({ c_boss: 'row_large' });
    offer.confirm();
    expect(exported).toEqual(['project_a:substituted']);
  });

  it('runs the export again with nothing substituted once it lapsed, so it asks afresh', () => {
    const rerun = vi.fn();
    let now = offered;
    const offer = rowOverrideOffer({
      format: '3MF',
      refusal: 'Export refused.',
      parts: [boss],
      document: offered,
      runner: () => ({ document: now, rerun })
    })!;
    now = project({ c_boss: 'row_large' }, 'row_medium');
    offer.confirm();
    expect(rerun).toHaveBeenCalledExactlyOnceWith(undefined);
  });
});
