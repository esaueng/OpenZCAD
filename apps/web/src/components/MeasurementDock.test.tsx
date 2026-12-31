import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { formatMeasurement, type Measurement } from '../lib/measurements';
import type {
  FormattedMeasureReading,
  MeasureSessionView
} from '../lib/measureReadings';
import { SheetHeadActionHost } from './compact/sheetHeadAction';
import { MEASUREMENT_UPDATING_MS, MeasurementDock } from './MeasurementDock';

function measurement(): Measurement {
  return {
    id: 'edge:b1/e1',
    kind: 'edge-length',
    label: 'Bracket · Edge 1',
    targets: [
      {
        bodyId: 'b1' as Measurement['targets'][number]['bodyId'],
        bodyName: 'Bracket',
        kind: 'edge',
        topologyId: 'edge:1',
        label: 'Bracket · Edge 1',
        semantic: 'edge-midpoint',
        quality: 'exact-analytic'
      }
    ],
    result: { value: 84, dimension: 'length' },
    quality: 'exact-kernel',
    status: 'current',
    sourceRevision: 3,
    sourceUnit: 'mm',
    visible: true
  };
}

function renderDock(
  overrides: Partial<Parameters<typeof MeasurementDock>[0]> = {},
  around: (dock: ReactElement) => ReactElement = (dock) => dock
) {
  const props: Parameters<typeof MeasurementDock>[0] = {
    measurements: [measurement()],
    formattedMeasurements: {
      'edge:b1/e1': formatMeasurement(measurement(), {
        unit: 'mm',
        precision: 2,
        radialDisplay: 'diameter'
      })
    },
    enabled: true,
    activeMeasurementId: null,
    display: { unit: 'mm', precision: 2, radialDisplay: 'diameter' },
    onUnit: vi.fn(),
    onPrecision: vi.fn(),
    onRadialDisplay: vi.fn(),
    onSelect: vi.fn(),
    onToggleVisibility: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onClear: vi.fn(),
    onCopy: vi.fn(),
    onExport: vi.fn(),
    ...overrides
  };
  return { ...render(around(<MeasurementDock {...props} />)), props };
}

describe('MeasurementDock on a page of the compact sheet', () => {
  it('gives its head to the sheet’s, and leads with the reading', () => {
    const host = document.createElement('span');
    document.body.append(host);
    const area = reading('parallel', 'Parallel distance', 5);
    try {
      const { container } = renderDock(
        {
          session: session({
            first: { label: 'Mounting Bracket · Top face' },
            readings: [area],
            primary: area
          })
        },
        (dock) => (
          <SheetHeadActionHost.Provider value={host}>
            {dock}
          </SheetHeadActionHost.Provider>
        )
      );
      // One "Measure", the sheet's; the unit stands beside its Close.
      expect(screen.queryByRole('heading', { name: 'Measure' })).toBeNull();
      expect(host).toContainElement(
        screen.getByRole('button', { name: 'Measurement settings' })
      );
      const live = screen.getByRole('region', { name: 'Reading' });
      const picks = screen.getByRole('group', { name: 'Picks' });
      expect(container).toContainElement(live);
      expect(
        live.compareDocumentPosition(picks) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      // What was picked first, whose it is after: cut short, the name that
      // tells two picks apart is the one left.
      expect(picks.querySelector('.measurement-pick-owner')).toHaveTextContent(
        'Mounting Bracket'
      );
      expect(picks.textContent).toMatch(/Top face.*Mounting Bracket/);
    } finally {
      host.remove();
    }
  });
});

describe('MeasurementDock', () => {
  it('reports the row under the pointer or focus, for its highlight (M13)', () => {
    const onHover = vi.fn();
    renderDock({ onHover });
    const row = document.querySelector<HTMLElement>('.measurement-row-main')!;
    const item = row.closest<HTMLElement>('[role="listitem"]')!;
    fireEvent.pointerEnter(item);
    expect(onHover).toHaveBeenLastCalledWith('edge:b1/e1');
    fireEvent.pointerLeave(item);
    expect(onHover).toHaveBeenLastCalledWith(null);
    fireEvent.focus(row);
    expect(onHover).toHaveBeenLastCalledWith('edge:b1/e1');
    // Tabbing to another action in the same row keeps it lit.
    const action = item.querySelectorAll('button')[1]!;
    fireEvent.blur(row, { relatedTarget: action });
    expect(onHover).toHaveBeenLastCalledWith('edge:b1/e1');
    fireEvent.blur(row, { relatedTarget: document.body });
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it('says a face it cannot measure is unavailable, with no number', () => {
    const entry: Measurement = {
      ...measurement(),
      quality: 'unavailable',
      status: 'stale'
    };
    renderDock({
      measurements: [entry],
      formattedMeasurements: {
        [entry.id]: formatMeasurement(entry, {
          unit: 'mm',
          precision: 2,
          radialDisplay: 'diameter'
        })
      }
    });
    const row = document.querySelector<HTMLElement>('.measurement-row-main')!;
    expect(row).toHaveTextContent(
      `${entry.label}staleUnavailableThis face can't be measured`
    );
  });

  it('asks for a pick before anything is picked, with no mode to choose', () => {
    renderDock();
    expect(
      screen.queryByRole('group', { name: 'Measurement type' })
    ).toBeNull();
    expect(
      screen.getByText(
        /Pick an edge, face, hole or body\. Pick a second to compare/
      )
    ).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Pick A empty')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Keep/ })).toBeNull();
  });

  it('leads a pick with its face or edge, so a cut drops only the body’s name', () => {
    renderDock({
      session: session({ first: { label: 'Mounting Bracket · Top face' } })
    });
    const picks = screen.getByRole('group', { name: 'Picks' });
    expect(
      picks.querySelector('[data-slot="A"] .measurement-pick-label')
    ).toHaveTextContent(/^Top face Mounting Bracket$/);
    // Said aloud and on hover it stays the whole name, body first.
    expect(
      screen.getByText('Pick A: Mounting Bracket · Top face')
    ).toBeInTheDocument();
  });

  it('shows two picks, the reading large, and every other reading to choose (A)', () => {
    const onChooseReading = vi.fn();
    const onKeep = vi.fn();
    const onClearPicks = vi.fn();
    const onCopy = vi.fn();
    const parallel = reading('parallel', 'Parallel distance', 5);
    const angle = reading('angle', 'Angle', 0);
    renderDock({
      session: session({
        first: { label: 'Top face' },
        second: { label: 'Bottom face' },
        readings: [parallel, angle],
        primary: parallel
      }),
      onChooseReading,
      onKeep,
      onClearPicks,
      onCopy
    });
    expect(screen.getByText('Pick A: Top face')).toBeInTheDocument();
    expect(screen.getByText('Pick B: Bottom face')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('5.00 mm');
    const others = screen.getByRole('group', { name: 'Other readings' });
    const choices = Array.from(others.querySelectorAll('button'));
    expect(
      choices.map((button) => button.getAttribute('aria-pressed'))
    ).toEqual(['true', 'false']);
    fireEvent.click(choices[1]!);
    expect(onChooseReading).toHaveBeenCalledWith('angle');
    fireEvent.click(screen.getByRole('button', { name: /^Keep/ }));
    expect(onKeep).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(onCopy).toHaveBeenCalledWith(parallel.measurement);
    fireEvent.click(screen.getByRole('button', { name: 'Clear picks' }));
    expect(onClearPicks).toHaveBeenCalledTimes(1);
  });

  it('says a reading’s name once over the figure, and its detail when it adds to it', () => {
    const plain = reading('parallel', 'Parallel distance', 5);
    const radial = reading('parallel', 'Parallel distance', 5);
    const detail = () =>
      document.querySelector('.measurement-live-detail')?.textContent ?? null;
    const shown = (primary: typeof plain, text: string) =>
      renderDock({
        session: session({
          first: { label: 'Top face' },
          second: { label: 'Bottom face' },
          readings: [primary],
          primary: {
            ...primary,
            formatted: { ...primary.formatted, detail: text }
          }
        })
      });
    const first = shown(plain, 'Parallel distance');
    expect(detail()).toBeNull();
    first.unmount();
    shown(radial, 'Parallel distance, radial difference');
    expect(detail()).toBe('Parallel distance, radial difference');
  });

  it('says why two picks read nothing', () => {
    renderDock({
      session: session({
        first: { label: 'Edge 1' },
        second: { label: 'Edge 2' },
        distanceRefusal: 'Endpoint needs a straight edge.'
      })
    });
    expect(screen.getByText('Endpoint needs a straight edge.')).toHaveAttribute(
      'aria-live',
      'polite'
    );
  });

  it('keeps the display and point settings behind one menu (M13)', () => {
    const onPointKind = vi.fn();
    renderDock({ onPointKind });
    expect(screen.queryByLabelText('Measurement units')).toBeNull();
    const toggle = screen.getByRole('button', {
      name: 'Measurement settings'
    });
    expect(toggle).toHaveTextContent('mm');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const kinds = screen.getByLabelText<HTMLSelectElement>('Distance points');
    expect([...kinds.options].map((option) => option.textContent)).toEqual([
      'Auto',
      'Endpoint',
      'Midpoint',
      'Center',
      'Centroid'
    ]);
    fireEvent.change(kinds, { target: { value: 'midpoint' } });
    expect(onPointKind).toHaveBeenLastCalledWith('midpoint');
  });

  it('marks saved rows updating and disables copies and CSV while analysis is pending', () => {
    vi.useFakeTimers();
    const { props, container } = renderDock({ geometryPending: true });
    // Held from the first frame, so no stale value can be copied out...
    expect(screen.getByRole('button', { name: 'Copy all' })).toBeDisabled();
    // ...but only marked once the update has taken visible time.
    expect(screen.queryByText('updating')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(MEASUREMENT_UPDATING_MS);
    });
    vi.useRealTimers();
    expect(screen.getByText('updating')).toBeVisible();
    expect(screen.getByText('Updating…')).toBeVisible();
    expect(container.querySelector('.measurement-row')).toHaveClass('stale');
    expect(screen.queryByText('84.00 mm')).toBeNull();
    for (const name of ['Copy Bracket · Edge 1', 'Copy all', 'CSV']) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(props.onCopy).not.toHaveBeenCalled();
    expect(props.onExport).not.toHaveBeenCalled();
    expect(props.measurements[0]!.status).toBe('current');
  });

  it('never flashes "Updating…" for an update that finishes at once', () => {
    vi.useFakeTimers();
    const { rerender, props, container } = renderDock();
    rerender(<MeasurementDock {...props} geometryPending />);
    act(() => {
      vi.advanceTimersByTime(MEASUREMENT_UPDATING_MS - 1);
    });
    expect(screen.queryByText('Updating…')).toBeNull();
    expect(container.querySelector('.measurement-dock')).toHaveAttribute(
      'data-busy',
      'quiet'
    );
    rerender(<MeasurementDock {...props} geometryPending={false} />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    vi.useRealTimers();
    expect(screen.queryByText('Updating…')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy all' })).toBeEnabled();
  });

  it('offers units, precision and radial display in its settings', () => {
    renderDock();
    fireEvent.click(
      screen.getByRole('button', { name: 'Measurement settings' })
    );
    expect(screen.getByLabelText('Measurement units')).toHaveValue('mm');
    // Named with its visible label, so "click Precision" reaches it.
    expect(screen.getByLabelText('Measurement precision')).toHaveValue('2');
    expect(screen.getByRole('button', { name: 'Diameter' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Radius' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('offers every precision a stored record can carry', () => {
    renderDock({
      display: { unit: 'mm', precision: 6, radialDisplay: 'diameter' }
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Measurement settings' })
    );
    const select = screen.getByLabelText<HTMLSelectElement>(
      'Measurement precision'
    );
    expect([...select.options].map((option) => option.value)).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6'
    ]);
    expect(select).toHaveValue('6');
  });

  it('cancels a row edit on Escape without ending Measure', () => {
    // The workspace's Escape ladder listens on window and closes Measure.
    const workspaceEscape = vi.fn();
    window.addEventListener('keydown', workspaceEscape);
    try {
      const { props, container } = renderDock();
      fireEvent.click(screen.getByLabelText('Edit Bracket · Edge 1'));
      const name = screen.getByLabelText('Name');
      fireEvent.change(name, { target: { value: 'Overall length' } });
      fireEvent.keyDown(name, { key: 'Escape' });

      expect(workspaceEscape).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('Name')).toBeNull();
      expect(props.onRename).not.toHaveBeenCalled();
      expect(container.querySelector('.measurement-dock')).not.toBeNull();
      // Focus goes back to the row it was editing, not to the body.
      expect(document.activeElement).toBe(
        screen.getByLabelText('Edit Bracket · Edge 1')
      );
    } finally {
      window.removeEventListener('keydown', workspaceEscape);
    }
  });

  it('hands focus back to the Measure toggle when it closes', () => {
    const toggle = document.createElement('button');
    toggle.setAttribute('aria-label', 'Measure');
    toggle.setAttribute('aria-pressed', 'true');
    document.body.append(toggle);
    try {
      const { unmount } = renderDock();
      screen.getByRole('button', { name: 'Measurement settings' }).focus();
      unmount();
      expect(document.activeElement).toBe(toggle);
    } finally {
      toggle.remove();
    }
  });

  it('leaves focus alone when it closes without holding it', () => {
    const toggle = document.createElement('button');
    toggle.setAttribute('aria-label', 'Measure');
    toggle.setAttribute('aria-pressed', 'true');
    const elsewhere = document.createElement('input');
    document.body.append(toggle, elsewhere);
    try {
      const { unmount } = renderDock();
      elsewhere.focus();
      unmount();
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      toggle.remove();
      elsewhere.remove();
    }
  });

  it('renders value provenance and row actions', () => {
    const { props } = renderDock();
    expect(screen.getByText('84.00 mm')).toBeInTheDocument();
    // An edge length carries no deflection parameter, so it reads Exact. It
    // used to read Kernel, sharing a tier with face areas that are not.
    expect(screen.getByText('Exact')).toBeInTheDocument();
    expect(screen.queryByText('Kernel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Hide Bracket · Edge 1'));
    fireEvent.click(screen.getByLabelText('Copy Bracket · Edge 1'));
    fireEvent.click(screen.getByLabelText('Delete Bracket · Edge 1'));
    expect(props.onToggleVisibility).toHaveBeenCalledWith('edge:b1/e1');
    expect(props.onCopy).toHaveBeenCalledWith(props.measurements[0]);
    expect(props.onDelete).toHaveBeenCalledWith('edge:b1/e1');
  });

  it('renames a row and records an inspection note', () => {
    const { props } = renderDock();
    fireEvent.click(screen.getByLabelText('Edit Bracket · Edge 1'));
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Overall length' }
    });
    fireEvent.change(screen.getByLabelText('Note'), {
      target: { value: 'Within tolerance' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(props.onRename).toHaveBeenCalledWith(
      'edge:b1/e1',
      'Overall length',
      'Within tolerance'
    );
  });

  it('cancels a rename on Escape without the key reaching the workspace', () => {
    // The workspace's Escape (a window listener) turned Measure off, which
    // unmounted the dock and the half-typed name with it.
    const workspace = vi.fn();
    window.addEventListener('keydown', workspace);
    try {
      const { props } = renderDock();
      fireEvent.click(screen.getByLabelText('Edit Bracket · Edge 1'));
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Overall' }
      });
      fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' });

      expect(workspace).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('Name')).toBeNull();
      expect(props.onRename).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', workspace);
    }
  });

  it('scrolls back to the reading when a new pick lands', () => {
    const { rerender, props, container } = renderDock();
    const body = container.querySelector<HTMLElement>(
      '.measurement-dock-body'
    )!;
    body.scrollTop = 120;
    expect(body.scrollTop).toBe(120);
    rerender(
      <MeasurementDock
        {...props}
        session={session({ first: { label: 'Edge 2' } })}
      />
    );
    expect(body.scrollTop).toBe(0);
  });

  it('names the first pick and waits for a second', () => {
    renderDock({
      session: session({ first: { label: 'Bracket · Hole center' } })
    });
    expect(
      screen.getByText('Pick A: Bracket · Hole center')
    ).toBeInTheDocument();
    expect(screen.getByText('Compare…')).toBeInTheDocument();
  });
});

function session(overrides: Partial<MeasureSessionView>): MeasureSessionView {
  return {
    first: null,
    second: null,
    readings: [],
    primary: null,
    distanceRefusal: null,
    ...overrides
  };
}

function reading(
  kind: FormattedMeasureReading['kind'],
  title: string,
  value: number
): FormattedMeasureReading {
  const base = measurement();
  const figure: Measurement = {
    ...base,
    id: `${kind}:1`,
    kind: kind === 'angle' ? 'angle' : 'parallel-distance',
    result: { value, dimension: kind === 'angle' ? 'angle' : 'length' }
  };
  return {
    kind,
    title,
    measurement: figure,
    formatted: formatMeasurement(figure, {
      unit: 'mm',
      precision: 2,
      radialDisplay: 'diameter'
    })
  };
}
