import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { OVERLAY_EXIT_MS } from '../hooks/useDelayedUnmount';
import { STATUS_MIN_DWELL_MS } from '../hooks/usePacedStatus';
import { EditRefusal } from './EditRefusal';
import {
  STATUS_CLOCK_STEP_MS,
  STATUS_LIFETIME_MS,
  TOUCH_STATUS_LIFETIME_MS
} from '../lib/statusLifetime';
import {
  keepMessage,
  ViewportDockExtras,
  WorkspaceReadout
} from './WorkspaceReadout';
import {
  CompactCommandRowContext,
  CompactNoticeHostContext,
  CompactStatusHostContext
} from './compact/compactSlots';

const SUMMARY = {
  prompt: 'Click a body, face, or edge · Shift+Click adds to selection',
  projectName: 'Bracket',
  featureCount: 2,
  bodyCount: 1,
  warningCount: 0,
  documentVersion: 3,
  saveState: 'synced' as const,
  searchBar: <input role="combobox" aria-label="Search commands" />
};

/** The phone's shell, as its sheet provides it: the readout draws its row. */
const COMPACT = { host: null, report() {} };

describe('WorkspaceReadout', () => {
  // The top bar reads "Saving" while a direct edit is checked; the footer
  // must not say "Saved" beside it (review of #3283).
  it.each(['synced', 'local'] as const)(
    'names an edit check instead of %s',
    (saveState) => {
      render(
        <WorkspaceReadout
          {...SUMMARY}
          status=""
          tone="ready"
          onOpenLog={vi.fn()}
          saveState={saveState}
          editPending
        />
      );
      expect(
        screen.getByLabelText('Bracket · 2 features · 1 body. Sync Checking.')
      ).toBeInTheDocument();
    }
  );

  it('keeps a save failure over an edit check', () => {
    render(
      <WorkspaceReadout
        {...SUMMARY}
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        saveState="offline"
        editPending
      />
    );
    expect(
      screen.getByLabelText('Bracket · 2 features · 1 body. Sync Offline.')
    ).toBeInTheDocument();
  });

  it('opens and closes the compact refusal without clearing the pick', async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(
      <div onPointerDown={onPick}>
        <WorkspaceReadout
          {...SUMMARY}
          status=""
          tone="ready"
          onOpenLog={vi.fn()}
          pick={<span>Box · Right face · 297.7 mm²</span>}
          notice={
            <EditRefusal
              variant="bar"
              unitLabel="mm"
              operation={{
                title: 'Resize Body',
                phase: 'failed',
                error: { message: 'Refused.', detail: 'Exact check failed.' },
                onEditCulprit: vi.fn(),
                onViewDetails: vi.fn(),
                onKeepLastValid: vi.fn(),
                onSelectAllEdges: vi.fn()
              }}
            />
          }
        />
      </div>
    );
    const why = screen.getByRole('button', { name: 'Why?' });
    for (let attempt = 0; attempt < 3; attempt++) {
      await user.click(why);
      expect(why).toHaveAttribute('aria-expanded', 'true');
      expect(
        document.getElementById(why.getAttribute('aria-controls')!)
      ).toBeVisible();
      expect(screen.getByText('The solid is unchanged.')).toBeVisible();
      await user.keyboard('{Escape}');
      expect(why).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText('The solid is unchanged.')).toBeNull();
    }
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.getByText('Box · Right face · 297.7 mm²')).toBeVisible();
  });

  it('announces a tool-state change without retaining the previous state for its dwell', () => {
    const { rerender } = render(
      <WorkspaceReadout
        {...SUMMARY}
        status="Section view off."
        tone="ready"
        onOpenLog={vi.fn()}
      />
    );
    rerender(
      <WorkspaceReadout
        {...SUMMARY}
        status="Section view on: XY plane."
        statusImmediate
        tone="ready"
        onOpenLog={vi.fn()}
      />
    );
    expect(document.querySelector('.workspace-toast-body')).toHaveTextContent(
      'Section view on: XY plane.'
    );
    expect(
      document.querySelector('.workspace-toast-body')
    ).not.toHaveTextContent('Section view off.');
  });
  it('lifts the rows above a refusal by its card, opening the whole of it from Why?', async () => {
    // #2334: the refusal ends on what to do instead, which one line cut off.
    // Since U13 owner decision 8 it reads on one line, and Why? opens the
    // whole of it; the card is what the rows above it clear.
    const refusal =
      'Cannot reorder: “Locate Offset vent” would run after “Subtract pocket and vent” already replaced “Offset vent”, which branches the history. Keep “Locate Offset vent” before “Subtract pocket and vent”.';
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          0,
          this.classList.contains('workspace-toast-pill') ? 62.4 : 0
        );
      });
    // One line cuts it short: Why? opens the rest.
    const cut = vi
      .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('role') === 'status' ? 900 : 0;
      });
    try {
      const view = (status: string) => (
        <div className="viewer-area">
          <WorkspaceReadout
            {...SUMMARY}
            status={status}
            statusImmediate
            tone="warning"
            statusRefusal={status === refusal}
            onOpenLog={vi.fn()}
          />
        </div>
      );
      const { rerender, container } = render(view(refusal));
      const viewer = container.querySelector<HTMLElement>('.viewer-area')!;
      const toast = screen.getByRole('contentinfo');
      expect(toast).toHaveClass('is-refusal');
      expect(toast).toHaveTextContent(refusal);
      expect(viewer.style.getPropertyValue('--workspace-toast-live-h')).toBe(
        '63px'
      );
      expect(viewer.style.getPropertyValue('--workspace-status-live-h')).toBe(
        '63px'
      );
      const why = screen.getByRole('button', { name: 'Why?' });
      expect(why).toHaveAttribute('aria-expanded', 'false');
      await userEvent.setup().click(why);
      expect(why).toHaveAttribute('aria-expanded', 'true');
      expect(toast).toHaveClass('is-expanded');
      // An ordinary warning keeps its single line and the lane's fixed row.
      rerender(view('Rebuild finished with 1 warning.'));
      expect(toast).not.toHaveClass('is-refusal');
      expect(viewer.style.getPropertyValue('--workspace-toast-live-h')).toBe(
        ''
      );
      // #2414: its card's height still goes to a phone's panel lane, which
      // lifts clear of a status the phone wraps; nothing else reads it.
      expect(viewer.style.getPropertyValue('--workspace-status-live-h')).toBe(
        '63px'
      );
      rerender(view(''));
      expect(viewer.style.getPropertyValue('--workspace-status-live-h')).toBe(
        ''
      );
    } finally {
      rect.mockRestore();
      cut.mockRestore();
    }
  });

  it('follows a refusal onto a full compact sheet, where nothing lifts by it', () => {
    // Over a full sheet the line is drawn in the notice host, at the
    // sheet's foot; the notice stands at the top (compact-shell.css), so
    // the line's height is published nowhere there.
    const refusal =
      'Cannot reorder: “Locate Offset vent” would run after “Subtract pocket and vent” already replaced “Offset vent”. Keep “Locate Offset vent” before “Subtract pocket and vent”.';
    const observed: Element[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(target: Element) {
          observed.push(target);
        }
        unobserve() {}
        disconnect() {}
      }
    );
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          0,
          this.classList.contains('workspace-toast-pill') ? 80.2 : 0
        );
      });
    const host = document.createElement('div');
    host.className = 'compact-notice-host';
    document.body.append(host);
    try {
      const view = (full: boolean) => (
        <CompactCommandRowContext.Provider value={COMPACT}>
          <CompactNoticeHostContext.Provider value={host}>
            <CompactStatusHostContext.Provider value={full ? host : null}>
              <div className="viewer-area">
                <WorkspaceReadout
                  {...SUMMARY}
                  status={refusal}
                  statusImmediate
                  tone="warning"
                  statusRefusal
                  onOpenLog={vi.fn()}
                />
              </div>
            </CompactStatusHostContext.Provider>
          </CompactNoticeHostContext.Provider>
        </CompactCommandRowContext.Provider>
      );
      const { rerender, container } = render(view(false));
      const viewer = container.querySelector<HTMLElement>('.viewer-area')!;
      expect(viewer.style.getPropertyValue('--workspace-toast-live-h')).toBe(
        '81px'
      );
      expect(host.style.getPropertyValue('--workspace-toast-live-h')).toBe('');
      expect(observed.at(-1)).toBe(
        viewer.querySelector('.workspace-toast-pill')
      );
      // The full sheet draws the line on the host: a new node, and the
      // stage it left keeps no stale height.
      rerender(view(true));
      const moved = host.querySelector('.workspace-toast-body');
      expect(moved).not.toBeNull();
      expect(viewer.querySelector('.workspace-toast')).toBeNull();
      expect(viewer.style.getPropertyValue('--workspace-toast-live-h')).toBe(
        ''
      );
      expect(host.style.getPropertyValue('--workspace-toast-live-h')).toBe('');
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
      host.remove();
    }
  });

  it('keeps a refusal until it is closed, and its row reserved through the fade', () => {
    // Dropped at once, the Undo above came down over the refusal's last
    // lines while they were still fading out. A refusal stays until it is
    // closed (U13 owner decision 8), however long it has been up.
    vi.useFakeTimers();
    const refusal =
      'Cannot reorder: “Locate vent” would run after “Subtract 1” already replaced “vent”. Keep “Locate vent” before “Subtract 1”.';
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          0,
          this.classList.contains('workspace-toast-pill') ? 62 : 0
        );
      });
    try {
      const view = (statusAt: number) => (
        <div className="viewer-area">
          <WorkspaceReadout
            {...SUMMARY}
            status={refusal}
            statusAt={statusAt}
            statusImmediate
            tone="warning"
            statusRefusal
            onOpenLog={vi.fn()}
          />
        </div>
      );
      const { container } = render(view(Date.now()));
      const viewer = container.querySelector<HTMLElement>('.viewer-area')!;
      const toast = screen.getByRole('contentinfo');
      expect(toast).toHaveClass('is-refusal');
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS * 2);
      });
      expect(toast).not.toHaveClass('hidden');
      // Closed: hidden, and fading out with its text still drawn.
      act(() => {
        screen.getByRole('button', { name: 'Dismiss' }).click();
      });
      expect(toast).toHaveClass('hidden');
      expect(toast).toHaveTextContent(refusal);
      expect(toast).toHaveClass('is-refusal');
      expect(viewer.style.getPropertyValue('--workspace-toast-live-h')).toBe(
        '62px'
      );
      act(() => {
        vi.advanceTimersByTime(OVERLAY_EXIT_MS);
      });
      expect(toast).not.toHaveClass('is-refusal');
      expect(viewer.style.getPropertyValue('--workspace-toast-live-h')).toBe(
        ''
      );
    } finally {
      rect.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps a warning standing over a full compact sheet through its fade', () => {
    // #2434: over a full sheet a status with nothing to tap steps aside,
    // and a refusal or warning went with it. Marked as standing, it keeps
    // its place, held until its fade has run.
    vi.useFakeTimers();
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          0,
          this.classList.contains('workspace-toast-body') ? 40.3 : 0
        );
      });
    const host = document.createElement('div');
    host.className = 'compact-notice-host';
    document.body.append(host);
    try {
      const view = (
        status: string,
        tone: 'ready' | 'warning',
        statusAt: number
      ) => (
        <CompactCommandRowContext.Provider value={COMPACT}>
          <CompactNoticeHostContext.Provider value={host}>
            <CompactStatusHostContext.Provider value={host}>
              <div className="viewer-area">
                <WorkspaceReadout
                  {...SUMMARY}
                  status={status}
                  statusAt={statusAt}
                  statusImmediate
                  tone={tone}
                  onOpenLog={vi.fn()}
                />
              </div>
            </CompactStatusHostContext.Provider>
          </CompactNoticeHostContext.Provider>
        </CompactCommandRowContext.Provider>
      );
      const warning = 'Rebuild finished with 1 warning.';
      const { rerender } = render(view(warning, 'warning', Date.now()));
      const toast = screen.getByRole('contentinfo');
      expect(host).toContainElement(toast);
      expect(toast).toHaveClass('is-standing');
      expect(toast).not.toHaveClass('is-refusal');
      // Expired: fading out, still standing.
      rerender(view(warning, 'warning', 0));
      expect(toast).toHaveClass('hidden');
      expect(toast).toHaveClass('is-standing');
      act(() => {
        vi.advanceTimersByTime(OVERLAY_EXIT_MS);
      });
      expect(toast).not.toHaveClass('is-standing');
      // An ordinary status may still step aside.
      rerender(view('Added box.', 'ready', Date.now()));
      expect(toast).not.toHaveClass('hidden');
      expect(toast).not.toHaveClass('is-standing');
      expect(host.style.getPropertyValue('--workspace-toast-live-h')).toBe('');
    } finally {
      rect.mockRestore();
      vi.useRealTimers();
      host.remove();
    }
  });

  it('spares a standing status where a full compact sheet hides the rest', () => {
    // #2434: the rule that sends an actionless status aside over a full
    // sheet hid a refused reorder entirely, and the notice's lifts were
    // written as a :has() inside :has(), which no browser accepts, so
    // every one of them was dropped.
    const css = readFileSync(
      resolve(__dirname, '../styles/components/compact-shell.css'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
      selectors: match[1]!
        .split(/,(?![^(]*\))/)
        .map((selector) => selector.replace(/\s+/g, ' ').trim()),
      body: match[2]!
    }));
    const nestedHas = (selector: string) => {
      for (
        let at = selector.indexOf(':has(');
        at >= 0;
        at = selector.indexOf(':has(', at + 1)
      ) {
        let depth = 0;
        let end = at + 4;
        for (; end < selector.length; end += 1) {
          if (selector[end] === '(') depth += 1;
          else if (selector[end] === ')' && --depth === 0) break;
        }
        if (selector.slice(at + 5, end).includes(':has(')) return true;
      }
      return false;
    };
    expect(
      rules.flatMap(({ selectors }) => selectors).filter(nestedHas)
    ).toEqual([]);
    const stepAside = rules.filter(
      ({ selectors, body }) =>
        /opacity:\s*0/.test(body) &&
        selectors.some((selector) =>
          selector.includes('.compact-notice-host .workspace-toast:')
        )
    );
    expect(stepAside).toHaveLength(1);
    for (const selector of stepAside[0]!.selectors) {
      expect(selector).toMatch(
        /:not\(:has\(\.workspace-toast-undo\), \.is-standing\)/
      );
    }
    // The notice stands at the stage's top, never stacked on the line at
    // the sheet's foot: no rule lifts it by the line any more.
    expect(
      rules.filter(
        ({ selectors, body }) =>
          /margin-bottom/.test(body) &&
          selectors.some((selector) =>
            selector.includes('.compact-notice-host:has(')
          )
      )
    ).toEqual([]);
  });

  it('publishes nothing on the host for a line with an action over a full sheet', () => {
    // Over a full sheet the line and its action (Turn off section) stand
    // at the sheet's foot and the notice at the top (compact-shell.css):
    // the notice no longer lifts by the line's height, so none is kept.
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          0,
          this.classList.contains('workspace-toast-body') ? 90.2 : 0
        );
      });
    const host = document.createElement('div');
    host.className = 'compact-notice-host';
    document.body.append(host);
    try {
      render(
        <CompactCommandRowContext.Provider value={COMPACT}>
          <CompactNoticeHostContext.Provider value={host}>
            <CompactStatusHostContext.Provider value={host}>
              <div className="viewer-area">
                <WorkspaceReadout
                  {...SUMMARY}
                  status="Deleted Long name."
                  statusImmediate
                  tone="running"
                  geometryStatus={{
                    phase: 'Rebuilding geometry…',
                    projection: 'showing the previous result'
                  }}
                  section={{
                    label: 'Section · XY',
                    note: null,
                    onTurnOff: vi.fn()
                  }}
                  onOpenLog={vi.fn()}
                />
              </div>
            </CompactStatusHostContext.Provider>
          </CompactNoticeHostContext.Provider>
        </CompactCommandRowContext.Provider>
      );
      const toast = screen.getByRole('contentinfo');
      expect(host).toContainElement(toast);
      expect(toast).toHaveClass('has-action');
      expect(host.style.getPropertyValue('--workspace-toast-live-h')).toBe('');
    } finally {
      rect.mockRestore();
      host.remove();
    }
    const css = readFileSync(
      resolve(__dirname, '../styles/components/compact-shell.css'),
      'utf8'
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, ' ');
    expect(css).toMatch(
      /\.app-shell\[data-shell='compact'\] \.compact-notice-host \.toast \{[^}]*top: var\(--compact-notice-top\);[^}]*bottom: auto;/
    );
    expect(css).toContain(
      ".app-shell[data-shell='compact']:has(.compact-notice-host .toast:not(.closing)) .workspace.column-layout :is(.workspace-toast, .activity-lane) { top: calc( var(--compact-notice-top) + var(--compact-notice-h, 28px) + var(--sp-1) ); }"
    );
  });

  it('draws a taller refusal replacing a drawn status hidden until the notice has glided', () => {
    // Review of #2438: on the stage a refusal fades in after the Undo
    // notice's glide, but one taking the place of a status already drawn
    // had no fade to delay and stood under the notice's foot at once.
    vi.useFakeTimers();
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          0,
          this.classList.contains('workspace-toast-pill')
            ? (this.textContent?.length ?? 0) > 60
              ? 56
              : 28
            : 0
        );
      });
    try {
      const view = (status: string, statusAt: number) => (
        <div className="viewer-area">
          <WorkspaceReadout
            {...SUMMARY}
            status={status}
            statusAt={statusAt}
            statusImmediate
            tone="warning"
            statusRefusal={status.startsWith('Cannot')}
            onOpenLog={vi.fn()}
          />
        </div>
      );
      const { rerender } = render(
        view('Cannot reorder: "Lug" would run first.', Date.now())
      );
      const toast = screen.getByRole('contentinfo');
      expect(toast).toHaveClass('is-refusal');
      expect(toast).not.toHaveClass('is-entering');
      const longer =
        'Cannot reorder: "Lug" would run after "Cut" already replaced "Plate", which branches the history.';
      rerender(view(longer, Date.now() + 1));
      expect(toast).toHaveTextContent(longer);
      expect(toast).toHaveClass('is-entering');
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(toast).not.toHaveClass('is-entering');
      // No taller: nothing moves, so nothing waits.
      rerender(view(`${longer} Keep it.`, Date.now() + 2));
      expect(toast).not.toHaveClass('is-entering');
    } finally {
      rect.mockRestore();
      vi.useRealTimers();
    }
    const css = readFileSync(
      resolve(__dirname, '../styles/components/quiet-stage.css'),
      'utf8'
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\s+/g, ' ');
    expect(css).toContain(
      '.workspace-toast.is-refusal.is-entering:not(.hidden) { opacity: 0; transition: none; }'
    );
  });

  it('draws a refusal its Why? opens onto a longer detail hidden until the notice has glided', () => {
    // #3020: the detail Why? opens is drawn beside the line, inside the
    // card, not inside the line. The card grows (the Undo notice lifts by
    // it) while the line keeps its height, and the opened refusal stood at
    // once under the notice's foot for its glide.
    vi.useFakeTimers();
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const height = this.classList.contains('workspace-toast-body')
          ? 28
          : this.classList.contains('workspace-toast-pill')
            ? this.querySelector('.workspace-toast-detail')
              ? 74
              : 28
            : 0;
        return new DOMRect(0, 0, 0, height);
      });
    try {
      render(
        <div className="viewer-area">
          <WorkspaceReadout
            {...SUMMARY}
            status="Cannot fillet: radius too large."
            statusAt={Date.now()}
            statusImmediate
            tone="warning"
            statusRefusal
            statusDetail="fillet_r: Radius 999 mm is larger than the shortest adjacent edge allows; the blend would consume the neighbouring faces of the body."
            onOpenLog={vi.fn()}
          />
        </div>
      );
      const toast = screen.getByRole('contentinfo');
      expect(toast).toHaveClass('is-refusal');
      expect(toast).not.toHaveClass('is-entering');
      act(() => {
        screen.getByRole('button', { name: 'Why?' }).click();
      });
      expect(toast.querySelector('.workspace-toast-detail')).not.toBeNull();
      expect(toast).toHaveClass('is-entering');
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(toast).not.toHaveClass('is-entering');
    } finally {
      rect.mockRestore();
      vi.useRealTimers();
    }
  });

  it('draws a one-line refusal replacing an ordinary status without waiting', () => {
    // #3020: the row is now the card, which holds the line and its actions.
    // A one-line refusal's card is the 28px row the ordinary status stood
    // at, so the notice does not move and the refusal does not start hidden.
    vi.useFakeTimers();
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return new DOMRect(
          0,
          0,
          0,
          this.classList.contains('workspace-toast-pill')
            ? 28
            : this.classList.contains('workspace-toast-body')
              ? 16
              : 0
        );
      });
    try {
      const view = (status: string, statusAt: number, refusal: boolean) => (
        <div className="viewer-area">
          <WorkspaceReadout
            {...SUMMARY}
            status={status}
            statusAt={statusAt}
            statusImmediate
            tone={refusal ? 'warning' : 'ready'}
            statusRefusal={refusal}
            onOpenLog={vi.fn()}
          />
        </div>
      );
      const { rerender } = render(view('Added box.', Date.now(), false));
      const toast = screen.getByRole('contentinfo');
      expect(toast).not.toHaveClass('hidden');
      expect(toast).not.toHaveClass('is-refusal');
      rerender(
        view('Cannot reorder: "Lug" would run first.', Date.now() + 1, true)
      );
      expect(toast).toHaveClass('is-refusal');
      expect(toast).not.toHaveClass('is-entering');
    } finally {
      rect.mockRestore();
      vi.useRealTimers();
    }
  });

  it('remembers a drawn refusal at the height a resize leaves it', () => {
    // #2449: a three-line refusal, then the window widened until it fits on
    // one. The Undo above comes down to that one line, so the next
    // three-line refusal must wait for its glide back up; remembered at its
    // earlier three lines, it stood at once under the notice's foot.
    vi.useFakeTimers();
    const resized: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe() {
          resized.push(this.callback);
        }
        unobserve() {}
        disconnect() {
          const at = resized.indexOf(this.callback);
          if (at >= 0) resized.splice(at, 1);
        }
      }
    );
    let wide = false;
    // Three lines narrow; on one line wide, unless it is longer still.
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const length = this.textContent?.length ?? 0;
        return new DOMRect(
          0,
          0,
          0,
          this.classList.contains('workspace-toast-pill')
            ? length > (wide ? 100 : 30)
              ? 84
              : 28
            : 0
        );
      });
    try {
      const view = (status: string, statusAt: number) => (
        <div className="viewer-area">
          <WorkspaceReadout
            {...SUMMARY}
            status={status}
            statusAt={statusAt}
            statusImmediate
            tone="warning"
            statusRefusal
            onOpenLog={vi.fn()}
          />
        </div>
      );
      const { rerender } = render(
        view('Cannot reorder: "Lug" would run after "Cut".', Date.now())
      );
      const toast = screen.getByRole('contentinfo');
      expect(toast).toHaveClass('is-refusal');
      expect(toast).not.toHaveClass('is-entering');
      // Widened: the same refusal now stands on one line.
      wide = true;
      act(() => {
        for (const callback of [...resized]) callback([], {} as ResizeObserver);
      });
      const longer =
        'Cannot reorder: "Lug" would run after "Cut" already replaced "Plate", which branches the history at the cut it needs.';
      rerender(view(longer, Date.now() + 1));
      expect(toast).toHaveTextContent(longer);
      expect(toast).toHaveClass('is-entering');
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(toast).not.toHaveClass('is-entering');
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('marks a status line that draws an action', () => {
    // The notice over a full compact sheet lifts by the action's row; the
    // line says it has one by class, since :has() cannot nest (#2434).
    const { rerender } = render(
      <WorkspaceReadout
        {...SUMMARY}
        status="Added box."
        statusImmediate
        tone="running"
        onUndo={vi.fn()}
        onOpenLog={vi.fn()}
      />
    );
    const toast = screen.getByRole('contentinfo');
    expect(toast).toHaveClass('has-action');
    rerender(
      <WorkspaceReadout
        {...SUMMARY}
        status="Added box."
        statusImmediate
        tone="running"
        onOpenLog={vi.fn()}
      />
    );
    expect(toast).not.toHaveClass('has-action');
  });

  it('distinguishes committed body counts from an unapplied preview', () => {
    render(
      <WorkspaceReadout
        {...SUMMARY}
        previewActive
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
      />
    );
    expect(
      screen.getByLabelText(
        /Bracket · 2 features · 1 body\. Sync Saved\. Preview active, not applied\./
      )
    ).toBeInTheDocument();
  });
  it('exposes the complete operation instructions behind the step chip', async () => {
    const user = userEvent.setup();
    const prompt =
      'Drag to offset · type an exact distance · Space views it head-on · Escape cancels';
    render(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        prompt={prompt}
        step="Push or pull the face"
        instructionDetails="Total can change when a hole lies behind the picked point."
      />
    );
    const help = screen.getByLabelText('Operation instructions');
    const disclosure = help.closest('details')!;
    expect(disclosure.open).toBe(false);
    await user.click(help);
    expect(disclosure.open).toBe(true);
    expect(disclosure.querySelector('p')).toHaveTextContent(prompt);
    expect(disclosure.querySelector('p')).toHaveTextContent('Total can change');
    // The stage says the step, not the sentence (U13 owner decision 7).
    const hint = document.querySelector('.workspace-hint')!;
    expect(hint).toHaveTextContent('Push or pull the face');
    expect(hint).not.toHaveTextContent('type an exact distance');
    await user.click(help);
    expect(disclosure.open).toBe(false);
  });

  it('draws the step chip over the search bar while the toast is quiet', () => {
    const { container, rerender } = render(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        step="Pick a plane"
      />
    );
    // Drawn for sighted users only: the summary speaks the whole line.
    const hint = container.querySelector('.workspace-hint')!;
    expect(hint).toHaveClass('is-step');
    const chip = hint.querySelector('.oz-step-chip')!;
    expect(chip).toHaveTextContent('Pick a plane');
    expect(chip).toHaveAttribute('aria-hidden', 'true');
    expect(hint).not.toHaveTextContent('Click a body, face, or edge');
    expect(
      container.querySelector('.workspace-status-summary')
    ).toHaveTextContent(SUMMARY.prompt);
    // The lane stacks the chip over the bar the host hands in.
    const bar = screen.getByRole('combobox', { name: 'Search commands' });
    expect(hint.parentElement).toBe(
      container.querySelector('.command-bar-lane')
    );
    expect(hint.nextElementSibling).toBe(bar);
    expect(hint.parentElement).toHaveClass('has-guidance');
    // A live message takes the chip's place.
    rerender(
      <WorkspaceReadout
        status="Fillet added"
        statusAt={Date.now()}
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        step="Pick a plane"
      />
    );
    expect(container.querySelector('.workspace-hint')).toBeNull();
    expect(container.querySelector('.command-bar-lane')).not.toHaveClass(
      'has-guidance'
    );
  });

  it('draws nothing at rest, but the resting line in the field', () => {
    // A line with no chip (View or Tweak at rest) is the summary's alone.
    const { container, rerender } = render(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
    expect(container.querySelector('.workspace-hint')).toBeNull();
    expect(
      container.querySelector('.workspace-status-summary')
    ).toHaveTextContent(SUMMARY.prompt);
    // The bar's own resting line stays where it was, in the field.
    rerender(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        prompt="Search commands · ? shortcuts"
        promptResting
        step="never drawn"
      />
    );
    const hint = container.querySelector('.workspace-hint')!;
    expect(hint).toHaveTextContent('Search commands · ? shortcuts');
    expect(hint.querySelector('.oz-step-chip')).toBeNull();
    // In parts, so a short bar spares words or the key without cutting one
    // (quiet-stage.css; touch-targets.css keeps "commands" over the key).
    expect(
      [...hint.querySelectorAll('.workspace-hint-spare')].map(
        (part) => part.textContent
      )
    ).toEqual([' commands', ' shortcuts']);
    expect(hint.querySelector('.workspace-hint-key')).toHaveTextContent('· ?');
  });

  it('offers the ⓘ only where it says more than the bar does', () => {
    // At rest it opened a note with the bar's own words over the bar.
    const view = (props: Partial<Parameters<typeof WorkspaceReadout>[0]>) => (
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        prompt="Search commands · ? shortcuts"
        promptResting
        {...props}
      />
    );
    const { rerender } = render(view({}));
    expect(screen.queryByLabelText('Operation instructions')).toBeNull();
    rerender(view({ instructionDetails: 'Offset is how far it moves.' }));
    expect(screen.getByLabelText('Operation instructions')).toBeTruthy();
    rerender(
      view({
        prompt: 'Pick a plane or a flat face to sketch on',
        promptResting: false,
        step: 'Pick a plane'
      })
    );
    expect(screen.getByLabelText('Operation instructions')).toBeTruthy();
  });

  it('folds the bar to its resting width only when it has nothing to say', () => {
    const lane = (container: HTMLElement) =>
      container.querySelector('.command-bar-lane');
    // A step chip in the field keeps the full measure.
    const { container, rerender } = render(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        step="Pick a plane"
      />
    );
    expect(lane(container)).not.toHaveClass('is-resting');
    // The bar's own name ("Search commands · ? shortcuts") is a resting line.
    rerender(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        prompt="Search commands · ? shortcuts"
        promptResting
      />
    );
    expect(lane(container)).toHaveClass('is-resting');
    // So is a line with no chip, and no guidance at all.
    rerender(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
    expect(lane(container)).toHaveClass('is-resting');
    rerender(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        prompt={null}
      />
    );
    expect(lane(container)).toHaveClass('is-resting');
    // A pick reads on the bar's card, and the bar keeps its width under it.
    rerender(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        prompt={null}
        pick={<span>Box · Right face</span>}
      />
    );
    expect(lane(container)).not.toHaveClass('is-resting');
  });

  it('measures nothing: a step chip fits the field', () => {
    // The probe that raised a long line onto a card went with the line.
    const { container } = render(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        step="Drag to place a view"
      />
    );
    expect(container.querySelector('.workspace-hint-probe')).toBeNull();
    expect(container.querySelector('.is-raised')).toBeNull();
  });

  it('gives a notice its own row, out of the guidance', () => {
    const { container } = render(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        step="Try another value"
        pick={<span className="selection-readout">Bracket · Top face</span>}
        notice={<span className="edit-refusal">Not built · Why?</span>}
      />
    );
    const notice = container.querySelector('.workspace-notice')!;
    expect(notice).toHaveTextContent('Not built · Why?');
    expect(notice.closest('.workspace-hint')).toBeNull();
    expect(notice.parentElement).toHaveClass('command-bar-lane');
    const card = container.querySelector('.workspace-hint.is-selection')!;
    expect(card).toHaveTextContent('Bracket · Top face');
    // Read after the pick, nearest the bar: above it, a wrapped section
    // note stood under an open Tools drawer at 1024 × 768.
    expect(card.nextElementSibling).toBe(notice);
  });

  it('lifts the notice lane only by a guidance row that is drawn', () => {
    const pick = <span className="selection-readout">Bracket · Top face</span>;
    const { container } = render(
      <div className="viewer-area">
        <WorkspaceReadout
          status=""
          tone="ready"
          onOpenLog={vi.fn()}
          {...SUMMARY}
          pick={pick}
        />
      </div>
    );
    const viewer = container.querySelector<HTMLElement>('.viewer-area')!;
    const hint = container.querySelector<HTMLElement>(
      '.workspace-hint.is-selection'
    );
    expect(hint).not.toBeNull();
    // Unlaid out, the row has no height: no gap for a row that is not there.
    // It used to read 8px, which lifted the notice lane over the handle's
    // value chip while an operation was armed.
    expect(viewer.style.getPropertyValue('--workspace-guidance-h')).toBe('0px');
  });

  it('leads the step chip with the pick, which outlasts a live message', () => {
    const pick = <span className="selection-readout">Bracket · Top face</span>;
    const { container, rerender } = render(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        pick={pick}
        step="Face selected"
      />
    );
    const hint = container.querySelector('.workspace-hint');
    expect(hint?.firstElementChild).toHaveClass('selection-readout');
    expect(hint).toHaveTextContent('Face selected');
    expect(hint).not.toHaveTextContent('Click a body, face, or edge');
    rerender(
      <WorkspaceReadout
        status="Fillet added"
        statusAt={Date.now()}
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        pick={pick}
        step="Face selected"
      />
    );
    const shown = container.querySelector('.workspace-hint');
    expect(shown).toHaveTextContent('Bracket · Top face');
    expect(shown).not.toHaveTextContent('Face selected');
    expect(shown?.parentElement).toHaveClass('has-guidance');
  });

  it('shows the live status as text a press puts away, never a way to Settings', async () => {
    // I22: the message was the activity log's button, so a stray press just
    // over the search bar replaced the workspace with a page of Settings.
    const user = userEvent.setup();
    const onOpenLog = vi.fn();
    render(
      <WorkspaceReadout
        status="Fillet added"
        statusAt={Date.now()}
        tone="ready"
        onOpenLog={onOpenLog}
        {...SUMMARY}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Fillet added');
    expect(
      screen.queryByRole('button', { name: /Open activity log/ })
    ).toBeNull();
    await user.click(screen.getByRole('status'));
    expect(onOpenLog).not.toHaveBeenCalled();
    expect(screen.getByRole('contentinfo')).toHaveClass('hidden');
    // The summary the status bar carried for assistive tech is still there.
    expect(
      screen.getByRole('group', { name: 'Workspace status' })
    ).toHaveTextContent('sync');
    expect(
      screen.getByLabelText('Bracket · 2 features · 1 body. Sync Saved.')
    ).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toHaveTextContent(
      'Shift+Click adds to selection'
    );
  });

  it('offers Undo beside the outcome of a commit, named without a trailing period', async () => {
    // 13 November review I22 and I9: "Added box." had no Undo.
    const user = userEvent.setup();
    const onUndo = vi.fn();
    const { rerender } = render(
      <WorkspaceReadout
        status="Added box."
        statusAt={Date.now()}
        tone="ready"
        onOpenLog={vi.fn()}
        onUndo={onUndo}
        {...SUMMARY}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Undo: Added box.' }));
    expect(onUndo).toHaveBeenCalledOnce();

    rerender(
      <WorkspaceReadout
        status="Added box."
        statusAt={Date.now()}
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  });

  it('draws the status as text in the compact workspace, keeping its Undo', async () => {
    // U12: there the line stands over the model and the log is in Settings.
    // Pointer input alone was turned off by CSS, so Tab and Enter on the
    // line still opened the activity log.
    const user = userEvent.setup();
    const onOpenLog = vi.fn();
    const onUndo = vi.fn();
    render(
      <CompactCommandRowContext.Provider value={{ host: null, report() {} }}>
        <button type="button">Before</button>
        <WorkspaceReadout
          status="Added box."
          statusAt={Date.now()}
          tone="ready"
          onOpenLog={onOpenLog}
          onUndo={onUndo}
          {...SUMMARY}
          prompt={null}
          searchBar={null}
        />
      </CompactCommandRowContext.Provider>
    );
    expect(screen.getByRole('status')).toHaveTextContent('Added box.');
    expect(
      screen.queryByRole('button', { name: /Open activity log/ })
    ).toBeNull();
    screen.getByRole('button', { name: 'Before' }).focus();
    // The next tab stop is the Undo: the line itself is none.
    await user.tab();
    const undo = screen.getByRole('button', { name: 'Undo: Added box.' });
    expect(undo).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onUndo).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('status'));
    expect(onOpenLog).not.toHaveBeenCalled();
    // Still the landmark, with the summary for assistive tech.
    expect(
      screen.getByRole('group', { name: 'Workspace status' })
    ).toHaveTextContent('sync');
  });

  it.each([
    ['its words alone go sooner', undefined, null],
    ['with an Undo it keeps its full time', vi.fn(), null],
    [
      'with a remedy it keeps its full time',
      undefined,
      { id: 'take-over', label: 'Take over', run: vi.fn() }
    ]
  ])(
    'clears a compact status off the model in time: %s',
    (_, onUndo, action) => {
      // Cut to four seconds with its Undo on it, the line left while the Tab
      // key was still on its way there.
      vi.useFakeTimers();
      try {
        render(
          <CompactCommandRowContext.Provider
            value={{ host: null, report() {} }}
          >
            <WorkspaceReadout
              status="Added box."
              statusAt={Date.now()}
              tone="ready"
              onOpenLog={vi.fn()}
              onUndo={onUndo}
              statusAction={action}
              {...SUMMARY}
              prompt={null}
              searchBar={null}
            />
          </CompactCommandRowContext.Provider>
        );
        const line = screen.getByRole('contentinfo');
        act(() => {
          vi.advanceTimersByTime(
            TOUCH_STATUS_LIFETIME_MS + STATUS_CLOCK_STEP_MS
          );
        });
        if (onUndo || action) expect(line).not.toHaveClass('hidden');
        else expect(line).toHaveClass('hidden');
        act(() => {
          vi.advanceTimersByTime(STATUS_LIFETIME_MS);
        });
        expect(line).toHaveClass('hidden');
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("keeps the compact status as text on the sheet's layer at full height", async () => {
    // #2299 draws the footer on the notice host while the sheet is at full;
    // #2302 makes its line text in compact. Both hold there together: the
    // line opens no log and takes no tab stop, its Undo runs, and a cut's
    // standing line keeps the attribute that hides it.
    const user = userEvent.setup();
    const onOpenLog = vi.fn();
    const onUndo = vi.fn();
    // The notice layer follows the stage in the document, as in the shell.
    const container = document.createElement('div');
    const host = document.createElement('div');
    document.body.append(container, host);
    const stage = (
      status: string,
      section: { label: string; note: null; onTurnOff(): void } | null
    ) => (
      <CompactCommandRowContext.Provider value={{ host: null, report() {} }}>
        <CompactStatusHostContext.Provider value={host}>
          <div data-testid="stage">
            <button type="button">Before</button>
            <WorkspaceReadout
              status={status}
              statusAt={status ? Date.now() : 0}
              tone="ready"
              section={section}
              onOpenLog={onOpenLog}
              onUndo={onUndo}
              {...SUMMARY}
              prompt={null}
              searchBar={null}
            />
          </div>
        </CompactStatusHostContext.Provider>
      </CompactCommandRowContext.Provider>
    );
    try {
      const { rerender } = render(stage('Added box.', null), {
        container
      });
      const footer = screen.getByRole('contentinfo');
      expect(host).toContainElement(footer);
      expect(screen.getByTestId('stage')).not.toContainElement(footer);
      expect(footer).not.toHaveAttribute('data-section-line');
      expect(
        screen.queryByRole('button', { name: /Open activity log/ })
      ).toBeNull();
      screen.getByRole('button', { name: 'Before' }).focus();
      await user.tab();
      const undo = screen.getByRole('button', { name: 'Undo: Added box.' });
      expect(undo).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(onUndo).toHaveBeenCalledOnce();
      await user.click(screen.getByRole('status'));
      expect(onOpenLog).not.toHaveBeenCalled();

      rerender(
        stage('', {
          label: 'Section · XZ plane',
          note: null,
          onTurnOff: vi.fn()
        })
      );
      expect(screen.getByRole('contentinfo')).toHaveAttribute(
        'data-section-line',
        'true'
      );
      expect(host).toContainElement(screen.getByRole('contentinfo'));
    } finally {
      host.remove();
      container.remove();
    }
  });

  it('carries the orbit mode in the summary for assistive tech', () => {
    const { rerender } = render(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        orbitMode="free"
      />
    );
    const summary = screen.getByRole('group', { name: 'Workspace status' });
    expect(summary).toHaveTextContent('orbitFree');
    rerender(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
        orbitMode="turntable"
      />
    );
    expect(summary).toHaveTextContent('orbitTurntable');
    rerender(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
    expect(summary).not.toHaveTextContent('orbit');
  });

  it('hides while a tool card carries the message, or with none, but stays the landmark', () => {
    const { rerender } = render(
      <WorkspaceReadout
        status="The resulting body wouldn't be valid."
        tone="warning"
        muted
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
    // Still in the tree as the contentinfo landmark, only hidden.
    expect(screen.getByRole('contentinfo')).toHaveClass('hidden');
    rerender(
      <WorkspaceReadout
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
    expect(screen.getByRole('contentinfo')).toHaveClass('hidden');
  });
});

describe('WorkspaceReadout toast (U13 owner decision 8)', () => {
  it('names every part the stepped-aside and keypad rules reach (W01)', async () => {
    // quiet-stage.css and edit-control.css name the card's parts instead of
    // reaching them with `*` or `:not()` under the viewer's `:has()`: an
    // unnamed subject there restyled the whole viewer on each element added
    // (test/has-invalidation-scope.test.ts). A part those lists miss would
    // keep its taps behind a stepped-aside toast, or show beside the keypad.
    const styles = resolve(import.meta.dirname, '../styles/components');
    const list = (file: string, after: RegExp) => {
      const css = readFileSync(resolve(styles, file), 'utf8').replace(
        /\s+/g,
        ' '
      );
      const match = after.exec(css);
      expect(match, `${file} rule`).not.toBeNull();
      return `:is(${match![1]})`;
    };
    const cardParts = list(
      'quiet-stage.css',
      /\.workspace-toast-pill > :is\( ([^)]*) \)/
    );
    const lineParts = list(
      'edit-control.css',
      /\.workspace-toast\[data-section-line\] > :is\( ([^)]*) \)/
    );
    const check = () => {
      const toast = screen.getByRole('contentinfo');
      const card = toast.querySelector('.workspace-toast-pill');
      for (const part of card ? [...card.children] : []) {
        expect(part.matches(cardParts), part.outerHTML).toBe(true);
      }
      for (const part of toast.children) {
        if (part.classList.contains('workspace-status-summary')) continue;
        expect(part.matches(lineParts), part.outerHTML).toBe(true);
      }
      return toast;
    };
    const user = userEvent.setup();
    const shells = [
      (node: ReactNode) => node,
      (node: ReactNode) => (
        <CompactCommandRowContext.Provider value={COMPACT}>
          {node}
        </CompactCommandRowContext.Provider>
      )
    ];
    for (const shell of shells) {
      // A one-off outcome: its line, Undo and close.
      const { unmount, rerender } = render(
        shell(
          <WorkspaceReadout
            {...SUMMARY}
            status="Added box."
            statusAt={Date.now()}
            statusImmediate
            tone="ready"
            onOpenLog={vi.fn()}
            onUndo={vi.fn()}
          />
        )
      );
      check();
      // A refusal with its reason open: Why?, the reason and the close.
      rerender(
        shell(
          <WorkspaceReadout
            {...SUMMARY}
            status="Parameter Fillet radius was not changed."
            statusAt={Date.now() + 1}
            statusImmediate
            statusRefusal
            statusDetail="fillet_r: Radius 999 mm is too large."
            tone="warning"
            onOpenLog={vi.fn()}
          />
        )
      );
      const why = screen.queryByRole('button', { name: 'Why?' });
      if (why) await user.click(why);
      check();
      // The cut's own line with its note and Turn off.
      rerender(
        shell(
          <WorkspaceReadout
            {...SUMMARY}
            status=""
            tone="ready"
            section={{
              label: 'Section · XZ plane',
              note: 'The cut crosses a body.',
              onTurnOff: vi.fn(),
              controlsShown: true
            }}
            onOpenLog={vi.fn()}
          />
        )
      );
      const toast = check();
      expect(toast).toHaveAttribute('data-section-line');
      unmount();
    }
  });

  it('draws a one-off message as one card with its Undo and a close', async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn();
    render(
      <WorkspaceReadout
        {...SUMMARY}
        status="Added box."
        statusAt={Date.now()}
        statusImmediate
        tone="ready"
        onOpenLog={vi.fn()}
        onUndo={onUndo}
      />
    );
    const toast = screen.getByRole('contentinfo');
    const card = toast.querySelector('.workspace-toast-pill')!;
    expect(card).toHaveClass('oz-toast');
    const undo = screen.getByRole('button', { name: 'Undo: Added box.' });
    expect(card).toContainElement(undo);
    expect(undo).toHaveClass('oz-toast-action');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(toast).toHaveClass('hidden');
  });

  it('closes from Escape and hands focus back', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Before</button>
        <WorkspaceReadout
          {...SUMMARY}
          status="Exported Bracket.step"
          statusAt={Date.now()}
          statusImmediate
          tone="ready"
          onOpenLog={vi.fn()}
        />
      </>
    );
    const before = screen.getByRole('button', { name: 'Before' });
    before.focus();
    act(() => {
      screen.getByRole('button', { name: 'Dismiss' }).focus();
    });
    expect(screen.getByRole('contentinfo')).toContainElement(
      document.activeElement as HTMLElement
    );
    await user.keyboard('{Escape}');
    expect(screen.getByRole('contentinfo')).toHaveClass('hidden');
    expect(before).toHaveFocus();
  });

  it('keeps a refusal until it is closed or the next message comes', () => {
    vi.useFakeTimers();
    try {
      const refusal = 'Cannot use Box: This shared project is read-only.';
      const view = (status: string, at: number) => (
        <WorkspaceReadout
          {...SUMMARY}
          status={status}
          statusAt={at}
          statusImmediate
          tone="warning"
          statusRefusal={status === refusal}
          statusDetail={
            status === refusal ? 'Box needs an editable project.' : undefined
          }
          onOpenLog={vi.fn()}
        />
      );
      const { rerender } = render(view(refusal, Date.now()));
      const toast = screen.getByRole('contentinfo');
      // A glyph, not a coloured edge; one live region, polite.
      expect(toast.querySelector('.oz-toast-glyph')).not.toBeNull();
      expect(screen.getAllByRole('status')).toHaveLength(1);
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS * 3);
      });
      expect(toast).not.toHaveClass('hidden');
      expect(screen.getByRole('button', { name: 'Why?' })).toBeInTheDocument();
      rerender(view('Added box.', Date.now()));
      act(() => {
        vi.advanceTimersByTime(STATUS_MIN_DWELL_MS);
      });
      expect(screen.getByRole('status')).toHaveTextContent('Added box.');
      expect(screen.queryByRole('button', { name: 'Why?' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a retired refusal go: a mode change or cleared pick takes it off', () => {
    // Review of #2546: a refusal stayed through its retirement (statusAt 0,
    // set by a workspace switch or a cleared selection) and followed the
    // user into the next mode, hiding its step chip.
    const refusal = 'Cannot use Box: This shared project is read-only.';
    const view = (at: number) => (
      <WorkspaceReadout
        {...SUMMARY}
        status={refusal}
        statusAt={at}
        statusImmediate
        tone="warning"
        onOpenLog={vi.fn()}
        step="Pick a plane"
      />
    );
    const { rerender, container } = render(view(Date.now()));
    const toast = screen.getByRole('contentinfo');
    expect(toast).not.toHaveClass('hidden');
    expect(container.querySelector('.oz-step-chip')).toBeNull();
    rerender(view(0));
    expect(toast).toHaveClass('hidden');
    expect(container.querySelector('.oz-step-chip')).toHaveTextContent(
      'Pick a plane'
    );
  });

  it('closes the message on screen, never one still waiting its turn', async () => {
    // Review of #2546: an outcome with Undo arriving in a refusal's dwell
    // was the message Dismiss closed, so closing the refusal also hid the
    // outcome and its Undo before either was read.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({
        advanceTimers: vi.advanceTimersByTime.bind(vi)
      });
      const refusal = 'Cannot use Box: This shared project is read-only.';
      const view = (status: string, at: number, onUndo?: () => void) => (
        <WorkspaceReadout
          {...SUMMARY}
          status={status}
          statusAt={at}
          tone={status === refusal ? 'warning' : 'ready'}
          onOpenLog={vi.fn()}
          {...(onUndo ? { onUndo } : {})}
        />
      );
      const { rerender } = render(view(refusal, Date.now()));
      expect(screen.getByRole('status')).toHaveTextContent(refusal);
      rerender(view('Added box.', Date.now() + 1, vi.fn()));
      // Still the refusal's dwell: the refusal is what the card shows.
      expect(screen.getByRole('status')).toHaveTextContent(refusal);
      await user.click(screen.getByRole('button', { name: 'Dismiss' }));
      const toast = screen.getByRole('contentinfo');
      expect(toast).not.toHaveClass('hidden');
      expect(screen.getByRole('status')).toHaveTextContent('Added box.');
      expect(
        screen.getByRole('button', { name: 'Undo: Added box.' })
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers no close on a sticky operational message (a repair in progress)', () => {
    // Review of #2546: vertex repair's sticky instructions name the vertex
    // to pick next and have no action; a close hid them while the repair
    // still owned the next click.
    render(
      <WorkspaceReadout
        {...SUMMARY}
        status="Datum repair: pick the vertex that replaces Corner 2 (2 of 3)."
        statusAt={Date.now()}
        statusSticky
        statusImmediate
        tone="ready"
        onOpenLog={vi.fn()}
      />
    );
    expect(screen.getByRole('contentinfo')).not.toHaveClass('hidden');
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it.each([
    'Resized “No Change” to 20 mm.',
    // Re-check of #2546: a saved view's name is the whole status.
    'No Change.',
    'Cannot.',
    'Refused.',
    'Deleted Cannot reorder: Lug.'
  ])('never reads a success as a refusal from a name in it: %s', (status) => {
    // Review of #2546: a feature named "No Change" made its resize's
    // success a refusal, which stayed and offered Why?. A refusal is the
    // source's to say (StatusEntry.refusal), never the words'.
    vi.useFakeTimers();
    try {
      render(
        <WorkspaceReadout
          {...SUMMARY}
          status={status}
          statusAt={Date.now()}
          statusImmediate
          tone="ready"
          onOpenLog={vi.fn()}
        />
      );
      const toast = screen.getByRole('contentinfo');
      expect(toast).not.toHaveClass('is-refusal');
      expect(screen.queryByRole('button', { name: 'Why?' })).toBeNull();
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS + 100);
      });
      expect(toast).toHaveClass('hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a refusal its source marks as one, whatever its words', () => {
    vi.useFakeTimers();
    try {
      // Name-led, as a consumed operand's or a direct edit's refusal is.
      const refusal =
        'Lug is already combined into Subtract 1, so Hole 2 cannot use it.';
      render(
        <WorkspaceReadout
          {...SUMMARY}
          status={refusal}
          statusAt={Date.now()}
          statusImmediate
          statusRefusal
          statusDetail="Subtract 1 consumed Lug; pick a body it leaves."
          tone="warning"
          onOpenLog={vi.fn()}
        />
      );
      const toast = screen.getByRole('contentinfo');
      expect(toast).toHaveClass('is-refusal');
      expect(screen.getByRole('button', { name: 'Why?' })).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS * 2);
      });
      expect(toast).not.toHaveClass('hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a refusal set sticky, and lets it go when it is retired', async () => {
    // Re-check of #2546: a face set's Offset refused with a sticky warning
    // and armed nothing. Sticky, it had no close, and Escape (which clears
    // the picks and retires the message) left it standing.
    const refusal = 'These faces cannot be offset together.';
    const view = (at: number) => (
      <WorkspaceReadout
        {...SUMMARY}
        status={refusal}
        statusAt={at}
        statusSticky
        statusRefusal
        statusImmediate
        tone="warning"
        onOpenLog={vi.fn()}
      />
    );
    const { rerender } = render(view(Date.now()));
    const toast = screen.getByRole('contentinfo');
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    rerender(view(0));
    expect(toast).toHaveClass('hidden');
    rerender(view(Date.now() + 1));
    expect(toast).not.toHaveClass('hidden');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(toast).toHaveClass('hidden');
  });

  it('keeps a refusal’s Why? and close while a geometry phase follows it', () => {
    // Re-check of #2546: "Fillet … · Rebuilding exact geometry" is the
    // message with the phase after it; looked up by the drawn line, the
    // refusal lost its Why? and close while the phase showed.
    const refusal = 'Fillet not applied: the radius is too large.';
    render(
      <WorkspaceReadout
        {...SUMMARY}
        status={refusal}
        statusAt={Date.now()}
        statusImmediate
        statusRefusal
        statusDetail="Radius 12 mm is larger than the edge allows."
        tone="warning"
        geometryStatus={{
          phase: 'Rebuilding exact geometry',
          projection: 'the model shows its last build'
        }}
        onOpenLog={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      `${refusal} · Rebuilding exact geometry`
    );
    expect(screen.getByRole('contentinfo')).toHaveClass('is-refusal');
    expect(screen.getByRole('button', { name: 'Why?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  });

  it('opens the refusal’s reason from Why?, and offers none with no more to say', async () => {
    // Preview check of #2546: Why? reported itself open and showed nothing
    // more; the reason was only in the Parameters panel.
    const user = userEvent.setup();
    const refusal = 'Parameter Fillet radius was not changed.';
    const reason = 'fillet_r: Radius 999 mm is larger than the edge allows.';
    const view = (detail?: string) => (
      <WorkspaceReadout
        {...SUMMARY}
        status={refusal}
        statusAt={Date.now()}
        statusImmediate
        statusRefusal
        {...(detail ? { statusDetail: detail } : {})}
        tone="warning"
        onOpenLog={vi.fn()}
      />
    );
    const { rerender } = render(view(reason));
    const why = screen.getByRole('button', { name: 'Why?' });
    expect(screen.queryByText(reason)).toBeNull();
    await user.click(why);
    expect(why).toHaveAttribute('aria-expanded', 'true');
    const shown = screen.getByText(reason);
    expect(why).toHaveAttribute('aria-controls', shown.id);
    // Outside the live region: opening it is not news read out again.
    expect(screen.getByRole('status')).not.toHaveTextContent(reason);
    // The same refusal with no reason, whole on its line: nothing to open.
    rerender(view());
    rerender(
      <WorkspaceReadout
        {...SUMMARY}
        status="Cannot use Box."
        statusAt={Date.now() + 1}
        statusImmediate
        statusRefusal
        tone="warning"
        onOpenLog={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Why?' })).toBeNull();
  });

  it('reads the reason Why? opens as text of its own, after the line', async () => {
    // Re-check of #2546: the reason opened inside the activity log button,
    // whose label left it out, so a screen reader heard "expanded" and
    // never the reason.
    const user = userEvent.setup();
    const reason = 'fillet_r: Radius 999 mm is larger than the edge allows.';
    render(
      <WorkspaceReadout
        {...SUMMARY}
        status="Parameter Fillet radius was not changed."
        statusAt={Date.now()}
        statusImmediate
        statusRefusal
        statusDetail={reason}
        tone="warning"
        onOpenLog={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Why?' }));
    const shown = screen.getByText(reason);
    const line = document.querySelector('.workspace-toast-body')!;
    expect(line).not.toContainElement(shown);
    expect(screen.getByRole('contentinfo')).toContainElement(shown);
    // Next after the line in the reading order.
    expect(
      line.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Why?' })).toHaveAttribute(
      'aria-controls',
      shown.id
    );
    expect(screen.getByRole('status')).not.toHaveTextContent(reason);
    // Read on from Why?, the reason comes before Dismiss (re-check of
    // #2546: it came after, so reading forward met Dismiss first).
    const why = screen.getByRole('button', { name: 'Why?' });
    const dismiss = screen.getByRole('button', { name: 'Dismiss' });
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(why, shown)).toBe(true);
    expect(follows(shown, dismiss)).toBe(true);
  });

  it('asks whether the line is cut short as if Why? were not beside it', () => {
    // Re-check of #2546: a line cut only by the room Why? itself took kept
    // its Why? after a widening, where a fresh card would offer none.
    let wide = false;
    // Every observer hears the widening, the cut-short measure among them.
    const callbacks: (() => void)[] = [];
    const notify = () => {
      for (const callback of callbacks) callback();
    };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      }
    );
    const why = () => document.querySelector('.workspace-toast-why');
    const scroll = vi
      .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('role') === 'status' ? 230 : 0;
      });
    const client = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('role') !== 'status') return 0;
        const room = wide ? 250 : 180;
        return why() ? room - 50 : room;
      });
    const offset = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('workspace-toast-why') ? 44 : 0;
      });
    try {
      render(
        <WorkspaceReadout
          {...SUMMARY}
          status="Cannot reorder: Lug would run before Plate."
          statusAt={Date.now()}
          statusImmediate
          statusRefusal
          tone="warning"
          onOpenLog={vi.fn()}
        />
      );
      // Narrow: the line is cut short, and Why? opens it.
      expect(screen.getByRole('button', { name: 'Why?' })).toBeInTheDocument();
      // Widened: the line fits once Why? is not taking its room.
      wide = true;
      act(() => notify());
      expect(screen.queryByRole('button', { name: 'Why?' })).toBeNull();
    } finally {
      scroll.mockRestore();
      client.mockRestore();
      offset.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('folds the ⓘ’s instructions at a new step and under a refusal', async () => {
    // Preview check of #2546: opened in Draw, the instructions stayed open
    // into Tweak and stood over a refusal, taking its Why? and Dismiss.
    const user = userEvent.setup();
    const view = (prompt: string, status = '', refusal = false) => (
      <WorkspaceReadout
        {...SUMMARY}
        status={status}
        statusAt={Date.now()}
        statusImmediate
        statusRefusal={refusal}
        tone={refusal ? 'warning' : 'ready'}
        prompt={prompt}
        step="Drag to place a view"
        onOpenLog={vi.fn()}
      />
    );
    const draw =
      'Drag a view to place it · arrow keys nudge it · Update redraws a stale sheet';
    const { rerender, container } = render(view(draw));
    const help = container.querySelector('details.workspace-hint-help')!;
    await user.click(
      container.querySelector('details.workspace-hint-help > summary')!
    );
    expect(help).toHaveAttribute('open');
    rerender(view('Edit parameters'));
    expect(help).not.toHaveAttribute('open');
    (help as HTMLDetailsElement).open = true;
    rerender(
      view('Edit parameters', 'Parameter Fillet radius was not changed.', true)
    );
    expect(help).not.toHaveAttribute('open');
  });

  it('removes a refusal drawn ahead of a phase at once, a new phase queued or not', async () => {
    // Re-check of #2546: with a new phase queued the first Dismiss drew the
    // same refusal ahead of the new phase; with a steady one the refusal
    // stayed for the rest of its dwell.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({
        advanceTimers: vi.advanceTimersByTime.bind(vi)
      });
      const refusal = 'Fillet not applied: the radius is too large.';
      const at = Date.now();
      const view = (phase: string) => (
        <WorkspaceReadout
          {...SUMMARY}
          status={refusal}
          statusAt={at}
          statusRefusal
          tone="warning"
          geometryStatus={{
            phase,
            projection: 'the model shows its last build'
          }}
          onOpenLog={vi.fn()}
        />
      );
      const { rerender } = render(view('Rebuilding exact geometry'));
      expect(screen.getByRole('status')).toHaveTextContent(refusal);
      // A new phase arrives while the line is drawn.
      rerender(view('Tessellating'));
      expect(screen.getByRole('status')).toHaveTextContent(refusal);
      await user.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(screen.getByRole('status')).not.toHaveTextContent(refusal);
      expect(screen.queryByRole('button', { name: 'Why?' })).toBeNull();
      // With a steady phase too: gone at the press, not after its dwell.
      const again = Date.now();
      rerender(
        <WorkspaceReadout
          {...SUMMARY}
          status="Chamfer not applied: the distance is too large."
          statusAt={again}
          statusRefusal
          statusImmediate
          tone="warning"
          geometryStatus={{
            phase: 'Tessellating',
            projection: 'the model shows its last build'
          }}
          onOpenLog={vi.fn()}
        />
      );
      expect(screen.getByRole('status')).toHaveTextContent(
        'Chamfer not applied'
      );
      await user.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(screen.getByRole('status')).not.toHaveTextContent('Chamfer');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a cut on as lasting state: its line stays with Turn off and no close', () => {
    // Preview check of #2546: with Build's section panel open, the message
    // that turned the cut on had a Dismiss and faded with its lifetime,
    // leaving the cut on with no line and no Turn off on the row.
    vi.useFakeTimers();
    try {
      const section = {
        label: 'Section · XZ plane',
        note: null,
        onTurnOff: vi.fn(),
        controlsShown: true
      };
      render(
        <WorkspaceReadout
          {...SUMMARY}
          status="Section view on: XZ plane · the model is untouched."
          statusAt={Date.now()}
          statusImmediate
          tone="ready"
          section={section}
          onOpenLog={vi.fn()}
        />
      );
      // The message reads first, with nothing to close.
      expect(screen.getByRole('status')).toHaveTextContent('Section view on:');
      expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS * 2);
      });
      // Past its lifetime the cut's own line holds the row.
      const toast = screen.getByRole('contentinfo');
      expect(toast).not.toHaveClass('hidden');
      expect(screen.getByRole('status')).toHaveTextContent(
        'Section · XZ plane'
      );
      expect(
        screen.getByRole('button', { name: 'Turn off section view' })
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the drawn message’s close however many pass it by', () => {
    // Re-check of #2546: at the 33rd distinct message set inside the drawn
    // one's dwell, the kept messages were cleared under it, and its close
    // (and Escape) went with them.
    vi.useFakeTimers();
    try {
      const view = (status: string, at: number) => (
        <WorkspaceReadout
          {...SUMMARY}
          status={status}
          statusAt={at}
          tone="ready"
          onOpenLog={vi.fn()}
        />
      );
      const start = Date.now();
      const { rerender } = render(view('Added box.', start));
      expect(screen.getByRole('status')).toHaveTextContent('Added box.');
      for (let index = 1; index <= 40; index += 1)
        rerender(view(`Rebuilding step ${index}`, start + index));
      // Still inside the dwell: the box's message is the one drawn.
      expect(screen.getByRole('status')).toHaveTextContent('Added box.');
      expect(
        screen.getByRole('button', { name: 'Dismiss' })
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps at most a bounded number of messages, never the pinned ones', () => {
    const kept = new Map<
      string,
      { at: number; sticky: boolean; refusal: boolean }
    >();
    const entry = (at: number) => ({ at, sticky: false, refusal: false });
    keepMessage(kept, 'drawn', entry(0), []);
    for (let index = 1; index <= 100; index += 1)
      keepMessage(kept, `m${index}`, entry(index), ['drawn']);
    expect(kept.size).toBe(32);
    expect(kept.has('drawn')).toBe(true);
    expect(kept.has('m100')).toBe(true);
    expect(kept.has('m1')).toBe(false);
  });

  it('keeps lasting state on its row, with its control and no close', () => {
    render(
      <WorkspaceReadout
        {...SUMMARY}
        status=""
        tone="ready"
        onOpenLog={vi.fn()}
        section={{
          label: 'Section · XY plane',
          note: null,
          onTurnOff: vi.fn()
        }}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Turn off section view' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it('draws the same card on a touch workspace, without its close or log', () => {
    render(
      <CompactCommandRowContext.Provider value={COMPACT}>
        <WorkspaceReadout
          {...SUMMARY}
          status="Cannot use Box: This shared project is read-only."
          statusAt={Date.now()}
          statusImmediate
          tone="warning"
          onOpenLog={vi.fn()}
        />
      </CompactCommandRowContext.Provider>
    );
    const toast = screen.getByRole('contentinfo');
    expect(toast.querySelectorAll('.workspace-toast-pill')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Why?' })).toBeNull();
  });

  it('keeps a touch workspace’s news and its Undo in the one card', () => {
    const onUndo = vi.fn();
    render(
      <CompactCommandRowContext.Provider value={COMPACT}>
        <WorkspaceReadout
          {...SUMMARY}
          status="Added box."
          statusAt={Date.now()}
          statusImmediate
          tone="ready"
          onOpenLog={vi.fn()}
          onUndo={onUndo}
        />
      </CompactCommandRowContext.Provider>
    );
    const pill = screen
      .getByRole('contentinfo')
      .querySelector<HTMLElement>('.workspace-toast-pill')!;
    expect(pill).toHaveTextContent('Added box.');
    const undo = within(pill).getByRole('button', { name: 'Undo: Added box.' });
    expect(undo).toHaveClass('oz-toast-action');
    fireEvent.click(undo);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it('shows a touch workspace the news alone, and says the rest', () => {
    render(
      <CompactCommandRowContext.Provider value={COMPACT}>
        <WorkspaceReadout
          {...SUMMARY}
          status="Demo ready · Try Tweak to change a value"
          statusAt={Date.now()}
          statusImmediate
          tone="ready"
          onOpenLog={vi.fn()}
        />
      </CompactCommandRowContext.Provider>
    );
    const line = screen
      .getByRole('contentinfo')
      .querySelector('.workspace-toast-pill')!;
    // Every word stays for a screen reader; one short line is drawn.
    expect(line).toHaveTextContent('Demo ready · Try Tweak to change a value');
    expect(line.querySelector('.visually-hidden')).toHaveTextContent(
      'Try Tweak to change a value'
    );
  });
});

describe('WorkspaceReadout pacing', () => {
  const onOpenLog = vi.fn();
  const readout = (status: string, tone: 'ready' | 'warning' = 'ready') => (
    <WorkspaceReadout
      status={status}
      statusAt={Date.now()}
      tone={tone}
      onOpenLog={onOpenLog}
      {...SUMMARY}
    />
  );

  it('holds a message through a routine burst, then shows the latest without a count', () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = render(readout('Opening Bracket'));
      for (const step of ['Loading', 'Rebuilding', 'Tessellating']) {
        act(() => {
          vi.advanceTimersByTime(40);
        });
        rerender(readout(step));
      }
      rerender(readout('Reopened Bracket.'));
      expect(screen.getByRole('status')).toHaveTextContent('Opening Bracket');
      act(() => {
        vi.advanceTimersByTime(STATUS_MIN_DWELL_MS);
      });
      expect(screen.getByRole('status')).toHaveTextContent('Reopened Bracket.');
      // Progress passed over is routine: no "3 more in log" for a model that
      // simply rebuilt.
      expect(container.querySelector('.workspace-toast-more')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a warning or refusal the burst passed over, and opens the log on them', () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = render(readout('Opening Bracket'));
      act(() => {
        vi.advanceTimersByTime(40);
      });
      rerender(readout('Fillet failed: radius too large', 'warning'));
      rerender(readout('Cannot use Box: This shared project is read-only.'));
      rerender(readout('Rebuilding'));
      rerender(readout('Reopened Bracket.'));
      act(() => {
        vi.advanceTimersByTime(STATUS_MIN_DWELL_MS);
      });
      expect(screen.getByRole('status')).toHaveTextContent('Reopened Bracket.');
      // The counter says what it counts, not a bare "+2".
      expect(
        container.querySelector('.workspace-toast-more')
      ).toHaveTextContent(/^2 warnings in log$/);
      const log = screen.getByRole('button', {
        name: 'Open activity log — current status: Reopened Bracket.'
      });
      expect(log).toHaveAttribute('title', '2 warnings in the activity log');
      log.click();
      expect(onOpenLog).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Holds the main thread for `ms`, as the viewer's first frame does while its
 * shaders compile: time passes, and timers that came due fire once, late.
 * Vitest does not expose the fake clock's jump, but the faked `setTimeout`
 * carries the clock it was installed by.
 */
function blockMainThread(ms: number) {
  const clock = (
    globalThis.setTimeout as unknown as { clock?: { jump(ms: number): void } }
  ).clock;
  if (!clock) {
    throw new Error('blockMainThread needs vi.useFakeTimers().');
  }
  act(() => {
    clock.jump(ms);
  });
}

describe('WorkspaceReadout message lifetime', () => {
  const STARTING = {
    phase: 'Starting geometry worker',
    projection: 'the model appears when it is ready'
  };
  const REFUSAL = 'Cannot use Box: This shared project is read-only.';

  function readout(
    status: string,
    statusAt: number,
    geometryStatus: typeof STARTING | null = null
  ) {
    return (
      <WorkspaceReadout
        status={status}
        statusAt={statusAt}
        geometryStatus={geometryStatus}
        tone={geometryStatus ? 'running' : 'ready'}
        // The refusal is the source's to say, never read from the words.
        statusRefusal={status === REFUSAL}
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
  }

  it('counts only the time the page could draw toward the lifetime', () => {
    // A plain message: a refusal stays until it is closed (decision 8).
    const MESSAGE = 'Opened Bracket.';
    vi.useFakeTimers();
    try {
      render(readout(MESSAGE, Date.now()));
      const toast = screen.getByRole('contentinfo');
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      // Opening a project mounts the viewer, whose first frame held the main
      // thread for longer than a message lives. The refusal used to come out
      // of that already expired, never drawn.
      blockMainThread(STATUS_LIFETIME_MS + 2000);
      expect(screen.getByRole('status')).toHaveTextContent(MESSAGE);
      expect(toast).not.toHaveClass('hidden');
      // The stall counted as one late step; the rest of the lifetime is the
      // reader's, and no more.
      const left = STATUS_LIFETIME_MS - 1000 - 2 * STATUS_CLOCK_STEP_MS;
      act(() => {
        vi.advanceTimersByTime(left - STATUS_CLOCK_STEP_MS);
      });
      expect(toast).not.toHaveClass('hidden');
      act(() => {
        vi.advanceTimersByTime(2 * STATUS_CLOCK_STEP_MS);
      });
      expect(toast).toHaveClass('hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  describe('rebuild phase retirement (#1632)', () => {
    const REBUILDING = {
      phase: 'Rebuilding geometry…',
      projection: 'showing the previous result until it finishes'
    };
    const view = (
      status: string,
      at: number,
      geometry: typeof REBUILDING | null,
      tone: 'ready' | 'running' | 'warning' = geometry ? 'running' : 'ready'
    ) => (
      <WorkspaceReadout
        status={status}
        statusAt={at}
        geometryStatus={geometry}
        tone={tone}
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );

    it('drops the phase as soon as a fast rebuild finishes', () => {
      vi.useFakeTimers();
      try {
        const at = Date.now();
        const { rerender } = render(view('Added box.', at, REBUILDING));
        const line = screen.getByRole('status');
        expect(line).toHaveTextContent('Added box. · Rebuilding geometry…');
        act(() => {
          vi.advanceTimersByTime(250);
        });
        rerender(view('Added box.', at, null));
        // Not after the rest of the old line's dwell: the model is ready.
        expect(line).toHaveTextContent('Added box.');
        expect(line).not.toHaveTextContent('Rebuilding');
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the phase for as long as a long rebuild runs', () => {
      vi.useFakeTimers();
      try {
        const at = Date.now();
        const { rerender } = render(view('Added box.', at, REBUILDING));
        const line = screen.getByRole('status');
        act(() => {
          vi.advanceTimersByTime(STATUS_MIN_DWELL_MS * 3);
        });
        rerender(view('Added box.', at, REBUILDING));
        expect(line).toHaveTextContent('Added box. · Rebuilding geometry…');
        rerender(view('Added box.', at, null));
        expect(line).toHaveTextContent('Added box.');
        expect(line).not.toHaveTextContent('Rebuilding');
      } finally {
        vi.useRealTimers();
      }
    });

    it('shows a failed rebuild at once, not behind the old phase', () => {
      vi.useFakeTimers();
      try {
        const at = Date.now();
        const { rerender } = render(view('Added box.', at, REBUILDING));
        const line = screen.getByRole('status');
        act(() => {
          vi.advanceTimersByTime(100);
        });
        rerender(
          view(
            'Added box.',
            at,
            { ...REBUILDING, phase: 'Exact geometry failed: no solid' },
            'warning'
          )
        );
        expect(line).toHaveTextContent('Exact geometry failed: no solid');
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops the finished phase while a new message waits its turn', () => {
      vi.useFakeTimers();
      try {
        const at = Date.now();
        const { rerender } = render(view('Added box.', at, REBUILDING));
        const line = screen.getByRole('status');
        act(() => {
          vi.advanceTimersByTime(200);
        });
        // A different message is news to read, so it waits its turn, but
        // the finished rebuild is not held on screen meanwhile.
        rerender(view('Added cylinder.', at + 200, null));
        expect(line).toHaveTextContent('Added box.');
        expect(line).not.toHaveTextContent('Rebuilding');
        act(() => {
          vi.advanceTimersByTime(STATUS_MIN_DWELL_MS);
        });
        expect(line).toHaveTextContent('Added cylinder.');
      } finally {
        vi.useRealTimers();
      }
    });

    it('paces ordinary messages again after a failure is shown', () => {
      vi.useFakeTimers();
      try {
        const at = Date.now();
        const failed = {
          ...REBUILDING,
          phase: 'Exact geometry failed: no solid'
        };
        const { rerender } = render(view('Added box.', at, REBUILDING));
        const line = screen.getByRole('status');
        rerender(view('Added box.', at, failed, 'warning'));
        expect(line).toHaveTextContent('Exact geometry failed: no solid');
        act(() => {
          vi.advanceTimersByTime(100);
        });
        rerender(view('Sketch hidden.', at + 100, failed, 'warning'));
        // The failure keeps its own dwell rather than vanishing in 100 ms.
        expect(line).toHaveTextContent('Added box. · Exact geometry failed');
        act(() => {
          vi.advanceTimersByTime(STATUS_MIN_DWELL_MS);
        });
        expect(line).toHaveTextContent('Sketch hidden.');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('keeps the message in the pill while it fades out', () => {
    vi.useFakeTimers();
    try {
      render(readout('Deleted Boss bore.', Date.now()));
      const toast = screen.getByRole('contentinfo');
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS + STATUS_CLOCK_STEP_MS);
      });
      // The fade has started; the words have not left before it ran.
      expect(toast).toHaveClass('hidden');
      expect(screen.getByRole('status')).toHaveTextContent(
        'Deleted Boss bore.'
      );
      act(() => {
        vi.advanceTimersByTime(OVERLAY_EXIT_MS);
      });
      expect(screen.getByRole('status')).toHaveTextContent('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not bring back a settled message an action toast already said', () => {
    vi.useFakeTimers();
    try {
      const at = Date.now();
      const view = (toastUp: boolean) => (
        <WorkspaceReadout
          status="Deleted Boss bore."
          statusAt={at}
          tone="ready"
          onOpenLog={vi.fn()}
          repeatingToast={toastUp ? { toastId: 1, statusAt: at } : null}
          {...SUMMARY}
        />
      );
      const { rerender } = render(view(true));
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS - 1000);
      });
      // The Undo toast leaves before the message's own lifetime is up: the
      // message used to return for that last second, and the lane with it.
      rerender(view(false));
      expect(screen.getByRole('contentinfo')).toHaveClass('hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('retires a repeated message even when its toast leaves before the rebuild settles', () => {
    vi.useFakeTimers();
    try {
      const at = Date.now();
      const view = (tone: 'running' | 'ready', toastUp: boolean) => (
        <WorkspaceReadout
          status="Deleted Boss bore."
          statusAt={at}
          tone={tone}
          onOpenLog={vi.fn()}
          repeatingToast={toastUp ? { toastId: 1, statusAt: at } : null}
          {...SUMMARY}
        />
      );
      // The delete's toast goes up while the model is still rebuilding...
      const { rerender } = render(view('running', true));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      // ...and is dismissed before the rebuild settles.
      rerender(view('running', false));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      rerender(view('ready', false));
      expect(screen.getByRole('contentinfo')).toHaveClass('hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a newer status alone under a deferred toast that repeats an older one', () => {
    vi.useFakeTimers();
    try {
      const suppressedAt = Date.now();
      act(() => {
        vi.advanceTimersByTime(500);
      });
      // A suppression's toast waits for its rebuild; meanwhile a display
      // change sets a newer status. The toast, raised now, restates the
      // suppression's status, not this one.
      const displayAt = Date.now();
      const view = (toastUp: boolean) => (
        <WorkspaceReadout
          status="Display: Wireframe."
          statusAt={displayAt}
          tone="ready"
          onOpenLog={vi.fn()}
          repeatingToast={
            toastUp ? { toastId: 2, statusAt: suppressedAt } : null
          }
          {...SUMMARY}
        />
      );
      const { rerender } = render(view(false));
      rerender(view(true));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      rerender(view(false));
      expect(screen.getByRole('contentinfo')).not.toHaveClass('hidden');
      expect(screen.getByRole('status')).toHaveTextContent(
        'Display: Wireframe.'
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a message set after the toast was raised, which it does not repeat', () => {
    vi.useFakeTimers();
    try {
      const deletedAt = Date.now();
      const toast = { toastId: 1, statusAt: deletedAt };
      const view = (
        status: string,
        statusAt: number,
        repeatingToast: typeof toast | null
      ) => (
        <WorkspaceReadout
          status={status}
          statusAt={statusAt}
          tone="ready"
          onOpenLog={vi.fn()}
          repeatingToast={repeatingToast}
          {...SUMMARY}
        />
      );
      const { rerender } = render(view('Deleted Boss bore.', deletedAt, toast));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      // A display change while Undo is still up: its own news, not the
      // toast's, so it must still be read once the toast goes.
      const displayAt = Date.now();
      rerender(view('Display: Wireframe.', displayAt, toast));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      rerender(view('Display: Wireframe.', displayAt, null));
      expect(screen.getByRole('contentinfo')).not.toHaveClass('hidden');
      expect(screen.getByRole('status')).toHaveTextContent(
        'Display: Wireframe.'
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not bring back a message that had expired before the readout mounted', () => {
    vi.useFakeTimers();
    try {
      render(readout('Offline workspace', Date.now() - 60_000));
      expect(screen.getByRole('contentinfo')).toHaveClass('hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws a message set behind a slow worker start in front of the phase', () => {
    vi.useFakeTimers();
    try {
      // An old message under the boot line: only the line, and it holds.
      const { rerender } = render(
        readout('Offline workspace', Date.now() - 60_000, STARTING)
      );
      const toast = screen.getByRole('contentinfo');
      expect(screen.getByRole('status')).toHaveTextContent(
        'Starting geometry worker · the model appears when it is ready'
      );
      expect(toast).not.toHaveClass('hidden');

      // The user's action answers at once, ahead of the phase, rather than
      // waiting behind the boot line for a worker that may take longer than
      // the message's whole lifetime.
      const refusedAt = Date.now();
      rerender(readout(REFUSAL, refusedAt, STARTING));
      act(() => {
        vi.advanceTimersByTime(STATUS_MIN_DWELL_MS);
      });
      expect(screen.getByRole('status')).toHaveTextContent(
        `${REFUSAL} · Starting geometry worker`
      );

      // A refusal stays (U13 owner decision 8): past its lifetime it still
      // leads the boot line, a state that stays up on its own.
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS);
      });
      expect(screen.getByRole('status')).toHaveTextContent(
        `${REFUSAL} · Starting geometry worker`
      );
      expect(toast).not.toHaveClass('hidden');

      // Geometry ready: the refusal alone, until it is closed.
      rerender(readout(REFUSAL, refusedAt));
      expect(screen.getByRole('status')).toHaveTextContent(REFUSAL);
      expect(toast).not.toHaveClass('hidden');
      act(() => {
        screen.getByRole('button', { name: 'Dismiss' }).click();
      });
      expect(toast).toHaveClass('hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a live message alone once the geometry is ready', () => {
    vi.useFakeTimers();
    try {
      const openedAt = Date.now();
      const { rerender } = render(
        readout('Opened Invited Link Part.', openedAt, STARTING)
      );
      expect(screen.getByRole('status')).toHaveTextContent(
        'Opened Invited Link Part. · Starting geometry worker'
      );
      act(() => {
        vi.advanceTimersByTime(STATUS_MIN_DWELL_MS);
      });
      rerender(readout('Opened Invited Link Part.', openedAt));
      expect(screen.getByRole('status')).toHaveTextContent(
        /^Opened Invited Link Part\.$/
      );
      act(() => {
        vi.advanceTimersByTime(STATUS_LIFETIME_MS);
      });
      expect(screen.getByRole('contentinfo')).toHaveClass('hidden');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('WorkspaceReadout section line', () => {
  function readout(
    status: string,
    statusAt: number,
    section: {
      label: string;
      note: string | null;
      onTurnOff(): void;
    } | null,
    muted = false
  ) {
    return (
      <WorkspaceReadout
        status={status}
        statusAt={statusAt}
        section={section}
        muted={muted}
        tone="ready"
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
  }

  it('says a cut is on, with Turn off beside it, for as long as it is on', async () => {
    const onTurnOff = vi.fn();
    const section = { label: 'Section · XZ plane', note: null, onTurnOff };
    const { rerender } = render(readout('', 0, section));
    const toast = screen.getByRole('contentinfo');
    expect(toast).not.toHaveClass('hidden');
    expect(screen.getByRole('status')).toHaveTextContent(
      /^Section · XZ plane$/
    );
    // Not the commit's Undo: the cut's own way off.
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: 'Turn off section view' })
    );
    expect(onTurnOff).toHaveBeenCalledTimes(1);
    rerender(readout('Section view off.', Date.now(), null));
    expect(
      screen.queryByRole('button', { name: 'Turn off section view' })
    ).toBeNull();
  });

  it('takes the place of the message that turned the cut on, and stays under a tool card', () => {
    const section = {
      label: 'Section · XY plane',
      note: null,
      onTurnOff: vi.fn()
    };
    const { rerender } = render(
      readout(
        'Section view on: XY plane · the model is untouched.',
        Date.now(),
        section
      )
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      /^Section · XY plane$/
    );
    expect(
      screen.getByRole('button', { name: 'Turn off section view' })
    ).toBeInTheDocument();
    // A tool card carries the message, and does not say the model is cut.
    rerender(readout('Pick a face.', Date.now(), section, true));
    expect(screen.getByRole('contentinfo')).not.toHaveClass('hidden');
    expect(screen.getByRole('status')).toHaveTextContent(
      /^Section · XY plane$/
    );
  });

  it('gives way to a live message and comes back after it', () => {
    vi.useFakeTimers();
    try {
      const section = {
        label: 'Section · YZ plane',
        note: null,
        onTurnOff: vi.fn()
      };
      render(readout('Added box.', Date.now(), section));
      expect(screen.getByRole('status')).toHaveTextContent(/^Added box\.$/);
      expect(
        screen.queryByRole('button', { name: 'Turn off section view' })
      ).toBeNull();
      act(() => {
        vi.advanceTimersByTime(
          STATUS_LIFETIME_MS + STATUS_CLOCK_STEP_MS + STATUS_MIN_DWELL_MS
        );
      });
      expect(screen.getByRole('contentinfo')).not.toHaveClass('hidden');
      expect(screen.getByRole('status')).toHaveTextContent(
        /^Section · YZ plane$/
      );
      expect(
        screen.getByRole('button', { name: 'Turn off section view' })
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('comes back at once when a tool card takes the message, not after its dwell', () => {
    vi.useFakeTimers();
    try {
      const section = {
        label: 'Section · XY plane',
        note: null,
        onTurnOff: vi.fn()
      };
      const at = Date.now();
      const { rerender } = render(readout('Added box.', at, section));
      expect(screen.getByRole('status')).toHaveTextContent(/^Added box\.$/);
      // Well inside the message's 1.2 s dwell, a tool card opens.
      act(() => {
        vi.advanceTimersByTime(STATUS_MIN_DWELL_MS / 4);
      });
      rerender(readout('Added box.', at, section, true));
      expect(screen.getByRole('status')).toHaveTextContent(
        /^Section · XY plane$/
      );
      expect(
        screen.getByRole('button', { name: 'Turn off section view' })
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the way off beside a geometry line that holds the row', () => {
    render(
      <WorkspaceReadout
        status=""
        statusAt={0}
        geometryStatus={{
          phase: 'Exact geometry failed: kernel refused',
          projection: 'showing the previous result until it finishes'
        }}
        section={{
          label: 'Section · XZ plane',
          note: null,
          onTurnOff: vi.fn()
        }}
        tone="warning"
        onOpenLog={vi.fn()}
        {...SUMMARY}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Exact geometry failed: kernel refused'
    );
    expect(
      screen.getByRole('button', { name: 'Turn off section view' })
    ).toHaveTextContent('Turn off section');
  });

  it('points at an overlap in the cut and keeps the toolbox words for it (M09)', () => {
    const note =
      'Overlap in this cut: Blade A and Blade B (about 240 mm²). From the screen mesh, not an exact clash check.';
    render(
      readout('', 0, { label: 'Section · XY plane', note, onTurnOff: vi.fn() })
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Section · XY plane · overlap in this cut'
    );
    expect(screen.getByRole('note')).toHaveTextContent(note);
    expect(document.querySelector('.workspace-toast-body')).toHaveAttribute(
      'title',
      expect.stringContaining(note)
    );
  });
});

describe('ViewportDockExtras', () => {
  it('reads the snap and offers no selection filter', () => {
    render(
      <ViewportDockExtras snap={{ spacing: 1, units: 'mm', enabled: true }} />
    );
    // The word and the value are separate nodes, so the compact readout can
    // swap the word for a glyph; together they still read "Snap 1 mm".
    expect(screen.getByTitle('Sketch snap: 1 mm')).toHaveTextContent(
      'Snap 1 mm'
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says nothing with no sketch open', () => {
    const { container } = render(<ViewportDockExtras snap={null} />);
    expect(container.textContent).toBe('');
  });
});
