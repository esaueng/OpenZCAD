import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { useLayoutEffect, useState } from 'react';
import {
  ParameterDefinitionProvider,
  type ParameterDefinition
} from './forms/parameterDefinition';
import {
  keypadCeiling,
  keypadFloor,
  NumericKeypad,
  operationTagLabel,
  resetKeypadPointerForTests,
  type KeypadHold,
  type KeypadRequest
} from './NumericKeypad';
import type { PreviewVerdict } from '../lib/keypad';
import type { CommandDiagnostic } from '../lib/interaction/machine';
import type { SelectionCalloutOperation } from '../lib/selectionCallout';
import { prepareCommandChip } from '../lib/inPlace/chipNames';
import { CompactOverlayHostContext } from './compact/compactSlots';
import { DisplayUnitsProvider } from '../lib/displayUnits';

/** Answers `(pointer: fine)` as a mouse (true) or a touch screen (false). */
function stubPointer(fine: boolean) {
  window.matchMedia = (query: string) => ({
    matches: query === '(pointer: fine)' ? fine : false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false
  });
}

// Most of this file exercises the keys and unit chips, which a touch screen
// opens with; the fine-pointer fold has its own suite below.
beforeEach(() => stubPointer(false));

function setup(
  initial: string,
  selectInitial?: boolean,
  /** The compact workspace's sheet the keypad is drawn in, if any. */
  host?: HTMLElement
) {
  const onPreview = vi.fn();
  const onCommit = vi.fn();
  const request: KeypadRequest = {
    kind: 'offset',
    label: 'Height',
    initial,
    unitKind: 'length',
    selectInitial
  };
  const keypad = (
    <NumericKeypad
      request={request}
      units="mm"
      scope={{}}
      anchorRef={{ current: null }}
      onPreview={onPreview}
      onCommit={onCommit}
      onCancel={() => undefined}
    />
  );
  render(
    host ? (
      <CompactOverlayHostContext.Provider value={host}>
        {keypad}
      </CompactOverlayHostContext.Provider>
    ) : (
      keypad
    )
  );
  return {
    input: screen.getByRole<HTMLInputElement>('textbox', { name: 'Height' }),
    onPreview,
    onCommit
  };
}

describe('numeric entry first character', () => {
  it('treats a captured first key as a new Total, rather than the rounded prefill', () => {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(
      <NumericKeypad
        request={{
          kind: 'offset',
          label: 'Total',
          initial: '4',
          selectInitial: false,
          totalBaseline: 35.00168,
          initialOffset: 0,
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={onPreview}
        onCommit={onCommit}
        onCancel={onCancel}
      />
    );
    expect(onPreview.mock.calls[0]?.[0]).toBeCloseTo(4 - 35.00168, 8);
    fireEvent.click(screen.getByRole('button', { name: 'Apply total' }));
    expect(onCommit.mock.calls[0]?.[0]).toBeCloseTo(4 - 35.00168, 8);
    expect(onCancel).not.toHaveBeenCalled();
  });
  it.each([0, 2])(
    'preserves an untouched Total prefill at offset %s without rounding the model',
    (initialOffset) => {
      const onCommit = vi.fn();
      const onCancel = vi.fn();
      render(
        <NumericKeypad
          request={{
            kind: 'offset',
            label: 'Total',
            initial: String(35 + initialOffset),
            totalBaseline: 35.00168,
            initialOffset,
            unitKind: 'length'
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={vi.fn()}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Apply total' }));
      if (initialOffset === 0) {
        expect(onCancel).toHaveBeenCalledOnce();
        expect(onCommit).not.toHaveBeenCalled();
      } else {
        expect(onCommit).toHaveBeenCalledWith(
          initialOffset,
          String(initialOffset)
        );
        expect(onCancel).not.toHaveBeenCalled();
      }
    }
  );
  it.each(['typing', 'units'] as const)(
    'evaluates an explicitly edited Total after a %s round trip',
    (method) => {
      const onCommit = vi.fn();
      const onCancel = vi.fn();
      render(
        <NumericKeypad
          request={{
            kind: 'offset',
            label: 'Total',
            initial: '35.00',
            unitKind: 'length',
            totalBaseline: 35.00168,
            initialOffset: 0
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={vi.fn()}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      );
      if (method === 'typing') {
        fireEvent.change(screen.getByRole('textbox'), {
          target: { value: '35.1' }
        });
        fireEvent.change(screen.getByRole('textbox'), {
          target: { value: '35.00' }
        });
      } else {
        fireEvent.click(screen.getByRole('radio', { name: 'cm' }));
        fireEvent.click(screen.getByRole('radio', { name: 'mm' }));
      }
      fireEvent.click(screen.getByRole('button', { name: 'Apply total' }));
      const expected = 35 - 35.00168;
      expect(onCommit).toHaveBeenCalledWith(expected, String(expected));
      expect(onCancel).not.toHaveBeenCalled();
    }
  );
  it('accepts the first rig anchor after the initial resize notification, then stays anchored on resize', () => {
    let notify = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe() {}
        disconnect() {}
      }
    );
    const host = document.createElement('div');
    Object.defineProperties(host, {
      clientWidth: { value: 1000, configurable: true },
      clientHeight: { value: 800 }
    });
    document.body.append(host);
    const anchor = {
      current: null as ((point: { x: number; y: number } | null) => void) | null
    };
    const view = render(
      <NumericKeypad
        request={{
          kind: 'offset',
          label: 'Height',
          initial: '10',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={anchor}
        onPreview={() => undefined}
        onCommit={() => undefined}
        onCancel={() => undefined}
      />,
      { container: host }
    );
    try {
      const keypad = screen.getByRole('dialog', { name: 'Height value' });
      notify(); // ResizeObserver delivers once even without a size change.
      anchor.current?.({ x: 800, y: 100 });
      // No chip to stand in for: it stands under the anchor point.
      expect(keypad).toHaveStyle({ left: '684px', top: '114px' });
      // Frozen while editing: a later anchor push does not move it.
      anchor.current?.({ x: 200, y: 400 });
      expect(keypad).toHaveStyle({ left: '684px', top: '114px' });
      Object.defineProperty(host, 'clientWidth', { value: 390 });
      notify();
      // A narrower host re-clamps it on screen, at the same height.
      expect(parseFloat(keypad.style.left) + 232).toBeLessThanOrEqual(382);
      anchor.current?.({ x: 200, y: 400 });
      expect(keypad.style.top).toBe('114px');
      // The anchor leaving the screen docks the control at the foot.
      anchor.current?.(null);
      expect(keypad).toHaveAttribute('data-placement', 'docked');
      expect(keypad.style.top).toBe('752px');
    } finally {
      view.unmount();
      host.remove();
      vi.unstubAllGlobals();
    }
  });

  it('keeps a docked control above the command bar as the bar grows (#2271)', () => {
    // A refused value's sentence lifts the running command's bar into the
    // lane over the stage's foot. Docked on the bar, the control stayed
    // where the bar had ended, and the grown bar stood over its Apply.
    let notify = () => {};
    const observed: Element[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {}
      }
    );
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const host = document.createElement('div');
    Object.defineProperties(host, {
      clientWidth: { value: 1000, configurable: true },
      clientHeight: { value: 800 }
    });
    const lane = document.createElement('div');
    lane.className = 'command-bar-lane';
    let laneTop = 700;
    lane.getBoundingClientRect = () => ({
      top: laneTop,
      bottom: 790,
      left: 0,
      right: 1000,
      width: 1000,
      height: 790 - laneTop,
      x: 0,
      y: laneTop,
      toJSON() {}
    });
    area.append(host, lane);
    document.body.append(area);
    const anchor = {
      current: null as ((point: { x: number; y: number } | null) => void) | null
    };
    const view = render(
      <NumericKeypad
        request={{
          kind: 'offset',
          label: 'Height',
          initial: '10',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={anchor}
        onPreview={() => undefined}
        onCommit={() => undefined}
        onCancel={() => undefined}
      />,
      { container: host }
    );
    try {
      const keypad = screen.getByRole('dialog', { name: 'Height value' });
      notify();
      act(() => anchor.current?.({ x: 800, y: 100 }));
      act(() => anchor.current?.(null));
      expect(keypad).toHaveAttribute('data-placement', 'docked');
      // On the bar: its 40 px row ends 8 px above the lane.
      expect(keypad.style.top).toBe('652px');
      expect(observed).toContain(lane);
      // The bar grows by a sentence; the control rises with it.
      laneTop = 640;
      act(() => notify());
      expect(keypad.style.top).toBe('592px');
      expect(keypad).toHaveAttribute('data-placement', 'docked');
    } finally {
      view.unmount();
      area.remove();
      vi.unstubAllGlobals();
    }
  });

  it('takes the place of the chip it was opened from, its row centred on it', () => {
    const host = document.createElement('div');
    Object.defineProperties(host, {
      clientWidth: { value: 1000 },
      clientHeight: { value: 800 }
    });
    document.body.append(host);
    const view = render(
      <>
        <div
          className="handle-value-chip"
          style={{ left: 500, top: 300 }}
          ref={(chip) => {
            if (chip)
              vi.spyOn(chip, 'getBoundingClientRect').mockReturnValue({
                x: 455,
                y: 274,
                left: 455,
                top: 274,
                right: 545,
                bottom: 294,
                width: 90,
                height: 20,
                toJSON: () => ({})
              });
          }}
        >
          R 0 mm
        </div>
        <NumericKeypad
          request={{
            kind: 'edge',
            label: 'Radius',
            initial: '',
            unitKind: 'length'
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={() => undefined}
          onCommit={() => undefined}
          onCancel={() => undefined}
        />
      </>,
      { container: host }
    );
    const keypad = screen.getByRole('dialog', { name: 'Radius value' });
    // Over the chip's painted box (455–545 × 274–294), centred on it.
    expect(keypad).toHaveStyle({
      left: '455px',
      top: '264px',
      visibility: 'visible'
    });
    expect(keypad).toHaveAttribute('data-placement', 'over');
    expect(screen.getByRole('textbox')).toHaveFocus();
    view.unmount();
    host.remove();
  });

  it('positions and focuses the input before the parent layout phase even before an anchor frame', () => {
    const observed = vi.fn();
    function Parent() {
      useLayoutEffect(() => {
        const input = document.querySelector<HTMLInputElement>('.keypad-value');
        const keypad = document.querySelector<HTMLElement>('.numeric-keypad');
        observed(
          document.activeElement === input,
          keypad?.style.visibility,
          input?.selectionStart,
          input?.selectionEnd
        );
      }, []);
      return (
        <div style={{ width: 1000, height: 800 }}>
          <NumericKeypad
            request={{
              kind: 'offset',
              label: 'Height',
              initial: '1',
              unitKind: 'length',
              selectInitial: false
            }}
            units="mm"
            scope={{}}
            anchorRef={{ current: null }}
            onPreview={() => undefined}
            onCommit={() => undefined}
            onCancel={() => undefined}
          />
        </div>
      );
    }
    render(<Parent />);
    expect(observed).toHaveBeenCalledExactlyOnceWith(true, 'visible', 1, 1);
  });

  it('keeps the caret after a captured digit and previews that digit once', () => {
    const { input, onPreview, onCommit } = setup('1', false);
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(1);
    expect(input.selectionEnd).toBe(1);
    expect(onPreview).toHaveBeenCalledExactlyOnceWith(1);
    fireEvent.change(input, { target: { value: '10' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(10, '10');
  });

  // U11 review: a held Enter that confirmed a Select other row went on, by
  // auto-repeat, to open this keypad and then commit it. A repeat never
  // commits; the press that started it already acted.
  it('commits on a fresh Enter, never on a held Enter auto-repeat', () => {
    const { input, onCommit } = setup('1', false);
    fireEvent.change(input, { target: { value: '10' } });
    expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(
      false
    );
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(10, '10');
  });

  it('allows minus and decimal prefixes to become a signed distance', () => {
    const { input, onPreview } = setup('-', false);
    expect(onPreview).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '-.5' } });
    expect(onPreview).toHaveBeenCalledExactlyOnceWith(-0.5);
  });

  it('still selects an existing measured prefill when Enter or a chip opens it', () => {
    const { input, onPreview } = setup('24');
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(2);
    expect(onPreview).not.toHaveBeenCalled();
  });
});

describe('an inch document', () => {
  function renderInch(initial: string) {
    const onCommit = vi.fn();
    const request: KeypadRequest = {
      kind: 'radius',
      label: 'Radius',
      initial,
      unitKind: 'length',
      selectInitial: false
    };
    render(
      <NumericKeypad
        request={request}
        units="inch"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={vi.fn()}
        onCommit={onCommit}
        onCancel={() => undefined}
      />
    );
    return {
      input: screen.getByRole<HTMLInputElement>('textbox'),
      onCommit
    };
  }

  /*
    App.tsx prefills every keypad with a value already in document units, so
    the opening chip has to be that unit. It used to open on `mm` with no inch
    chip to move to, which silently divided a prefilled inch value by 25.4 —
    0.25 in committed as 0.00984 in.
  */
  it('commits a prefilled value unchanged instead of reading it as millimetres', () => {
    const { input, onCommit } = renderInch('0.25');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(0.25, '0.25');
  });

  it('opens on its own unit and offers it as a chip', () => {
    renderInch('0.25');
    const chips = screen
      .getByRole('radiogroup', { name: 'Entry unit' })
      .querySelectorAll('button');
    expect([...chips].map((chip) => chip.textContent)).toEqual([
      'mm',
      'cm',
      'm',
      'in'
    ]);
    expect(screen.getByRole('radio', { name: 'in' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it('still rescales when the user picks a different chip', () => {
    const { input, onCommit } = renderInch('0.25');
    fireEvent.click(screen.getByRole('radio', { name: 'mm' }));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit.mock.calls[0]?.[0]).toBeCloseTo(0.25 / 25.4, 8);
  });
});

describe('a millimetre document', () => {
  it('keeps its three chips, so the inch chip is not shown where it means nothing', () => {
    setup('10', false);
    const chips = screen
      .getByRole('radiogroup', { name: 'Entry unit' })
      .querySelectorAll('button');
    expect([...chips].map((chip) => chip.textContent)).toEqual([
      'mm',
      'cm',
      'm'
    ]);
  });
});

describe('keyboard on the chips and keys', () => {
  /*
    Enter anywhere in the pad committed: a keyboard user who Tabbed to `cm`
    and pressed Enter applied 12 as 12 mm, in the unit they were moving away
    from, instead of pressing the chip.
  */
  it('lets Enter press a focused chip or key instead of committing', () => {
    const { input, onCommit } = setup('12');
    const cm = screen.getByRole('radio', { name: 'cm' });
    cm.focus();
    // Not prevented, so the browser turns it into the chip's click.
    expect(fireEvent.keyDown(cm, { key: 'Enter' })).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();
    const seven = screen.getByRole('button', { name: '7' });
    expect(fireEvent.keyDown(seven, { key: 'Enter' })).toBe(true);
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.click(cm);
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(120, '120');
  });

  it('crosses a radio group with one Tab stop and moves through it with arrows', () => {
    setup('12');
    const [mm, cm, m] = ['mm', 'cm', 'm'].map((name) =>
      screen.getByRole('radio', { name })
    );
    expect(mm).toHaveAttribute('tabindex', '0');
    expect(cm).toHaveAttribute('tabindex', '-1');
    expect(m).toHaveAttribute('tabindex', '-1');

    mm!.focus();
    fireEvent.keyDown(mm!, { key: 'ArrowRight' });
    expect(cm).toHaveFocus();
    expect(cm).toHaveAttribute('aria-checked', 'true');
    expect(cm).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(cm!, { key: 'ArrowLeft' });
    fireEvent.keyDown(mm!, { key: 'ArrowLeft' });
    expect(m).toHaveFocus();
    expect(m).toHaveAttribute('aria-checked', 'true');
  });
});

/**
 * The readout beside the field: what assistive tech hears (`spoken`), and
 * what is on screen before the unit button that follows it (`shown`).
 */
function readout() {
  const element = document.querySelector('.keypad-expr-preview');
  const shown = Array.from(element?.childNodes ?? [])
    .filter(
      (node) =>
        !(
          node instanceof HTMLElement &&
          node.classList.contains('visually-hidden')
        )
    )
    .map((node) => node.textContent)
    .join('');
  return { spoken: element?.textContent ?? '', shown };
}

describe('the converted value under the field', () => {
  it('shows a plain number typed under another unit in document units', () => {
    const { input } = setup('12', false);
    expect(readout().spoken).toBe('');
    fireEvent.click(screen.getByRole('radio', { name: 'cm' }));
    expect(readout().spoken).toBe('= 120 mm');
    fireEvent.change(input, { target: { value: '' } });
    expect(readout().spoken).toBe('');
  });

  it('names an inch document’s unit as its chip does', () => {
    render(
      <NumericKeypad
        request={{
          kind: 'offset',
          label: 'Height',
          initial: '10',
          unitKind: 'length',
          selectInitial: false
        }}
        units="inch"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={vi.fn()}
        onCommit={vi.fn()}
        onCancel={() => undefined}
      />
    );
    fireEvent.click(screen.getByRole('radio', { name: 'mm' }));
    expect(readout().spoken).toBe('= 0.394 in');
    expect(readout().shown).toBe('= 0.394');
  });
});

describe('a previewed expression', () => {
  it('is handed over as typed, a plain number as a value alone', () => {
    const { input, onPreview } = setup('');
    fireEvent.change(input, { target: { value: '4 + 8' } });
    expect(onPreview).toHaveBeenLastCalledWith(12, '4 + 8');
    fireEvent.change(input, { target: { value: '7' } });
    expect(onPreview).toHaveBeenLastCalledWith(7);
  });
});

describe('an entry that does not evaluate', () => {
  it('says so to the host until it does, and clears when the keypad closes', () => {
    const onEntryError = vi.fn();
    const view = render(
      <NumericKeypad
        request={{
          kind: 'extrude',
          commandValueId: 'distance',
          label: 'Distance',
          initial: '10',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={vi.fn()}
        onEntryError={onEntryError}
        onCommit={vi.fn()}
        onCancel={() => undefined}
      />
    );
    expect(onEntryError).toHaveBeenLastCalledWith(null);
    const input = screen.getByRole('textbox', { name: 'Distance' });
    fireEvent.change(input, { target: { value: '10+' } });
    expect(onEntryError).toHaveBeenLastCalledWith(expect.any(String));
    fireEvent.change(input, { target: { value: '12' } });
    expect(onEntryError).toHaveBeenLastCalledWith(null);
    fireEvent.change(input, { target: { value: '10+' } });
    view.unmount();
    expect(onEntryError).toHaveBeenLastCalledWith(null);
  });
});

describe('numeric keypad focus handback', () => {
  function chipAndKeypad(keyboard: boolean) {
    const chip = document.createElement('div');
    chip.textContent = '⌀ 6 mm';
    document.body.appendChild(chip);
    const open = vi.fn();
    prepareCommandChip(chip, open);
    chip.focus();
    if (keyboard) fireEvent.keyDown(chip, { key: 'Enter' });
    else fireEvent.click(chip);
    expect(open).toHaveBeenCalledOnce();
    const view = render(
      <NumericKeypad
        request={{
          kind: 'command',
          commandValueId: 'diameter',
          label: '⌀',
          initial: '6',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={() => undefined}
        onCommit={() => undefined}
        onCancel={() => undefined}
      />
    );
    return { chip, view };
  }

  it('hands focus back to a chip that opened it from the keyboard', async () => {
    const { chip, view } = chipAndKeypad(true);
    expect(screen.getByRole('textbox')).toHaveFocus();
    view.unmount();
    await Promise.resolve();
    expect(chip).toHaveFocus();
    chip.remove();
  });

  it('leaves focus alone after a pointer opening, so Enter still finishes', async () => {
    const { chip, view } = chipAndKeypad(false);
    view.unmount();
    await Promise.resolve();
    expect(chip).not.toHaveFocus();
    chip.remove();
  });
});

describe('a running command’s keypad', () => {
  function commandKeypad(
    request: Partial<KeypadRequest> = {},
    onStep?: Parameters<typeof NumericKeypad>[0]['onStep']
  ) {
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const bar = document.createElement('div');
    bar.className = 'in-place-command';
    bar.tabIndex = -1;
    const host = document.createElement('div');
    Object.defineProperties(host, {
      clientWidth: { value: 1000 },
      clientHeight: { value: 800 }
    });
    area.append(bar, host);
    document.body.append(area);
    const onCommit = vi.fn();
    const onPreview = vi.fn();
    const view = render(
      <NumericKeypad
        request={{
          kind: 'command',
          commandValueId: 'width',
          label: 'Width',
          initial: '30',
          unitKind: 'length',
          ...request
        }}
        units="mm"
        scope={{ plate: 60 }}
        anchorRef={{ current: null }}
        onPreview={onPreview}
        onCommit={onCommit}
        onCancel={() => undefined}
        {...(onStep ? { onStep } : {})}
      />,
      { container: host }
    );
    return {
      area,
      bar,
      view,
      onCommit,
      onPreview,
      input: screen.getByRole<HTMLInputElement>('textbox', {
        name: request.label ?? 'Width'
      }),
      keypad: screen.getByRole('dialog', {
        name: `${request.label ?? 'Width'} value`
      })
    };
  }

  it('hands focus to the command bar when it closes, so the next Enter is Done', async () => {
    const { area, bar, view } = commandKeypad();
    expect(screen.getByRole('textbox')).toHaveFocus();
    view.unmount();
    await Promise.resolve();
    expect(bar).toHaveFocus();
    area.remove();
  });

  it('leaves focus where the user has already put it', async () => {
    const { area, bar, view } = commandKeypad();
    const other = document.createElement('button');
    area.append(other);
    view.unmount();
    other.focus();
    await Promise.resolve();
    expect(other).toHaveFocus();
    expect(bar).not.toHaveFocus();
    area.remove();
  });

  it('gives Tab the typed value and its place, for the next value to open in', () => {
    const onStep = vi.fn();
    const { area, input, keypad, onCommit } = commandKeypad(
      { initial: '1', selectInitial: false },
      onStep
    );
    vi.spyOn(keypad, 'getBoundingClientRect').mockReturnValue({
      x: 320,
      y: 410,
      left: 320,
      top: 410,
      right: 552,
      bottom: 450,
      width: 232,
      height: 40,
      toJSON: () => ({})
    });
    fireEvent.change(input, { target: { value: '100' } });
    const tab = fireEvent.keyDown(input, { key: 'Tab' });
    // Handled: focus does not walk on to the unit and the keypad button.
    expect(tab).toBe(false);
    expect(onStep).toHaveBeenCalledExactlyOnceWith(
      1,
      { value: 100, raw: '100' },
      expect.objectContaining({ x: 320, y: 410 })
    );
    // Tab commits through the step, never as an Enter as well.
    expect(onCommit).not.toHaveBeenCalled();
    area.remove();
  });

  it('steps back with Shift+Tab, and keeps an expression as typed', () => {
    const onStep = vi.fn();
    const { area, input } = commandKeypad({}, onStep);
    fireEvent.change(input, { target: { value: 'plate / 2' } });
    fireEvent.keyDown(input, { key: 'Tab', shiftKey: true });
    expect(onStep).toHaveBeenCalledExactlyOnceWith(
      -1,
      { value: 30, raw: 'plate / 2' },
      expect.anything()
    );
    area.remove();
  });

  it('steps past a value left as it opened, or emptied, without setting it', () => {
    const onStep = vi.fn();
    const { area, input } = commandKeypad({}, onStep);
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(onStep).toHaveBeenLastCalledWith(1, null, expect.anything());
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(onStep).toHaveBeenLastCalledWith(1, null, expect.anything());
    expect(onStep).toHaveBeenCalledTimes(2);
    area.remove();
  });

  it('keeps the field, with its warning, for an entry that does not read', () => {
    const onStep = vi.fn();
    const { area, input } = commandKeypad({}, onStep);
    fireEvent.change(input, { target: { value: '10 +' } });
    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(false);
    expect(onStep).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    area.remove();
  });

  it('leaves Tab to the browser where there is no next value, and on its buttons', () => {
    const single = commandKeypad();
    expect(fireEvent.keyDown(single.input, { key: 'Tab' })).toBe(true);
    single.view.unmount();
    single.area.remove();
    const onStep = vi.fn();
    const { area, input } = commandKeypad({}, onStep);
    expect(
      fireEvent.keyDown(screen.getByRole('button', { name: 'Keypad' }), {
        key: 'Tab'
      })
    ).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Tab', ctrlKey: true })).toBe(true);
    expect(onStep).not.toHaveBeenCalled();
    area.remove();
  });

  it('opens where the value Tab stepped from stood, not at its own chip', () => {
    const { area, keypad, input } = commandKeypad({
      commandValueId: 'depth',
      label: 'Depth',
      initial: '18',
      heldAt: { x: 320, y: 410, side: 'docked' }
    });
    expect(keypad).toHaveStyle({
      left: '320px',
      top: '410px',
      visibility: 'visible'
    });
    expect(keypad).toHaveAttribute('data-placement', 'docked');
    // The value it opens on is selected, so typing replaces it.
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(2);
    area.remove();
  });
});

describe('the chip an entry stands over', () => {
  it('stays the covered one as Tab steps on, and the value typed shows on its own', async () => {
    // Tab to Depth hid Depth's chip, elsewhere on the model, and drew
    // Width's again under the field standing over it.
    const host = document.createElement('div');
    Object.defineProperties(host, {
      clientWidth: { value: 1000 },
      clientHeight: { value: 800 }
    });
    document.body.append(host);
    const ids = ['width', 'depth', 'height'];
    let hold: KeypadHold | undefined;
    const entry = (id: string) => (
      <>
        {ids.map((chip, index) => (
          <div
            key={chip}
            data-testid={`command-handle-${chip}`}
            className="handle-value-chip"
            ref={(node) => {
              if (node)
                node.getBoundingClientRect = () =>
                  new DOMRect(300 + index * 150, 300, 90, 20);
            }}
          >
            {chip}
          </div>
        ))}
        <NumericKeypad
          key={id}
          request={{
            kind: 'command',
            commandValueId: id,
            label: id,
            initial: '30',
            unitKind: 'length',
            ...(hold ? { heldAt: hold } : {})
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={() => undefined}
          onCommit={() => undefined}
          onStep={(_direction, _entry, at) => {
            hold = at;
          }}
          onCancel={() => undefined}
        />
      </>
    );
    const covered = () =>
      [...host.querySelectorAll('[data-editing]')].map(
        (chip) => chip.textContent
      );
    const view = render(entry('width'), { container: host });
    expect(screen.getByRole('dialog')).toHaveAttribute(
      'data-placement',
      'over'
    );
    expect(covered()).toEqual(['width']);
    for (const next of ['depth', 'height', 'width']) {
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Tab' });
      view.rerender(entry(next));
      expect(screen.getByRole('dialog')).toHaveAttribute(
        'data-placement',
        'over'
      );
      expect(covered(), next).toEqual(['width']);
    }
    // The viewport draws a chip anew when a value it is placed by changes.
    const chip = screen.getByTestId('command-handle-width');
    const redrawn = chip.cloneNode(true) as HTMLElement;
    delete redrawn.dataset.editing;
    chip.replaceWith(redrawn);
    await waitFor(() => expect(covered()).toEqual(['width']));
    redrawn.replaceWith(chip);
    view.unmount();
    expect(covered()).toEqual([]);
    host.remove();
  });
});

describe('numeric keypad names', () => {
  it('names a glyph-labelled value in words', () => {
    render(
      <NumericKeypad
        request={{
          kind: 'command',
          label: '⌀',
          initial: '6',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={() => undefined}
        onCommit={() => undefined}
        onCancel={() => undefined}
      />
    );
    expect(screen.getByRole('dialog', { name: 'Diameter value' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Diameter' })).toHaveValue('6');
    // The keypad still shows the compact glyph.
    expect(screen.getByText('⌀')).toBeTruthy();
  });
});

describe('on a mouse-and-keyboard device', () => {
  beforeEach(() => stubPointer(true));

  it('folds the digits and unit chips away, keeping Apply', () => {
    setup('4');
    const toggle = screen.getByRole('button', { name: 'Keypad' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: '7' })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Entry unit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Apply height' })).toBeEnabled();
    // Other units are typed; the unit itself says how.
    const unit = screen.getByRole('button', { name: 'mm' });
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.focus(unit);
    expect(screen.getByRole('note')).toHaveTextContent(
      'Type units or expressions: 2cm, 1in'
    );
    expect(unit).toHaveAccessibleDescription(
      'Type units or expressions: 2cm, 1in'
    );
    fireEvent.blur(unit);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: '7' })).toBeInTheDocument();
    expect(screen.getByText('Enter in')).toBeInTheDocument();
  });
});

describe('a refused value', () => {
  it('reads as refused, with Apply off and saying why', () => {
    render(
      <NumericKeypad
        request={{
          kind: 'edge',
          label: 'Radius',
          initial: '1',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={() => undefined}
        onCommit={() => undefined}
        onCancel={() => undefined}
        commitDisabled
        commitRefused
        commitDisabledReason="This value did not build. The note below says why."
      />
    );
    const keypad = screen.getByRole('dialog', { name: 'Radius value' });
    expect(keypad).toHaveAttribute('data-state', 'refused');
    const apply = screen.getByRole('button', { name: 'Apply radius' });
    expect(apply).toBeDisabled();
    expect(apply).toHaveAccessibleDescription(
      'This value did not build. The note below says why.'
    );
  });

  it('stays neutral while the value is only being checked', () => {
    render(
      <NumericKeypad
        request={{
          kind: 'edge',
          label: 'Radius',
          initial: '1',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={() => undefined}
        onCommit={() => undefined}
        onCancel={() => undefined}
        commitDisabled
      />
    );
    expect(
      screen.getByRole('dialog', { name: 'Radius value' })
    ).toHaveAttribute('data-state', 'checking');
  });
});

describe('a value the kernel checks as it is typed', () => {
  function checked(verdict: PreviewVerdict | null = null) {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    const onUiStateChange = vi.fn();
    const props = {
      request: {
        kind: 'edge',
        label: 'Radius',
        initial: '1',
        unitKind: 'length'
      } satisfies KeypadRequest,
      units: 'mm' as const,
      scope: {},
      anchorRef: { current: null },
      onPreview,
      onCommit,
      onUiStateChange,
      onCancel: () => undefined
    };
    const view = render(<NumericKeypad {...props} verdict={verdict} />);
    return {
      input: screen.getByRole<HTMLInputElement>('textbox', { name: 'Radius' }),
      apply: screen.getByRole('button', { name: 'Apply radius' }),
      keypad: screen.getByRole('dialog', { name: 'Radius value' }),
      onPreview,
      onCommit,
      onUiStateChange,
      rerender: (next: PreviewVerdict | null) =>
        view.rerender(<NumericKeypad {...props} verdict={next} />)
    };
  }

  it('reads Checking… with Apply off until the typed value has built', () => {
    const { input, apply, keypad, rerender } = checked();
    // The untouched prefill is what the model already is.
    expect(keypad).toHaveAttribute('data-state', 'ready');
    fireEvent.change(input, { target: { value: '2' } });
    expect(keypad).toHaveAttribute('data-state', 'checking');
    expect(screen.getByText('Checking…')).toBeInTheDocument();
    expect(apply).toBeDisabled();
    rerender({ value: 2, status: 'built' });
    expect(keypad).toHaveAttribute('data-state', 'ready');
    expect(apply).toBeEnabled();
  });

  it('never commits an earlier value’s preview against newer input', () => {
    const { input, apply, onCommit, rerender } = checked();
    fireEvent.change(input, { target: { value: '2' } });
    rerender({ value: 2, status: 'built' });
    fireEvent.change(input, { target: { value: '25' } });
    // 2 built; 25 has no verdict yet, so Apply waits.
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(onCommit).not.toHaveBeenCalled();
    // Enter hands over 25 itself, for the host to check exactly before it
    // applies anything; 2's preview never stands in for it.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(25, '25');
  });

  it('does nothing on Enter for a refused value or while a commit is checked', () => {
    const { input, onCommit, rerender } = checked();
    fireEvent.change(input, { target: { value: '9' } });
    rerender({ value: 9, status: 'refused' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('reports its state for the key hints, and nothing once closed', () => {
    const { input, onUiStateChange } = checked();
    expect(onUiStateChange).toHaveBeenLastCalledWith({
      state: 'ready',
      explaining: false
    });
    fireEvent.change(input, { target: { value: '2+' } });
    expect(onUiStateChange).toHaveBeenLastCalledWith({
      state: 'invalid',
      explaining: false
    });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/./);
    cleanup();
    expect(onUiStateChange).toHaveBeenLastCalledWith(null);
  });
});

describe('a refusal on the control', () => {
  const operation = (
    error: CommandDiagnostic,
    extra: Partial<SelectionCalloutOperation> = {}
  ): SelectionCalloutOperation => ({
    title: 'Fillet',
    error,
    onEditCulprit: vi.fn(),
    onViewDetails: vi.fn(),
    onKeepLastValid: vi.fn(),
    onSelectAllEdges: vi.fn(),
    ...extra
  });
  const structural: CommandDiagnostic = {
    message:
      'Fillet could not be created on the selected closed edge with radius 1. The modeling engine could not trim the cylindrical face beside it. Smaller radii failed too, so a different size is unlikely to help.',
    detail: 'trimming-failure: blend: trimming failure on face Id(9)',
    advice: {
      operation: 'fillet',
      edges: 1,
      kind: 'structural',
      cause: 'trim-face',
      reason:
        'The modeling engine could not trim the cylindrical face beside it. Smaller radii failed too, so a different size is unlikely to help.'
    }
  };

  function refused(
    error: CommandDiagnostic,
    extra: Partial<SelectionCalloutOperation> = {}
  ) {
    const onCancel = vi.fn();
    const onPreview = vi.fn();
    const onPickAnother = vi.fn();
    const op = operation(error, extra);
    render(
      <NumericKeypad
        request={{
          kind: 'edge',
          label: 'Radius',
          initial: '1',
          selectInitial: false,
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={onPreview}
        onCommit={vi.fn()}
        onCancel={onCancel}
        verdict={{ value: 1, status: 'refused' }}
        commitRefused
        commitDisabled
        refusal={{
          operation: op,
          onPickAnother,
          pickAnotherLabel: 'Pick another edge'
        }}
      />
    );
    return { onCancel, onPreview, onPickAnother, op };
  }

  it('says Not built in one live line, with the controls outside it', () => {
    refused(structural);
    const keypad = screen.getByRole('dialog', { name: 'Radius value' });
    expect(keypad).toHaveAttribute('data-state', 'refused');
    const line = screen.getByRole('alert');
    expect(line).toHaveTextContent(
      'Not builtCan’t round this edge hereSolid unchanged'
    );
    expect(line.querySelector('button')).toBeNull();
    const input = screen.getByRole('textbox', { name: 'Radius' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    // The error is the field's description: the live line itself.
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(
      line.id
    );
    expect(screen.getByRole('button', { name: 'Apply radius' })).toBeDisabled();
    // Size was ruled out: no size is offered.
    expect(screen.queryByRole('button', { name: /^Try / })).toBeNull();
  });

  it('opens Why? in place, and Escape closes it before it cancels the edit', () => {
    const { onCancel, onPickAnother, op } = refused(structural, {
      keepLastValidLabel: 'Use 0.5 mm'
    });
    expect(screen.getByRole('button', { name: 'Use 0.5 mm' })).toBeVisible();
    const why = screen.getByRole('button', { name: 'Why?' });
    fireEvent.click(why);
    expect(why).toHaveAttribute('aria-expanded', 'true');
    const card = screen.getByRole('group', {
      name: 'Can’t round this edge here'
    });
    expect(card).toHaveTextContent(
      'The modeling engine could not trim the cylindrical face beside it.'
    );
    // Remedies are the verified ones only.
    fireEvent.click(screen.getByRole('button', { name: 'Pick another edge' }));
    expect(onPickAnother).toHaveBeenCalledOnce();
    // The kernel's words open in place; the activity log is one step on.
    const technical = screen.getByRole('button', { name: 'Technical details' });
    fireEvent.click(technical);
    expect(technical).toHaveAttribute('aria-expanded', 'true');
    expect(op.onViewDetails).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open activity log' }));
    expect(op.onViewDetails).toHaveBeenCalledOnce();

    const input = screen.getByRole('textbox', { name: 'Radius' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('group')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('names the feature to edit when the refusal names one', () => {
    const { op } = refused({
      ...structural,
      culprit: { featureId: 'f-1', featureName: 'Fillet edges 2' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Edit “Fillet edges 2”' })
    );
    expect(op.onEditCulprit).toHaveBeenCalledWith('f-1');
  });

  it('offers the size the ladder built, and only that one', () => {
    const { onPreview } = refused({
      message:
        'Fillet could not be created on 1 selected edge with radius 5. Try a smaller radius: radius 2.5 builds here.',
      advice: {
        operation: 'fillet',
        edges: 1,
        kind: 'smaller-size',
        size: 2.5,
        reason: 'Radius 5 is too large here; radius 2.5 builds.'
      }
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Radius too large');
    fireEvent.click(screen.getByRole('button', { name: 'Use 2.5 mm' }));
    expect(onPreview).toHaveBeenLastCalledWith(2.5);
    expect(screen.getByRole('textbox', { name: 'Radius' })).toHaveValue('2.5');
  });
});

// Preview check of #2466: in an inch view, Try typed the proved size back
// at three decimals of an inch, so 12.699 mm went in as 0.5 in: 12.7 mm, a
// size the adapter never built.
describe('a refusal on the control, shown in inches', () => {
  it('names the proved size in inches and enters it at full precision', () => {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    const keypad = (verdict: PreviewVerdict) => (
      <DisplayUnitsProvider units="inch">
        <NumericKeypad
          request={{
            kind: 'edge',
            label: 'Radius',
            initial: '0.5',
            selectInitial: false,
            unitKind: 'length'
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={onPreview}
          onCommit={onCommit}
          onCancel={vi.fn()}
          verdict={verdict}
          commitRefused={verdict.status === 'refused'}
          commitDisabled={verdict.status === 'refused'}
          refusal={{
            operation: {
              title: 'Fillet',
              error: {
                message:
                  'Fillet could not be created on 1 selected edge with radius 12.701. Try a smaller radius: radius 12.699 builds here.',
                advice: {
                  operation: 'fillet',
                  edges: 1,
                  kind: 'smaller-size',
                  size: 12.699,
                  reason:
                    'Radius 12.701 is too large here; radius 12.699 builds.'
                }
              },
              onEditCulprit: vi.fn(),
              onViewDetails: vi.fn(),
              onKeepLastValid: vi.fn(),
              onSelectAllEdges: vi.fn()
            }
          }}
        />
      </DisplayUnitsProvider>
    );
    const { rerender } = render(keypad({ value: 12.7, status: 'refused' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use 0.49996 in' }));
    // The proved size itself, not its inch text read back
    // (12.698999999993399).
    expect(onPreview).toHaveBeenLastCalledWith(12.699);
    rerender(keypad({ value: 12.699, status: 'built' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply radius' }));
    expect(onCommit).toHaveBeenLastCalledWith(12.699, '12.699', true);
  });
});

// Re-check of 3837a717: a typed entry is the host's to clean of conversion
// noise; only an untouched stored size is committed as stored.
describe('what a commit says it holds', () => {
  function pad(onCommit: (value: number, raw: string, stored?: true) => void) {
    render(
      <DisplayUnitsProvider units="inch">
        <NumericKeypad
          request={{
            kind: 'edge',
            label: 'Radius',
            initial: '12.7',
            unitKind: 'length'
          }}
          units="mm"
          scope={{}}
          anchorRef={{ current: null }}
          onPreview={vi.fn()}
          onCommit={onCommit}
          onCancel={vi.fn()}
          verdict={null}
        />
      </DisplayUnitsProvider>
    );
    return screen.getByRole('textbox', { name: 'Radius' });
  }

  it('says a typed entry is typed', () => {
    const onCommit = vi.fn();
    const input = pad(onCommit);
    fireEvent.change(input, { target: { value: '0.3' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledOnce();
    expect(onCommit.mock.lastCall).toHaveLength(2);
  });

  it('says the untouched converted prefill is stored', () => {
    const onCommit = vi.fn();
    const input = pad(onCommit);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenLastCalledWith(12.7, '12.7', true);
  });
});

describe('the unit help and the Escape ladder', () => {
  it('closes the unit help first, then cancels the edit', () => {
    const onCancel = vi.fn();
    render(
      <NumericKeypad
        request={{
          kind: 'offset',
          label: 'Offset',
          initial: '4',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={vi.fn()}
        onCommit={vi.fn()}
        onCancel={onCancel}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'mm' }));
    expect(screen.getByRole('note')).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: 'Offset' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('note')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('shows an expression or another unit evaluated in document units, inline', () => {
    setup('', false);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '2cm' }
    });
    expect(readout().spoken).toBe('= 20 mm');
  });

  it('names the unit once on screen: the unit button after it carries it', () => {
    // The readout read "= 30 mm mm": its own unit, then the unit button's.
    setup('', false);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '2*15' }
    });
    expect(readout().shown).toBe('= 30');
    expect(readout().spoken).toBe('= 30 mm');
    expect(screen.getByRole('button', { name: 'mm' })).toBeVisible();
  });
});

describe('the keypad behind its overflow action', () => {
  beforeEach(() => {
    stubPointer(true);
    resetKeypadPointerForTests();
  });

  it('stays folded after a mouse opening', () => {
    fireEvent.pointerDown(document.body, { pointerType: 'mouse' });
    setup('4');
    expect(screen.getByRole('button', { name: 'Keypad' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('opens for a touch opening on a hybrid device with a fine primary pointer', () => {
    fireEvent.pointerDown(document.body, { pointerType: 'touch' });
    setup('4');
    expect(screen.getByRole('button', { name: 'Keypad' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: '7' })).toBeInTheDocument();
  });
});

describe('help shown by hovering the unit', () => {
  it('does not take the Escape that cancels the edit', () => {
    const onCancel = vi.fn();
    render(
      <NumericKeypad
        request={{
          kind: 'offset',
          label: 'Total',
          initial: '28',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={vi.fn()}
        onCommit={vi.fn()}
        onCancel={onCancel}
      />
    );
    // The control opens under the pointer that pressed the chip.
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'mm' }));
    expect(screen.getByRole('note')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Total' }), {
      key: 'Escape'
    });
    expect(onCancel).toHaveBeenCalledOnce();
  });
});

describe('the operation switch, away from the pick', () => {
  /** Answers the phone query as `phone` says, and a touch pointer. */
  function stubPhone(phone: boolean) {
    window.matchMedia = (query: string) => ({
      matches: query === '(max-width: 560px)' ? phone : false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false
    });
  }

  /**
   * A host holding the viewport's operation tag, which switches between its
   * two operations when pressed, as the edge's Fillet/Chamfer tag does.
   */
  function mount(
    request: KeypadRequest,
    tagText: string | null,
    other = 'Chamfer ▾'
  ) {
    const host = document.createElement('div');
    Object.defineProperties(host, {
      clientWidth: { value: 1000, configurable: true },
      clientHeight: { value: 800 }
    });
    document.body.append(host);
    const onTag = vi.fn();
    // The viewport draws the tag outside React and rewrites its text; the
    // test does the same, through a ref, beside the control.
    const attachTag = (tag: HTMLSpanElement | null) => {
      if (!tag || tagText === null || tag.dataset.testid) return;
      tag.dataset.testid = 'direct-manipulation-mode';
      tag.textContent = tagText;
      tag.addEventListener('click', () => {
        onTag();
        tag.textContent = tag.textContent === tagText ? other : tagText;
      });
    };
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const anchor = {
      current: null as ((point: { x: number; y: number } | null) => void) | null
    };
    const view = render(
      <>
        {tagText !== null && (
          <span className="handle-label-chip" role="button" ref={attachTag} />
        )}
        <NumericKeypad
          request={request}
          units="mm"
          scope={{}}
          anchorRef={anchor}
          onPreview={() => undefined}
          onCommit={onCommit}
          onCancel={onCancel}
        />
      </>,
      { container: host }
    );
    return {
      anchor,
      onTag,
      onCommit,
      onCancel,
      keypad: () => screen.getByRole('dialog'),
      done: () => {
        view.unmount();
        host.remove();
      }
    };
  }

  const edge: KeypadRequest = {
    kind: 'edge',
    label: 'Radius',
    initial: '2',
    unitKind: 'length'
  };

  it('reads a switch from the tag’s ▾, and nothing from a name alone', () => {
    const tag = document.createElement('span');
    tag.textContent = 'Fillet ▾';
    expect(operationTagLabel(tag)).toBe('Fillet');
    tag.textContent = ' Total ▾ ';
    expect(operationTagLabel(tag)).toBe('Total');
    tag.textContent = 'Diameter';
    expect(operationTagLabel(tag)).toBeNull();
    tag.textContent = '▾';
    expect(operationTagLabel(tag)).toBeNull();
    expect(operationTagLabel(null)).toBeNull();
  });

  it('leads the phone sheet with the operation, which switches without applying', async () => {
    stubPhone(true);
    const view = mount(edge, 'Fillet ▾');
    try {
      const keypad = view.keypad();
      expect(keypad).toHaveAttribute('data-placement', 'sheet');
      // The tag at the pick steps aside for the one in the sheet.
      expect(keypad).toHaveAttribute('data-operation', '');
      const row = keypad.querySelector('.keypad-value-row')!;
      const segment = within(keypad).getByRole('button', { name: 'Fillet' });
      expect(row.firstElementChild).toBe(segment);
      fireEvent.click(segment);
      expect(view.onTag).toHaveBeenCalledTimes(1);
      expect(view.onCommit).not.toHaveBeenCalled();
      expect(view.onCancel).not.toHaveBeenCalled();
      // It says what the tag says once the switch is made.
      expect(
        await within(keypad).findByRole('button', { name: 'Chamfer' })
      ).toBeInTheDocument();
    } finally {
      view.done();
    }
  });

  it('comes along when the control docks at the foot of the stage', () => {
    stubPhone(false);
    const view = mount(edge, 'Fillet ▾');
    try {
      const keypad = view.keypad();
      act(() => view.anchor.current?.({ x: 500, y: 300 }));
      // Beside the pick the tag there is the switch; the control has none.
      expect(keypad).not.toHaveAttribute('data-placement', 'docked');
      expect(
        within(keypad).queryByRole('button', { name: 'Fillet' })
      ).toBeNull();
      expect(keypad).not.toHaveAttribute('data-operation');
      act(() => view.anchor.current?.(null));
      expect(keypad).toHaveAttribute('data-placement', 'docked');
      expect(keypad).toHaveAttribute('data-operation', '');
      fireEvent.click(within(keypad).getByRole('button', { name: 'Fillet' }));
      expect(view.onTag).toHaveBeenCalledTimes(1);
      expect(view.onCommit).not.toHaveBeenCalled();
      // Enter in the field still applies; the segment never did.
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
      expect(view.onCommit).toHaveBeenCalledTimes(1);
    } finally {
      view.done();
    }
  });

  it('stays under the finger when the typed value’s preview hides the pick', () => {
    // The iPad review: a fillet's first key hid the edge it rounds, the
    // pick left the screen, and the control docked with Apply 48 px away.
    stubPhone(false);
    const view = mount(edge, 'Fillet ▾');
    try {
      const keypad = view.keypad();
      act(() => view.anchor.current?.({ x: 500, y: 300 }));
      const { left, top } = keypad.style;
      fireEvent.click(within(keypad).getByRole('button', { name: '5' }));
      act(() => view.anchor.current?.(null));
      expect(keypad).not.toHaveAttribute('data-placement', 'docked');
      expect(keypad.style.left).toBe(left);
      expect(keypad.style.top).toBe(top);
    } finally {
      view.done();
    }
  });

  it('carries the Total/Offset switch of a face offset too', () => {
    stubPhone(true);
    const view = mount(
      { kind: 'offset', label: 'Total', initial: '10', unitKind: 'length' },
      'Total ▾',
      'Offset ▾'
    );
    try {
      fireEvent.click(
        within(view.keypad()).getByRole('button', { name: 'Total' })
      );
      expect(view.onTag).toHaveBeenCalledTimes(1);
      expect(view.onCommit).not.toHaveBeenCalled();
    } finally {
      view.done();
    }
  });

  it('adds nothing for a tag that only names the value, or an entry without one', () => {
    stubPhone(true);
    const named = mount(
      {
        kind: 'radius',
        label: 'Radius',
        initial: '5',
        unitKind: 'length',
        dimensionMode: 'radius'
      },
      'Radius'
    );
    try {
      expect(named.keypad()).not.toHaveAttribute('data-operation');
      expect(named.keypad().querySelector('.keypad-operation')).toBeNull();
    } finally {
      named.done();
    }
    // A sketch dimension never switches, whatever a stale tag still says.
    const sketch = mount(
      {
        kind: 'sketch-dimension',
        label: 'Length',
        initial: '5',
        unitKind: 'length'
      },
      'Fillet ▾'
    );
    try {
      expect(sketch.keypad().querySelector('.keypad-operation')).toBeNull();
    } finally {
      sketch.done();
    }
  });
});

describe('the keypad on a touch screen', () => {
  // A touch opening shows the pad; an earlier suite's mouse must not fold it.
  beforeEach(() => resetKeypadPointerForTests());

  function matchPointer(coarse: boolean) {
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: coarse && query === '(pointer: coarse)',
          media: query,
          addEventListener() {},
          removeEventListener() {}
        }) as unknown as MediaQueryList
    );
  }

  it('keeps the system keyboard down while the pad has the field', () => {
    matchPointer(true);
    try {
      const { input } = setup('10');
      expect(input).toHaveFocus();
      expect(input).toHaveAttribute('inputmode', 'none');
      fireEvent.click(screen.getByRole('button', { name: '5' }));
      expect(input).toHaveFocus();
      expect(input).toHaveAttribute('inputmode', 'none');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /** The compact workspace's sheet, which draws the keypad on a phone. */
  function compactHost() {
    const host = document.createElement('div');
    document.body.append(host);
    onTestFinished(() => {
      cleanup();
      host.remove();
    });
    return host;
  }

  /** What the field itself would write: a key, a paste, a drop. */
  function fieldEdit(
    input: HTMLInputElement,
    inputType: string,
    data: string | null = null,
    init: InputEventInit = {}
  ) {
    const event = new InputEvent('beforeinput', {
      inputType,
      data,
      bubbles: true,
      cancelable: true,
      ...init
    });
    act(() => {
      input.dispatchEvent(event);
    });
    return event;
  }

  it('replaces the selected value with the first key, as typing does', () => {
    // The phone review: a tap on 5 over a visibly selected 45 read 455.
    matchPointer(true);
    try {
      const { input, onPreview } = setup('45', undefined, compactHost());
      // Held, not selected in the field: a phone draws its selection drag
      // handles around a programmatically selected value (the iPhone
      // review). The caret waits at the end and the field is marked.
      expect(input.selectionStart).toBe(2);
      expect(input.selectionEnd).toBe(2);
      expect(input).toHaveAttribute('data-replace');
      fireEvent.click(screen.getByRole('button', { name: '5' }));
      expect(input).toHaveValue('5');
      expect(input).not.toHaveAttribute('data-replace');
      expect(onPreview).toHaveBeenLastCalledWith(5);
      // The replacement is spent: the next key appends.
      fireEvent.click(screen.getByRole('button', { name: '0' }));
      expect(input).toHaveValue('50');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the field selected on the stage, touch or not', () => {
    // The held replacement is the compact sheet's (the iPhone review); the
    // regular layout's keypad keeps the field's own selection on a touch
    // screen too (review on #2710).
    matchPointer(true);
    try {
      const { input, onPreview } = setup('45');
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(2);
      expect(input).not.toHaveAttribute('data-replace');
      fireEvent.click(screen.getByRole('button', { name: '5' }));
      expect(input).toHaveValue('5');
      expect(onPreview).toHaveBeenLastCalledWith(5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('replaces the held value with a keyboard key, not a modifier', () => {
    matchPointer(true);
    try {
      const { input, onPreview } = setup('45', undefined, compactHost());
      // A modifier alone keeps the value held.
      fireEvent.keyDown(input, { key: 'Shift' });
      expect(input).toHaveAttribute('data-replace');
      // The key's text lands over the value, as it did on a selected one.
      const typed = fieldEdit(input, 'insertText', '7');
      expect(typed.defaultPrevented).toBe(true);
      expect(input).toHaveValue('7');
      expect(input).not.toHaveAttribute('data-replace');
      expect(onPreview).toHaveBeenLastCalledWith(7);
      // Spent: the field's next edit is its own.
      expect(fieldEdit(input, 'insertText', '2').defaultPrevented).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['a typed digit', '7', {}],
    ['Backspace', 'Backspace', {}],
    ['Delete', 'Delete', {}],
    // Re-check on #2710: a word or line deletion passed the key branch by,
    // and `beforeinput` cleared the field through React, with no undo.
    ['Option+Backspace', 'Backspace', { altKey: true }],
    ['Cmd+Backspace', 'Backspace', { metaKey: true }],
    ['Ctrl+Delete', 'Delete', { ctrlKey: true }]
  ])(
    'leaves %s on a hardware keyboard to the field, the held value selected',
    (_name, key, modifiers) => {
      // Review on #2710: a key the handler wrote through React state left
      // the browser no undo step, so Cmd/Ctrl+Z could not bring 45 back.
      // Selected as the key goes down, the field's own edit replaces it.
      matchPointer(true);
      try {
        const { input } = setup('45', undefined, compactHost());
        const down = new KeyboardEvent('keydown', {
          key,
          ...modifiers,
          bubbles: true,
          cancelable: true
        });
        act(() => {
          input.dispatchEvent(down);
        });
        expect(down.defaultPrevented).toBe(false);
        expect(input.selectionStart).toBe(0);
        expect(input.selectionEnd).toBe(2);
        expect(input).not.toHaveAttribute('data-replace');
        // The edit the key then makes is the browser's, not taken here.
        const edit = fieldEdit(
          input,
          key.length === 1 ? 'insertText' : 'deleteContentBackward',
          key.length === 1 ? key : null
        );
        expect(edit.defaultPrevented).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it('keeps the held value under a shortcut', () => {
    matchPointer(true);
    try {
      const { input } = setup('45', undefined, compactHost());
      fireEvent.keyDown(input, { key: 'z', metaKey: true });
      fireEvent.keyDown(input, { key: 'a', ctrlKey: true });
      expect(input).toHaveAttribute('data-replace');
      expect(input.selectionStart).toBe(2);
      expect(input.selectionEnd).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['a paste (Cmd/Ctrl+V)', 'insertFromPaste'],
    ['a drop', 'insertFromDrop'],
    ['an autocorrection', 'insertReplacementText']
  ])('replaces the held value with %s', (_name, inputType) => {
    // Review on #2710: a held 45 and a pasted 7 read 457, where the
    // field's own selection made it 7.
    matchPointer(true);
    try {
      const { input, onPreview } = setup('45', undefined, compactHost());
      fireEvent.keyDown(input, { key: 'v', metaKey: true });
      expect(input).toHaveAttribute('data-replace');
      const pasted = fieldEdit(input, inputType, '7');
      expect(pasted.defaultPrevented).toBe(true);
      expect(input).toHaveValue('7');
      expect(input).not.toHaveAttribute('data-replace');
      expect(onPreview).toHaveBeenLastCalledWith(7);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('clears the held value with Backspace, as a selected one', () => {
    matchPointer(true);
    try {
      const { input } = setup('45', undefined, compactHost());
      expect(fieldEdit(input, 'deleteContentBackward').defaultPrevented).toBe(
        true
      );
      expect(input).toHaveValue('');
      expect(input).not.toHaveAttribute('data-replace');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts a composition over the held value selected', () => {
    // An IME's text cannot be cancelled: it lands on the selection.
    matchPointer(true);
    try {
      const { input } = setup('45', undefined, compactHost());
      fireEvent.compositionStart(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(2);
      expect(input).not.toHaveAttribute('data-replace');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lets an arrow key place the caret in the held value', () => {
    matchPointer(true);
    try {
      const { input } = setup('45', undefined, compactHost());
      fireEvent.keyDown(input, { key: 'ArrowLeft' });
      expect(input).not.toHaveAttribute('data-replace');
      expect(fieldEdit(input, 'insertText', '7').defaultPrevented).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lets a touch on the held field place its own caret', () => {
    matchPointer(true);
    try {
      const { input } = setup('45', undefined, compactHost());
      fireEvent.pointerDown(input, { pointerType: 'touch' });
      expect(input).not.toHaveAttribute('data-replace');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('appends after a first key that leaves the selected value as it was', () => {
    // 5 over a selected 5 changes nothing React would write, so the field
    // kept its selection and the 0 after it replaced the 5.
    matchPointer(true);
    try {
      const { input } = setup('5');
      expect(input.selectionEnd).toBe(1);
      fireEvent.click(screen.getByRole('button', { name: '5' }));
      fireEvent.click(screen.getByRole('button', { name: '0' }));
      expect(input).toHaveValue('50');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['touch', 'pen'])(
    'raises the system keyboard for a %s on the field itself',
    (pointerType) => {
      matchPointer(true);
      try {
        const { input } = setup('10');
        fireEvent.pointerDown(input, { pointerType });
        expect(input).not.toHaveAttribute('inputmode');
        const blur = vi.fn();
        input.addEventListener('blur', blur);
        fireEvent.click(input);
        // Refocused inside the gesture, which is what WebKit raises it for.
        expect(blur).toHaveBeenCalledTimes(1);
        expect(input).toHaveFocus();
        fireEvent.click(input);
        expect(blur).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  );

  it('leaves a mouse and a fine pointer with an ordinary field', () => {
    matchPointer(true);
    try {
      const { input } = setup('10');
      fireEvent.pointerDown(input, { pointerType: 'mouse' });
      expect(input).toHaveAttribute('inputmode', 'none');
    } finally {
      vi.unstubAllGlobals();
    }
    cleanup();
    matchPointer(false);
    try {
      const { input } = setup('10');
      // No pad to stand in for it: the system keyboard's digits.
      expect(input).toHaveAttribute('inputmode', 'decimal');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('folds the pad away for the system keyboard a touch on the field asks for', () => {
    // The iPad review: on its side, the keyboard and the pad's keys did not
    // both fit, and the clamped pad rose under the top bar.
    matchPointer(true);
    try {
      const { input } = setup('10');
      expect(screen.getByRole('button', { name: '5' })).toBeInTheDocument();
      fireEvent.pointerDown(input, { pointerType: 'touch' });
      expect(screen.queryByRole('button', { name: '5' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Keypad' })).toHaveAttribute(
        'aria-expanded',
        'false'
      );
      // The toggle brings the keys back.
      fireEvent.click(screen.getByRole('button', { name: 'Keypad' }));
      expect(screen.getByRole('button', { name: '5' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('raises the digits again once the pad is folded away', () => {
    matchPointer(true);
    try {
      const { input } = setup('10');
      expect(input).toHaveAttribute('inputmode', 'none');
      fireEvent.click(screen.getByRole('button', { name: 'Keypad' }));
      expect(input).toHaveAttribute('inputmode', 'decimal');
      expect(input).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the keypad floor', () => {
  function hostOf(height: number) {
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientHeight', { value: height });
    return host;
  }

  function withVisualViewport(
    viewport: { height: number; offsetTop: number; scale: number } | undefined,
    run: () => void
  ) {
    const previous = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    Object.defineProperty(window, 'visualViewport', {
      value: viewport,
      configurable: true
    });
    try {
      run();
    } finally {
      if (previous) Object.defineProperty(window, 'visualViewport', previous);
      else Reflect.deleteProperty(window, 'visualViewport');
    }
  }

  it('stops above an open software keyboard', () => {
    withVisualViewport({ height: 500, offsetTop: 0, scale: 1 }, () => {
      expect(keypadFloor(hostOf(800))).toBe(500);
    });
    withVisualViewport({ height: 500, offsetTop: 120, scale: 1 }, () => {
      expect(keypadFloor(hostOf(800))).toBe(620);
    });
  });

  it('ignores a pinch-zoomed view and a browser without the API', () => {
    withVisualViewport({ height: 300, offsetTop: 0, scale: 2 }, () => {
      expect(keypadFloor(hostOf(800))).toBe(800);
    });
    withVisualViewport(undefined, () => {
      expect(keypadFloor(hostOf(800))).toBe(800);
    });
  });
});

describe('the keypad ceiling', () => {
  function rectAt(top: number, bottom: number) {
    return () =>
      ({
        top,
        bottom,
        left: 0,
        right: 0,
        width: 0,
        height: bottom - top,
        x: 0,
        y: top,
        toJSON() {}
      }) as DOMRect;
  }

  it('stands under the top bar, whose islands are drawn over the stage', () => {
    // An iPad on its side with the keyboard up: the keypad rose under the
    // project's name and the mode switch.
    const workspace = document.createElement('div');
    workspace.className = 'app-shell';
    const bar = document.createElement('header');
    bar.className = 'topbar';
    bar.getBoundingClientRect = rectAt(10, 50);
    const host = document.createElement('div');
    host.getBoundingClientRect = rectAt(0, 440);
    workspace.append(bar, host);
    document.body.append(workspace);
    try {
      expect(keypadCeiling(host)).toBe(50);
      // A host that starts below the bar has nothing over its top.
      host.getBoundingClientRect = rectAt(60, 440);
      expect(keypadCeiling(host)).toBe(0);
    } finally {
      workspace.remove();
    }
  });

  it('is the host’s top where there is no top bar', () => {
    const host = document.createElement('div');
    document.body.append(host);
    try {
      expect(keypadCeiling(host)).toBe(0);
    } finally {
      host.remove();
    }
  });
});

describe('a name no parameter defines yet', () => {
  function Harness({
    onCommit,
    onPreview,
    onEntryError
  }: {
    onCommit(value: number, raw: string): void;
    onPreview(value: number, raw?: string): void;
    onEntryError?(error: string | null): void;
  }) {
    const [scope, setScope] = useState<Record<string, number>>({});
    const definition: ParameterDefinition = {
      has: (name) => name in scope,
      define: async (name, expression) => {
        setScope((current) => ({ ...current, [name]: Number(expression) }));
        return null;
      }
    };
    return (
      <ParameterDefinitionProvider value={definition}>
        <NumericKeypad
          request={{
            kind: 'command',
            commandValueId: 'width',
            label: 'Width',
            initial: '30',
            unitKind: 'length',
            selectInitial: true
          }}
          units="mm"
          scope={scope}
          anchorRef={{ current: null }}
          onPreview={onPreview}
          onCommit={onCommit}
          {...(onEntryError ? { onEntryError } : {})}
          onCancel={() => undefined}
        />
      </ParameterDefinitionProvider>
    );
  }

  it('is offered for definition in place, with the last value that evaluated', async () => {
    // The keypad showed only 'Unknown identifier "foo" in expression.'.
    const onEntryError = vi.fn();
    render(
      <Harness
        onCommit={vi.fn()}
        onPreview={vi.fn()}
        onEntryError={onEntryError}
      />
    );
    const input = screen.getByRole('textbox', { name: 'Width' });
    fireEvent.change(input, { target: { value: 'foo * 2' } });
    const value = await screen.findByRole('textbox', {
      name: 'Value for new parameter foo'
    });
    expect(value).toHaveValue('30');
    expect(screen.getByText('is not defined yet')).toBeVisible();
    expect(screen.queryByText(/Unknown identifier/)).toBeNull();
    expect(input).toHaveAccessibleDescription('foo is not defined yet');
    expect(screen.getByRole('button', { name: 'Apply width' })).toBeDisabled();
    // The host's Done waits on the entry meanwhile.
    expect(onEntryError).toHaveBeenLastCalledWith(
      expect.stringContaining('foo')
    );
  });

  it('defined, previews the entry and lets Enter apply it', async () => {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    render(<Harness onCommit={onCommit} onPreview={onPreview} />);
    const input = screen.getByRole('textbox', { name: 'Width' });
    fireEvent.change(input, { target: { value: 'foo * 2' } });
    const value = await screen.findByRole('textbox', {
      name: 'Value for new parameter foo'
    });
    fireEvent.change(value, { target: { value: '20' } });
    await act(async () => {
      // Enter defines; it must not reach the keypad and apply.
      fireEvent.keyDown(value, { key: 'Enter' });
    });
    expect(onCommit).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(onPreview).toHaveBeenLastCalledWith(40, 'foo * 2')
    );
    expect(input).toHaveFocus();
    expect(readout().spoken).toBe('= 40 mm');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith(40, 'foo * 2');
  });
});

// QA 2026-11-14 finding #9: the face offset's field took the Total size the
// face leaves while the hint promised "an exact distance", so typing 5 on a
// 24 mm body's top face moved it by -19, and a Total of 1e6 went unremarked.
describe('a face offset says what its number means', () => {
  function open(request: Partial<KeypadRequest>) {
    render(
      <NumericKeypad
        request={{
          kind: 'offset',
          label: 'Total',
          initial: '',
          unitKind: 'length',
          ...request
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={vi.fn()}
        onCommit={vi.fn()}
        onCancel={() => undefined}
      />
    );
  }

  it('reads a Total as the size the face sets, with the move it makes', () => {
    open({ totalBaseline: 24.01, totalSense: 1, initialOffset: 0 });
    const input = screen.getByRole('textbox', { name: 'Total' });
    expect(input).toHaveAccessibleDescription(
      'Total: the size this face sets, 24.01 mm before this edit'
    );
    fireEvent.change(input, { target: { value: '5' } });
    expect(input).toHaveAccessibleDescription(
      'Total: the size this face sets, 24.01 mm before this edit · moves the face −19.01 mm'
    );
  });

  it('names the size before the edit, not the dragged preview, after a drag', () => {
    open({
      totalBaseline: 35,
      totalSense: 1,
      initialOffset: 2,
      initial: '37'
    });
    expect(
      screen.getByRole('textbox', { name: 'Total' })
    ).toHaveAccessibleDescription(
      'Total: the size this face sets, 35 mm before this edit · moves the face +2 mm'
    );
  });

  it('shows how far an absurd Total moves the face', () => {
    open({ totalBaseline: 24, totalSense: 1, initialOffset: 0 });
    const input = screen.getByRole('textbox', { name: 'Total' });
    fireEvent.change(input, { target: { value: '1e6' } });
    expect(input).toHaveAccessibleDescription(/moves the face \+999976 mm$/);
  });

  it('reads a Total on a face whose drag shrinks the span with the sense applied', () => {
    open({ totalBaseline: 3, totalSense: -1, initialOffset: 0 });
    const input = screen.getByRole('textbox', { name: 'Total' });
    fireEvent.change(input, { target: { value: '1' } });
    expect(input).toHaveAccessibleDescription(/moves the face \+2 mm$/);
  });

  it('reads an Offset as the signed move itself', () => {
    open({ label: 'Offset' });
    expect(
      screen.getByRole('textbox', { name: 'Offset' })
    ).toHaveAccessibleDescription(
      'Offset: how far the face moves, + out, − in'
    );
  });

  it('adds nothing to other values', () => {
    render(
      <NumericKeypad
        request={{
          kind: 'edge',
          label: 'Radius',
          initial: '2',
          unitKind: 'length'
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={vi.fn()}
        onCommit={vi.fn()}
        onCancel={() => undefined}
      />
    );
    expect(document.querySelector('.keypad-meaning')).toBeNull();
  });
});

// U01: a bore's Diameter or Radius of zero or less is no size. It used to
// read as Ready (the host marked it unchecked), so Apply stayed live and
// Enter handed −12 to a commit that dropped it without a word.
describe('an Extrude distance of zero', () => {
  it('is refused on the field, which stays open for another', () => {
    const onCommit = vi.fn();
    const onPreview = vi.fn();
    const onEntryError = vi.fn();
    render(
      <NumericKeypad
        request={{
          kind: 'extrude',
          label: 'Distance',
          initial: '0',
          selectInitial: true,
          unitKind: 'length',
          nonZero: true,
          baseline: 0
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        onPreview={onPreview}
        onCommit={onCommit}
        onEntryError={onEntryError}
        onCancel={() => undefined}
      />
    );
    const input = screen.getByRole('textbox');
    // The zero it opens on is nobody's mistake yet.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onEntryError).toHaveBeenLastCalledWith(null);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a distance other than 0'
    );
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '12' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(input, { target: { value: '0.0' } });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a distance other than 0'
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onPreview).not.toHaveBeenCalledWith(0);
  });
});

describe('a radial size of zero or less', () => {
  function radial(dimensionMode: 'diameter' | 'radius', initial: string) {
    const onPreview = vi.fn();
    const onCommit = vi.fn();
    render(
      <NumericKeypad
        request={{
          kind: 'radius',
          label: dimensionMode === 'diameter' ? 'Diameter' : 'Radius',
          initial,
          unitKind: 'length',
          dimensionMode,
          baseline: 6
        }}
        units="mm"
        scope={{}}
        anchorRef={{ current: null }}
        verdict={null}
        onPreview={onPreview}
        onCommit={onCommit}
        onCancel={() => undefined}
      />
    );
    const keypad = screen.getByRole('dialog');
    return {
      keypad,
      input: within(keypad).getByRole<HTMLInputElement>('textbox'),
      apply: within(keypad).getByRole('button', { name: /^Apply/ }),
      onPreview,
      onCommit
    };
  }

  it.each([
    ['diameter', '12', '-12', 'Diameter must be more than 0 mm.'],
    ['diameter', '12', '0', 'Diameter must be more than 0 mm.'],
    ['radius', '6', '-6', 'Radius must be more than 0 mm.'],
    ['radius', '6', '0', 'Radius must be more than 0 mm.']
  ] as const)(
    'refuses a %s (prefill %s) typed as %s at the field, keeping it',
    (mode, initial, typed, sentence) => {
      const view = radial(mode, initial);
      view.onPreview.mockClear();
      fireEvent.change(view.input, { target: { value: typed } });
      expect(within(view.keypad).getByRole('alert')).toHaveTextContent(
        sentence
      );
      expect(view.input).toHaveAttribute('aria-invalid', 'true');
      expect(view.input).toHaveValue(typed);
      expect(view.apply).toBeDisabled();
      // Never previewed, and Enter does not hand it over or close.
      expect(view.onPreview).not.toHaveBeenCalled();
      fireEvent.keyDown(view.input, { key: 'Enter' });
      expect(view.onCommit).not.toHaveBeenCalled();
      expect(view.input).toHaveValue(typed);
      cleanup();
    }
  );

  it('refuses a radius typed as an expression, and a Radius it switches to', () => {
    const view = radial('diameter', '12');
    fireEvent.change(view.input, { target: { value: '2 - 8' } });
    expect(within(view.keypad).getByRole('alert')).toHaveTextContent(
      'Diameter must be more than 0 mm.'
    );
    fireEvent.click(within(view.keypad).getByRole('radio', { name: /Radius/ }));
    expect(within(view.keypad).getByRole('alert')).toHaveTextContent(
      'Radius must be more than 0 mm.'
    );
    // A size back above zero takes the refusal away and previews.
    fireEvent.change(view.input, { target: { value: '5' } });
    expect(within(view.keypad).queryByRole('alert')).toBeNull();
    expect(view.input).toHaveAttribute('aria-invalid', 'false');
    expect(view.onPreview).toHaveBeenLastCalledWith(5);
  });
});

describe('the keypad in the compact sheet', () => {
  /** Taps 7 and Backspace, and says how each tap refocused the field. */
  function tapKeys(host: HTMLElement | null) {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    try {
      render(
        <CompactOverlayHostContext.Provider value={host}>
          <NumericKeypad
            request={{
              kind: 'offset',
              label: 'Height',
              initial: '5',
              unitKind: 'length'
            }}
            units="mm"
            scope={{}}
            anchorRef={{ current: null }}
            onPreview={vi.fn()}
            onCommit={vi.fn()}
            onCancel={() => undefined}
          />
        </CompactOverlayHostContext.Provider>
      );
      focus.mockClear();
      fireEvent.click(screen.getByRole('button', { name: '7' }));
      fireEvent.click(screen.getByRole('button', { name: 'Backspace' }));
      return focus.mock.calls.map((call) => call[0]);
    } finally {
      focus.mockRestore();
    }
  }

  it('ends the pad with its confirm, which under a Done only puts it away', () => {
    // Two ticks 40px apart, one by the value and one saying Done, looked like
    // the same button (iphone-29).
    const mount = (host: HTMLElement) => {
      const onCommit = vi.fn();
      document.body.append(host);
      const slot = host.querySelector<HTMLElement>('.slot') ?? host;
      render(
        <CompactOverlayHostContext.Provider value={slot}>
          <NumericKeypad
            request={{
              kind: 'offset',
              label: 'Height',
              initial: '5',
              unitKind: 'length'
            }}
            units="mm"
            scope={{}}
            anchorRef={{ current: null }}
            onPreview={vi.fn()}
            onCommit={onCommit}
            onCancel={() => undefined}
          />
        </CompactOverlayHostContext.Provider>
      );
      return onCommit;
    };
    const apply = () => screen.getAllByRole('button', { name: 'Apply height' });
    const page = document.createElement('div');
    const row = document.createElement('div');
    row.className = 'in-place-command';
    row.innerHTML = '<div class="slot"></div>';
    for (const [host, picture] of [
      [page, '.lucide-check'],
      [row, '.lucide-chevron-down']
    ] as const) {
      const onCommit = mount(host);
      try {
        expect(apply()).toHaveLength(1);
        expect(apply()[0]!.closest('.keypad-grid')).not.toBeNull();
        expect(apply()[0]!.querySelector(picture)).not.toBeNull();
        // With the keys folded it stands by the value.
        const keys = screen.getByRole('button', { name: 'Keypad' });
        fireEvent.click(keys);
        expect(apply()).toHaveLength(1);
        expect(apply()[0]!.closest('.keypad-value-row')).not.toBeNull();
        fireEvent.click(keys);
        fireEvent.click(apply()[0]!);
        expect(onCommit).toHaveBeenCalledTimes(1);
        // A hardware keyboard's way to the same place.
        fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
        expect(onCommit).toHaveBeenCalledTimes(2);
      } finally {
        cleanup();
        host.remove();
      }
    }
  });

  it('keeps the sheet where it was scrolled when a key refocuses the field', () => {
    // The pad scrolls in the sheet under the tray row: a refocus that
    // scrolled the field into view moved the keys from under the finger,
    // back to the sheet's top on every tap (the #2216 preview check).
    const host = document.createElement('div');
    document.body.append(host);
    try {
      const calls = tapKeys(host);
      expect(calls.length).toBeGreaterThanOrEqual(2);
      for (const options of calls) {
        expect(options).toEqual({ preventScroll: true });
      }
    } finally {
      cleanup();
      host.remove();
    }
  });

  it('keeps its keys when a touch on the field asks for the system keyboard', () => {
    // The sheet rides above the keyboard: folding its keys (as the stage's
    // keypad does) left them folded after the keyboard went away (review on
    // #2451).
    const host = document.createElement('div');
    document.body.append(host);
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({
          matches: query === '(pointer: coarse)',
          media: query,
          addEventListener() {},
          removeEventListener() {}
        }) as unknown as MediaQueryList
    );
    try {
      render(
        <CompactOverlayHostContext.Provider value={host}>
          <NumericKeypad
            request={{
              kind: 'offset',
              label: 'Height',
              initial: '5',
              unitKind: 'length'
            }}
            units="mm"
            scope={{}}
            anchorRef={{ current: null }}
            onPreview={vi.fn()}
            onCommit={vi.fn()}
            onCancel={() => undefined}
          />
        </CompactOverlayHostContext.Provider>
      );
      fireEvent.pointerDown(screen.getByRole('textbox'), {
        pointerType: 'touch'
      });
      expect(screen.getByRole('button', { name: '7' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
      cleanup();
      host.remove();
    }
  });

  it('refocuses as before on the regular stage', () => {
    const calls = tapKeys(null);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const options of calls) {
      expect(options?.preventScroll ?? false).toBe(false);
    }
  });
});

describe('the phone sheet across a change of width', () => {
  let phone = true;
  beforeEach(() => {
    phone = true;
    window.matchMedia = (query: string) => ({
      matches: query === '(max-width: 560px)' ? phone : false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false
    });
  });

  /** The keypad on the regular stage, in a viewer area as App draws it. */
  function mount(request: KeypadRequest) {
    const area = document.createElement('div');
    area.className = 'viewer-area';
    const host = document.createElement('div');
    Object.defineProperties(host, {
      clientWidth: { value: 1000, configurable: true },
      clientHeight: { value: 800 }
    });
    area.append(host);
    document.body.append(area);
    const anchor = {
      current: null as ((point: { x: number; y: number } | null) => void) | null
    };
    const view = render(
      <NumericKeypad
        request={request}
        units="mm"
        scope={{}}
        anchorRef={anchor}
        onPreview={() => undefined}
        onCommit={() => undefined}
        onCancel={() => undefined}
      />,
      { container: host }
    );
    return {
      anchor,
      keypad: () => screen.getByRole('dialog'),
      sheetHeight: () => area.style.getPropertyValue('--keypad-sheet-h'),
      done: () => {
        view.unmount();
        area.remove();
      }
    };
  }

  const widen = () =>
    act(() => {
      phone = false;
      window.dispatchEvent(new Event('resize'));
    });
  const narrow = () =>
    act(() => {
      phone = true;
      window.dispatchEvent(new Event('resize'));
    });

  it.each([
    [
      'its chip still on screen',
      {
        kind: 'command',
        commandValueId: 'distance',
        label: 'Offset',
        initial: '-1',
        unitKind: 'length'
      } satisfies KeypadRequest,
      true
    ],
    [
      'opened at a fixed point',
      {
        kind: 'sketch-dimension',
        label: 'Length',
        initial: '12',
        unitKind: 'length',
        fixedClientAnchor: { x: 400, y: 300 }
      } satisfies KeypadRequest,
      false
    ],
    [
      'stepped to by Tab from a value in the sheet',
      {
        kind: 'command',
        commandValueId: 'depth',
        label: 'Depth',
        initial: '10',
        unitKind: 'length',
        // Tab hands the last value's place on: the sheet, on a phone.
        heldAt: { x: 0, y: 700, side: 'sheet' }
      } satisfies KeypadRequest,
      false
    ]
  ])(
    'leaves the sheet when widened past a phone, %s, and takes it back',
    (_name, request, pushes) => {
      const view = mount(request);
      try {
        const keypad = view.keypad();
        if (pushes) act(() => view.anchor.current?.({ x: 500, y: 300 }));
        expect(keypad).toHaveAttribute('data-placement', 'sheet');
        expect(view.sheetHeight()).toMatch(/^\d+px$/);

        widen();
        // The viewport pushes the pick's point each frame while it shows.
        if (pushes) act(() => view.anchor.current?.({ x: 500, y: 300 }));
        expect(keypad).not.toHaveAttribute('data-placement', 'sheet');
        expect(keypad.style.left).not.toBe('');
        expect(view.sheetHeight()).toBe('');

        narrow();
        expect(keypad).toHaveAttribute('data-placement', 'sheet');
        expect(keypad.style.left).toBe('');
        expect(view.sheetHeight()).toMatch(/^\d+px$/);
      } finally {
        view.done();
      }
    }
  );
});
