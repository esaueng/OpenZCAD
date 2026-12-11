import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EDIT_CHECK_SHOWN_AFTER_MS,
  EDIT_CHECK_SLOW_AFTER_MS,
  EditCheckProgress,
  type EditCheckReading
} from './EditCheckProgress';

describe('EditCheckProgress', () => {
  let clock = 0;
  let reading: EditCheckReading = { since: 0, queued: 0 };
  beforeEach(() => {
    vi.useFakeTimers();
    clock = 0;
    reading = { since: 0, queued: 0 };
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const advance = (ms: number) =>
    act(() => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    });
  const renderCard = (onCancel = vi.fn(), waitingFor?: string) =>
    render(
      <EditCheckProgress
        read={() => reading}
        now={() => clock}
        onCancel={onCancel}
        waitingFor={waitingFor ?? null}
      />
    );

  it('stays out of sight for a check too short to notice', () => {
    renderCard();
    advance(EDIT_CHECK_SHOWN_AFTER_MS - 500);
    expect(screen.queryByRole('region', { name: 'Edit check' })).toBeNull();
    advance(1000);
    expect(screen.getByRole('region', { name: 'Edit check' })).toBeTruthy();
  });

  it('counts the wait and the releases behind it, and cancels', () => {
    const onCancel = vi.fn();
    reading = { since: 0, queued: 2 };
    renderCard(onCancel);
    advance(5000);
    const card = screen.getByRole('region', { name: 'Edit check' });
    expect(card.textContent).toContain('2 more edits wait behind it.');
    expect(card.textContent).toContain('5 s');
    expect(card.className).not.toContain('is-slow');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('never cancels an edit that started after the one it shows', () => {
    const onCancel = vi.fn();
    reading = { since: 0, queued: 1 };
    renderCard(onCancel);
    advance(5000);
    // The edit shown landed and the one behind it started, between ticks.
    reading = { since: 4900, queued: 0 };
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).not.toHaveBeenCalled();
    // The card now reads the new check: too young to show yet.
    expect(screen.queryByRole('region', { name: 'Edit check' })).toBeNull();
    advance(2000);
    expect(
      screen.getByRole('region', { name: 'Edit check' }).textContent
    ).not.toContain('behind it');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('says what it waits on and calls a long check slow', () => {
    renderCard(vi.fn(), 'Building: Offset face (23/60)');
    advance(EDIT_CHECK_SLOW_AFTER_MS + 500);
    const card = screen.getByRole('region', { name: 'Edit check' });
    expect(card.textContent).toContain(
      'after the model finishes rebuilding (Building: Offset face (23/60))'
    );
    expect(card.textContent).toContain('taking longer than usual');
    expect(card.className).toContain('is-slow');
  });

  it('goes away once nothing is checked', () => {
    renderCard();
    advance(3000);
    reading = { since: null, queued: 0 };
    advance(500);
    expect(screen.queryByRole('region', { name: 'Edit check' })).toBeNull();
  });
});
