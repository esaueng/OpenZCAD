import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { NOTICE_PLACED_EVENT, useNoticePlaced } from './useNoticePlaced';

let resized: () => void = () => {};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Notice({ drawn }: { drawn: boolean }) {
  const [card, setCard] = useState<HTMLElement | null>(null);
  useNoticePlaced(drawn ? card : null);
  return (
    <div className="app-shell">
      <footer className="workspace-toast">
        <div ref={setCard}>
          <button type="button">Why?</button>
        </div>
      </footer>
    </div>
  );
}

describe('useNoticePlaced', () => {
  it('says when a notice comes, grows, comes to rest and goes', () => {
    const { container, rerender } = render(<Notice drawn={false} />);
    const said = vi.fn();
    container
      .querySelector('.app-shell')!
      .addEventListener(NOTICE_PLACED_EVENT, said);
    const saidBy = (change: () => void) => {
      said.mockClear();
      act(change);
      return said.mock.calls.length;
    };
    expect(saidBy(() => rerender(<Notice drawn />))).toBe(1);
    expect(saidBy(() => resized())).toBe(1);
    const footer = container.querySelector('footer')!;
    const fadeEnds = () => new Event('transitionend', { bubbles: true });
    expect(saidBy(() => footer.dispatchEvent(fadeEnds()))).toBe(1);
    // A button's own hover colour moves nothing.
    const button = container.querySelector('button')!;
    expect(saidBy(() => button.dispatchEvent(fadeEnds()))).toBe(0);
    expect(saidBy(() => rerender(<Notice drawn={false} />))).toBe(1);
    expect(saidBy(() => footer.dispatchEvent(fadeEnds()))).toBe(0);
  });
});
