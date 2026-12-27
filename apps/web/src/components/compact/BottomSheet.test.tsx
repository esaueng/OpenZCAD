import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { describe, expect, it, vi } from 'vitest';
import { PanelOverflow } from '../PanelOverflow';
import { BottomSheet, useSheet } from './BottomSheet';
import {
  CLOSED_SHEET,
  SHEET_PEEK_PX,
  nearestDetent,
  flickDetent,
  sheetEscape,
  sheetReducer,
  type SheetAction,
  type SheetPage,
  type SheetState
} from './sheetState';

const page = (key: string): SheetPage => ({ key });

/** Each harness page: a title and one button, drawn from its key. */
const renderPage = (key: string) => {
  const title = key.charAt(0).toUpperCase() + key.slice(1);
  return {
    title,
    content: <button type="button">{`${title} item`}</button>
  };
};

describe('sheet state', () => {
  const reduce = (
    state: SheetState,
    hasRoot: boolean,
    ...actions: SheetAction[]
  ) =>
    actions.reduce(
      (current, action) => sheetReducer(current, action, hasRoot),
      state
    );

  it('steps between the three heights and closes only when empty', () => {
    const half = reduce(CLOSED_SHEET, false, {
      type: 'push',
      page: page('more')
    });
    expect(half.detent).toBe('half');
    expect(reduce(half, false, { type: 'step-up' }).detent).toBe('full');
    expect(
      reduce(half, false, { type: 'step-up' }, { type: 'step-up' }).detent
    ).toBe('full');
    // With the workspace's content in it, the sheet stops at peek.
    const holding: SheetState = { detent: 'half', stack: [] };
    expect(reduce(holding, true, { type: 'step-down' }).detent).toBe('peek');
    expect(
      reduce(holding, true, { type: 'step-down' }, { type: 'step-down' }).detent
    ).toBe('peek');
    expect(reduce(holding, true, { type: 'close' }).detent).toBe('peek');
    expect(reduce(holding, false, { type: 'close' }).detent).toBe('closed');
    expect(
      reduce(holding, true, { type: 'set-detent', detent: 'closed' }).detent
    ).toBe('peek');
  });

  it('keeps a back stack for drill-in pages', () => {
    const drilled = reduce(
      CLOSED_SHEET,
      false,
      { type: 'push', page: page('more') },
      { type: 'push', page: page('file') }
    );
    expect(drilled.stack.map((entry) => entry.key)).toEqual(['more', 'file']);
    const back = reduce(drilled, false, { type: 'pop' });
    expect(back.stack.map((entry) => entry.key)).toEqual(['more']);
    expect(back.detent).toBe('half');
    // Popping the last page of a sheet with nothing under it closes it.
    expect(reduce(back, false, { type: 'pop' }).detent).toBe('closed');
    // Over the workspace's content, it goes back to that content, at the
    // height the content stood at before the first page (here none: peek,
    // the least the content needs).
    expect(reduce(back, true, { type: 'pop' })).toEqual({
      detent: 'peek',
      stack: []
    });
    // Pushing a page already in the stack returns to it.
    expect(
      reduce(drilled, false, { type: 'push', page: page('more') }).stack.map(
        (entry) => entry.key
      )
    ).toEqual(['more']);
  });

  it('drops every page when the workspace takes the sheet for its content', () => {
    // More › Panels, then an edit started from History: More must not be
    // left standing over the edit form.
    const drilled: SheetState = {
      detent: 'half',
      stack: [page('more'), page('panels')]
    };
    expect(reduce(drilled, true, { type: 'leave' })).toEqual({
      detent: 'half',
      stack: []
    });
    const full: SheetState = { ...drilled, detent: 'full' };
    expect(reduce(full, true, { type: 'leave' })).toEqual({
      detent: 'full',
      stack: []
    });
    // With nothing of the workspace's to show, the sheet closes.
    expect(reduce(drilled, false, { type: 'leave' })).toEqual(CLOSED_SHEET);
    // No pages: nothing to leave.
    const holding: SheetState = { detent: 'half', stack: [] };
    expect(reduce(holding, true, { type: 'leave' })).toBe(holding);
  });

  it("drops every page for a running tool's row, at the row's own height", () => {
    // Build's tray at peek, More › Panels › History raised to full, then
    // Box run: its row arrives under the pages and asks for peek.
    const over = reduce(
      { detent: 'peek', stack: [] },
      true,
      { type: 'push', page: page('more') },
      { type: 'push', page: page('panels') },
      { type: 'set-detent', detent: 'full' },
      { type: 'root', present: true, arrived: true, at: 'peek' }
    );
    expect(over.detent).toBe('full');
    expect(reduce(over, true, { type: 'leave', toRoot: true })).toEqual({
      detent: 'peek',
      stack: []
    });
    // A tool with a card asks for half: the root comes back that high.
    const carded = reduce(
      { detent: 'peek', stack: [page('panels')], rootDetent: 'peek' },
      true,
      { type: 'root', present: true, arrived: true, at: 'half' },
      { type: 'leave', toRoot: true }
    );
    expect(carded).toEqual({ detent: 'half', stack: [] });
    // A page opened over an empty sheet: the row still needs peek.
    expect(
      reduce(
        { detent: 'half', stack: [page('more')], rootDetent: 'closed' },
        true,
        { type: 'leave', toRoot: true }
      )
    ).toEqual({ detent: 'peek', stack: [] });
  });

  it('goes back to the height the root had when its first page goes', () => {
    // All tools opened from the tray at peek comes up full, a modal over an
    // inert stage; Back or Escape returns the tray to peek, the stage live.
    const tray: SheetState = { detent: 'peek', stack: [] };
    const allTools = reduce(tray, true, {
      type: 'push',
      page: page('all-tools'),
      detent: 'full'
    });
    expect(allTools.detent).toBe('full');
    expect(reduce(allTools, true, { type: 'pop' })).toEqual(tray);
    expect(reduce(allTools, true, { type: 'step-down' })).toEqual(tray);
    expect(sheetEscape(allTools, true)).toEqual(tray);
    // Through a drill-in, the first page's root height is the one kept.
    const drilled = reduce(
      { detent: 'half', stack: [] },
      true,
      { type: 'push', page: page('more') },
      { type: 'set-detent', detent: 'full' },
      { type: 'push', page: page('file') }
    );
    expect(reduce(drilled, true, { type: 'pop' }).detent).toBe('full');
    expect(reduce(drilled, true, { type: 'pop' }, { type: 'pop' })).toEqual({
      detent: 'half',
      stack: []
    });
    // Content that arrived under the page comes back at its own height.
    const arrivedUnder = reduce(
      allTools,
      true,
      { type: 'root', present: true, arrived: true, at: 'half' },
      { type: 'pop' }
    );
    expect(arrivedUnder.detent).toBe('half');
  });

  it('drops the named pages off the top only, as so many pops', () => {
    // The iPhone audit: More stayed over a new mode's tools. Dropped, it
    // goes back to the root's height; a page under it or over it stays.
    const tray: SheetState = { detent: 'peek', stack: [] };
    const drilled = reduce(
      tray,
      true,
      { type: 'push', page: page('more') },
      { type: 'push', page: page('file') }
    );
    expect(drilled.detent).toBe('half');
    expect(
      reduce(drilled, true, { type: 'drop', keys: ['more', 'file'] })
    ).toEqual(tray);
    expect(
      reduce(drilled, false, { type: 'drop', keys: ['more', 'file'] })
    ).toEqual({
      detent: 'closed',
      stack: []
    });
    const overPanel = reduce(
      tray,
      true,
      { type: 'push', page: page('panel') },
      { type: 'push', page: page('more') }
    );
    expect(
      reduce(overPanel, true, { type: 'drop', keys: ['more'] }).stack
    ).toEqual([page('panel')]);
    const underPanel = reduce(
      tray,
      true,
      { type: 'push', page: page('more') },
      { type: 'push', page: page('panel') }
    );
    expect(reduce(underPanel, true, { type: 'drop', keys: ['more'] })).toBe(
      underPanel
    );
    expect(reduce(tray, true, { type: 'drop', keys: ['more'] })).toBe(tray);
  });

  it('comes up for new content and leaves with it', () => {
    const arrived = reduce(CLOSED_SHEET, true, {
      type: 'root',
      present: true,
      arrived: true
    });
    expect(arrived.detent).toBe('half');
    const full: SheetState = { detent: 'full', stack: [] };
    expect(
      reduce(full, true, { type: 'root', present: true, arrived: true }).detent
    ).toBe('full');
    expect(
      reduce(arrived, false, { type: 'root', present: false, arrived: false })
        .detent
    ).toBe('closed');
    // A page pushed over the content stays when the content leaves.
    const paged: SheetState = { detent: 'half', stack: [page('more')] };
    expect(
      reduce(paged, false, { type: 'root', present: false, arrived: false })
    ).toBe(paged);
  });

  it('gives Escape to the sheet only where it steps back or down', () => {
    expect(sheetEscape(CLOSED_SHEET, false)).toBeNull();
    expect(sheetEscape({ detent: 'full', stack: [] }, true)?.detent).toBe(
      'half'
    );
    expect(
      sheetEscape({ detent: 'half', stack: [page('more')] }, true)?.stack
    ).toEqual([]);
    // Over a running tool at half, Escape is the tool's (it cancels).
    expect(sheetEscape({ detent: 'half', stack: [] }, true)).toBeNull();
    expect(sheetEscape({ detent: 'peek', stack: [] }, true)).toBeNull();
    // A sheet holding only its own pages steps down and closes.
    expect(sheetEscape({ detent: 'peek', stack: [] }, false)?.detent).toBe(
      'closed'
    );
  });

  it('lets a short flick reach one stop without overriding a drag or lifting a side panel past its top', () => {
    expect(flickDetent('peek', 'peek', 65, 90, false)).toBe('half');
    expect(flickDetent('half', 'half', 65, 90, false)).toBe('full');
    expect(flickDetent('full', 'full', -65, 90, false)).toBe('half');
    expect(flickDetent('half', 'half', -65, 90, true)).toBe('peek');
    expect(flickDetent('half', 'half', 65, 90, true)).toBe('half');
    expect(flickDetent('peek', 'peek', -65, 90, false)).toBe('peek');
    expect(flickDetent('peek', 'peek', 15, 10, false)).toBe('peek');
    expect(flickDetent('peek', 'peek', 65, 180, false)).toBe('peek');
    expect(flickDetent('peek', 'peek', 200, 310, true)).toBe('peek');
    expect(flickDetent('peek', 'half', 250, 100, false)).toBe('half');
  });

  it('snaps a drag to the nearest height', () => {
    expect(nearestDetent(SHEET_PEEK_PX + 10, 600, false)).toBe('peek');
    expect(nearestDetent(320, 600, false)).toBe('half');
    expect(nearestDetent(560, 600, false)).toBe('full');
    expect(nearestDetent(20, 600, true)).toBe('closed');
    expect(nearestDetent(20, 600, false)).toBe('peek');
    // A short page stands at 180px at half: a pull down from there is on
    // its way to peek, not still nearer half's 300.
    expect(nearestDetent(170, 600, false, false, 180)).toBe('half');
    expect(nearestDetent(100, 600, false, false, 180)).toBe('peek');
    expect(nearestDetent(420, 600, false, false, 180)).toBe('full');
  });

  it('snaps a side sheet between peek and its full-height half only', () => {
    expect(nearestDetent(250, 280, false, true)).toBe('half');
    expect(nearestDetent(280, 280, false, true)).toBe('half');
    expect(nearestDetent(SHEET_PEEK_PX + 20, 280, false, true)).toBe('peek');
  });

  it("brings a running tool's row up at peek and other content at half", () => {
    const row = reduce(CLOSED_SHEET, true, {
      type: 'root',
      present: true,
      arrived: true,
      at: 'peek'
    });
    expect(row.detent).toBe('peek');
    expect(
      reduce(CLOSED_SHEET, true, {
        type: 'root',
        present: true,
        arrived: true
      }).detent
    ).toBe('half');
    // Raised higher by hand, new content leaves it there.
    expect(
      reduce({ detent: 'full', stack: [] }, true, {
        type: 'root',
        present: true,
        arrived: true,
        at: 'peek'
      }).detent
    ).toBe('full');
  });

  it('raises for Options or the keypad, never lowers', () => {
    const peek: SheetState = { detent: 'peek', stack: [] };
    expect(reduce(peek, true, { type: 'raise', detent: 'half' }).detent).toBe(
      'half'
    );
    const full: SheetState = { detent: 'full', stack: [] };
    expect(reduce(full, true, { type: 'raise', detent: 'half' })).toBe(full);
    // A sheet with nothing in it does not open for a stray request.
    expect(reduce(CLOSED_SHEET, false, { type: 'raise', detent: 'half' })).toBe(
      CLOSED_SHEET
    );
  });

  it("undoes a temporary raise back to the person's height, over pages too", () => {
    const peek: SheetState = { detent: 'peek', stack: [] };
    const raised = reduce(peek, true, {
      type: 'raise',
      detent: 'half',
      temporary: true
    });
    expect(raised.detent).toBe('half');
    expect(reduce(raised, true, { type: 'lower' }).detent).toBe('peek');
    // A page opened and closed over the raised root: the root still goes
    // back to peek, whether the raise ends under the page or after it.
    const paged = reduce(raised, true, { type: 'push', page: page('tools') });
    expect(reduce(paged, true, { type: 'lower' }, { type: 'pop' }).detent).toBe(
      'peek'
    );
    expect(reduce(paged, true, { type: 'pop' }, { type: 'lower' }).detent).toBe(
      'peek'
    );
    // Moved by hand meanwhile, the height is the person's.
    expect(
      reduce(
        raised,
        true,
        { type: 'set-detent', detent: 'full' },
        { type: 'lower' }
      ).detent
    ).toBe('full');
    // Something else asking for half keeps it there.
    expect(
      reduce(raised, true, { type: 'raise', detent: 'half' }, { type: 'lower' })
        .detent
    ).toBe('half');
    // A temporary raise never lifts a page.
    const over: SheetState = { detent: 'peek', stack: [page('more')] };
    expect(
      reduce(over, true, { type: 'raise', detent: 'half', temporary: true })
    ).toBe(over);
  });

  it('settles back to the tray once a tool leaves, unless a page is open', () => {
    expect(
      reduce({ detent: 'half', stack: [] }, true, { type: 'settle' }).detent
    ).toBe('peek');
    const paged: SheetState = {
      detent: 'full',
      stack: [page('more')],
      rootDetent: 'half'
    };
    const settled = reduce(paged, true, { type: 'settle' });
    expect(settled.detent).toBe('full');
    expect(settled.stack).toBe(paged.stack);
    // The tool left under the page: the tray comes back at peek after it.
    expect(reduce(settled, true, { type: 'pop' })).toEqual({
      detent: 'peek',
      stack: []
    });
  });
});

function Harness({
  hasRoot = false,
  initial = [],
  children,
  background,
  companions
}: {
  hasRoot?: boolean;
  initial?: SheetAction[];
  children?: ReactNode;
  background?: () => Element[];
  companions?: () => (Element | null)[];
}) {
  const { state, dispatch } = useSheet(hasRoot);
  useEffect(() => {
    for (const action of initial) dispatch(action);
    // Once, as the sheet mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      <button type="button">Outside</button>
      <BottomSheet
        label="Workspace sheet"
        state={state}
        dispatch={dispatch}
        hasRoot={hasRoot}
        renderPage={renderPage}
        background={background}
        companions={companions}
      >
        {children}
      </BottomSheet>
      <button
        type="button"
        onClick={() => dispatch({ type: 'push', page: page('more') })}
      >
        Open more
      </button>
    </>
  );
}

function sheet() {
  return document.querySelector<HTMLElement>('.compact-sheet')!;
}

describe('BottomSheet', () => {
  it('is hidden with nothing in it and has exactly one sheet', () => {
    render(<Harness />);
    expect(document.querySelectorAll('.compact-sheet')).toHaveLength(1);
    expect(sheet()).toHaveAttribute('hidden');
    expect(sheet().dataset.detent).toBe('closed');
  });

  it('changes height by keyboard and announces it', () => {
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'half' }]}>
        <p>Inspector</p>
      </Harness>
    );
    const grabber = screen.getByRole('slider', { name: 'Sheet height' });
    expect(grabber).toHaveAttribute('aria-valuetext', 'Half height');
    expect(screen.getByRole('status')).toHaveTextContent('Sheet half height');
    fireEvent.keyDown(grabber, { key: 'ArrowUp' });
    expect(sheet().dataset.detent).toBe('full');
    expect(grabber).toHaveAttribute('aria-valuetext', 'Full height');
    expect(screen.getByRole('status')).toHaveTextContent('Sheet full height');
    fireEvent.keyDown(grabber, { key: 'Home' });
    expect(sheet().dataset.detent).toBe('peek');
    fireEvent.keyDown(grabber, { key: 'ArrowDown' });
    expect(sheet().dataset.detent).toBe('peek');
    fireEvent.keyDown(grabber, { key: 'End' });
    expect(sheet().dataset.detent).toBe('full');
  });

  it('drills into a page over the root, and closes it with Close and Escape', () => {
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'half' }]}>
        <label>
          Width
          <input defaultValue="" />
        </label>
      </Harness>
    );
    const field = screen.getByLabelText('Width');
    fireEvent.change(field, { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open more' }));
    expect(screen.getByRole('heading', { name: 'More' })).toBeInTheDocument();
    // The workspace's form stays mounted under the page.
    expect(screen.getByLabelText('Width', { selector: 'input' })).toHaveValue(
      '42'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    expect(screen.queryByRole('heading', { name: 'More' })).toBeNull();
    expect(screen.getByLabelText('Width')).toHaveValue('42');

    fireEvent.click(screen.getByRole('button', { name: 'Open more' }));
    const item = screen.getByRole('button', { name: 'More item' });
    item.focus();
    const event = fireEvent.keyDown(item, { key: 'Escape' });
    expect(event).toBe(false);
    expect(screen.queryByRole('heading', { name: 'More' })).toBeNull();
  });

  it('gives a page alone over the root Close only, and Back to one over another', () => {
    const head = () => document.querySelector('.compact-sheet-head')!;
    const back = () => screen.queryByRole('button', { name: 'Back' });
    render(
      <Harness hasRoot initial={[{ type: 'push', page: page('panels') }]}>
        <p>Tray</p>
      </Harness>
    );
    expect(screen.getByRole('heading', { name: 'Panels' })).toBeInTheDocument();
    // One way out: Back went to the same tray as Close.
    expect(back()).toBeNull();
    expect(head()).not.toHaveClass('has-back');
    expect(
      screen.getByRole('button', { name: 'Close sheet' })
    ).toBeInTheDocument();
    // A page drilled into over it goes back to it.
    fireEvent.click(screen.getByRole('button', { name: 'Open more' }));
    expect(screen.getByRole('heading', { name: 'More' })).toBeInTheDocument();
    expect(head()).toHaveClass('has-back');
    fireEvent.click(back()!);
    expect(screen.getByRole('heading', { name: 'Panels' })).toBeInTheDocument();
    expect(back()).toBeNull();
    // Escape still steps back from it to the tray.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Panels item' }), {
      key: 'Escape'
    });
    expect(screen.queryByRole('heading', { name: 'Panels' })).toBeNull();
    expect(sheet().dataset.detent).not.toBe('closed');
  });

  it("closes a page back to the root's own height", () => {
    render(
      <Harness
        hasRoot
        initial={[
          { type: 'set-detent', detent: 'half' },
          { type: 'push', page: page('panels') }
        ]}
      >
        <p>Inspector</p>
      </Harness>
    );
    expect(screen.getByRole('heading', { name: 'Panels' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    expect(screen.queryByRole('heading', { name: 'Panels' })).toBeNull();
    // The inspector at half, not lowered to peek.
    expect(sheet().dataset.detent).toBe('half');
  });

  it('takes Escape for an open page wherever focus is', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'half' }]}>
        <button type="button">Done</button>
      </Harness>
    );
    const opener = screen.getByRole('button', { name: 'Open more' });
    opener.focus();
    fireEvent.click(opener);
    // Opening the page moves focus into it.
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'More item' })
    );
    // Focus back outside the sheet (the header's More, say): Escape still
    // steps the page back and never reaches the workspace behind it.
    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.focus();
    fireEvent.keyDown(outside, { key: 'Escape' });
    expect(screen.queryByRole('heading', { name: 'More' })).toBeNull();
    expect(onWindowKey).not.toHaveBeenCalled();
    // With the page gone, Escape is the running tool's again.
    fireEvent.keyDown(outside, { key: 'Escape' });
    expect(onWindowKey).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', onWindowKey);
  });

  it('steps back on Escape from a control portalled into it from another tree', () => {
    /** As Draw's tray: drawn by the stage, its DOM in the sheet's. */
    function Portalled() {
      const [host, setHost] = useState<HTMLElement | null>(null);
      useEffect(() => {
        setHost(document.querySelector<HTMLElement>('.compact-sheet'));
      }, []);
      return host
        ? createPortal(<button type="button">Export PDF</button>, host)
        : null;
    }
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    for (const detent of ['half', 'full'] as const) {
      const { unmount } = render(
        <>
          <Harness hasRoot initial={[{ type: 'set-detent', detent }]} />
          <Portalled />
        </>
      );
      fireEvent.click(screen.getByRole('button', { name: 'Open more' }));
      expect(screen.getByRole('heading', { name: 'More' })).toBeInTheDocument();
      const control = screen.getByRole('button', { name: 'Export PDF' });
      expect(sheet().contains(control)).toBe(true);
      control.focus();
      fireEvent.keyDown(control, { key: 'Escape' });
      expect(
        screen.queryByRole('heading', { name: 'More' }),
        detent
      ).toBeNull();
      expect(onWindowKey, detent).not.toHaveBeenCalled();
      unmount();
    }
    window.removeEventListener('keydown', onWindowKey);
  });

  it('gives focus back to what opened a page as it goes', () => {
    function Drill() {
      const { state, dispatch } = useSheet(false);
      return (
        <>
          <button
            type="button"
            onClick={() => dispatch({ type: 'push', page: page('more') })}
          >
            Open more
          </button>
          <BottomSheet
            label="Workspace sheet"
            state={state}
            dispatch={dispatch}
            hasRoot={false}
            renderPage={(key) =>
              key === 'more'
                ? {
                    title: 'More',
                    content: (
                      <button
                        type="button"
                        data-sheet-row="file"
                        onClick={() =>
                          dispatch({ type: 'push', page: page('file') })
                        }
                      >
                        File
                      </button>
                    )
                  }
                : {
                    title: 'File',
                    content: <button type="button">Export STEP</button>
                  }
            }
          />
        </>
      );
    }
    render(<Drill />);
    const opener = screen.getByRole('button', { name: 'Open more' });
    opener.focus();
    fireEvent.click(opener);
    const file = screen.getByRole('button', { name: 'File' });
    file.focus();
    fireEvent.click(file);
    const action = screen.getByRole('button', { name: 'Export STEP' });
    expect(document.activeElement).toBe(action);
    // Back from File: the action is gone, and focus lands on the row that
    // opened it, drawn anew on the page below, not on the body.
    fireEvent.keyDown(action, { key: 'Escape' });
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'File' })
    );
    // Back from More, which closes the sheet: focus returns to its opener.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(sheet()).toHaveAttribute('hidden');
    expect(document.activeElement).toBe(opener);
  });

  it('gives focus back to an opener under a full sheet once it is live', () => {
    function Header() {
      const { state, dispatch } = useSheet(false);
      return (
        <>
          <header className="compact-header">
            <button
              type="button"
              onClick={() => dispatch({ type: 'push', page: page('more') })}
            >
              More
            </button>
          </header>
          <BottomSheet
            label="Workspace sheet"
            state={state}
            dispatch={dispatch}
            hasRoot={false}
            renderPage={renderPage}
            background={() => [document.querySelector('.compact-header')]}
          />
        </>
      );
    }
    render(<Header />);
    const more = screen.getByRole('button', { name: 'More' });
    more.focus();
    fireEvent.click(more);
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Sheet height' }), {
      key: 'ArrowUp'
    });
    expect(sheet().dataset.detent).toBe('full');
    const header = document.querySelector('.compact-header')!;
    expect(header).toHaveAttribute('inert');
    // The last page leaves from full: the sheet closes, the header is live
    // again, and focus is back on More rather than dropped on the body.
    const item = screen.getByRole('button', { name: 'More item' });
    item.focus();
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(sheet()).toHaveAttribute('hidden');
    expect(header).not.toHaveAttribute('inert');
    expect(document.activeElement).toBe(more);
  });

  it('lets Escape through to a running tool at half', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'half' }]}>
        <button type="button">Done</button>
      </Harness>
    );
    const done = screen.getByRole('button', { name: 'Done' });
    fireEvent.keyDown(done, { key: 'Escape' });
    expect(sheet().dataset.detent).toBe('half');
    expect(onWindowKey).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', onWindowKey);
  });

  it('traps focus over an inert stage at full', () => {
    const stage = document.createElement('div');
    document.body.append(stage);
    render(
      <Harness
        hasRoot
        initial={[{ type: 'set-detent', detent: 'full' }]}
        background={() => [stage]}
      >
        <button type="button">First</button>
        <button type="button">Last</button>
      </Harness>
    );
    expect(stage).toHaveAttribute('inert');
    expect(sheet()).toHaveAttribute('role', 'dialog');
    // Focus moved into the sheet as it rose.
    expect(sheet()).toContainElement(document.activeElement as HTMLElement);

    const last = screen.getByRole('button', { name: 'Last' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    // Wrapped round to the sheet's first control, the grabber.
    expect(document.activeElement).toBe(
      screen.getByRole('slider', { name: 'Sheet height' })
    );
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    // Escape steps down from full, and the stage is live again.
    act(() => {
      fireEvent.keyDown(last, { key: 'Escape' });
    });
    expect(sheet().dataset.detent).toBe('half');
    expect(stage).not.toHaveAttribute('inert');
    stage.remove();
  });

  it('takes the notice beside the sheet into the trap at full (review case)', () => {
    // The notice host stands outside the sheet, beside an inert stage: a
    // trap over the sheet alone wrapped past its Undo, which the keyboard
    // then could not reach at all.
    const notice = document.createElement('div');
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.textContent = 'Undo';
    notice.append(undo);
    document.body.append(notice);
    render(
      <Harness
        hasRoot
        initial={[{ type: 'set-detent', detent: 'full' }]}
        companions={() => [notice]}
      >
        <button type="button">Last</button>
      </Harness>
    );
    const grabber = screen.getByRole('slider', { name: 'Sheet height' });
    const last = screen.getByRole('button', { name: 'Last' });
    // Tab on the sheet's last control steps on to the notice's Undo...
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(undo);
    // ...and on from there wraps round to the sheet's first control.
    fireEvent.keyDown(undo, { key: 'Tab' });
    expect(document.activeElement).toBe(grabber);
    // Shift+Tab goes the other way round: first control to the Undo, and
    // from the Undo back into the sheet.
    fireEvent.keyDown(grabber, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(undo);
    fireEvent.keyDown(undo, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    notice.remove();
  });

  it('leaves controls that are not drawn out of the trap', () => {
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'full' }]}>
        <button type="button">Done</button>
        {/* A tool's Options left closed, and other controls not drawn. */}
        <details>
          <summary>Box options</summary>
          <input aria-label="Width" />
        </details>
        <input aria-label="Folded away" style={{ display: 'none' }} />
        <div style={{ display: 'none' }}>
          <button type="button">Under a hidden box</button>
        </div>
        <button type="button" style={{ visibility: 'hidden' }}>
          Invisible
        </button>
      </Harness>
    );
    const grabber = screen.getByRole('slider', { name: 'Sheet height' });
    const summary = screen.getByText('Box options');
    // Shift+Tab on the sheet's first control goes round to the last one
    // drawn: the closed Options' summary, not the Width field inside.
    grabber.focus();
    fireEvent.keyDown(grabber, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(summary);
    // And Tab from there wraps back to the first.
    fireEvent.keyDown(summary, { key: 'Tab' });
    expect(document.activeElement).toBe(grabber);
    // Opened, the Options' field is the last stop.
    act(() => {
      (summary.parentElement as HTMLDetailsElement).open = true;
    });
    grabber.focus();
    fireEvent.keyDown(grabber, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Width' })
    );
  });

  it('keeps a focused field in view when the page shortens under it', () => {
    // The phone review: the iOS shell ends the page at the keyboard, which
    // shortens the sheet, and the Pivot's Angle field went under the tabs.
    vi.useFakeTimers({ toFake: ['requestAnimationFrame'] });
    try {
      render(
        <Harness hasRoot initial={[{ type: 'set-detent', detent: 'half' }]}>
          <label>
            Angle
            <input defaultValue="20" />
          </label>
        </Harness>
      );
      const field = screen.getByLabelText('Angle');
      const body = field.closest<HTMLElement>('.compact-sheet-body')!;
      field.focus();
      const rect = (top: number, bottom: number) =>
        ({
          top,
          bottom,
          left: 0,
          right: 0,
          width: 0,
          height: bottom - top
        }) as DOMRect;
      vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(rect(400, 560));
      vi.spyOn(field, 'getBoundingClientRect').mockReturnValue(rect(600, 640));
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersToNextFrame();
      });
      // 640 - 560 + 12: the field's foot clears the sheet's with room.
      expect(body.scrollTop).toBe(92);

      // And again once the sheet's height has finished moving.
      body.scrollTop = 0;
      const transitionEnd = new Event('transitionend', { bubbles: true });
      Object.assign(transitionEnd, { propertyName: 'height' });
      act(() => {
        sheet().dispatchEvent(transitionEnd);
      });
      expect(body.scrollTop).toBe(92);

      // A field elsewhere is not the sheet's to move.
      body.scrollTop = 0;
      screen.getByRole('button', { name: 'Outside' }).focus();
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersToNextFrame();
      });
      expect(body.scrollTop).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('BottomSheet at peek on its row', () => {
  const rect = (height: number) =>
    ({
      top: 0,
      bottom: height,
      left: 0,
      right: 0,
      width: 0,
      height
    }) as DOMRect;

  it('is its row and a grip: no Close, the slider still there', () => {
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'peek' }]}>
        <button type="button">Tray verb</button>
      </Harness>
    );
    // The space review: a 44px row of its own held the grip and a Close
    // that did nothing at peek.
    expect(sheet()).toHaveClass('is-row');
    expect(screen.queryByRole('button', { name: 'Close sheet' })).toBeNull();
    const grabber = screen.getByRole('slider', { name: 'Sheet height' });
    fireEvent.keyDown(grabber, { key: 'End' });
    expect(sheet().dataset.detent).toBe('full');
    expect(sheet()).not.toHaveClass('is-row');
    // Raised, the content leads with its own row and its own way out: no
    // second bar over it (the iPhone and iPad reviews).
    expect(sheet()).toHaveClass('is-bare');
    expect(screen.queryByRole('button', { name: 'Close sheet' })).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('is not a row under a page, nor with nothing of the workspace in it', () => {
    render(
      <Harness hasRoot initial={[{ type: 'push', page: page('more') }]}>
        <button type="button">Tray verb</button>
      </Harness>
    );
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Sheet height' }), {
      key: 'Home'
    });
    expect(sheet().dataset.detent).toBe('peek');
    expect(sheet()).not.toHaveClass('is-row');
  });

  it('keeps the first finger in control and distinguishes a short flick from a mouse drag', () => {
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'peek' }]} />
    );
    vi.spyOn(sheet(), 'getBoundingClientRect').mockReturnValue(rect(64));
    vi.spyOn(sheet().parentElement!, 'getBoundingClientRect').mockReturnValue(
      rect(800)
    );
    const grip = screen.getByRole('slider', { name: 'Sheet height' });
    for (const pointerType of ['mouse', 'touch']) {
      const send = (
        type: string,
        pointerId: number,
        clientY: number,
        time: number
      ) => {
        const event = new PointerEvent(type, {
          bubbles: true,
          pointerType,
          pointerId,
          clientY,
          button: 0
        });
        Object.defineProperty(event, 'timeStamp', { value: time });
        fireEvent(grip, event);
      };
      send('pointerdown', 1, 700, 10);
      send('pointermove', 1, 650, 70);
      send('pointerdown', 2, 710, 74);
      send('pointercancel', 2, 710, 75);
      expect(sheet()).toHaveClass('is-dragging');
      send('pointerup', 1, 640, 90);
      expect(sheet().dataset.detent).toBe(
        pointerType === 'touch' ? 'half' : 'peek'
      );
    }
  });

  it('drags from its surface, and a tap there moves nothing', () => {
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'peek' }]}>
        <p>Row surface</p>
        <button type="button">Tray verb</button>
      </Harness>
    );
    const surface = screen.getByText('Row surface');
    vi.spyOn(sheet(), 'getBoundingClientRect').mockReturnValue(rect(64));
    vi.spyOn(sheet().parentElement!, 'getBoundingClientRect').mockReturnValue(
      rect(800)
    );
    // A tap: no height change.
    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientY: 700 });
    fireEvent.pointerUp(surface, { button: 0, pointerId: 1, clientY: 700 });
    expect(sheet().dataset.detent).toBe('peek');
    // A press on a control is the control's.
    const verb = screen.getByRole('button', { name: 'Tray verb' });
    fireEvent.pointerDown(verb, { button: 0, pointerId: 2, clientY: 700 });
    fireEvent.pointerMove(verb, { pointerId: 2, clientY: 340 });
    fireEvent.pointerUp(verb, { pointerId: 2, clientY: 340 });
    expect(sheet().dataset.detent).toBe('peek');
    // A drag up from the surface lands on the nearest height.
    fireEvent.pointerDown(surface, { button: 0, pointerId: 3, clientY: 700 });
    fireEvent.pointerMove(surface, { pointerId: 3, clientY: 340 });
    fireEvent.pointerUp(surface, { pointerId: 3, clientY: 340 });
    expect(sheet().dataset.detent).toBe('half');
  });

  it('lowers a raised card by a tap on its heading, and brings it back', () => {
    // A finger that taps but cannot drag (Switch Control, a tremor) had the
    // 12px grip alone: the heading's cross ends the edit.
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'half' }]}>
        <div className="panel-header">
          <h2>Fillet 1</h2>
          <PanelOverflow>
            <button type="button">Delete feature</button>
          </PanelOverflow>
          <button type="button">Close panel</button>
        </div>
        <label>
          Radius <input />
        </label>
      </Harness>
    );
    const tap = (target: Element) => {
      fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientY: 400 });
      fireEvent.pointerUp(target, { button: 0, pointerId: 1, clientY: 400 });
    };
    const heading = screen.getByRole('heading', { name: 'Fillet 1' });
    tap(heading);
    expect(sheet().dataset.detent).toBe('peek');
    tap(heading);
    expect(sheet().dataset.detent).toBe('half');
    // More actions opens its menu and the cross is its own, and so is what
    // is under the heading. Delete was out of reach while a press on More
    // actions lowered the card to a row that has no room for the menu.
    const more = screen.getByLabelText('More actions');
    tap(more);
    tap(more.querySelector('svg')!);
    tap(document.querySelector('.panel-overflow-menu')!);
    expect(sheet().dataset.detent).toBe('half');
    tap(screen.getByRole('button', { name: 'Close panel' }));
    tap(screen.getByText('Radius'));
    expect(sheet().dataset.detent).toBe('half');
    // With the keyboard up a tap off the field only puts that away.
    act(() => screen.getByRole('textbox').focus());
    tap(heading);
    expect(sheet().dataset.detent).toBe('half');
  });

  it('does not press what a raised card puts under the finger that raised it', () => {
    // Raised, the card's Cancel stands where its lowered heading was. The
    // browser's click for the tap can come after the sheet moved.
    const onCancel = vi.fn();
    render(
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'peek' }]}>
        <div className="panel-header">
          <h2>Cube</h2>
        </div>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </Harness>
    );
    const at = { clientX: 41, clientY: 480 };
    const finger = { ...at, button: 0, pointerId: 1, pointerType: 'touch' };
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const heading = screen.getByRole('heading', { name: 'Cube' });
    // The sheet captures the press, so the lift comes to it.
    const tapHeading = () => {
      fireEvent.pointerDown(heading, finger);
      fireEvent.pointerUp(sheet(), finger);
    };
    tapHeading();
    expect(sheet().dataset.detent).toBe('half');
    fireEvent.click(cancel, at);
    expect(onCancel).not.toHaveBeenCalled();
    // A press of its own reaches it, also when the browser made no click of
    // the tap before.
    tapHeading();
    tapHeading();
    expect(sheet().dataset.detent).toBe('half');
    fireEvent.pointerDown(cancel, finger);
    fireEvent.pointerUp(cancel, finger);
    fireEvent.click(cancel, at);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('draws the page a pulled-up row opens as it comes up, and a pull down goes back to the row', () => {
    // The owner: pulled up, Build's row should show All tools coming in
    // under the finger, and pulled back down, its quick row again.
    const onPageLower = vi.fn();
    function Morph() {
      const { state, dispatch } = useSheet(true);
      useEffect(() => {
        dispatch({ type: 'set-detent', detent: 'peek' });
      }, [dispatch]);
      return (
        <BottomSheet
          label="Workspace sheet"
          state={state}
          dispatch={dispatch}
          hasRoot
          renderPage={renderPage}
          onRowRaise={(detent) => {
            dispatch({ type: 'push', page: page('tools'), detent });
            return true;
          }}
          rowRaisePreview={{ title: 'Tools', content: <p>Preview tile</p> }}
          onPageLower={
            state.stack.length > 0
              ? () => {
                  onPageLower();
                  dispatch({ type: 'close' });
                }
              : undefined
          }
        >
          <p>Row surface</p>
        </BottomSheet>
      );
    }
    render(<Morph />);
    const surface = screen.getByText('Row surface');
    const box = vi
      .spyOn(sheet(), 'getBoundingClientRect')
      .mockReturnValue(rect(64));
    vi.spyOn(sheet().parentElement!, 'getBoundingClientRect').mockReturnValue(
      rect(800)
    );
    expect(sheet().querySelector('.compact-sheet-raise')).toBeNull();
    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientY: 700 });
    fireEvent.pointerMove(surface, { pointerId: 1, clientY: 560 });
    // 204px of an 800px stage: (204 - 64) / (400 - 64) of the way to half.
    expect(sheet()).toHaveClass('is-raising');
    expect(sheet().style.getPropertyValue('--sheet-raise')).toBe('0.417');
    const preview = sheet().querySelector('.compact-sheet-raise')!;
    expect(preview).toHaveAttribute('aria-hidden', 'true');
    expect(preview).toHaveTextContent('Tools');
    expect(preview).toHaveTextContent('Preview tile');
    fireEvent.pointerMove(surface, { pointerId: 1, clientY: 340 });
    fireEvent.pointerUp(surface, { pointerId: 1, clientY: 340 });
    // Let go, the page it showed stands without an entrance of its own.
    expect(sheet().dataset.detent).toBe('half');
    expect(screen.getByRole('heading', { name: 'Tools' })).toBeInTheDocument();
    expect(sheet()).not.toHaveClass('is-raising');
    expect(sheet().querySelector('.compact-sheet-raise')).toBeNull();
    expect(sheet().dataset.nav).toBe('drag');

    // Pulled back down: the row shows through as the page goes, and at
    // peek the page is put away.
    box.mockReturnValue(rect(400));
    const grabber = screen.getByRole('slider', { name: 'Sheet height' });
    fireEvent.pointerDown(grabber, { button: 0, pointerId: 2, clientY: 400 });
    fireEvent.pointerMove(grabber, { pointerId: 2, clientY: 600 });
    expect(sheet()).toHaveClass('is-lowering');
    expect(sheet().style.getPropertyValue('--sheet-raise')).toBe('0.405');
    fireEvent.pointerUp(grabber, { pointerId: 2, clientY: 700 });
    expect(onPageLower).toHaveBeenCalledTimes(1);
    expect(sheet().dataset.detent).toBe('peek');
    expect(sheet()).toHaveClass('is-row');
    expect(screen.queryByRole('heading', { name: 'Tools' })).toBeNull();
    expect(sheet().dataset.nav).toBe('drag');

    // By the slider's keys: up opens the page, down to peek puts it away,
    // each with its entrance.
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Sheet height' }), {
      key: 'ArrowUp'
    });
    expect(screen.getByRole('heading', { name: 'Tools' })).toBeInTheDocument();
    expect(sheet().dataset.nav).toBe('push');
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Sheet height' }), {
      key: 'ArrowDown'
    });
    expect(onPageLower).toHaveBeenCalledTimes(2);
    expect(sheet().dataset.detent).toBe('peek');
    expect(sheet().dataset.nav).toBe('pop');
  });

  it('holds a row with nothing under it at peek, stretching under a drag', () => {
    // The motion review: View's, Tweak's and Draw's trays rose over blank
    // space.
    function Held() {
      const { state, dispatch } = useSheet(true);
      useEffect(() => {
        dispatch({ type: 'set-detent', detent: 'peek' });
      }, [dispatch]);
      return (
        <BottomSheet
          label="Workspace sheet"
          state={state}
          dispatch={dispatch}
          hasRoot
          renderPage={renderPage}
          holdFittingRow
        >
          <p>Row surface</p>
        </BottomSheet>
      );
    }
    render(<Held />);
    const root = sheet().querySelector<HTMLElement>(
      '.compact-sheet-body:not([data-page])'
    )!;
    const fits = (scroll: number) => {
      Object.defineProperty(root, 'scrollHeight', {
        configurable: true,
        value: scroll
      });
      Object.defineProperty(root, 'clientHeight', {
        configurable: true,
        value: 52
      });
    };
    fits(52);
    vi.spyOn(sheet(), 'getBoundingClientRect').mockReturnValue(rect(64));
    vi.spyOn(sheet().parentElement!, 'getBoundingClientRect').mockReturnValue(
      rect(800)
    );
    const surface = screen.getByText('Row surface');
    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientY: 700 });
    fireEvent.pointerMove(surface, { pointerId: 1, clientY: 340 });
    // A short stretch, never the 424px the finger went.
    const stretched = parseFloat(sheet().style.height);
    expect(stretched).toBeGreaterThan(64);
    expect(stretched).toBeLessThanOrEqual(104);
    fireEvent.pointerUp(surface, { pointerId: 1, clientY: 340 });
    expect(sheet().dataset.detent).toBe('peek');
    const slider = screen.getByRole('slider', { name: 'Sheet height' });
    fireEvent.keyDown(slider, { key: 'ArrowUp' });
    fireEvent.keyDown(slider, { key: 'End' });
    expect(sheet().dataset.detent).toBe('peek');
    // Content running past the row still rises to show it.
    fits(200);
    fireEvent.keyDown(slider, { key: 'ArrowUp' });
    expect(sheet().dataset.detent).toBe('half');
  });

  it("raises a running tool's row only to what it opens, and holds one with nothing to open", () => {
    // The iPhone review: Rib's row pulled up stood over blank space, a
    // Close's X above the tool's Cancel X; its Options open instead, and a
    // tool with none holds at peek as a fitting tray does.
    let hasOptions = true;
    const onRowRaise = vi.fn<(detent: 'half' | 'full') => boolean>();
    function Running() {
      const { state, dispatch } = useSheet(true);
      useEffect(() => {
        dispatch({ type: 'set-detent', detent: 'peek' });
      }, [dispatch]);
      return (
        <BottomSheet
          label="Workspace sheet"
          state={state}
          dispatch={dispatch}
          hasRoot
          renderPage={renderPage}
          onRowRaise={(detent) => {
            onRowRaise(detent);
            dispatch({ type: 'raise', detent });
            return true;
          }}
          canRowRaise={() => hasOptions}
          holdFittingRow
        >
          <p className="compact-tray-row">Row surface</p>
        </BottomSheet>
      );
    }
    render(<Running />);
    const root = sheet().querySelector<HTMLElement>(
      '.compact-sheet-body:not([data-page])'
    )!;
    Object.defineProperty(root, 'scrollHeight', {
      configurable: true,
      value: 52
    });
    Object.defineProperty(root, 'clientHeight', {
      configurable: true,
      value: 52
    });
    vi.spyOn(sheet(), 'getBoundingClientRect').mockReturnValue(rect(64));
    vi.spyOn(sheet().parentElement!, 'getBoundingClientRect').mockReturnValue(
      rect(800)
    );
    const surface = screen.getByText('Row surface');

    // Nothing to open: the drag only stretches the row, and keys leave it.
    hasOptions = false;
    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientY: 700 });
    fireEvent.pointerMove(surface, { pointerId: 1, clientY: 340 });
    expect(parseFloat(sheet().style.height)).toBeLessThanOrEqual(104);
    fireEvent.pointerUp(surface, { pointerId: 1, clientY: 340 });
    const slider = screen.getByRole('slider', { name: 'Sheet height' });
    fireEvent.keyDown(slider, { key: 'ArrowUp' });
    expect(sheet().dataset.detent).toBe('peek');
    expect(onRowRaise).not.toHaveBeenCalled();

    // Options to open: the pull opens them at the height it reached.
    hasOptions = true;
    fireEvent.pointerDown(surface, { button: 0, pointerId: 2, clientY: 700 });
    fireEvent.pointerMove(surface, { pointerId: 2, clientY: 340 });
    expect(sheet().style.height).toBe('424px');
    fireEvent.pointerUp(surface, { pointerId: 2, clientY: 340 });
    expect(onRowRaise).toHaveBeenCalledWith('half');
    expect(sheet().dataset.detent).toBe('half');

    // A stray tap on the raised row lowers nothing: what stands under it, a
    // keypad with a value half typed, came back by no tap.
    fireEvent.pointerDown(surface, { button: 0, pointerId: 3, clientY: 400 });
    fireEvent.pointerUp(surface, { button: 0, pointerId: 3, clientY: 400 });
    expect(sheet().dataset.detent).toBe('half');

    // Over the tool's row, no second X over the tool's Cancel: the grabber
    // and the row lower the sheet.
    expect(screen.queryByRole('button', { name: 'Close sheet' })).toBeNull();
    fireEvent.keyDown(slider, { key: 'ArrowDown' });
    expect(sheet().dataset.detent).toBe('peek');
  });

  it('goes back on a swipe from the page’s leading edge, and springs back short of it', () => {
    render(
      <Harness
        hasRoot
        initial={[
          { type: 'push', page: page('more') },
          { type: 'push', page: page('project') }
        ]}
      >
        <p>Root</p>
      </Harness>
    );
    vi.spyOn(sheet(), 'getBoundingClientRect').mockReturnValue(rect(400));
    const body = () =>
      sheet().querySelector<HTMLElement>('.compact-sheet-body[data-page]')!;
    expect(body().dataset.page).toBe('project');
    // Away from the edge: the page's own, not a swipe.
    fireEvent.pointerDown(body(), {
      button: 0,
      pointerId: 1,
      clientX: 120,
      clientY: 200
    });
    fireEvent.pointerMove(body(), { pointerId: 1, clientX: 260, clientY: 200 });
    expect(body().style.transform).toBe('');
    fireEvent.pointerUp(body(), { pointerId: 1, clientX: 260, clientY: 200 });
    // From the edge, up and down: the page's scroll.
    fireEvent.pointerDown(body(), {
      button: 0,
      pointerId: 2,
      clientX: 8,
      clientY: 200
    });
    fireEvent.pointerMove(body(), { pointerId: 2, clientX: 12, clientY: 260 });
    fireEvent.pointerMove(body(), { pointerId: 2, clientX: 120, clientY: 260 });
    expect(body().style.transform).toBe('');
    fireEvent.pointerUp(body(), { pointerId: 2, clientX: 120, clientY: 260 });
    // From the edge, sideways but short: it follows, then springs back.
    fireEvent.pointerDown(body(), {
      button: 0,
      pointerId: 3,
      clientX: 8,
      clientY: 200
    });
    fireEvent.pointerMove(body(), { pointerId: 3, clientX: 48, clientY: 204 });
    expect(body()).toHaveClass('is-swiping');
    expect(body().style.transform).toBe('translateX(40px)');
    fireEvent.pointerUp(body(), { pointerId: 3, clientX: 48, clientY: 204 });
    expect(body().dataset.page).toBe('project');
    expect(body().style.transform).toBe('');
    // Far enough: back one page.
    fireEvent.pointerDown(body(), {
      button: 0,
      pointerId: 4,
      clientX: 8,
      clientY: 200
    });
    fireEvent.pointerMove(body(), { pointerId: 4, clientX: 140, clientY: 210 });
    fireEvent.pointerUp(body(), { pointerId: 4, clientX: 140, clientY: 210 });
    expect(body().dataset.page).toBe('more');
    expect(sheet().dataset.nav).toBe('pop');
    // The first page has no Back, and the swipe still leaves it, from the
    // edge beside its title too.
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    const title = screen.getByRole('heading', { name: 'More' });
    fireEvent.pointerDown(title.closest('.compact-sheet-head')!, {
      button: 0,
      pointerId: 5,
      clientX: 8,
      clientY: 20
    });
    const head = title.closest('.compact-sheet-head')!;
    fireEvent.pointerMove(head, { pointerId: 5, clientX: 140, clientY: 24 });
    expect(body().style.transform).toBe('translateX(132px)');
    fireEvent.pointerUp(head, { pointerId: 5, clientX: 140, clientY: 24 });
    expect(sheet().querySelector('.compact-sheet-body[data-page]')).toBeNull();
  });

  it('goes back on a swipe begun on the head’s Back', () => {
    render(
      <Harness
        hasRoot
        initial={[
          { type: 'push', page: page('more') },
          { type: 'push', page: page('project') }
        ]}
      >
        <p>Root</p>
      </Harness>
    );
    vi.spyOn(sheet(), 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 400, 400)
    );
    const back = screen.getByRole('button', { name: 'Back' });
    fireEvent.pointerDown(back, {
      button: 0,
      pointerId: 5,
      clientX: 8,
      clientY: 20
    });
    fireEvent.pointerMove(back, { pointerId: 5, clientX: 140, clientY: 24 });
    fireEvent.pointerUp(back, { pointerId: 5, clientX: 140, clientY: 24 });
    expect(
      sheet().querySelector<HTMLElement>('.compact-sheet-body[data-page]')!
        .dataset.page
    ).toBe('more');
  });

  it('goes back on the lift of a finger’s tap on Back after a flick, once', () => {
    // #3064: the tap that stops a flick (the grabber, or a row's swipe)
    // makes pointer events but no click on Linux and ChromeOS. Back must
    // still go back, and only one page.
    render(
      <Harness
        hasRoot
        initial={[
          { type: 'push', page: page('first') },
          { type: 'push', page: page('more') },
          { type: 'push', page: page('project') },
          { type: 'push', page: page('file') }
        ]}
      >
        <p>Root</p>
      </Harness>
    );
    const box = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        // Back a 44 px box at the sheet's leading edge, the sheet 400 wide,
        // Close one at its other end.
        if (this.getAttribute('aria-label') === 'Back') {
          return new DOMRect(4, 4, 44, 44);
        }
        if (this.getAttribute('aria-label') === 'Close sheet') {
          return new DOMRect(352, 4, 44, 44);
        }
        return this.classList.contains('compact-sheet')
          ? new DOMRect(0, 0, 400, 400)
          : box.call(this);
      }
    );
    const shown = () =>
      sheet().querySelector<HTMLElement>('.compact-sheet-body[data-page]')
        ?.dataset.page;
    const back = () => screen.getByRole('button', { name: 'Back' });
    const finger = (pointerId: number, clientX = 20, clientY = 20) => ({
      pointerId,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX,
      clientY
    });
    try {
      expect(shown()).toBe('file');
      // The tap, no click: back one page on the lift. Its press makes no
      // mousedown.
      expect(fireEvent.pointerDown(back(), finger(1))).toBe(false);
      fireEvent.pointerUp(back(), { ...finger(1), buttons: 0 });
      expect(shown()).toBe('project');
      // The click the browser may still make of that tap goes back no
      // further.
      fireEvent.click(back(), { clientX: 20, clientY: 20 });
      expect(shown()).toBe('project');

      // An edge swipe begun on Back, out and back to where it started:
      // the swipe took the press, so its lift is no tap on Back.
      fireEvent.pointerDown(back(), finger(2, 8));
      fireEvent.pointerMove(back(), finger(2, 60));
      expect(
        sheet().querySelector('.compact-sheet-body[data-page]')
      ).toHaveClass('is-swiping');
      fireEvent.pointerMove(back(), finger(2, 9));
      fireEvent.pointerUp(back(), { ...finger(2, 9), buttons: 0 });
      expect(shown()).toBe('project');
      // Begun on Back past the edge's reach, a drag out and back to where
      // it started is no tap either (the review: it popped).
      fireEvent.pointerDown(back(), finger(6, 40));
      fireEvent.pointerMove(back(), finger(6, 100));
      fireEvent.pointerMove(back(), finger(6, 40));
      fireEvent.pointerUp(back(), { ...finger(6, 40), buttons: 0 });
      expect(shown()).toBe('project');
      // An edge swipe begun on it, far enough: back once, not twice.
      fireEvent.pointerDown(back(), finger(3, 8));
      fireEvent.pointerMove(back(), finger(3, 140));
      fireEvent.pointerUp(back(), { ...finger(3, 140), buttons: 0 });
      expect(shown()).toBe('more');
      // A finger that slid off Back goes nowhere.
      fireEvent.pointerDown(back(), finger(4, 20, 42));
      fireEvent.pointerUp(back(), { ...finger(4, 20, 51), buttons: 0 });
      expect(shown()).toBe('more');
      // A mouse clicks, as the keyboard and a screen reader do.
      fireEvent.pointerDown(back(), { ...finger(5), pointerType: 'mouse' });
      fireEvent.pointerUp(back(), { ...finger(5), pointerType: 'mouse' });
      expect(shown()).toBe('more');
      fireEvent.click(back());
      expect(shown()).toBe('first');
      // Close is the first page's one way out, and takes the same tap.
      const close = screen.getByRole('button', { name: 'Close sheet' });
      fireEvent.pointerDown(close, finger(7, 370));
      fireEvent.pointerUp(close, { ...finger(7, 370), buttons: 0 });
      expect(shown()).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
      // A lift no click followed leaves its swallow armed: end it.
      window.dispatchEvent(new Event('pointerdown'));
    }
  });

  it('lets a field on the page commit as it blurs before a finger’s Close takes the page', () => {
    // The CI review of #3064: a title typed on Draw's Properties, then Back
    // tapped. Back on the lift made no mousedown, so the field never blurred
    // and its title was lost with the page.
    const commits: string[] = [];
    function Fields() {
      const { state, dispatch } = useSheet(true);
      useEffect(() => {
        dispatch({ type: 'push', page: page('properties') });
      }, [dispatch]);
      return (
        <BottomSheet
          label="Workspace sheet"
          state={state}
          dispatch={dispatch}
          hasRoot
          renderPage={() => ({
            title: 'Properties',
            content: (
              <input
                aria-label="Title"
                defaultValue=""
                onBlur={(event) => commits.push(event.currentTarget.value)}
              />
            )
          })}
        >
          <p>Root</p>
        </BottomSheet>
      );
    }
    render(<Fields />);
    const close = screen.getByRole('button', { name: 'Close sheet' });
    vi.spyOn(close, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(4, 4, 44, 44)
    );
    const field = screen.getByRole('textbox', { name: 'Title' });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: 'Shears' } });
    const finger = {
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: 20,
      clientY: 20
    };
    try {
      fireEvent.pointerDown(close, finger);
      fireEvent.pointerUp(close, { ...finger, buttons: 0 });
      expect(commits).toEqual(['Shears']);
      expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
    } finally {
      vi.restoreAllMocks();
      window.dispatchEvent(new Event('pointerdown'));
    }
  });

  it('leaves a row’s own swipe to it, and keeps the row under a page out of focus', () => {
    // The code review: History's rollback swipe, begun at the edge, popped
    // the panel; and the tray drawn through a page pulled down took Tab.
    function Rows() {
      const { state, dispatch } = useSheet(true);
      useEffect(() => {
        dispatch({ type: 'push', page: page('history') });
      }, [dispatch]);
      return (
        <BottomSheet
          label="Workspace sheet"
          state={state}
          dispatch={dispatch}
          hasRoot
          renderPage={() => ({
            title: 'History',
            content: <div className="compact-row">Step 1</div>
          })}
        >
          <button type="button">Tray verb</button>
        </BottomSheet>
      );
    }
    render(<Rows />);
    vi.spyOn(sheet(), 'getBoundingClientRect').mockReturnValue(rect(400));
    const root = sheet().querySelector<HTMLElement>(
      '.compact-sheet-body:not([data-page])'
    )!;
    expect(root).toHaveAttribute('inert');
    const row = screen.getByText('Step 1');
    fireEvent.pointerDown(row, {
      button: 0,
      pointerId: 1,
      clientX: 8,
      clientY: 200
    });
    fireEvent.pointerMove(row, { pointerId: 1, clientX: 140, clientY: 204 });
    fireEvent.pointerUp(row, { pointerId: 1, clientX: 140, clientY: 204 });
    expect(
      sheet().querySelector('.compact-sheet-body[data-page]')
    ).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }));
    expect(root).not.toHaveAttribute('inert');
  });

  it('comes up to half when a field on a page at peek is tapped to type in', async () => {
    // The motion review: All tools' search at peek found Fillet under the
    // sheet's edge.
    function Search() {
      const { state, dispatch } = useSheet(true);
      useEffect(() => {
        dispatch({ type: 'push', page: page('tools') });
        dispatch({ type: 'set-detent', detent: 'peek' });
      }, [dispatch]);
      return (
        <BottomSheet
          label="Workspace sheet"
          state={state}
          dispatch={dispatch}
          hasRoot
          renderPage={(key) => ({
            title: key,
            content: (
              <>
                <button type="button">Tile</button>
                <input type="search" aria-label="Search tools" />
              </>
            )
          })}
        >
          <input type="text" aria-label="Row field" />
        </BottomSheet>
      );
    }
    render(<Search />);
    expect(sheet().dataset.detent).toBe('peek');
    act(() => screen.getByRole('button', { name: 'Tile' }).focus());
    expect(sheet().dataset.detent).toBe('peek');
    act(() => screen.getByRole('searchbox', { name: 'Search tools' }).focus());
    expect(sheet().dataset.detent).toBe('half');
    // Typing: the shell gives the tabs' row to the keyboard. A tap on the
    // page's own control holds it until the tap is done (CI: Chromium
    // focused Save as it was pressed, the tabs came back, the sheet moved
    // 58px and the tap missed it).
    expect(sheet()).toHaveClass('is-typing');
    const tile = screen.getByRole('button', { name: 'Tile' });
    act(() => tile.focus());
    expect(sheet()).toHaveClass('is-typing');
    fireEvent.click(tile);
    await act(
      () => new Promise<void>((done) => requestAnimationFrame(() => done()))
    );
    expect(sheet()).not.toHaveClass('is-typing');
    act(() => screen.getByRole('searchbox', { name: 'Search tools' }).focus());
    expect(sheet()).toHaveClass('is-typing');
    // The grip as well, whose click is swallowed: it still ends the tap.
    const grip = screen.getByRole('slider', { name: 'Sheet height' });
    const finger = { button: 0, pointerId: 4, pointerType: 'touch' };
    fireEvent.pointerDown(grip, finger);
    fireEvent.pointerUp(grip, finger);
    act(() => grip.focus());
    expect(sheet()).toHaveClass('is-typing');
    fireEvent.click(grip);
    await act(
      () => new Promise<void>((done) => requestAnimationFrame(() => done()))
    );
    expect(sheet()).not.toHaveClass('is-typing');
    act(() => screen.getByRole('searchbox', { name: 'Search tools' }).focus());
    expect(sheet()).toHaveClass('is-typing');
    // The head's Close too, until its tap is done.
    act(() => screen.getByRole('button', { name: 'Close sheet' }).focus());
    expect(sheet()).toHaveClass('is-typing');
    act(() => screen.getByRole('searchbox', { name: 'Search tools' }).focus());
    act(() => (document.activeElement as HTMLElement).blur());
    expect(sheet()).not.toHaveClass('is-typing');
  });

  it('stops typing when a form over the root goes with its field focused', async () => {
    // iOS leaves focus in the field when Done is tapped, and a field removed
    // while focused sends no focusout: the panel bar stayed hidden.
    const Form = ({ open }: { open: boolean }) => (
      <Harness hasRoot initial={[{ type: 'set-detent', detent: 'half' }]}>
        <button type="button">Tray</button>
        {open ? (
          <>
            <input type="text" aria-label="Width" />
            <button type="button">Done</button>
          </>
        ) : null}
      </Harness>
    );
    const { rerender } = render(<Form open />);
    const typeInWidth = () =>
      act(() => screen.getByRole('textbox', { name: 'Width' }).focus());
    typeInWidth();
    expect(sheet()).toHaveClass('is-typing');
    const focusout = vi.fn();
    sheet().addEventListener('focusout', focusout);
    const done = () => act(async () => rerender(<Form open={false} />));
    await done();
    expect(focusout).not.toHaveBeenCalled();
    expect(sheet()).not.toHaveClass('is-typing');

    // A control that takes the focus as it is pressed holds the bar until
    // its tap is done, whatever the field's blur removes meanwhile.
    rerender(<Form open />);
    typeInWidth();
    const tray = screen.getByRole('button', { name: 'Tray' });
    act(() => tray.focus());
    await done();
    expect(sheet()).toHaveClass('is-typing');
    fireEvent.click(tray);
    await act(
      () => new Promise<void>((next) => requestAnimationFrame(() => next()))
    );
    expect(sheet()).not.toHaveClass('is-typing');
  });

  it('opens a page of fields on its grabber, not the keyboard', () => {
    // The space review: Draw's Properties focused the sheet name, and the
    // keyboard left the drawing a sliver beside it.
    function Fields() {
      const { state, dispatch } = useSheet(true);
      return (
        <>
          <button
            type="button"
            onClick={() => dispatch({ type: 'push', page: page('props') })}
          >
            Open props
          </button>
          <BottomSheet
            label="Workspace sheet"
            state={state}
            dispatch={dispatch}
            hasRoot
            renderPage={() => ({
              title: 'Properties',
              content: (
                <label>
                  Sheet name
                  <input defaultValue="Sheet 1" />
                </label>
              )
            })}
          >
            <p>Root</p>
          </BottomSheet>
        </>
      );
    }
    render(<Fields />);
    fireEvent.click(screen.getByRole('button', { name: 'Open props' }));
    expect(screen.getByLabelText('Sheet name')).not.toHaveFocus();
    expect(screen.getByRole('slider', { name: 'Sheet height' })).toHaveFocus();
  });
});

describe('BottomSheet focus reveal', () => {
  it('leaves a focused control that is not a text field where it is', () => {
    // The preview check: Draw's Properties opened on its Paper control, and
    // the reveal scrolled the Name field above it out of sight.
    vi.useFakeTimers({ toFake: ['requestAnimationFrame'] });
    try {
      render(
        <Harness hasRoot initial={[{ type: 'set-detent', detent: 'half' }]}>
          <button type="button">Paper</button>
        </Harness>
      );
      const control = screen.getByRole('button', { name: 'Paper' });
      const body = control.closest<HTMLElement>('.compact-sheet-body')!;
      control.focus();
      const rect = (top: number, bottom: number) =>
        ({
          top,
          bottom,
          left: 0,
          right: 0,
          width: 0,
          height: bottom - top
        }) as DOMRect;
      vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(rect(400, 560));
      vi.spyOn(control, 'getBoundingClientRect').mockReturnValue(
        rect(600, 640)
      );
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersToNextFrame();
      });
      expect(body.scrollTop).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
