import { StrictMode, useEffect, useRef, useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ContextMenu } from '../components/ContextMenu';
import { DeleteFeatureDialog } from '../components/DeleteFeatureDialog';
import {
  modalHoldsKeyboard,
  modalLendsWorkspaceKeys,
  useModalFocus
} from './useModalFocus';

function Modal({
  label = 'Test dialog',
  onClose
}: {
  label?: string;
  onClose(): void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const initialFocusRef = useRef<HTMLInputElement | null>(null);
  useModalFocus(dialogRef, { autoFocus: true, initialFocusRef });
  return (
    <div className="modal-backdrop">
      <div ref={dialogRef} role="dialog" aria-label={label} tabIndex={-1}>
        <input ref={initialFocusRef} aria-label={`${label} first field`} />
        <button type="button" onClick={onClose}>
          Close {label}
        </button>
      </div>
    </div>
  );
}

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <button type="button">Background action</button>
      {open && <Modal onClose={() => setOpen(false)} />}
    </>
  );
}

function TabbedModal() {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(dialogRef, { autoFocus: true });
  return (
    <div ref={dialogRef} role="dialog" aria-label="Tabbed" tabIndex={-1}>
      <button type="button">First</button>
      <div>
        <button type="button">Last visible</button>
      </div>
      <div hidden>
        <button type="button">In hidden panel</button>
      </div>
    </div>
  );
}

function DisclosureModal() {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalFocus(dialogRef, { autoFocus: true });
  return (
    <div ref={dialogRef} role="dialog" aria-label="Disclosure" tabIndex={-1}>
      <p>Treat as not encrypted?</p>
      <details>
        <summary>Details</summary>
        <a href="#why">Why</a>
      </details>
      <input type="checkbox" aria-label="I understand" />
      <button type="button">Keep it encrypted</button>
    </div>
  );
}

describe('useModalFocus', () => {
  // Review of the text-declutter change: a dialog's "Details" toggle was
  // left out of the trap, so the wrap skipped it and the keyboard could
  // never open it.
  it('keeps a Details toggle in the Tab cycle without focusing it first', async () => {
    const user = userEvent.setup();
    render(<DisclosureModal />);
    const link = screen.getByRole('link', { name: 'Why', hidden: true });
    const checkbox = screen.getByRole('checkbox', { name: 'I understand' });
    const summary = screen.getByText('Details');
    // First focus skips the toggle, as before.
    await waitFor(() => expect(checkbox).toHaveFocus());
    await user.tab();
    expect(
      screen.getByRole('button', { name: 'Keep it encrypted' })
    ).toHaveFocus();
    // Tab off the last control wraps to the toggle, not past it, and the
    // closed disclosure's link is no stop.
    await user.tab();
    expect(summary).toHaveFocus();
    await user.tab({ shift: true });
    expect(
      screen.getByRole('button', { name: 'Keep it encrypted' })
    ).toHaveFocus();
    expect(link).not.toHaveFocus();
  });

  it('wraps back to a trailing Details toggle, never into its closed body or past an untabbable one', async () => {
    function TrailingDisclosure() {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, { autoFocus: true });
      return (
        <div ref={dialogRef} role="dialog" aria-label="Trailing" tabIndex={-1}>
          <button type="button">Only action</button>
          <details>
            <summary>Details</summary>
            <a href="#why">Why</a>
          </details>
          <details>
            <summary tabIndex={-1}>Not a stop</summary>
          </details>
        </div>
      );
    }
    const user = userEvent.setup();
    render(<TrailingDisclosure />);
    const action = screen.getByRole('button', { name: 'Only action' });
    await waitFor(() => expect(action).toHaveFocus());
    // Shift+Tab wraps to the last real stop: the open-able toggle, not the
    // link inside its closed body or the summary taken out of Tab order.
    await user.tab({ shift: true });
    expect(screen.getByText('Details')).toHaveFocus();
    await user.tab();
    expect(action).toHaveFocus();
  });

  // PR 1916 review: the share dialog keeps its inactive tab mounted but
  // hidden, and the trap aimed its wrap at a control in it.
  it('wraps Tab past controls inside a hidden panel', async () => {
    const user = userEvent.setup();
    render(<TabbedModal />);
    const first = screen.getByRole('button', { name: 'First' });
    await waitFor(() => expect(first).toHaveFocus());
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Last visible' })).toHaveFocus();
    await user.tab();
    expect(first).toHaveFocus();
  });

  it('captures the opener before focusing, inerts the background, and restores focus', async () => {
    const user = userEvent.setup();
    render(
      <StrictMode>
        <Harness />
      </StrictMode>
    );

    const opener = screen.getByRole('button', { name: 'Open dialog' });
    const background = screen.getByRole('button', {
      name: 'Background action'
    });
    await user.click(opener);

    expect(screen.getByLabelText('Test dialog first field')).toHaveFocus();
    expect(opener).toHaveAttribute('inert');
    expect(background).toHaveAttribute('inert');

    await user.tab({ shift: true });
    expect(
      screen.getByRole('button', { name: 'Close Test dialog' })
    ).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Test dialog first field')).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Close Test dialog' }));
    await waitFor(() => expect(opener).toHaveFocus());
    expect(opener).not.toHaveAttribute('inert');
    expect(background).not.toHaveAttribute('inert');
  });

  it('falls back when the opener has unmounted by the time the dialog closes', async () => {
    const user = userEvent.setup();
    function FallbackModal({
      onSwitch,
      onClose
    }: {
      onSwitch(): void;
      onClose(): void;
    }) {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, {
        autoFocus: true,
        returnFocusFallback: () =>
          document.querySelector<HTMLElement>('[data-opener]')
      });
      return (
        <div ref={dialogRef} role="dialog" aria-label="Moved" tabIndex={-1}>
          <button type="button" onClick={onSwitch}>
            Switch layout
          </button>
          <button type="button" onClick={onClose}>
            Close moved
          </button>
        </div>
      );
    }
    // A layout switch swaps the opener for its twin while the dialog is up.
    function Swap() {
      const [open, setOpen] = useState(false);
      const [phone, setPhone] = useState(false);
      return (
        <>
          {phone ? (
            <button key="phone" type="button" data-opener="">
              Phone opener
            </button>
          ) : (
            <button
              key="desk"
              type="button"
              data-opener=""
              onClick={() => setOpen(true)}
            >
              Desk opener
            </button>
          )}
          {open && (
            <FallbackModal
              onSwitch={() => setPhone(true)}
              onClose={() => setOpen(false)}
            />
          )}
        </>
      );
    }
    render(<Swap />);
    await user.click(screen.getByRole('button', { name: 'Desk opener' }));
    await user.click(screen.getByRole('button', { name: 'Switch layout' }));
    await user.click(screen.getByRole('button', { name: 'Close moved' }));
    expect(screen.getByRole('button', { name: 'Phone opener' })).toHaveFocus();
  });

  it('keeps the topmost concurrent dialog interactive and reactivates the one below', async () => {
    const user = userEvent.setup();

    function StackedHarness() {
      const [lowerOpen, setLowerOpen] = useState(false);
      const [upperOpen, setUpperOpen] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setLowerOpen(true);
              setUpperOpen(true);
            }}
          >
            Open stacked dialogs
          </button>
          {lowerOpen && (
            <Modal label="Lower dialog" onClose={() => setLowerOpen(false)} />
          )}
          {upperOpen && (
            <Modal label="Upper dialog" onClose={() => setUpperOpen(false)} />
          )}
        </>
      );
    }

    render(
      <StrictMode>
        <StackedHarness />
      </StrictMode>
    );
    await user.click(
      screen.getByRole('button', { name: 'Open stacked dialogs' })
    );

    const upper = screen.getByRole('dialog', { name: 'Upper dialog' });
    expect(upper.parentElement).not.toHaveAttribute('inert');
    expect(screen.getByLabelText('Upper dialog first field')).toHaveFocus();

    await user.click(
      screen.getByRole('button', { name: 'Close Upper dialog' })
    );
    expect(screen.getByLabelText('Lower dialog first field')).toHaveFocus();
    expect(
      screen.getByRole('dialog', { name: 'Lower dialog' }).parentElement
    ).not.toHaveAttribute('inert');

    await user.click(
      screen.getByRole('button', { name: 'Close Lower dialog' })
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Open stacked dialogs' })
      ).toHaveFocus()
    );
  });

  it('keeps the visually top dialog interactive when a lower dialog mounts later', () => {
    function AsyncStackedHarness({ lowerOpen }: { lowerOpen: boolean }) {
      return (
        <>
          {lowerOpen && (
            <Modal label="Lower dialog" onClose={() => undefined} />
          )}
          <Modal label="Top dialog" onClose={() => undefined} />
        </>
      );
    }

    const { rerender } = render(
      <StrictMode>
        <AsyncStackedHarness lowerOpen={false} />
      </StrictMode>
    );
    rerender(
      <StrictMode>
        <AsyncStackedHarness lowerOpen />
      </StrictMode>
    );

    const lower = screen.getByRole('dialog', {
      name: 'Lower dialog',
      hidden: true
    });
    const top = screen.getByRole('dialog', { name: 'Top dialog' });
    expect(lower.parentElement).toHaveAttribute('inert');
    expect(top.parentElement).not.toHaveAttribute('inert');
    expect(screen.getByLabelText('Top dialog first field')).toHaveFocus();
  });

  it('follows its dialog when the owner renders it in another branch', () => {
    // Settings is owned by App and rendered over the start screen or over the
    // workspace; opening a restored project moves it under the same ref.
    function OwnerHarness({
      workspace,
      conflictOpen
    }: {
      workspace: boolean;
      conflictOpen: boolean;
    }) {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, { autoFocus: true });
      const settings = (
        <div ref={dialogRef} role="dialog" aria-label="Settings" tabIndex={-1}>
          <button type="button">Back</button>
        </div>
      );
      return workspace ? (
        <main>
          <button type="button">Workspace action</button>
          {conflictOpen && (
            <Modal label="Conflict dialog" onClose={() => undefined} />
          )}
          {settings}
        </main>
      ) : (
        <section>{settings}</section>
      );
    }

    const { rerender } = render(
      <OwnerHarness workspace={false} conflictOpen={false} />
    );
    rerender(<OwnerHarness workspace conflictOpen={false} />);
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    expect(settings).not.toHaveAttribute('inert');
    // The workspace the overlay now sits over is out of reach behind it.
    expect(screen.getByText('Workspace action')).toHaveAttribute('inert');

    // A conflict raised under Settings must not take the keyboard from it.
    rerender(<OwnerHarness workspace conflictOpen />);
    expect(
      screen.getByRole('dialog', { name: 'Settings' })
    ).not.toHaveAttribute('inert');
    expect(
      screen.getByRole('dialog', { name: 'Conflict dialog', hidden: true })
        .parentElement
    ).toHaveAttribute('inert');
  });

  it('focuses the first control of a dialog whose body arrives later', async () => {
    // A code-split dialog mounts with an empty frame while its chunk loads.
    // Focus has to end up inside it anyway, or the keyboard is left on the
    // workspace the dialog claims to be modal over.
    function LateContentModal({ loaded }: { loaded: boolean }) {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, { autoFocus: true });
      return (
        <div
          ref={dialogRef}
          role="dialog"
          aria-label="Late dialog"
          tabIndex={-1}
        >
          {loaded && <button type="button">Late action</button>}
        </div>
      );
    }

    const { rerender } = render(<LateContentModal loaded={false} />);
    const dialog = screen.getByRole('dialog', { name: 'Late dialog' });
    expect(dialog).toHaveFocus();

    rerender(<LateContentModal loaded />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Late action' })).toHaveFocus()
    );
  });

  it('leaves focus alone when the viewer moved it before the body arrived', async () => {
    function LateContentModal({ loaded }: { loaded: boolean }) {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, { autoFocus: true });
      return (
        <div
          ref={dialogRef}
          role="dialog"
          aria-label="Late dialog"
          tabIndex={-1}
        >
          <button type="button">Always here</button>
          {loaded && <button type="button">Late action</button>}
        </div>
      );
    }

    const { rerender } = render(<LateContentModal loaded={false} />);
    const anchor = screen.getByRole('button', { name: 'Always here' });
    expect(anchor).toHaveFocus();

    rerender(<LateContentModal loaded />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Late action' })).toBeVisible();
    });
    expect(anchor).toHaveFocus();
  });
  /**
   * A dialog container without a tabindex gives up focus to the body when its
   * text is clicked, and its own key handler then never hears Escape. The
   * hook hands the key to it, and only once when focus is inside.
   */
  it('still closes on Escape after a click on non-focusable dialog text', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    function TextModal() {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, { autoFocus: true });
      return (
        <div className="modal-backdrop">
          <div
            ref={dialogRef}
            role="dialog"
            aria-label="Text dialog"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                onClose();
              }
            }}
          >
            <p>Some explanatory text</p>
            <button type="button">Keep</button>
          </div>
        </div>
      );
    }
    render(<TextModal />);
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();

    await user.click(screen.getByText('Some explanatory text'));
    expect(document.activeElement).toBe(document.body);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('treats a radio group as one Tab stop, so Shift+Tab cannot leave from its checked radio', async () => {
    const user = userEvent.setup();
    function RadioModal() {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      const [choice, setChoice] = useState('ply');
      useModalFocus(dialogRef, { autoFocus: true });
      return (
        <>
          <button type="button">Background action</button>
          <div ref={dialogRef} role="dialog" aria-label="Radio dialog">
            {['3mf', 'stl', 'ply'].map((value) => (
              <input
                key={value}
                type="radio"
                name="format"
                value={value}
                aria-label={value}
                checked={choice === value}
                onChange={() => setChoice(value)}
              />
            ))}
            <button type="button">Export</button>
          </div>
        </>
      );
    }
    render(<RadioModal />);
    const checked = screen.getByRole('radio', { name: 'ply' });
    const exportButton = screen.getByRole('button', { name: 'Export' });
    checked.focus();

    await user.tab({ shift: true });
    expect(exportButton).toHaveFocus();
    await user.tab();
    expect(checked).toHaveFocus();
  });

  it.each([
    ['inside', true],
    ['beside', false]
  ])(
    'returns focus to the control that opened a modal nested %s another',
    async (_placement, nestedInDom) => {
      const user = userEvent.setup();
      function Inner({ onClose }: { onClose(): void }) {
        const dialogRef = useRef<HTMLDivElement | null>(null);
        useModalFocus(dialogRef, { autoFocus: true });
        return (
          <div className="modal-backdrop">
            <div ref={dialogRef} role="dialog" aria-label="Inner dialog">
              <button type="button" onClick={onClose}>
                Close inner
              </button>
            </div>
          </div>
        );
      }
      function Outer() {
        const dialogRef = useRef<HTMLDivElement | null>(null);
        const [innerOpen, setInnerOpen] = useState(false);
        useModalFocus(dialogRef, { autoFocus: true });
        const inner = innerOpen ? (
          <Inner onClose={() => setInnerOpen(false)} />
        ) : null;
        return (
          <>
            <div
              ref={dialogRef}
              role="dialog"
              aria-label="Outer dialog"
              tabIndex={-1}
            >
              <button type="button">First outer control</button>
              <button type="button" onClick={() => setInnerOpen(true)}>
                Open inner
              </button>
              {nestedInDom && inner}
            </div>
            {!nestedInDom && inner}
          </>
        );
      }
      render(
        <StrictMode>
          <Outer />
        </StrictMode>
      );
      const opener = screen.getByRole('button', { name: 'Open inner' });
      await user.click(opener);
      expect(screen.getByRole('button', { name: 'Close inner' })).toHaveFocus();

      await user.click(screen.getByRole('button', { name: 'Close inner' }));
      expect(opener).toHaveFocus();
      expect(opener).not.toHaveAttribute('inert');
    }
  );

  it('holds the keyboard from the workspace unless the dialog hands it back', () => {
    function Sheet({ workspaceKeys }: { workspaceKeys: boolean }) {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, { workspaceKeys });
      return <div ref={dialogRef} role="dialog" aria-label="Sheet" />;
    }
    expect(modalHoldsKeyboard()).toBe(false);

    const blocking = render(<Sheet workspaceKeys={false} />);
    expect(modalHoldsKeyboard()).toBe(true);
    blocking.unmount();
    expect(modalHoldsKeyboard()).toBe(false);

    const passing = render(<Sheet workspaceKeys />);
    expect(modalHoldsKeyboard()).toBe(false);
    passing.unmount();
  });

  it('reports a dialog that lends its keys even though it inerts the workspace', () => {
    function Sheet({ workspaceKeys }: { workspaceKeys: boolean }) {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, { workspaceKeys });
      return <div ref={dialogRef} role="dialog" aria-label="Sheet" />;
    }
    function Page({ workspaceKeys }: { workspaceKeys: boolean }) {
      return (
        <>
          <main data-testid="workspace" />
          <Sheet workspaceKeys={workspaceKeys} />
        </>
      );
    }
    expect(modalLendsWorkspaceKeys()).toBe(false);

    // The shortcut sheet: the workspace behind it is inert, and the keymap
    // must still treat its keys as the sheet's to close.
    const lending = render(<Page workspaceKeys />);
    expect(screen.getByTestId('workspace')).toHaveAttribute('inert');
    expect(modalLendsWorkspaceKeys()).toBe(true);
    lending.unmount();
    expect(modalLendsWorkspaceKeys()).toBe(false);

    const holding = render(<Page workspaceKeys={false} />);
    expect(modalLendsWorkspaceKeys()).toBe(false);
    holding.unmount();
  });

  it('hands Escape to the dialog when a disabled button has dropped focus to the body', () => {
    // The dialog's Escape handler lives on its own element; a control that
    // disabled itself mid-request left focus on <body>, out of its reach.
    let closed = 0;
    function EscapeModal() {
      const dialogRef = useRef<HTMLDivElement | null>(null);
      useModalFocus(dialogRef, { autoFocus: true });
      return (
        <div className="modal-backdrop">
          <div
            ref={dialogRef}
            role="dialog"
            aria-label="Escape dialog"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                closed += 1;
              }
            }}
          >
            <button type="button">Busy action</button>
          </div>
        </div>
      );
    }
    render(<EscapeModal />);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true
      })
    );

    expect(closed).toBe(1);
  });
});

/**
 * UX-005: History's More actions → Delete → the dependency prompt. The
 * prompt mounts while the menu fades out, so the control it saw focused was
 * the menu's Delete item; Cancel returned focus to that unmounted item, and
 * the next Tab went to the top of the app. It goes back to the menu's own
 * opener, whether the menu unmounts after the prompt or with it.
 */
describe('a dialog opened from a menu item', () => {
  function MenuDeleteHarness({ fadeOut }: { fadeOut: boolean }) {
    const [menu, setMenu] = useState<'open' | 'closing' | null>(null);
    const [prompt, setPrompt] = useState(false);
    useEffect(() => {
      if (menu !== 'closing') return;
      const timer = window.setTimeout(() => setMenu(null), 20);
      return () => window.clearTimeout(timer);
    }, [menu]);
    return (
      <>
        <button
          type="button"
          aria-label="More actions for Base plate"
          onClick={() => setMenu('open')}
        >
          More
        </button>
        {menu && (
          <ContextMenu
            menu={{ x: 0, y: 0, items: [{ id: 'delete', label: 'Delete' }] }}
            closing={menu === 'closing'}
            onSelect={() => setPrompt(true)}
            onClose={() => setMenu(fadeOut ? 'closing' : null)}
          />
        )}
        {prompt && (
          <DeleteFeatureDialog
            name="Base plate"
            dependents={['Wall plate']}
            onCancel={() => setPrompt(false)}
            onDelete={() => setPrompt(false)}
          />
        )}
      </>
    );
  }

  for (const fadeOut of [true, false]) {
    it(`returns focus to the menu's opener on Cancel (${fadeOut ? 'menu fades out' : 'menu unmounts at once'})`, async () => {
      const user = userEvent.setup();
      render(
        <StrictMode>
          <MenuDeleteHarness fadeOut={fadeOut} />
        </StrictMode>
      );
      const opener = screen.getByRole('button', {
        name: 'More actions for Base plate'
      });
      opener.focus();
      await user.keyboard('{Enter}');
      await user.keyboard('{End}{Enter}');
      const cancel = await screen.findByRole('button', { name: 'Cancel' });
      await waitFor(() => expect(document.activeElement).toBe(cancel));
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(document.activeElement).toBe(opener);
    });
  }
});
