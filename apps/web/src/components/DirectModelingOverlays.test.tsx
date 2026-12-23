import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ComponentProps, type MutableRefObject } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MoveOverlay } from './MoveOverlay';

type LiveValues = MutableRefObject<
  | ((
      translation: { x: number; y: number; z: number },
      rotationDeg: { x: number; y: number; z: number },
      snap: { move: number; rotate: number }
    ) => void)
  | null
>;

const zero = { x: 0, y: 0, z: 0 };

/** The Move bar's title, where a card had its heading. */
function moveTitle(): string | null {
  return (
    screen
      .getByRole('form', { name: 'Move controls' })
      .querySelector('.in-place-command-title')?.textContent ?? null
  );
}

describe('Move overlay', () => {
  it('offers Copies and the link choice only for a copy (M10)', () => {
    const onStamps = vi.fn();
    const onLinked = vi.fn();
    const props: ComponentProps<typeof MoveOverlay> = {
      bodyName: 'Box',
      targetBodyId: 'box',
      values: { translation: { x: 30, y: 0, z: 0 }, rotationDeg: zero },
      units: 'mm',
      snap: null,
      onChange: vi.fn(),
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
      copy: false,
      onCopy: vi.fn(),
      stamps: 1,
      onStamps,
      linked: true,
      onLinked
    };
    const { rerender } = render(<MoveOverlay {...props} />);
    expect(screen.queryByLabelText('Copies')).toBeNull();
    rerender(<MoveOverlay {...props} copy />);
    const copies = screen.getByLabelText('Copies');
    expect(copies).toHaveValue('1');
    // One copy has nothing to link.
    expect(screen.queryByLabelText(/Link copies/)).toBeNull();
    // A half-typed or out-of-range count is held, not sent.
    fireEvent.change(copies, { target: { value: '' } });
    fireEvent.change(copies, { target: { value: '51' } });
    fireEvent.change(copies, { target: { value: '2.5' } });
    expect(onStamps).not.toHaveBeenCalled();
    fireEvent.change(copies, { target: { value: '4' } });
    expect(onStamps).toHaveBeenLastCalledWith(4);
    rerender(<MoveOverlay {...props} copy stamps={4} />);
    expect(
      screen
        .getByRole('form', { name: 'Move controls' })
        .querySelector('.in-place-command-hint')?.textContent
    ).toContain('4 copies of Box');
    const link = screen.getByLabelText('Link copies (one History step)');
    expect(link).toBeChecked();
    fireEvent.click(link);
    expect(onLinked).toHaveBeenLastCalledWith(false);
  });

  it('walks Move by two points through its picks (M10)', () => {
    const onPointPick = vi.fn();
    const props: ComponentProps<typeof MoveOverlay> = {
      bodyName: 'Box',
      targetBodyId: 'box',
      values: { translation: zero, rotationDeg: zero },
      units: 'mm',
      snap: null,
      onChange: vi.fn(),
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
      pointPick: null,
      onPointPick
    };
    const hint = () =>
      screen
        .getByRole('form', { name: 'Move controls' })
        .querySelector('.in-place-command-hint')?.textContent;
    const { rerender } = render(<MoveOverlay {...props} />);
    const button = screen.getByRole('button', { name: 'Two points' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(button);
    expect(onPointPick).toHaveBeenLastCalledWith(true);
    rerender(<MoveOverlay {...props} pointPick={{ from: null }} />);
    expect(hint()).toContain('pick the point to move from');
    rerender(<MoveOverlay {...props} pointPick={{ from: 'Endpoint' }} />);
    expect(hint()).toContain('From Endpoint · pick the point to move it to');
    fireEvent.click(screen.getByRole('button', { name: 'Two points' }));
    expect(onPointPick).toHaveBeenLastCalledWith(false);
  });

  it('toggles the pivot handle and edits the pivot (M10)', () => {
    const onPivot = vi.fn();
    const onPivotMode = vi.fn();
    const props: ComponentProps<typeof MoveOverlay> = {
      bodyName: 'Box',
      targetBodyId: 'box',
      values: { translation: zero, rotationDeg: zero },
      units: 'mm',
      snap: null,
      onChange: vi.fn(),
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
      pivot: { x: 20, y: 10, z: 5 },
      onPivot,
      pivotMode: false,
      onPivotMode
    };
    const { rerender } = render(<MoveOverlay {...props} />);
    const toggle = screen.getByRole('button', { name: 'Pivot' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(onPivotMode).toHaveBeenLastCalledWith(true);
    rerender(<MoveOverlay {...props} pivotMode />);
    expect(screen.getByRole('button', { name: 'Pivot' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(
      screen
        .getByRole('form', { name: 'Move controls' })
        .querySelector('.in-place-command-hint')?.textContent
    ).toContain('Pivot of Box');
    expect(screen.getByLabelText('Pivot X in mm')).toHaveValue('20');
    fireEvent.change(screen.getByLabelText('Pivot Y in mm'), {
      target: { value: '-4' }
    });
    expect(onPivot).toHaveBeenLastCalledWith({ x: 20, y: -4, z: 5 });
    fireEvent.click(
      screen.getByRole('button', { name: 'Pivot to body center' })
    );
    expect(onPivot).toHaveBeenLastCalledWith(null);
    // A sketch move has no pivot to place.
    rerender(<MoveOverlay {...props} pivot={undefined} onPivot={undefined} />);
    expect(screen.queryByRole('button', { name: 'Pivot' })).toBeNull();
    expect(screen.queryByLabelText('Pivot X in mm')).toBeNull();
  });

  it('moves by a typed 2,5, and Done waits for an entry it cannot read', () => {
    const onChange = vi.fn();
    const onConfirm = vi.fn();
    function Held() {
      const [values, setValues] = useState({
        translation: { x: 1, y: 0, z: 0 },
        rotationDeg: zero
      });
      return (
        <MoveOverlay
          bodyName="Box"
          targetBodyId="box"
          values={values}
          units="mm"
          snap={null}
          onChange={(next) => {
            onChange(next);
            setValues(next);
          }}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );
    }
    const { container } = render(<Held />);
    const x = screen.getByLabelText('Move X in mm');
    fireEvent.change(x, { target: { value: '2,5' } });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ translation: { x: 2.5, y: 0, z: 0 } })
    );
    fireEvent.change(x, { target: { value: '1,234' } });
    fireEvent.blur(x);
    // What was typed first is not kept either: the entry began at 1.
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ translation: { x: 1, y: 0, z: 0 } })
    );
    // Under the row's three fields, not in one's third of it.
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('1.234 or 1234');
    expect(alert.parentElement).toBe(
      screen.getByRole('group', { name: 'Translation' })
    );
    fireEvent.submit(container.querySelector('form')!);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(x).toHaveFocus();
    fireEvent.change(x, { target: { value: '1.234' } });
    fireEvent.submit(container.querySelector('form')!);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  /** Move X at a refused 1,234, over a value the gizmo can stream. */
  function refusedMove(
    patch: Partial<ComponentProps<typeof MoveOverlay>> = {}
  ) {
    const liveValuesRef: LiveValues = { current: null };
    const onConfirm = vi.fn();
    function Held() {
      const [values, setValues] = useState({
        translation: zero,
        rotationDeg: zero
      });
      const [stamps, setStamps] = useState(3);
      return (
        <>
          <MoveOverlay
            bodyName="Box"
            targetBodyId="box"
            values={values}
            units="mm"
            snap={null}
            onChange={setValues}
            onConfirm={() => {
              onConfirm(values, stamps);
            }}
            onCancel={vi.fn()}
            liveValuesRef={liveValuesRef}
            stamps={stamps}
            onStamps={setStamps}
            {...patch}
          />
          <button
            type="button"
            onClick={() =>
              setValues({
                translation: { x: 40, y: 0, z: 0 },
                rotationDeg: zero
              })
            }
          >
            Settle
          </button>
        </>
      );
    }
    render(<Held />);
    const x = screen.getByLabelText('Move X in mm');
    const done = screen.getByRole('button', { name: /^Done/ });
    return { liveValuesRef, onConfirm, x, done };
  }

  it('gives up a refused entry the gizmo has moved past, and keeps the drag', () => {
    const { liveValuesRef, onConfirm, x, done } = refusedMove();
    fireEvent.change(x, { target: { value: '1,234' } });
    fireEvent.blur(x);
    expect(screen.getByRole('alert')).toHaveTextContent('1.234 or 1234');
    act(() => {
      liveValuesRef.current?.({ x: 38, y: 0, z: 0 }, zero, {
        move: 1,
        rotate: 5
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Settle' }));
    expect(x).toHaveValue('40');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.focus(x);
    fireEvent.blur(x);
    fireEvent.click(done);
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(
      { translation: { x: 40, y: 0, z: 0 }, rotationDeg: zero },
      3
    );
  });

  it('opens closed Options on the entry that holds Done', () => {
    const { onConfirm, x } = refusedMove({ copy: true });
    fireEvent.change(x, { target: { value: '5mm' } });
    fireEvent.blur(x);
    const options = x.closest('details')!;
    expect(options.open).toBe(false);
    fireEvent.submit(screen.getByRole('form', { name: 'Move controls' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(options.open).toBe(true);
    expect(x).toHaveFocus();
  });

  it('builds no other number of copies than the one it refuses', () => {
    const { onConfirm, done } = refusedMove({ copy: true });
    const copies = screen.getByLabelText('Copies');
    // As typed: 6 is applied on the way to 60, which is over the limit.
    fireEvent.change(copies, { target: { value: '6' } });
    fireEvent.change(copies, { target: { value: '60' } });
    // Enter in the field would submit; it is kept from it, with the reason.
    expect(fireEvent.keyDown(copies, { key: 'Enter' })).toBe(false);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter 1 to 50.');
    fireEvent.click(done);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(copies).toHaveValue('60');
    // Given up, the count is the one it began at.
    fireEvent.keyDown(copies, { key: 'Escape' });
    expect(copies).toHaveValue('3');
    fireEvent.click(done);
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(
      { translation: zero, rotationDeg: zero },
      3
    );
  });

  it('keeps streamed values when a parent recreates unchanged committed props', () => {
    const liveValuesRef: LiveValues = { current: null };
    const props: ComponentProps<typeof MoveOverlay> = {
      bodyName: 'Box',
      targetBodyId: 'box',
      values: { translation: zero, rotationDeg: zero },
      units: 'mm',
      snap: { move: 1, rotate: 15 },
      onChange: vi.fn(),
      onConfirm: vi.fn(),
      onCancel: vi.fn(),
      liveValuesRef
    };
    const { rerender } = render(<MoveOverlay {...props} />);
    act(() => {
      liveValuesRef.current?.(
        { x: 5, y: 0, z: 0 },
        { x: 0, y: 0, z: 10 },
        { move: 5, rotate: 10 }
      );
    });
    rerender(
      <MoveOverlay
        {...props}
        values={{ translation: { ...zero }, rotationDeg: { ...zero } }}
        snap={{ move: 1, rotate: 15 }}
      />
    );
    expect(screen.getByLabelText('Move X in mm')).toHaveValue('5');
    expect(screen.getByLabelText('Rotate Z in degrees')).toHaveValue('10');
    // The arrow keys move by the streamed snap.
    fireEvent.keyDown(screen.getByLabelText('Move X in mm'), {
      key: 'ArrowUp'
    });
    expect(props.onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ translation: { x: 10, y: 0, z: 0 } })
    );
  });

  it.each<[string, Partial<ComponentProps<typeof MoveOverlay>>]>([
    [
      'translation',
      { values: { translation: { x: 12, y: 0, z: 0 }, rotationDeg: zero } }
    ],
    [
      'rotation',
      { values: { translation: zero, rotationDeg: { x: 0, y: 0, z: 20 } } }
    ],
    ['snap', { snap: { move: 2, rotate: 30 } }],
    ['target', { targetBodyId: 'other' }],
    ['units', { units: 'inch' }],
    ['target kind', { hideRotation: true }]
  ])(
    'reseeds streamed values when the committed %s changes',
    (_name, patch) => {
      const liveValuesRef: LiveValues = { current: null };
      const props: ComponentProps<typeof MoveOverlay> = {
        bodyName: 'Box',
        targetBodyId: 'box',
        values: { translation: zero, rotationDeg: zero },
        units: 'mm',
        snap: { move: 1, rotate: 15 },
        onChange: vi.fn(),
        onConfirm: vi.fn(),
        onCancel: vi.fn(),
        liveValuesRef
      };
      const { rerender } = render(<MoveOverlay {...props} />);
      act(() => {
        liveValuesRef.current?.({ x: 5, y: 0, z: 0 }, zero, {
          move: 5,
          rotate: 15
        });
      });
      rerender(<MoveOverlay {...props} {...patch} />);
      const unit = patch.units === 'inch' ? 'inch' : 'mm';
      expect(screen.getByLabelText(`Move X in ${unit}`)).toHaveValue(
        String(patch.values?.translation.x ?? 0)
      );
      // The arrow keys move by the snap in force.
      fireEvent.keyDown(screen.getByLabelText(`Move X in ${unit}`), {
        key: 'ArrowUp'
      });
      expect(props.onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          translation: {
            x: (patch.values?.translation.x ?? 0) + (patch.snap?.move ?? 1),
            y: 0,
            z: 0
          }
        })
      );
      if (patch.hideRotation) {
        expect(screen.queryByRole('group', { name: 'Rotation' })).toBeNull();
      } else {
        expect(screen.getByLabelText('Rotate Z in degrees')).toHaveValue(
          String(patch.values?.rotationDeg.z ?? 0)
        );
      }
    }
  );

  // The step, what the drag snaps to and how far it has gone are one line
  // in the bar: a second card over the model said the first two again.
  it('says the step, then the distance, with the live snap at the line’s end', () => {
    const liveValuesRef: LiveValues = { current: null };
    const { container, rerender } = render(
      <MoveOverlay
        bodyName="Box"
        values={{ translation: zero, rotationDeg: zero }}
        units="mm"
        snap={null}
        onChange={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
        liveValuesRef={liveValuesRef}
      />
    );
    expect(container.querySelector('.in-place-command-hint')).toHaveTextContent(
      'Box · drag the arrows or rings · Shift moves freely'
    );
    expect(container.querySelector('.in-place-command-note')).toBeNull();

    act(() => {
      liveValuesRef.current?.(
        { x: 5, y: 0, z: 0 },
        { ...zero, z: 30 },
        { move: 5, rotate: 15 }
      );
    });
    // On their way the numbers are drawn only: the line is a live region, and
    // a screen reader queued up every one a drag passed through.
    const hint = container.querySelector('.in-place-command-hint')!;
    expect(hint.querySelector('[aria-hidden="true"]')).toHaveTextContent(
      'X 5 mm · 30° about Z'
    );
    expect(hint.querySelector('.visually-hidden')).toHaveTextContent(
      'drag the arrows or rings · Shift moves freely'
    );
    expect(
      container.querySelector('.in-place-command-line .in-place-command-note')
    ).toHaveTextContent('Snaps 5 mm · 15°');
    expect(screen.getByLabelText<HTMLInputElement>('Move X in mm').value).toBe(
      '5'
    );
    // Let go: the distance it settled at is the line's text, said once.
    rerender(
      <MoveOverlay
        bodyName="Box"
        values={{
          translation: { x: 5, y: 0, z: 0 },
          rotationDeg: { ...zero, z: 30 }
        }}
        units="mm"
        snap={{ move: 5, rotate: 15 }}
        onChange={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
        liveValuesRef={liveValuesRef}
      />
    );
    expect(hint).toHaveTextContent(/^Box · X 5 mm · 30° about Z$/);
    expect(hint.querySelector('[aria-hidden="true"], .visually-hidden')).toBe(
      null
    );
  });

  it('holds Cancel and Done together, after everything else in the row', () => {
    const { container } = render(
      <MoveOverlay
        bodyName="Box"
        values={{ translation: zero, rotationDeg: zero }}
        units="mm"
        snap={null}
        onChange={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    const row = container.querySelector('.in-place-command-actions')!;
    expect(row.lastElementChild).toHaveClass('in-place-command-finish');
    expect(
      [...row.lastElementChild!.querySelectorAll('button')].map((button) =>
        button.textContent?.replace(/(Esc|Enter|⏎|↵)$/, '').trim()
      )
    ).toEqual(['Cancel', 'Done']);
  });

  // One Escape used to end the whole Move with its Options open.
  it('closes open Options on Escape, and only then lets it cancel', () => {
    const escaped = vi.fn();
    window.addEventListener('keydown', escaped);
    const { container } = render(
      <MoveOverlay
        bodyName="Box"
        values={{ translation: zero, rotationDeg: zero }}
        units="mm"
        snap={null}
        onChange={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    const details = container.querySelector('details')!;
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    const field = screen.getByLabelText('Move X in mm');
    field.focus();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')).toHaveFocus();
    expect(escaped).not.toHaveBeenCalled();
    act(() => {
      details.dispatchEvent(new Event('toggle'));
    });
    fireEvent.keyDown(details, { key: 'Escape' });
    expect(escaped).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', escaped);
  });

  // `hidden` lost to `.move-grid { display: grid }`, so a sketch move showed
  // rotation fields its commit then silently dropped.
  it('leaves rotation out of a sketch move entirely', () => {
    const liveValuesRef: LiveValues = { current: null };
    render(
      <>
        <MoveOverlay
          bodyName="Sketch 1"
          values={{ translation: zero, rotationDeg: zero }}
          units="mm"
          snap={null}
          hideRotation
          onChange={() => {}}
          onConfirm={() => {}}
          onCancel={() => {}}
          liveValuesRef={liveValuesRef}
        />
      </>
    );
    expect(screen.queryByRole('group', { name: 'Rotation' })).toBeNull();
    expect(screen.queryByLabelText('Rotate X in degrees')).toBeNull();
    expect(screen.getByRole('group', { name: 'Translation' })).toBeTruthy();
    expect(moveTitle()).toBe('Move');

    act(() => {
      liveValuesRef.current?.({ x: 5, y: 0, z: 0 }, zero, {
        move: 5,
        rotate: 15
      });
    });
    expect(document.querySelector('.in-place-command-note')).toHaveTextContent(
      /^Snaps 5 mm$/
    );
  });

  it('shows a body move its rotation fields', () => {
    render(
      <MoveOverlay
        bodyName="Box"
        values={{ translation: zero, rotationDeg: zero }}
        units="mm"
        snap={null}
        onChange={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    expect(screen.getByRole('group', { name: 'Rotation' })).toBeTruthy();
    // "Move", as the rail and the drawer call it: the card said "Move /
    // Rotate" (13 November review). Its hint names the rings instead.
    expect(moveTitle()).toBe('Move');
    expect(
      document.querySelector('.move-command .in-place-command-hint')
    ).toHaveTextContent('Box · drag the arrows or rings · Shift moves freely');
  });

  it('shows the state pill only once there is a move to preview', () => {
    const props = {
      bodyName: 'Box',
      units: 'mm',
      snap: null,
      onChange: () => {},
      onConfirm: () => {},
      onCancel: () => {}
    };
    const { rerender } = render(
      <MoveOverlay
        {...props}
        values={{ translation: zero, rotationDeg: zero }}
      />
    );
    const pill = document.querySelector(
      '.move-command .in-place-command-state'
    );
    expect(pill).toBeEmptyDOMElement();
    rerender(
      <MoveOverlay
        {...props}
        values={{ translation: { x: 4, y: 0, z: 0 }, rotationDeg: zero }}
      />
    );
    expect(pill).toHaveTextContent('Preview');
  });

  // U09: the gizmo is the Move, so its bar is the in-place Cancel / Done
  // pill and the exact numbers, name, body and copy sit behind Options.
  it('keeps every field behind the bar’s Options, closed at first', () => {
    const confirm = vi.fn();
    render(
      <MoveOverlay
        bodyName="Box"
        values={{ translation: { x: 4, y: 0, z: 0 }, rotationDeg: zero }}
        units="mm"
        snap={null}
        name="Move 1"
        onName={() => {}}
        targets={[
          { bodyId: 'a', name: 'Box' },
          { bodyId: 'b', name: 'Lid' }
        ]}
        targetBodyId="a"
        onTargetBody={() => {}}
        copy={false}
        onCopy={() => {}}
        onChange={() => {}}
        onConfirm={confirm}
        onCancel={() => {}}
      />
    );
    const options = screen
      .getByRole('form', { name: 'Move controls' })
      .querySelector('details.in-place-command-options')!;
    expect(options).not.toBeNull();
    expect((options as HTMLDetailsElement).open).toBe(false);
    for (const label of [
      'Name',
      'Body',
      'Move X in mm',
      'Move Y in mm',
      'Move Z in mm',
      'Rotate X in degrees',
      'Rotate Y in degrees',
      'Rotate Z in degrees',
      'Keep original'
    ]) {
      expect(options.contains(screen.getByLabelText(label))).toBe(true);
    }
    const summary = screen.getByLabelText('Move options');
    expect(summary.tagName).toBe('SUMMARY');
    // Named in words, as every other command's Options are.
    expect(summary).toHaveTextContent('Options');
    // Done submits the form, so Enter in a field still applies the Move.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('prints inch as in and drops float noise from live values', () => {
    const liveValuesRef: LiveValues = { current: null };
    const { container } = render(
      <>
        <MoveOverlay
          bodyName="Box"
          values={{ translation: zero, rotationDeg: zero }}
          units="inch"
          snap={null}
          onChange={() => {}}
          onConfirm={() => {}}
          onCancel={() => {}}
          liveValuesRef={liveValuesRef}
        />
      </>
    );
    act(() => {
      liveValuesRef.current?.(
        { x: 0.1 + 0.2, y: 0.3 - 0.1, z: 0 },
        { x: 0, y: 0, z: 0.1 * 3 },
        { move: 0.1, rotate: 0.1 }
      );
    });
    expect(container.querySelector('.in-place-command-note')).toHaveTextContent(
      'Snaps 0.1 in · 0.1°'
    );
    expect(
      [...container.querySelectorAll('.extrude-distance-input b')].map(
        (unit) => unit.textContent
      )
    ).toEqual(['in', 'in', 'in', '°', '°', '°']);
    expect(
      screen.getByLabelText<HTMLInputElement>('Move X in inch').value
    ).toBe('0.3');
    expect(
      screen.getByLabelText<HTMLInputElement>('Move Y in inch').value
    ).toBe('0.2');
    expect(
      screen.getByLabelText<HTMLInputElement>('Rotate Z in degrees').value
    ).toBe('0.3');
  });
});

describe('Move overlay entry', () => {
  it('keeps a typed minus sign instead of committing 0, so -5 moves by -5', () => {
    const changes: { x: number; y: number; z: number }[] = [];
    render(
      <MoveOverlay
        bodyName="Box"
        values={{ translation: zero, rotationDeg: zero }}
        units="mm"
        snap={null}
        onChange={(next) => changes.push(next.translation)}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    const field = screen.getByLabelText<HTMLInputElement>('Move X in mm');

    // A number input reads "" while it holds only "-".
    fireEvent.change(field, { target: { value: '' } });
    expect(changes).toEqual([]);

    fireEvent.change(field, { target: { value: '-5' } });
    expect(changes).toEqual([{ x: -5, y: 0, z: 0 }]);
  });

  it('holds Enter while a field is emptied, so it cannot apply the old value', () => {
    let confirmed = 0;
    render(
      <MoveOverlay
        bodyName="Box"
        values={{ translation: { x: 5, y: 0, z: 0 }, rotationDeg: zero }}
        units="mm"
        snap={null}
        onChange={() => {}}
        onConfirm={() => {
          confirmed += 1;
        }}
        onCancel={() => {}}
      />
    );
    const field = screen.getByLabelText<HTMLInputElement>('Move X in mm');
    fireEvent.change(field, { target: { value: '' } });

    // fireEvent returns false when a handler called preventDefault, which is
    // what stops the browser's implicit form submission on Enter.
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
    expect(confirmed).toBe(0);

    fireEvent.change(field, { target: { value: '0' } });
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(true);
  });
});

// `|| 0` cleaned float noise but also read NaN as 0, so an invalid coordinate
// showed as a plausible 0 and, since NaN !== 0, still enabled Apply.
describe('Move overlay invalid values', () => {
  it('shows a non-finite value as an empty field, never as 0', () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    try {
      render(
        <MoveOverlay
          bodyName="Box"
          values={{
            translation: { x: NaN, y: Infinity, z: -Infinity },
            rotationDeg: { x: NaN, y: 0, z: 0 }
          }}
          units="mm"
          snap={null}
          onChange={() => {}}
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      );
      for (const label of [
        'Move X in mm',
        'Move Y in mm',
        'Move Z in mm',
        'Rotate X in degrees'
      ]) {
        expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe('');
      }
      expect(
        screen.getByLabelText<HTMLInputElement>('Rotate Y in degrees').value
      ).toBe('0');
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it.each([NaN, Infinity, -Infinity])(
    'refuses Apply while a value is %s',
    (invalid) => {
      const onConfirm = vi.fn();
      render(
        <MoveOverlay
          bodyName="Box"
          values={{
            translation: { x: 5, y: invalid, z: 0 },
            rotationDeg: zero
          }}
          units="mm"
          snap={null}
          onChange={() => {}}
          onConfirm={onConfirm}
          onCancel={() => {}}
        />
      );
      expect(screen.getByRole('button', { name: 'Done' })).toBeDisabled();
      fireEvent.submit(screen.getByRole('form', { name: 'Move controls' }));
      expect(onConfirm).not.toHaveBeenCalled();
    }
  );

  it('lets a sketch move apply when only its hidden rotation is invalid', () => {
    const onConfirm = vi.fn();
    render(
      <MoveOverlay
        bodyName="Sketch 1"
        values={{
          translation: { x: 5, y: 0, z: 0 },
          rotationDeg: { x: NaN, y: 0, z: 0 }
        }}
        units="mm"
        snap={null}
        onChange={() => {}}
        onConfirm={onConfirm}
        onCancel={() => {}}
        hideRotation
      />
    );
    const apply = screen.getByRole('button', { name: 'Done' });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('blanks a live NaN and restores Apply once the value is finite', () => {
    const liveValuesRef: LiveValues = { current: null };
    render(
      <MoveOverlay
        bodyName="Box"
        values={{ translation: zero, rotationDeg: zero }}
        units="mm"
        snap={null}
        onChange={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
        liveValuesRef={liveValuesRef}
      />
    );
    const apply = screen.getByRole('button', { name: 'Done' });
    act(() => {
      liveValuesRef.current?.(
        { x: 5, y: 0, z: 0 },
        { x: 0, y: 0, z: NaN },
        { move: 5, rotate: 15 }
      );
    });
    expect(screen.getByLabelText<HTMLInputElement>('Move X in mm').value).toBe(
      '5'
    );
    expect(
      screen.getByLabelText<HTMLInputElement>('Rotate Z in degrees').value
    ).toBe('');
    expect(apply).toBeDisabled();

    act(() => {
      liveValuesRef.current?.({ x: 5, y: 0, z: 0 }, zero, {
        move: 5,
        rotate: 15
      });
    });
    expect(
      screen.getByLabelText<HTMLInputElement>('Rotate Z in degrees').value
    ).toBe('0');
    expect(apply).toBeEnabled();
  });

  it('still rounds sub-precision noise to 0', () => {
    render(
      <MoveOverlay
        bodyName="Box"
        values={{
          translation: { x: -0, y: -1e-10, z: 0 },
          rotationDeg: { x: -0, y: 0, z: 0 }
        }}
        units="mm"
        snap={null}
        onChange={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    for (const label of [
      'Move X in mm',
      'Move Y in mm',
      'Rotate X in degrees'
    ]) {
      expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe('0');
    }
  });
});
