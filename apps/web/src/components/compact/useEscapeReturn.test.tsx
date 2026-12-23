import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { describe, expect, it } from 'vitest';
import { useEscapeReturn } from './useEscapeReturn';

/**
 * The compact frame as far as the hook sees it: a tray and an empty stage
 * that go while the work is up, and the sheet's height slider that stays.
 */
function Frame({ emptyStage = false }: { emptyStage?: boolean }) {
  const chrome = useRef<HTMLDivElement | null>(null);
  const [working, setWorking] = useState(false);
  useEscapeReturn(chrome, working);
  const start = () => setWorking(true);
  // A tool that runs in the row: drawn, and focused, before it is work.
  const row = useRef<HTMLDivElement | null>(null);
  const [rowUp, setRowUp] = useState(false);
  const startInRow = () => {
    flushSync(() => setRowUp(true));
    row.current?.focus();
    setWorking(true);
  };
  return (
    <div
      className="app-shell"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        setWorking(false);
        setRowUp(false);
      }}
    >
      <div ref={chrome}>
        {emptyStage && !working ? (
          <section className="stage-empty">
            <button type="button" aria-label="Start a sketch" onClick={start}>
              Sketch
            </button>
          </section>
        ) : null}
        <div
          role="slider"
          tabIndex={0}
          aria-label="Sheet height"
          aria-valuenow={1}
          className="compact-sheet-grabber"
        />
        <div className="compact-command-row">
          {rowUp ? (
            <div
              ref={row}
              role="group"
              aria-label="Fillet command"
              tabIndex={-1}
            />
          ) : null}
        </div>
        {working ? (
          <button type="button" onClick={() => setWorking(false)}>
            Cancel
          </button>
        ) : (
          <div className="compact-tray-slot">
            <button type="button" aria-label="Sketch" onClick={start}>
              Sketch
            </button>
            <button type="button" onClick={start}>
              Box
            </button>
            <button type="button" onClick={startInRow}>
              Fillet
            </button>
            <button type="button" className="compact-tray-all">
              All tools
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const cancel = () => screen.getByRole('button', { name: 'Cancel' });
/** Two frames and a little: what the hook waits, for what must not happen. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

function press(name: string) {
  const button = screen.getByRole('button', { name });
  fireEvent.pointerDown(button);
  button.focus();
  fireEvent.click(button);
}

describe('useEscapeReturn', () => {
  it('gives the focus back to the tray button that started the work', async () => {
    render(<Frame />);
    press('Box');
    cancel().focus();
    fireEvent.keyDown(cancel(), { key: 'Escape' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Box' })).toHaveFocus()
    );
  });

  it('gives it back past the row a tool runs in, focused first', async () => {
    render(<Frame />);
    press('Fillet');
    const row = screen.getByRole('group', { name: 'Fillet command' });
    expect(row).toHaveFocus();
    fireEvent.keyDown(row, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Fillet' })).toHaveFocus()
    );
  });

  it('gives it back to the empty stage’s own button', async () => {
    render(<Frame emptyStage />);
    press('Start a sketch');
    cancel().focus();
    fireEvent.keyDown(cancel(), { key: 'Escape' });
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Start a sketch' })
      ).toHaveFocus()
    );
  });

  it('takes it off the sheet’s slider, whose ring is the whole row’s', async () => {
    render(<Frame />);
    fireEvent.click(screen.getByRole('button', { name: 'Box' }));
    const slider = screen.getByRole('slider', { name: 'Sheet height' });
    slider.focus();
    fireEvent.keyDown(slider, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'All tools' })).toHaveFocus()
    );
  });

  it('leaves it alone when nothing had it, or a tap ended the work', async () => {
    render(<Frame />);
    // Started by a shortcut, with the focus on the page.
    fireEvent.click(screen.getByRole('button', { name: 'Box' }));
    fireEvent.keyDown(cancel(), { key: 'Escape' });
    await settle();
    expect(document.body).toHaveFocus();
    // Ended by a tap on Cancel.
    press('Box');
    fireEvent.pointerDown(cancel());
    fireEvent.click(cancel());
    await settle();
    expect(document.body).toHaveFocus();
  });
});
