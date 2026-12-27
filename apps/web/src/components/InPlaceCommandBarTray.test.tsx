import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { Box } from 'lucide-react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  COMPACT_SHEET_LOWER_EVENT,
  COMPACT_SHEET_RAISE_EVENT,
  CompactCommandTrayContext,
  compactTrayOptions
} from './compact/compactSlots';
import { InPlaceCommandBar } from './InPlaceCommandBar';
import { MoveOverlay } from './MoveOverlay';

/** Drawn in the compact sheet, as WorkspaceReadout portals it there. */
function inTray(children: ReactNode) {
  return (
    <CompactCommandTrayContext.Provider value={true}>
      {children}
    </CompactCommandTrayContext.Provider>
  );
}

/** The words drawn on screen: text nodes outside visually hidden spans. */
function visibleWords(element: HTMLElement): string[] {
  const words: string[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('.visually-hidden')) continue;
    words.push(...(node.textContent ?? '').split(/\s+/).filter(Boolean));
  }
  return words;
}

function raises(element: HTMLElement) {
  const seen: string[] = [];
  element.ownerDocument.addEventListener(COMPACT_SHEET_RAISE_EVENT, (event) =>
    seen.push((event as CustomEvent<string>).detail)
  );
  return seen;
}

const OPTION = {
  id: 'anchor',
  label: 'Anchor',
  value: 'centre',
  choices: [
    { value: 'centre', label: 'Centre' },
    { value: 'corner', label: 'Corner' }
  ]
};

describe('an in-place command drawn as the compact tray (U12 slice 4)', () => {
  it('pins one row of its icon, step, Options, Cancel and Done, keeping every name', () => {
    const onDone = vi.fn();
    const onCancel = vi.fn();
    const { container } = render(
      inTray(
        <InPlaceCommandBar
          title="Box"
          icon={<Box size={16} aria-hidden="true" />}
          hint="Drag the arrows, or tap a size to type"
          canFinish
          options={[OPTION]}
          onDone={onDone}
          onCancel={onCancel}
        />
      )
    );
    const bar = screen.getByRole('group', { name: 'Box command' });
    expect(bar).toHaveClass('is-tray');
    const row = container.querySelector<HTMLElement>('.compact-tray-row')!;
    expect(bar.firstElementChild).toBe(row);
    // The step and Done.
    expect(visibleWords(row)).toEqual(['Drag', 'arrows', 'Done']);
    const names = within(row)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.textContent);
    expect(names).toEqual(['Box options', 'Cancel', 'Done']);
    // The full step is still the bar's status, for assistive technology.
    expect(screen.getByRole('status')).toHaveTextContent(
      'Drag the arrows, or tap a size to type'
    );
    fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(within(row).getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    // One control per name: the disclosure's own summary is out of reach.
    expect(screen.getAllByLabelText('Box options')).toHaveLength(1);
  });

  it('says its operation once: Options keeps it and the chip gives the step', () => {
    // The iPhone review: Extrude's row read "Auto · Auto" (its hint leads
    // with the operation, which Options already says).
    const { container } = render(
      inTray(
        <InPlaceCommandBar
          title="Extrude"
          icon={<Box size={16} aria-hidden="true" />}
          hint="Auto · Drag the arrows, or tap a value"
          operationLabel="Auto"
          canFinish
          options={[OPTION]}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      )
    );
    const row = container.querySelector<HTMLElement>('.compact-tray-row')!;
    expect(visibleWords(row)).toEqual(['Drag', 'arrows', 'Auto', 'Done']);
    const options = within(row).getByRole('button', {
      name: 'Extrude options, Auto'
    });
    // The picture every other command's Options has: "Auto" alone did not
    // say it opens anything (iphone-7).
    expect(options.querySelector('.lucide-sliders-horizontal')).not.toBeNull();
    expect(
      options.querySelector('.compact-tray-options-word')
    ).toHaveTextContent(/^Auto$/);
  });

  it('opens its Options in the flow under the row and asks the sheet for room', () => {
    render(
      inTray(
        <InPlaceCommandBar
          title="Box"
          hint="Drag the arrows"
          canFinish
          options={[OPTION]}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      )
    );
    const bar = screen.getByRole('group', { name: 'Box command' });
    const seen = raises(bar);
    const toggle = screen.getByRole('button', { name: 'Box options' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    const details = bar.querySelector('details')!;
    expect(details.open).toBe(true);
    fireEvent(details, new Event('toggle'));
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(seen).toContain('half');
    expect(
      screen.getByRole('radiogroup', { name: 'Anchor' })
    ).toBeInTheDocument();
  });

  it('gives the room back as its Options close, and says when a refusal goes', async () => {
    // The iPhone review: Rib's Options closed from the row left the sheet
    // at half over nothing. Under a refusal the sheet holds the lowering
    // until the refusal goes, which the bar says.
    const lowered: string[] = [];
    const onLower = (event: Event) => {
      lowered.push((event as CustomEvent<{ reason: string }>).detail.reason);
    };
    document.addEventListener(COMPACT_SHEET_LOWER_EVENT, onLower);
    try {
      const props = {
        title: 'Rib',
        hint: 'Pick the rib profile curves',
        canFinish: false,
        options: [OPTION],
        onDone: vi.fn(),
        onCancel: vi.fn()
      };
      const { container, rerender } = render(
        <div className="compact-sheet">
          <div className="compact-sheet-body">
            {inTray(<InPlaceCommandBar {...props} />)}
          </div>
        </div>
      );
      const details = compactTrayOptions(container)!;
      expect(details).not.toBeNull();
      const toggle = screen.getByRole('button', { name: 'Rib options' });
      // The toggle event follows the change of `open`, as a browser's does.
      const expanded = (value: string) =>
        waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', value));
      fireEvent.click(toggle);
      await expanded('true');
      expect(lowered).toEqual([]);
      fireEvent.click(toggle);
      expect(details.open).toBe(false);
      await expanded('false');
      expect(lowered).toEqual(['options']);

      rerender(
        <div className="compact-sheet">
          <div className="compact-sheet-body">
            {inTray(
              <InPlaceCommandBar
                {...props}
                refusal="The rib misses the body."
              />
            )}
          </div>
        </div>
      );
      fireEvent.click(toggle);
      await expanded('true');
      fireEvent.click(toggle);
      await expanded('false');
      expect(lowered).toEqual(['options', 'options']);
      // Withdrawn while a newer value is checked, the refusal has not
      // gone: the check may refuse again.
      rerender(
        <div className="compact-sheet">
          <div className="compact-sheet-body">
            {inTray(<InPlaceCommandBar {...props} previewPending />)}
          </div>
        </div>
      );
      expect(lowered).toEqual(['options', 'options']);
      // The check built: the refusal is gone, and a lowering it held up
      // may go ahead.
      rerender(
        <div className="compact-sheet">
          <div className="compact-sheet-body">
            {inTray(<InPlaceCommandBar {...props} />)}
          </div>
        </div>
      );
      expect(lowered).toEqual(['options', 'options', 'settled']);
    } finally {
      document.removeEventListener(COMPACT_SHEET_LOWER_EVENT, onLower);
    }
  });

  it('hands its room to the keypad when a value there opens it', async () => {
    // Extrude's Distance in Options closes them for the keypad: the sheet
    // must keep the room for the keypad, not drop to the row under it.
    const seen: string[] = [];
    const onLower = (event: Event) =>
      seen.push((event as CustomEvent<{ reason: string }>).detail.reason);
    document.addEventListener(COMPACT_SHEET_LOWER_EVENT, onLower);
    try {
      const onValue = vi.fn();
      render(
        inTray(
          <InPlaceCommandBar
            title="Extrude"
            hint="Tap a value"
            canFinish={false}
            values={[{ id: 'distance', label: 'Distance', text: '10 mm' }]}
            onValue={onValue}
            onDone={vi.fn()}
            onCancel={vi.fn()}
          />
        )
      );
      const toggle = screen.getByRole('button', { name: 'Extrude options' });
      fireEvent.click(toggle);
      await waitFor(() =>
        expect(toggle).toHaveAttribute('aria-expanded', 'true')
      );
      fireEvent.click(screen.getByRole('button', { name: 'Distance' }));
      expect(onValue).toHaveBeenCalledTimes(1);
      await waitFor(() =>
        expect(toggle).toHaveAttribute('aria-expanded', 'false')
      );
      expect(seen).toEqual(['keypad']);
      // The mark goes with that close: the next one gives the room back.
      fireEvent.click(toggle);
      await waitFor(() =>
        expect(toggle).toHaveAttribute('aria-expanded', 'true')
      );
      fireEvent.click(toggle);
      await waitFor(() => expect(seen).toHaveLength(2));
      expect(seen[1]).toBe('options');
    } finally {
      document.removeEventListener(COMPACT_SHEET_LOWER_EVENT, onLower);
    }
  });

  it('says a refusal in its chip and in full under the row, raising the sheet', () => {
    const seen: string[] = [];
    document.addEventListener(COMPACT_SHEET_RAISE_EVENT, (event) =>
      seen.push((event as CustomEvent<string>).detail)
    );
    const { container } = render(
      inTray(
        <InPlaceCommandBar
          title="Fillet"
          hint="1 edge · drag the radius"
          refusal="The fillet radius is too large for these edges."
          canFinish={false}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      )
    );
    expect(container.querySelector('.compact-step-chip')).toHaveTextContent(
      'Not built'
    );
    expect(screen.getByRole('status')).toHaveTextContent(/too large/);
    expect(seen).toContain('half');
  });

  // The iPhone and iPad simulator review: Fillet's step was read to a
  // finger as "Click the edges to fillet".
  it('words its step and a refusal for a finger', () => {
    const { rerender } = render(
      inTray(
        <InPlaceCommandBar
          title="Fillet"
          hint="Click the edges to fillet · then drag or type the radius"
          canFinish={false}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      )
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Tap the edges to fillet · then drag or type the radius'
    );
    expect(screen.getByRole('status')).not.toHaveTextContent(/click/i);
    rerender(
      inTray(
        <InPlaceCommandBar
          title="Fillet"
          hint="1 edge · drag the radius"
          refusal="Click an edge on the solid to fillet."
          canFinish={false}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      )
    );
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(/Tap an edge/);
    expect(status).not.toHaveTextContent(/click/i);
    expect(status.getAttribute('title')).not.toMatch(/click/i);
  });

  it('keeps the pointer words on the regular stage', () => {
    render(
      <InPlaceCommandBar
        title="Fillet"
        hint="Click the edges to fillet · then drag or type the radius"
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Click the edges to fillet'
    );
  });

  it('leaves the bar as it was on the regular stage', () => {
    const { container } = render(
      <InPlaceCommandBar
        title="Box"
        hint="Drag the arrows"
        canFinish
        options={[OPTION]}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(container.querySelector('.compact-tray-row')).toBeNull();
    expect(container.querySelector('.is-tray')).toBeNull();
    expect(
      container.querySelector('summary[aria-label="Box options"]')
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: /Cancel/ })).toHaveTextContent(
      'CancelEsc'
    );
  });
});

describe('Move drawn as the compact tray', () => {
  it('pins its step, Options, Cancel and Done in one row', () => {
    const onConfirm = vi.fn();
    const { container } = render(
      inTray(
        <MoveOverlay
          bodyName="Box 1"
          values={{
            translation: { x: 5, y: 0, z: 0 },
            rotationDeg: { x: 0, y: 0, z: 0 }
          }}
          units="mm"
          snap={null}
          onChange={vi.fn()}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      )
    );
    const row = container.querySelector<HTMLElement>('.compact-tray-row')!;
    expect(visibleWords(row)).toEqual(['Drag', 'arrows', 'Done']);
    expect(
      within(row)
        .getAllByRole('button')
        .map(
          (button) => button.getAttribute('aria-label') ?? button.textContent
        )
    ).toEqual(['Move options', 'Cancel', 'Done']);
    fireEvent.click(within(row).getByRole('button', { name: 'Done' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
