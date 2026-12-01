import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  ConfigurationSet,
  FeatureId,
  FeatureNode
} from '@openzcad/shared';
import type { ConfigurationRowHealth } from '../lib/configurationRowHealth';
import { ConfigurationTable } from './ConfigurationTable';

/** Six rows: Small is active; the others each in one state. */
const names = ['Small', 'Large', 'Wide', 'Medium', 'Tall', 'Spare'];
const set: ConfigurationSet = {
  columns: [],
  rows: names.map((name) => ({
    id: name.toLowerCase(),
    name,
    parameters: {},
    suppressed: {},
    bodies: {}
  })),
  activeRowId: 'small'
};

/** The model's features: the sketch Boss and Fillet 1. */
const features = [
  {
    id: 'node_boss',
    kind: 'feature',
    featureId: 'feature_boss_sketch',
    name: 'Boss',
    data: { featureKind: 'sketch', sketchId: 'sk_boss' }
  },
  {
    id: 'node_fillet',
    kind: 'feature',
    featureId: 'feature_fillet',
    name: 'Fillet 1',
    data: { featureKind: 'fillet' }
  }
] as unknown as FeatureNode[];

const health = new Map<string, ConfigurationRowHealth>([
  // The active row is the model: whatever is said of it is not shown.
  ['small', { kind: 'ok' }],
  [
    'large',
    {
      kind: 'failed',
      failure: {
        stage: 'solve',
        reason: 'Boss is Constraints conflict.',
        sketchId: 'sk_boss',
        status: 'Constraints conflict'
      }
    }
  ],
  [
    'wide',
    {
      kind: 'stand-in',
      waiting: false,
      features: [
        {
          featureId: 'feature_fillet' as FeatureId,
          name: 'Fillet 1',
          message: 'Fillet radius is larger than the edge allows.'
        }
      ]
    }
  ],
  ['medium', { kind: 'ok' }],
  ['tall', { kind: 'checking' }],
  ['spare', { kind: 'unchecked' }]
]);

function table(onRevealRowIssue = vi.fn()) {
  render(
    <ConfigurationTable
      configurations={set}
      parameters={[]}
      features={features}
      bodies={[]}
      rowHealth={health}
      onRevealRowIssue={onRevealRowIssue}
    />
  );
  return onRevealRowIssue;
}
describe('configuration row health in the table (#2463)', () => {
  it('shows each row’s state beside its name, and none on the active row', () => {
    table();
    const state = (name: string, label: string) =>
      screen.getByRole('button', { name: `${name}: ${label}` });
    expect(state('Large', 'Failed')).toHaveAttribute('data-health', 'failed');
    expect(state('Wide', 'Stand-in')).toHaveAttribute(
      'data-health',
      'stand-in'
    );
    expect(state('Medium', 'OK')).toHaveAttribute('data-health', 'ok');
    expect(state('Tall', 'Checking')).toHaveAttribute(
      'data-health',
      'checking'
    );
    expect(state('Spare', 'Not checked')).toHaveAttribute(
      'data-health',
      'unchecked'
    );
    expect(screen.queryByRole('button', { name: /^Small:/ })).toBeNull();
    // Each indicator sits in its own row's header.
    const large = screen.getByRole('rowheader', { name: /Large/ });
    expect(
      within(large).getByRole('button', { name: 'Large: Failed' })
    ).toBeInTheDocument();
  });

  it('gives a failed row’s detail on focus, with the stage’s plain words and where to go', () => {
    table();
    const indicator = screen.getByRole('button', { name: 'Large: Failed' });
    expect(indicator).toHaveAttribute(
      'aria-description',
      "Large: sketch Boss can't be solved — constraints conflict. Select to go to sketch Boss."
    );
    fireEvent.focus(indicator);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Large · Failed');
    expect(tip).toHaveTextContent(
      "Large: sketch Boss can't be solved — constraints conflict."
    );
  });

  it('goes to the sketch or feature at fault', () => {
    const reveal = table();
    fireEvent.click(screen.getByRole('button', { name: 'Large: Failed' }));
    expect(reveal).toHaveBeenLastCalledWith('feature_boss_sketch');
    fireEvent.click(screen.getByRole('button', { name: 'Wide: Stand-in' }));
    expect(reveal).toHaveBeenLastCalledWith('feature_fillet');
    // An OK row goes nowhere.
    fireEvent.click(screen.getByRole('button', { name: 'Medium: OK' }));
    expect(reveal).toHaveBeenCalledTimes(2);
  });

  it('lists failed and stand-in rows in words under the table', () => {
    const reveal = table();
    const list = screen.getByRole('list', { name: 'Configuration problems' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      "Large: sketch Boss can't be solved — constraints conflict.Go to sketch Boss",
      "Wide: Fillet 1 doesn't build in this configuration — fillet radius is larger than the edge allows.Go to Fillet 1"
    ]);
    fireEvent.click(
      within(list).getByRole('button', { name: 'Go to sketch Boss' })
    );
    expect(reveal).toHaveBeenCalledWith('feature_boss_sketch');
  });

  it('shows no health at all without the check', () => {
    render(
      <ConfigurationTable
        configurations={set}
        parameters={[]}
        features={[]}
        bodies={[]}
      />
    );
    expect(screen.queryByRole('button', { name: /: (OK|Failed)$/ })).toBe(null);
    expect(
      screen.queryByRole('list', { name: 'Configuration problems' })
    ).toBeNull();
  });
});
