import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ShareLinkModePicker } from './ShareLinkModePicker';

describe('ShareLinkModePicker', () => {
  it('marks the checked option with .is-checked, the class its on state is drawn by', () => {
    // W01: the stylesheets draw the chosen option from this class, not from
    // `:has(input:checked)` (test/has-invalidation-scope.test.ts).
    const option = (name: string) =>
      screen.getByRole('radio', { name }).closest('label')!;
    const { rerender } = render(
      <ShareLinkModePicker value="tweak" onChange={vi.fn()} />
    );
    expect(screen.getByRole('radio', { name: 'Tweak' })).toBeChecked();
    expect(option('Tweak')).toHaveClass(
      'sharing-link-mode-option',
      'is-checked'
    );
    expect(option('View')).not.toHaveClass('is-checked');
    rerender(<ShareLinkModePicker value="view" onChange={vi.fn()} />);
    expect(option('View')).toHaveClass('is-checked');
    expect(option('Tweak')).not.toHaveClass('is-checked');
    // A link without history offers View alone, whatever was chosen.
    rerender(<ShareLinkModePicker value="tweak" viewOnly onChange={vi.fn()} />);
    expect(screen.getByRole('radio', { name: 'View' })).toBeChecked();
    expect(option('View')).toHaveClass('is-checked');
    expect(option('Tweak')).not.toHaveClass('is-checked');
  });
});
