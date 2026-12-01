import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RowSubstitution } from '@openzcad/kernel-adapter/row-substitution';
import type { ProjectDocument } from '@openzcad/shared';
import {
  RowOverrideDialog,
  rowOverrideReason,
  type RowOverrideOffer
} from './RowOverrideDialog';

const boss: RowSubstitution = {
  componentId: 'c_boss',
  componentName: 'Boss',
  rowId: 'row_large',
  rowName: 'Large',
  activeRowName: 'Small',
  kind: 'failed',
  reason: 'Distance is over-constrained.'
};
const peg: RowSubstitution = {
  ...boss,
  componentId: 'c_peg',
  componentName: 'Peg',
  rowId: 'row_wide',
  rowName: 'Wide',
  kind: 'stand-in',
  reason: 'a feature failed to rebuild in it'
};
const refusal =
  'Export refused: Boss is shown in configuration “Large”, which cannot be built: Distance is over-constrained.';

function offer(overrides: Partial<RowOverrideOffer> = {}): RowOverrideOffer {
  return {
    format: 'STEP',
    refusal,
    parts: [boss, peg],
    confirm: vi.fn(),
    ...overrides
  };
}

/** A document whose one feature is the sketch Distance, `sk_distance`. */
const withDistance = {
  featureOrder: ['f_distance'],
  nodes: {
    n_distance: {
      kind: 'feature',
      featureId: 'f_distance',
      name: 'Distance',
      data: { featureKind: 'sketch', sketchId: 'sk_distance' }
    }
  }
} as unknown as ProjectDocument;

/** Boss as the kernel offers it: Large's sketch Distance did not solve. */
const solved: RowSubstitution = {
  ...boss,
  reason: 'Distance is Constraints conflict.',
  failure: {
    stage: 'solve',
    sketchId: 'sk_distance',
    status: 'Constraints conflict'
  }
};

describe('the override dialog says why as the configuration table does', () => {
  it('words a failed solve with the health column’s formatter', () => {
    const features = Object.values(withDistance.nodes) as never;
    expect(rowOverrideReason(solved, features)).toBe(
      "sketch Distance can't be solved — constraints conflict."
    );
    // A part with no build failure keeps the words it came with.
    expect(rowOverrideReason(peg, features)).toBe(peg.reason);
  });

  it('shows the refusal in those words, never the solver’s “is Constraints conflict”', () => {
    render(
      <RowOverrideDialog
        offer={offer({
          refusal:
            'Export refused: Boss is shown in configuration “Large”, which cannot be built: Distance is Constraints conflict.',
          parts: [solved],
          document: withDistance
        })}
        onClose={vi.fn()}
      />
    );
    expect(
      screen.getByRole('dialog', { name: 'STEP export refused' })
    ).toHaveAccessibleDescription(
      "Export refused: Boss is shown in configuration “Large”, which cannot be built: sketch Distance can't be solved — constraints conflict."
    );
  });
});

describe('RowOverrideDialog (#2463)', () => {
  it('states the refusal and exactly which parts would be substituted, with nothing chosen', () => {
    const shown = offer();
    render(<RowOverrideDialog offer={shown} onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', {
      name: 'STEP export refused'
    });
    expect(dialog).toHaveAccessibleDescription(refusal);
    const parts = within(dialog).getAllByRole('listitem');
    expect(parts.map((part) => part.textContent)).toEqual([
      'Bosspinned to “Large”, which cannot be built. The file would hold it as in “Small”.',
      'Pegpinned to “Wide”, where a feature failed to rebuild. The file would hold it as in “Small”.'
    ]);
    const choice = within(dialog).getByRole('checkbox', {
      name: 'Export using the active configuration for Boss (Large) and Peg (Wide)'
    });
    // Never the default: unticked, the export button off, Cancel focused.
    expect(choice).not.toBeChecked();
    expect(
      within(dialog).getByRole('button', { name: 'Export STEP using “Small”' })
    ).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('exports once only after the choice is ticked and confirmed', async () => {
    const user = userEvent.setup();
    const shown = offer();
    const onClose = vi.fn();
    render(<RowOverrideDialog offer={shown} onClose={onClose} />);
    // A reflex Enter keeps the refusal.
    await user.keyboard('{Enter}');
    expect(onClose).toHaveBeenCalledOnce();
    expect(shown.confirm).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox'));
    // The confirmation says it is this export only, and where it is kept.
    expect(screen.getByRole('status')).toHaveTextContent(
      'This export only: Boss (Large) and Peg (Wide) are written as in “Small”, and the STEP header’s file description names each part, its pinned configuration and “Small”. The export after it asks again.'
    );
    await user.click(
      screen.getByRole('button', { name: 'Export STEP using “Small”' })
    );
    expect(shown.confirm).toHaveBeenCalledOnce();
  });

  it('starts a replacing offer unticked, Cancel focused (review P1)', async () => {
    const user = userEvent.setup();
    const first = offer();
    const { rerender } = render(
      <RowOverrideDialog offer={first} onClose={vi.fn()} />
    );
    await user.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox')).toBeChecked();
    // A second refusal replaces the open offer.
    const second = offer({ parts: [peg] });
    rerender(<RowOverrideDialog offer={second} onClose={vi.fn()} />);
    expect(
      screen.getByRole('checkbox', {
        name: 'Export using the active configuration for Peg (Wide)'
      })
    ).not.toBeChecked();
    expect(
      screen.getByRole('button', { name: 'Export STEP using “Small”' })
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(first.confirm).not.toHaveBeenCalled();
    expect(second.confirm).not.toHaveBeenCalled();
  });

  it('offers no substitution for STL, which cannot record it', () => {
    const shown = offer({ format: 'STL', parts: [boss] });
    render(<RowOverrideDialog offer={shown} onClose={vi.fn()} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'STL files have nowhere to record which parts were exported using the active configuration'
    );
    expect(screen.queryByRole('button', { name: /^Export/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeVisible();
  });

  it('names a drawing’s views and draws them before the export', async () => {
    const user = userEvent.setup();
    const front = { ...boss, componentId: 'v1', componentName: 'Front view' };
    const shown = offer({ format: 'Drawing', parts: [front] });
    render(<RowOverrideDialog offer={shown} onClose={vi.fn()} />);
    expect(
      screen.getByRole('heading', { name: 'Views that would be substituted' })
    ).toBeVisible();
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Export using the active configuration for Front view (Large)'
      })
    );
    await user.click(
      screen.getByRole('button', {
        name: 'Draw with “Small” for the next export'
      })
    );
    expect(shown.confirm).toHaveBeenCalledOnce();
  });
});
