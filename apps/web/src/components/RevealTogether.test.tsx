import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OPTIONAL_HOLD_MS,
  RevealHold,
  RevealTogether,
  useHoldReveal
} from './RevealTogether';

/**
 * Settings › Encryption drew itself in four steps, each moving the one
 * before: the parts now load behind one placeholder and appear together.
 */

function Part({
  name,
  pending,
  required
}: {
  name: string;
  pending: boolean;
  required?: boolean;
}) {
  useHoldReveal(pending, required);
  return <p>{name}</p>;
}

const page = (parts: React.ReactNode) => (
  <RevealTogether placeholder={<p>Placeholder</p>}>{parts}</RevealTogether>
);
const content = (name: string) =>
  screen.getByText(name).closest<HTMLElement>('.settings-reveal')!;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('RevealTogether', () => {
  it('is there in the first frame, without easing in, when nothing waits', () => {
    render(page(<Part name="Account" pending={false} />));
    expect(content('Account')).toBeVisible();
    expect(content('Account')).not.toHaveAttribute('data-arrived');
    expect(screen.queryByText('Placeholder')).toBeNull();
  });

  it('waits for the last part, then shows them all at once', async () => {
    const at = (account: boolean, people: boolean) =>
      page(
        <>
          <Part name="Account" pending={account} required />
          <Part name="People" pending={people} />
        </>
      );
    const view = render(at(true, true));
    expect(screen.getByText('Placeholder')).toBeVisible();
    expect(content('Account')).not.toBeVisible();

    await act(async () => view.rerender(at(false, true)));
    expect(content('Account')).not.toBeVisible();

    await act(async () => view.rerender(at(false, false)));
    expect(content('Account')).toBeVisible();
    expect(content('Account')).toHaveAttribute('data-arrived');
    expect(screen.queryByText('Placeholder')).toBeNull();
  });

  it('keeps waiting while one part hands over to the next', async () => {
    const view = render(page(<RevealHold />));
    await act(async () =>
      view.rerender(page(<Part name="People" pending={true} />))
    );
    expect(content('People')).not.toBeVisible();
  });

  it('lets an optional part keep the page only so long', async () => {
    render(page(<Part name="People" pending={true} />));
    await act(async () => vi.advanceTimersByTime(OPTIONAL_HOLD_MS - 1));
    expect(content('People')).not.toBeVisible();
    await act(async () => vi.advanceTimersByTime(1));
    expect(content('People')).toBeVisible();
  });

  it('waits for a required part as long as it takes', async () => {
    render(page(<Part name="Account" pending={true} required />));
    await act(async () => vi.advanceTimersByTime(OPTIONAL_HOLD_MS * 10));
    expect(content('Account')).not.toBeVisible();
  });

  it('never hides a shown page for an optional part, and does for a required one', async () => {
    const at = (people: boolean, account: boolean) =>
      page(
        <>
          <Part name="People" pending={people} />
          <Part name="Account" pending={account} required />
        </>
      );
    const view = render(at(false, false));
    await act(async () => view.rerender(at(true, false)));
    expect(content('People')).toBeVisible();
    await act(async () => view.rerender(at(false, false)));
    // Shown all along, so it does not ease in now.
    expect(content('People')).not.toHaveAttribute('data-arrived');

    await act(async () => view.rerender(at(false, true)));
    expect(content('People')).not.toBeVisible();
    expect(screen.getByText('Placeholder')).toBeVisible();
  });
});
