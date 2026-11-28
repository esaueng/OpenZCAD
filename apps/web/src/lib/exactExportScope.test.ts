import { describe, expect, it } from 'vitest';
import type { BodyId } from '@openzcad/shared';
import type { ExactExportPlan } from '@openzcad/kernel-adapter/exact';
import { exportScope } from './exportScope';
import { EXACT_EXPORT_CHECKING, exactExportControls } from './exactExportScope';

function scopeOf(
  ids: string[],
  selected: string | null = null,
  hidden: string[] = []
) {
  return exportScope(
    ids.map((bodyId) => ({
      bodyId,
      exportable: true,
      hidden: hidden.includes(bodyId),
      withheld: false
    })),
    selected
  );
}

const note =
  'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';

function plan(overrides: Partial<ExactExportPlan>): ExactExportPlan {
  return {
    bodyIds: ['a', 'b'] as BodyId[],
    meshReferences: [],
    note: null,
    refusal: null,
    rowName: null,
    ...overrides
  };
}

describe('STEP and IGES controls read the kernel plan (#2097, #2102)', () => {
  it('adds nothing before a plan is read, and a brief check while it is', () => {
    expect(exactExportControls({ status: 'unknown' }, scopeOf(['a']))).toBe(
      null
    );
    expect(exactExportControls({ status: 'checking' }, scopeOf(['a']))).toEqual(
      {
        unavailableReason: EXACT_EXPORT_CHECKING,
        note: null,
        scopeLabel: null
      }
    );
  });

  it("says the plan's note and counts what it leaves out", () => {
    const ready = plan({ meshReferences: ['Scan'], note });
    expect(
      exactExportControls(
        { status: 'ready', plan: ready },
        scopeOf(['a', 'm', 'b'])
      )
    ).toEqual({
      unavailableReason: null,
      note,
      scopeLabel: 'exact bodies (2, 1 mesh reference left out)'
    });
    expect(
      exactExportControls(
        {
          status: 'ready',
          plan: plan({
            bodyIds: ['a'] as BodyId[],
            meshReferences: ['Scan', 'Scan 2'],
            note
          })
        },
        scopeOf(['a', 'b', 'm', 'n'], null, ['b'])
      )?.scopeLabel
    ).toBe('visible exact bodies (1, 1 hidden, 2 mesh references left out)');
    // A selection, or another row, keeps the shared label.
    expect(
      exactExportControls(
        { status: 'ready', plan: ready },
        scopeOf(['a', 'm'], 'a')
      )?.scopeLabel
    ).toBeNull();
    expect(
      exactExportControls({ status: 'ready', plan: ready }, null)?.scopeLabel
    ).toBeNull();
  });

  it("is off with the plan's refusal, and quiet for a plain plan", () => {
    const refusal =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    expect(
      exactExportControls(
        {
          status: 'ready',
          plan: plan({ bodyIds: [], meshReferences: ['Scan'], refusal })
        },
        scopeOf(['m'])
      )
    ).toEqual({ unavailableReason: refusal, note: null, scopeLabel: null });
    expect(
      exactExportControls({ status: 'ready', plan: plan({}) }, scopeOf(['a']))
    ).toBeNull();
  });
});
