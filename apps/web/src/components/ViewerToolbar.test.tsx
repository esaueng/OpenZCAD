import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MULTI_SELECT_DESCRIPTION, ViewerToolbar } from './ViewerToolbar';
import { TOOLTIP_OPEN_DELAY_MS } from './Tooltip';
import { UNDO_FLOOR_TRIMMED_REASON } from '../lib/toasts';
import {
  SAVED_VIEWS_STORAGE_KEY,
  saveView,
  type SavedView
} from '../lib/savedViews';
import type { SectionOutlineState } from '../lib/sectionOutline';
import type { ViewerSettings } from '@openzcad/viewport';

/**
 * The section panel is where the two section pipelines are told apart. The
 * clipped preview is what a drag shows; the kernel's exact section is what
 * the DXF export writes, and the button that writes it is live only while
 * that is what is actually on screen.
 */

const settings: ViewerSettings = {
  showGrid: true,
  displayMode: 'shaded-edges',
  sectionView: { plane: 'XY', offset: 3 }
};

function renderToolbar(
  sectionOutline: SectionOutlineState,
  handlers: {
    onSectionCommit?: () => void;
    onExportSectionDxf?: () => void;
    onSectionOffset?: (offset: number) => void;
  } = {}
) {
  const noop = () => undefined;
  render(
    <ViewerToolbar
      settings={settings}
      projection="perspective"
      canUndo={false}
      canRedo={false}
      sectionRange={{ min: 0, max: 6 }}
      onUndo={noop}
      onRedo={noop}
      onToggleGrid={noop}
      onFit={noop}
      onView={noop}
      onDisplayMode={noop}
      onToggleXray={noop}
      onToggleProjection={noop}
      onToggleSection={noop}
      onSectionPlane={noop}
      onSectionOffset={handlers.onSectionOffset ?? noop}
      onSectionCommit={handlers.onSectionCommit ?? noop}
      onExportSectionDxf={handlers.onExportSectionDxf ?? noop}
      sectionOutline={sectionOutline}
      units="mm"
    />
  );
}

describe('the viewer bar as one tab stop', () => {
  const stops = () =>
    screen
      .getAllByRole('button')
      .filter((button) => button.getAttribute('tabindex') === '0')
      .map((button) => button.getAttribute('aria-label'));

  it('leaves one stop, on the first control that acts', () => {
    renderToolbar({ kind: 'clipping' });
    // Undo and Redo are greyed (nothing to undo): the bar is entered on Fit.
    expect(stops()).toEqual([expect.stringMatching(/^Fit view/)]);
  });

  it('reaches greyed Undo with the arrows, where its reason is read', () => {
    renderToolbar({ kind: 'clipping' });
    const undo = screen.getByRole('button', { name: 'Undo' });
    // Greyed by aria: a disabled button could not take the keyboard.
    expect(undo).not.toBeDisabled();
    expect(undo).toHaveAttribute('aria-disabled', 'true');
    const fit = screen.getByRole('button', { name: /^Fit view/ });
    fit.focus();
    fireEvent.keyDown(fit, { key: 'Home' });
    expect(undo).toHaveFocus();
    expect(stops()).toEqual(['Undo']);
  });

  it('refuses the press of a greyed Undo or Redo', () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const noop = () => undefined;
    render(
      <ViewerToolbar
        settings={settings}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={{ min: 0, max: 6 }}
        onUndo={onUndo}
        onRedo={onRedo}
        onToggleGrid={noop}
        onFit={noop}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(onUndo).not.toHaveBeenCalled();
    expect(onRedo).not.toHaveBeenCalled();
  });

  it('keeps the section controls it opens in the tab order', () => {
    renderToolbar({ kind: 'clipping' });
    // The panel's own controls are not the bar's stops.
    expect(screen.getByLabelText('Cut position')).not.toHaveAttribute(
      'tabindex'
    );
  });
});

describe('the section panel', () => {
  it('names the clipped preview and refuses to export it', () => {
    renderToolbar({ kind: 'clipping' });
    expect(screen.getByText('Preview')).toBeTruthy();
    expect(
      screen.getByText(/Release the slider for the exact section/)
    ).toBeTruthy();
    expect(screen.getByLabelText('Export the section as DXF')).toHaveProperty(
      'disabled',
      true
    );
  });

  it('names the exact section, shows its area, and exports it', () => {
    const onExportSectionDxf = vi.fn();
    renderToolbar(
      {
        kind: 'exact',
        regions: [],
        area: 187.4538,
        boundary: 'exact',
        missed: 0,
        unsectioned: 0
      },
      { onExportSectionDxf }
    );
    expect(screen.getByText('Exact')).toBeTruthy();
    expect(screen.getByText('187.45 mm² of material')).toBeTruthy();
    const button = screen.getByLabelText('Export the section as DXF');
    expect(button).toHaveProperty('disabled', false);
    fireEvent.click(button);
    expect(onExportSectionDxf).toHaveBeenCalledOnce();
  });

  it('names a chorded section approximate, quotes no tolerance, and still exports it', () => {
    const onExportSectionDxf = vi.fn();
    renderToolbar(
      {
        kind: 'exact',
        regions: [],
        area: 3143.5421,
        boundary: 'approximate',
        missed: 0,
        unsectioned: 0
      },
      { onExportSectionDxf }
    );
    // UX-013: two holes cut into 64-sided polygons were labelled Exact.
    expect(screen.queryByText('Exact')).toBeNull();
    expect(screen.getByText('Approximate')).toBeTruthy();
    expect(screen.getByText('About 3143.54 mm² of material')).toBeTruthy();
    expect(
      screen.getByText('Curved edges are cut as straight segments.')
    ).toBeTruthy();
    const button = screen.getByLabelText('Export the section as DXF');
    expect(button).toHaveProperty('disabled', false);
    fireEvent.click(button);
    expect(onExportSectionDxf).toHaveBeenCalledOnce();
  });

  it('still exports when the plane merely misses a body', () => {
    renderToolbar({
      kind: 'exact',
      regions: [],
      area: 540,
      boundary: 'exact',
      missed: 1,
      unsectioned: 0
    });
    expect(screen.getByText('540 mm² of material')).toBeTruthy();
    expect(screen.getByText('1 body is not cut here.')).toBeTruthy();
    // The exporter treats a plane that misses a body as an ordinary section,
    // so the drawing is complete and the button stays live.
    expect(screen.getByLabelText('Export the section as DXF')).toHaveProperty(
      'disabled',
      false
    );
  });

  it('shuts the export when a body the plane cuts has no exact section', () => {
    const onExportSectionDxf = vi.fn();
    renderToolbar(
      {
        kind: 'exact',
        regions: [],
        area: 540,
        boundary: 'exact',
        missed: 0,
        unsectioned: 1
      },
      { onExportSectionDxf }
    );
    // The kernel section IS on screen for the body that came out exact, so
    // the rail still names it; the drawing would be missing the other body's
    // material, and `exportSectionDxf` refuses rather than dropping it.
    expect(screen.getByText('Partial')).toBeTruthy();
    expect(screen.getByText('540 mm² of material')).toBeTruthy();
    expect(
      screen.getByText(
        '1 body has no exact section, so there is no drawing to export.'
      )
    ).toBeTruthy();
    const button = screen.getByLabelText('Export the section as DXF');
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
    expect(onExportSectionDxf).not.toHaveBeenCalled();
  });

  it('shows a refusal in full and keeps the export shut', () => {
    renderToolbar({
      kind: 'refused',
      detail: 'The section plane does not pass through this body.'
    });
    expect(screen.getByText('Preview')).toBeTruthy();
    expect(
      screen.getByText('The section plane does not pass through this body.')
    ).toBeTruthy();
    expect(screen.getByLabelText('Export the section as DXF')).toHaveProperty(
      'disabled',
      true
    );
  });

  it('asks for the exact cut when the slider is released, not while dragging', () => {
    const onSectionCommit = vi.fn();
    const onSectionOffset = vi.fn();
    renderToolbar({ kind: 'clipping' }, { onSectionCommit, onSectionOffset });
    const slider = screen.getByRole('slider');
    fireEvent.change(slider, { target: { value: '4' } });
    expect(onSectionCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    // The release lands the last drag position before it commits it.
    expect(onSectionOffset).toHaveBeenCalledWith(4);
    expect(onSectionOffset.mock.invocationCallOrder[0]).toBeLessThan(
      onSectionCommit.mock.invocationCallOrder[0]!
    );
    expect(onSectionCommit).toHaveBeenCalledOnce();
    fireEvent.change(slider, { target: { value: '5' } });
    fireEvent.keyUp(slider, { key: 'ArrowRight' });
    expect(onSectionCommit).toHaveBeenCalledTimes(2);
    fireEvent.blur(slider);
    expect(onSectionCommit).toHaveBeenCalledTimes(2);
  });
});

describe('Measure on the viewer bar', () => {
  // F13: Measure was on View mode's rail only, so Build had no way to it.
  function renderWithMeasure(
    measuring: boolean,
    onMeasure?: (next: boolean) => void
  ) {
    const noop = () => undefined;
    render(
      <ViewerToolbar
        settings={{ ...settings, sectionView: undefined }}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={null}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        measuring={measuring}
        {...(onMeasure ? { onMeasure } : {})}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
      />
    );
  }

  it('toggles Measure and shows whether it is on', () => {
    const onMeasure = vi.fn();
    renderWithMeasure(false, onMeasure);
    const button = screen.getByRole('button', { name: 'Measure' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    expect(onMeasure).toHaveBeenCalledWith(true);
  });

  it('reads pressed while measuring and switches it off', () => {
    const onMeasure = vi.fn();
    renderWithMeasure(true, onMeasure);
    const button = screen.getByRole('button', { name: 'Measure' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button);
    expect(onMeasure).toHaveBeenCalledWith(false);
  });

  it('draws no ruler without a handler', () => {
    renderWithMeasure(false);
    expect(screen.queryByRole('button', { name: 'Measure' })).toBeNull();
  });
});

describe('Section with nothing to cut', () => {
  // I49: Section switched on in an empty project, showed no controls, and
  // the cut then carried into the next mode with nothing to say it was on.
  it('stays off and says why', () => {
    const noop = () => undefined;
    const onToggleSection = vi.fn();
    render(
      <ViewerToolbar
        settings={{ ...settings, sectionView: undefined }}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={null}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={onToggleSection}
        nothingToSection
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
      />
    );
    const button = screen.getByRole('button', {
      name: /^Section view — now: Off$/
    });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(onToggleSection).not.toHaveBeenCalled();
  });
});

describe('Orbit mode on the viewer bar', () => {
  function renderWithOrbit(
    orbitMode: ViewerSettings['orbitMode'],
    onToggleOrbitMode?: () => void
  ) {
    const noop = () => undefined;
    render(
      <ViewerToolbar
        settings={{
          ...settings,
          sectionView: undefined,
          ...(orbitMode ? { orbitMode } : {})
        }}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={null}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        {...(onToggleOrbitMode ? { onToggleOrbitMode } : {})}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
      />
    );
  }

  it('reads pressed in turntable mode, names the mode and its key, and toggles', () => {
    const onToggleOrbitMode = vi.fn();
    renderWithOrbit('turntable', onToggleOrbitMode);
    const button = screen.getByRole('button', { name: /^Turntable orbit/ });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe(
      'Turntable orbit (Shift+O) — now: Turntable'
    );
    fireEvent.click(button);
    expect(onToggleOrbitMode).toHaveBeenCalledTimes(1);
  });

  it('reads free when the view carries no orbit mode', () => {
    renderWithOrbit(undefined, vi.fn());
    const button = screen.getByRole('button', { name: /^Turntable orbit/ });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.getAttribute('aria-label')).toMatch(/now: Free$/);
  });

  it('draws no orbit button without a handler', () => {
    renderWithOrbit('free');
    expect(
      screen.queryByRole('button', { name: /^Turntable orbit/ })
    ).toBeNull();
  });
});

describe('Undo at the oldest kept step', () => {
  // The history drops its oldest steps past its limits. That used to be a
  // toast that never left the screen; now the spent Undo button says it, and
  // only when someone reaches for it.
  function undoHelp(
    canUndo: boolean,
    undoFloorTrimmed: boolean,
    elsewhere: { undo?: string; redo?: string } = {},
    button: 'Undo' | 'Redo' = 'Undo'
  ) {
    vi.useFakeTimers();
    const noop = () => undefined;
    try {
      const view = render(
        <ViewerToolbar
          settings={{ ...settings, sectionView: undefined }}
          projection="perspective"
          canUndo={canUndo}
          undoFloorTrimmed={undoFloorTrimmed}
          undoElsewhere={elsewhere.undo ?? null}
          redoElsewhere={elsewhere.redo ?? null}
          canRedo={false}
          sectionRange={null}
          onUndo={noop}
          onRedo={noop}
          onToggleGrid={noop}
          onFit={noop}
          onView={noop}
          onDisplayMode={noop}
          onToggleXray={noop}
          onToggleProjection={noop}
          onToggleSection={noop}
          onSectionPlane={noop}
          onSectionOffset={noop}
          onSectionCommit={noop}
          onExportSectionDxf={noop}
          sectionOutline={{ kind: 'clipping' }}
          units="mm"
        />
      );
      fireEvent.pointerEnter(screen.getByRole('button', { name: button }));
      act(() => {
        vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS);
      });
      const help = screen.getByRole('tooltip').textContent ?? '';
      view.unmount();
      return help;
    } finally {
      vi.useRealTimers();
    }
  }

  it('says older steps were not kept once undo reaches a trimmed floor', () => {
    expect(undoHelp(false, true)).toContain(UNDO_FLOOR_TRIMMED_REASON);
  });

  it('keeps the plain label while undo is live or nothing was ever dropped', () => {
    expect(undoHelp(true, true)).not.toContain(UNDO_FLOOR_TRIMMED_REASON);
    expect(undoHelp(false, false)).not.toContain(UNDO_FLOOR_TRIMMED_REASON);
  });

  it("names another workspace's step that is ahead in the history (#2114)", () => {
    const undo = "Undo the drawing's Update drawing in Draw first";
    const redo = "Redo the drawing's Update drawing in Draw first";
    expect(undoHelp(false, false, { undo })).toContain(undo);
    expect(undoHelp(false, false, { undo })).not.toContain('Nothing to undo');
    expect(undoHelp(false, false, { redo }, 'Redo')).toContain(redo);
    expect(undoHelp(false, false, {}, 'Redo')).toContain('Nothing to redo');
    // A live Undo keeps its plain label.
    expect(undoHelp(true, false, { undo })).not.toContain(undo);
  });
});

describe('the section button and its panel', () => {
  // 4.1 / 1.2 (UI polish pass, 4 Oct 2026): the button cycled XY → XZ →
  // YZ → off, Escape put nothing away, and the section panel and the views
  // flyout could both be open, one drawn across the other.
  function renderSection(
    sectionView: ViewerSettings['sectionView'],
    handlers: {
      onToggleSection?: () => void;
      onSectionPlane?: (plane: 'XY' | 'XZ' | 'YZ') => void;
      sectionPanelOpen?: boolean;
      onSectionPanelOpenChange?: (open: boolean) => void;
      onSectionPick?: () => void;
      sectionPicking?: boolean;
    } = {}
  ) {
    const noop = () => undefined;
    const props = {
      projection: 'perspective' as const,
      canUndo: false,
      canRedo: false,
      sectionRange: sectionView ? { min: 0, max: 6 } : null,
      onUndo: noop,
      onRedo: noop,
      onToggleGrid: noop,
      onFit: noop,
      onView: noop,
      onDisplayMode: noop,
      onToggleXray: noop,
      onToggleProjection: noop,
      onToggleSection: handlers.onToggleSection ?? noop,
      onSectionPlane: handlers.onSectionPlane ?? noop,
      onSectionOffset: noop,
      onSectionCommit: noop,
      onExportSectionDxf: noop,
      sectionOutline: { kind: 'clipping' } as const,
      units: 'mm',
      ...(handlers.sectionPanelOpen !== undefined
        ? { sectionPanelOpen: handlers.sectionPanelOpen }
        : {}),
      ...(handlers.onSectionPanelOpenChange
        ? { onSectionPanelOpenChange: handlers.onSectionPanelOpenChange }
        : {}),
      ...(handlers.onSectionPick
        ? {
            onSectionPick: handlers.onSectionPick,
            sectionPicking: handlers.sectionPicking === true
          }
        : {})
    };
    const view = render(
      <ViewerToolbar
        settings={{
          ...settings,
          ...(sectionView ? { sectionView } : { sectionView: undefined })
        }}
        {...props}
      />
    );
    return {
      rerender(
        next: ViewerSettings['sectionView'],
        key?: string,
        range: { min: number; max: number } | null = next
          ? { min: 0, max: 6 }
          : null
      ) {
        view.rerender(
          <ViewerToolbar
            {...(key ? { key } : {})}
            settings={{
              ...settings,
              ...(next ? { sectionView: next } : { sectionView: undefined })
            }}
            {...props}
            sectionRange={range}
          />
        );
      }
    };
  }
  const sectionButton = () =>
    screen.getByRole('button', { name: /^Section view/ });
  const panel = () => document.querySelector('.rail-section-panel');

  it('switches on with the button, then only shows and hides the panel', () => {
    const onToggleSection = vi.fn();
    const view = renderSection(undefined, { onToggleSection });
    expect(sectionButton().getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(sectionButton());
    expect(onToggleSection).toHaveBeenCalledOnce();

    view.rerender({ plane: 'XY', offset: 3 });
    expect(sectionButton().getAttribute('aria-pressed')).toBe('true');
    expect(panel()).not.toBeNull();
    // Putting the controls away never ends the cut.
    fireEvent.click(sectionButton());
    expect(panel()).toBeNull();
    expect(sectionButton().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(sectionButton());
    expect(panel()).not.toBeNull();
    expect(onToggleSection).toHaveBeenCalledOnce();
  });

  it('chooses the plane inside the panel', () => {
    const onSectionPlane = vi.fn();
    renderSection({ plane: 'XY', offset: 3 }, { onSectionPlane });
    const planes = screen.getByRole('group', { name: 'Section plane' });
    expect(
      [...planes.querySelectorAll('button')].map((button) => [
        button.textContent,
        button.getAttribute('aria-pressed')
      ])
    ).toEqual([
      ['TopXY', 'true'],
      ['FrontXZ', 'false'],
      ['RightYZ', 'false']
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Right (YZ plane)' }));
    expect(onSectionPlane).toHaveBeenCalledWith('YZ');
    // The plane already cutting is not re-requested (it would re-centre).
    fireEvent.click(screen.getByRole('button', { name: 'Top (XY plane)' }));
    expect(onSectionPlane).toHaveBeenCalledOnce();
  });

  it('puts the panel away on Escape, leaving the cut on', () => {
    const onToggleSection = vi.fn();
    renderSection({ plane: 'XY', offset: 3 }, { onToggleSection });
    // A press on the panel, with nothing focused after it (Safari does not
    // focus a clicked button), is enough for Escape to belong to the panel.
    const plane = screen.getByRole('button', { name: 'Front (XZ plane)' });
    fireEvent.pointerDown(plane);
    fireEvent.click(plane);
    expect(document.activeElement).toBe(document.body);
    expect(panel()).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(panel()).toBeNull();
    expect(sectionButton().getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(sectionButton());
    // The next press brings the panel back rather than switching off.
    fireEvent.click(sectionButton());
    expect(panel()).not.toBeNull();
    expect(onToggleSection).not.toHaveBeenCalled();
  });

  it('cancels an armed face pick on Escape before putting the panel away', () => {
    const onSectionPick = vi.fn();
    renderSection(
      { plane: 'XY', offset: 3 },
      { onSectionPick, sectionPicking: true }
    );
    const pick = screen.getByRole('button', {
      name: 'Pick a face or plane to cut on'
    });
    expect(pick.getAttribute('aria-pressed')).toBe('true');
    pick.focus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onSectionPick).toHaveBeenCalledOnce();
    expect(panel()).not.toBeNull();
  });

  it('closes only the controls and reopens the same cut, position and direction', () => {
    const onToggleSection = vi.fn();
    renderSection(
      { plane: 'YZ', offset: 4.25, flipped: true },
      { onToggleSection }
    );
    expect(screen.getByLabelText('Cut position')).toHaveValue('4.25');
    expect(screen.getByLabelText('Flip cut direction')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    fireEvent.click(sectionButton());
    expect(panel()).toBeNull();
    expect(sectionButton()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(sectionButton());
    expect(screen.getByLabelText('Cut position')).toHaveValue('4.25');
    expect(screen.getByLabelText('Flip cut direction')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByLabelText('Right (YZ plane)')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(onToggleSection).not.toHaveBeenCalled();
  });

  it('switches the cut off from inside the panel and keeps the panel up', () => {
    const onToggleSection = vi.fn();
    const onSectionPlane = vi.fn();
    const view = renderSection(
      { plane: 'XZ', offset: 3 },
      { onToggleSection, onSectionPlane }
    );
    const cut = () => screen.getByRole('switch', { name: 'Section cut' });
    expect(cut()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(cut());
    expect(onToggleSection).toHaveBeenCalledOnce();
    view.rerender(undefined);
    // Off, the panel stays on the last cut with its position put away.
    expect(panel()).not.toBeNull();
    expect(cut()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByLabelText('Cut position')).toBeDisabled();
    expect(screen.getByText('Off')).toBeTruthy();
    // The switch, or the last cut's own plane, brings it back.
    fireEvent.click(cut());
    expect(onToggleSection).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Front (XZ plane)' }));
    expect(onToggleSection).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: 'Right (YZ plane)' }));
    expect(onSectionPlane).toHaveBeenCalledWith('YZ');
    // The section button puts the panel away without switching anything.
    fireEvent.click(sectionButton());
    expect(panel()).toBeNull();
    expect(onToggleSection).toHaveBeenCalledTimes(3);
  });

  it('rescales the held-off panel when the stored unit changes (I03)', () => {
    const noop = () => undefined;
    const props = {
      projection: 'perspective' as const,
      canUndo: false,
      canRedo: false,
      onUndo: noop,
      onRedo: noop,
      onToggleGrid: noop,
      onFit: noop,
      onView: noop,
      onDisplayMode: noop,
      onToggleXray: noop,
      onToggleProjection: noop,
      onToggleSection: noop,
      onSectionPlane: noop,
      onSectionOffset: noop,
      onSectionCommit: noop,
      onExportSectionDxf: noop,
      sectionOutline: { kind: 'clipping' } as const
    };
    const view = render(
      <ViewerToolbar
        {...props}
        settings={{ ...settings, sectionView: { plane: 'XZ', offset: 12.7 } }}
        sectionRange={{ min: 0, max: 40 }}
        units="mm"
      />
    );
    fireEvent.click(screen.getByRole('switch', { name: 'Section cut' }));
    const off = (units: string) =>
      view.rerender(
        <ViewerToolbar
          {...props}
          settings={{ ...settings, sectionView: undefined }}
          sectionRange={null}
          units={units}
        />
      );
    off('mm');
    expect(screen.getByLabelText('Cut position')).toHaveValue('12.7');
    // Converted to inches with the cut off and its panel up.
    off('inch');
    expect(screen.getByLabelText('Cut position')).toHaveValue('0.5');
    const slider = screen.getByLabelText('Section plane offset');
    expect(Number(slider.getAttribute('max'))).toBeCloseTo(40 / 25.4, 12);
    expect(slider.getAttribute('aria-valuetext')).toBe('0.5 inch');
    // Undo.
    off('mm');
    expect(screen.getByLabelText('Cut position')).toHaveValue('12.7');
    expect(Number(slider.getAttribute('max'))).toBeCloseTo(40, 9);
  });

  it('does not carry a held-off panel into another project', () => {
    // ViewerShell keys the bar by project: the last cut belongs to the
    // project it was made in.
    const view = renderSection({ plane: 'XZ', offset: 3 });
    fireEvent.click(screen.getByRole('switch', { name: 'Section cut' }));
    view.rerender(undefined);
    expect(panel()).not.toBeNull();
    view.rerender(undefined, 'another-project');
    expect(panel()).toBeNull();
  });

  it('puts no stale controls up while the model has no bounds', () => {
    // The last body hidden or deleted with the cut on: no range to cut in.
    const view = renderSection({ plane: 'XY', offset: 3 });
    expect(panel()).not.toBeNull();
    view.rerender({ plane: 'XY', offset: 3 }, undefined, null);
    expect(panel()).toBeNull();
    expect(sectionButton()).toHaveAttribute('aria-pressed', 'true');
    expect(sectionButton()).toHaveAttribute('aria-expanded', 'false');
  });

  it('turns off a cut that has no bounds to show its panel against', () => {
    // With no panel there is no switch, so the button must still end it.
    const onToggleSection = vi.fn();
    const view = renderSection({ plane: 'XY', offset: 3 }, { onToggleSection });
    view.rerender({ plane: 'XY', offset: 3 }, undefined, null);
    fireEvent.click(sectionButton());
    expect(onToggleSection).toHaveBeenCalledOnce();
  });

  it('takes the panel down when the cut is switched off elsewhere', () => {
    const view = renderSection({ plane: 'XY', offset: 3 });
    expect(panel()).not.toBeNull();
    // The button names the controls it shows (#2630).
    expect(sectionButton()).toHaveAttribute('aria-controls', panel()?.id);
    view.rerender(undefined);
    expect(panel()).toBeNull();
    expect(sectionButton()).not.toHaveAttribute('aria-controls');
  });

  it('leaves hidden controls hidden when the bar mounts again', () => {
    // The workspace owns the choice: the bar remounts with the workspace
    // mode and the dock layout, and a panel put away came straight back.
    const onSectionPanelOpenChange = vi.fn();
    renderSection(
      { plane: 'XY', offset: 3 },
      { sectionPanelOpen: true, onSectionPanelOpenChange }
    );
    fireEvent.click(sectionButton());
    expect(onSectionPanelOpenChange).toHaveBeenCalledWith(false);
    cleanup();
    renderSection(
      { plane: 'XY', offset: 3 },
      { sectionPanelOpen: false, onSectionPanelOpenChange }
    );
    expect(panel()).toBeNull();
    expect(sectionButton()).toHaveAttribute('aria-pressed', 'true');
    expect(sectionButton()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(sectionButton());
    expect(onSectionPanelOpenChange).toHaveBeenLastCalledWith(true);
  });

  it('leaves Escape to the workspace while the user is elsewhere', () => {
    renderSection({ plane: 'XY', offset: 3 });
    // Pressed on the panel, then moved on to a field: Escape is the field's.
    fireEvent.pointerDown(
      screen.getByRole('button', { name: 'Front (XZ plane)' })
    );
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    elsewhere.focus();
    fireEvent.keyDown(elsewhere, { key: 'Escape' });
    expect(panel()).not.toBeNull();
    // Pressed on the canvas: Escape clears the pick, not the panel.
    fireEvent.pointerDown(elsewhere);
    elsewhere.blur();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(panel()).not.toBeNull();
    elsewhere.remove();
  });

  it('keeps one rail popover open at a time', () => {
    renderSection({ plane: 'XY', offset: 3 });
    const views = screen.getByRole('button', { name: 'Standard views' });
    expect(panel()).not.toBeNull();
    fireEvent.click(views);
    expect(views.getAttribute('aria-expanded')).toBe('true');
    expect(panel()).toBeNull();
    // The cut is still on; reopening its panel puts the views away.
    expect(sectionButton().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(sectionButton());
    expect(panel()).not.toBeNull();
    expect(views.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens its panel, and closes the views, when the cut comes on', () => {
    const view = renderSection(undefined);
    const views = screen.getByRole('button', { name: 'Standard views' });
    fireEvent.click(views);
    expect(views.getAttribute('aria-expanded')).toBe('true');
    // From the palette as much as from the button.
    view.rerender({ plane: 'XZ', offset: 1 });
    expect(panel()).not.toBeNull();
    expect(views.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('the standard views flyout', () => {
  it('lists saved views under the tiles: go to one, delete one, save another (ZC-115)', () => {
    localStorage.clear();
    const noop = () => undefined;
    const pose = {
      camera: {
        position: [1, 2, 3] as [number, number, number],
        target: [0, 0, 0] as [number, number, number],
        orthographicZoom: 1
      },
      projection: 'perspective' as const,
      displayMode: 'shaded' as const
    };
    saveView('proj_toolbar', pose, { id: 'a' });
    saveView('proj_toolbar', pose, { id: 'b' });
    const onApply = vi.fn();
    const onStatus = vi.fn();
    const capture = vi.fn(() => pose);
    render(
      <ViewerToolbar
        settings={{ ...settings, sectionView: undefined }}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={null}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
        savedViews={{
          projectId: 'proj_toolbar',
          units: 'mm',
          capture,
          onApply,
          onStatus
        }}
      />
    );
    const trigger = screen.getByRole('button', { name: 'Standard views' });
    fireEvent.click(trigger);
    const saved = () =>
      within(screen.getByRole('group', { name: 'Saved views' }));
    fireEvent.click(saved().getByRole('button', { name: 'Delete View 2' }));
    expect(onStatus).toHaveBeenLastCalledWith('Deleted View 2.');
    expect(saved().queryByRole('button', { name: 'Go to View 2' })).toBeNull();
    fireEvent.click(saved().getByRole('button', { name: /Save view/ }));
    expect(capture).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenLastCalledWith(
      'Saved View 2 · type a name, or Enter to keep it.'
    );
    // I54: the new view is named in place, and the keys typed into the name
    // never reach the workspace's shortcuts.
    const name = saved().getByRole('textbox', { name: 'Name View 2' });
    expect(document.activeElement).toBe(name);
    const shortcut = vi.fn();
    window.addEventListener('keydown', shortcut);
    fireEvent.change(name, { target: { value: 'Bolt side' } });
    fireEvent.keyDown(name, { key: 's' });
    expect(shortcut).not.toHaveBeenCalled();
    window.removeEventListener('keydown', shortcut);
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(onStatus).toHaveBeenLastCalledWith('Renamed View 2 to Bolt side.');
    const renamed = saved().getByRole('button', { name: 'Go to Bolt side' });
    // Named from the keyboard, the keyboard stays on the row.
    expect(document.activeElement).toBe(renamed);
    // Escape puts a rename away unchanged and leaves the flyout open.
    fireEvent.doubleClick(renamed);
    const again = saved().getByRole('textbox', { name: 'Name Bolt side' });
    fireEvent.change(again, { target: { value: 'Discarded' } });
    fireEvent.keyDown(again, { key: 'Escape' });
    fireEvent.blur(again);
    expect(onStatus).toHaveBeenLastCalledWith('Renamed View 2 to Bolt side.');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(
      saved().getByRole('button', { name: 'Go to Bolt side' })
    );
    // Going to a view closes the panel and returns the keyboard.
    fireEvent.click(saved().getByRole('button', { name: 'Go to View 1' }));
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a', name: 'View 1' })
    );
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(trigger);
    localStorage.clear();
  });

  it('saves a view in the project unit and applies one saved in another unit rescaled (I03)', () => {
    const noop = () => undefined;
    const pose = {
      camera: {
        position: [254, 0, 0] as [number, number, number],
        target: [25.4, 0, 0] as [number, number, number],
        orthographicZoom: 1
      },
      projection: 'perspective' as const,
      displayMode: 'shaded' as const,
      sectionView: { plane: 'XY' as const, offset: 12.7 }
    };
    // Saved before the project was converted to inches.
    saveView('proj_units', { ...pose, units: 'mm' }, { id: 'a' });
    const onApply = vi.fn();
    const capture = vi.fn(() => pose);
    render(
      <ViewerToolbar
        settings={{ ...settings, sectionView: undefined }}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={null}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="inch"
        savedViews={{
          projectId: 'proj_units',
          units: 'inch',
          capture,
          onApply,
          onStatus: noop
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Standard views' }));
    const saved = () =>
      within(screen.getByRole('group', { name: 'Saved views' }));
    fireEvent.click(saved().getByRole('button', { name: /Save view/ }));
    expect(
      (
        JSON.parse(localStorage.getItem(SAVED_VIEWS_STORAGE_KEY)!) as Record<
          string,
          SavedView[]
        >
      ).proj_units?.[1]?.units
    ).toBe('inch');
    fireEvent.click(saved().getByRole('button', { name: 'Go to View 1' }));
    const applied = onApply.mock.calls[0]![0] as SavedView;
    expect(applied.units).toBe('inch');
    expect(applied.camera.position[0]).toBeCloseTo(10, 12);
    expect(applied.camera.target[0]).toBeCloseTo(1, 12);
    expect(applied.sectionView?.offset).toBeCloseTo(0.5, 12);
    localStorage.clear();
  });

  it('hands the keyboard back to its button once a view is chosen', () => {
    // The chosen tile unmounted with the panel and focus fell to <body>.
    const onView = vi.fn();
    const noop = () => undefined;
    render(
      <ViewerToolbar
        settings={{ ...settings, sectionView: undefined }}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={null}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        onView={onView}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
      />
    );
    const trigger = screen.getByRole('button', { name: 'Standard views' });
    // A group of buttons, not a menu: no menu-button claim.
    expect(trigger).not.toHaveAttribute('aria-haspopup');
    fireEvent.click(trigger);
    const top = screen.getByRole('button', { name: 'Top view (2)' });
    // The key is on the tile; the view's name stays the visible text.
    expect(top).toHaveTextContent('Top2');
    top.focus();
    fireEvent.click(top);
    expect(onView).toHaveBeenCalledWith('top');
    expect(trigger).toHaveFocus();
  });

  it('steps aside when a shortcut arms a tool (I54)', () => {
    // S pressed with the flyout open armed Sketch under it, and the flyout
    // stayed over the stage.
    const noop = () => undefined;
    render(
      <ViewerToolbar
        settings={{ ...settings, sectionView: undefined }}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={null}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
      />
    );
    const trigger = screen.getByRole('button', { name: 'Standard views' });
    fireEvent.click(trigger);
    // Tab and the modifiers move within it; they are not shortcuts.
    fireEvent.keyDown(trigger, { key: 'Tab' });
    fireEvent.keyDown(trigger, { key: 's', ctrlKey: true });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(trigger, { key: 's' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    // From a tile, which leaves with the flyout, the keyboard goes to the
    // button; from anywhere else it stays.
    fireEvent.click(trigger);
    const top = screen.getByRole('button', { name: 'Top view (2)' });
    top.focus();
    fireEvent.keyDown(top, { key: 'g' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    const fit = screen.getByRole('button', { name: /^Fit view/ });
    fit.focus();
    fireEvent.keyDown(fit, { key: 'g' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(fit).toHaveFocus();
  });
});

describe('the section view help', () => {
  it('leads with the state and names the panel apart from its slider', () => {
    const noop = () => undefined;
    render(
      <ViewerToolbar
        settings={settings}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={{ min: 0, max: 6 }}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
      />
    );
    // The old sentence ran past the 320px tooltip and lost "Now: …".
    fireEvent.focus(screen.getByRole('button', { name: /^Section view/ }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Section viewNow: XY plane · click to hide controls'
    );
    expect(
      screen.getByRole('group', { name: 'Section view' })
    ).toContainElement(
      screen.getByRole('slider', { name: 'Section plane offset' })
    );
  });
});

describe('touch modifier toggles', () => {
  function renderWithModifiers(coarse: boolean) {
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
    const onTouchModifiersChange = vi.fn();
    const noop = () => undefined;
    render(
      <ViewerToolbar
        settings={{ showGrid: true, displayMode: 'shaded-edges' }}
        projection="perspective"
        canUndo={false}
        canRedo={false}
        sectionRange={null}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onFit={noop}
        onView={noop}
        onDisplayMode={noop}
        onToggleXray={noop}
        onToggleProjection={noop}
        onToggleSection={noop}
        onSectionPlane={noop}
        onSectionOffset={noop}
        onSectionCommit={noop}
        onExportSectionDxf={noop}
        sectionOutline={{ kind: 'clipping' }}
        units="mm"
        touchModifiers={{ multiSelect: true, freeValues: false }}
        onTouchModifiersChange={onTouchModifiersChange}
      />
    );
    return onTouchModifiersChange;
  }

  it('offers Multi-select and Free values to a coarse pointer', () => {
    try {
      const onChange = renderWithModifiers(true);
      const multi = screen.getByRole('button', { name: 'Multi-select' });
      const free = screen.getByRole('button', { name: 'Free values' });
      expect(multi).toHaveAttribute('aria-pressed', 'true');
      expect(free).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(free);
      expect(onChange).toHaveBeenLastCalledWith({
        multiSelect: true,
        freeValues: true
      });
      fireEvent.click(multi);
      expect(onChange).toHaveBeenLastCalledWith({
        multiSelect: false,
        freeValues: false
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says Multi-select is Shift's pick, and promises Ctrl/⌘ only where it is read", () => {
    try {
      renderWithModifiers(true);
      fireEvent.focus(screen.getByRole('button', { name: 'Multi-select' }));
      const tooltip = screen.getByRole('tooltip');
      const help = tooltip.textContent ?? '';
      // Face, edge and body clicks add only with Shift (or this toggle):
      // the help used to say "as Shift or Ctrl does".
      expect(help).not.toMatch(/as Shift or Ctrl/);
      expect(help).toContain('Taps on the model add or remove picks');
      expect(help).toContain('as Shift-click does');
      expect(help).toContain(
        'Ctrl/⌘-click adds only sketch entities and profiles there'
      );
      // In Objects only body and folder rows read the keys; sketch, plane
      // and image rows select alone.
      expect(help).not.toContain('any row');
      expect(help).toContain(
        'In Objects, Shift or Ctrl/⌘ adds body and folder rows'
      );
      // Read in full at phone width: a one-line tooltip ends in an ellipsis
      // at its 320 px cap (cut at "…remove fro…" on a 390 px phone), so the
      // help wraps, and stays short enough to stay a tooltip.
      expect(tooltip).toHaveAttribute('data-multiline');
      expect(MULTI_SELECT_DESCRIPTION.length).toBeLessThanOrEqual(180);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps them off a mouse or trackpad rail, which has the keys', () => {
    try {
      renderWithModifiers(false);
      expect(screen.queryByRole('button', { name: 'Multi-select' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Free values' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the short rail’s More view tools', () => {
  // A rail of 44px buttons in a stage with room for `places` of them; the
  // stylesheet hides what `data-rail-overflow` marks.
  let places = 0;
  const onRail = (rail: Element) =>
    [...rail.querySelectorAll('button')].filter(
      (button) =>
        !button.hidden &&
        !button.closest('[data-rail-overflow], [data-rail-flyout]')
    );
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        return new DOMRect(0, 0, 44, onRail(this).length * 44);
      }
    );
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
      function (this: HTMLElement) {
        return this.className === 'rail-room' ? places * 44 : 36;
      }
    );
  });
  afterEach(() => vi.restoreAllMocks());

  function renderWithRoomFor(
    count: number,
    props: Partial<ComponentProps<typeof ViewerToolbar>> = {}
  ) {
    places = count;
    const noop = () => undefined;
    // Inside the instrument rail, as ViewerShell draws it, with a panel's
    // button beside the bar.
    render(
      <div>
        <div className="instrument-rail">
          <ViewerToolbar
            settings={{ showGrid: false, displayMode: 'shaded-edges' }}
            projection="perspective"
            canUndo={false}
            canRedo={false}
            sectionRange={null}
            onUndo={noop}
            onRedo={noop}
            onToggleGrid={noop}
            onFit={noop}
            onView={noop}
            onDisplayMode={noop}
            onToggleXray={noop}
            onToggleProjection={noop}
            onToggleSection={noop}
            onSectionPlane={noop}
            onSectionOffset={noop}
            onSectionCommit={noop}
            onExportSectionDxf={noop}
            sectionOutline={{ kind: 'clipping' }}
            units="mm"
            roving={false}
            {...props}
          />
          <button type="button" data-rail-tool="history" aria-label="History">
            History panel
          </button>
        </div>
        <button type="button">Elsewhere</button>
      </div>
    );
    return document.querySelector('.instrument-rail')!;
  }
  const names = (buttons: Element[]) =>
    buttons.map((button) => button.getAttribute('aria-label'));

  it('is not on a rail that shows every tool', () => {
    const rail = renderWithRoomFor(40);
    expect(rail.querySelector('[data-rail-overflow]')).toBeNull();
    expect(names(onRail(rail))).not.toContain('More view tools');
  });

  it('names what the rail has no room for, and keeps Undo and Redo', () => {
    const rail = renderWithRoomFor(5);
    expect(onRail(rail)).toHaveLength(5);
    expect(names(onRail(rail)).slice(0, 2)).toEqual([
      expect.stringMatching(/^Undo/),
      expect.stringMatching(/^Redo/)
    ]);
    const away = names([
      ...rail.querySelectorAll(
        'button[data-rail-overflow], [data-rail-overflow] button'
      )
    ]);
    expect(away.length).toBeGreaterThan(3);
    fireEvent.click(screen.getByRole('button', { name: 'More view tools' }));
    const menu = screen.getByRole('group', { name: 'More view tools' });
    expect(names([...menu.querySelectorAll('button')])).toEqual(away);
  });

  it('keeps a tool that is on, and lets one that is off go', () => {
    const rail = renderWithRoomFor(4, {
      measuring: true,
      onMeasure: () => undefined
    });
    expect(names(onRail(rail))).toContain('Measure');
    expect(names(onRail(rail))).not.toContainEqual(
      expect.stringMatching(/^Fit view/)
    );
  });

  it('gives no place to the grid for being on, which it is by default', () => {
    const onToggleGrid = vi.fn();
    const rail = renderWithRoomFor(5, {
      settings: { showGrid: true, displayMode: 'shaded-edges' },
      onToggleGrid
    });
    const more = screen.getByRole('button', { name: 'More view tools' });
    const shown = names(onRail(rail));
    expect(shown).toContainEqual(expect.stringMatching(/^Fit view/));
    expect(shown).not.toContainEqual(expect.stringMatching(/^Toggle grid/));
    // Nor is it a tool in use, which marks the "…".
    expect(more).not.toHaveAttribute('data-has-on');
    fireEvent.click(more);
    const row = within(
      screen.getByRole('group', { name: 'More view tools' })
    ).getByRole('button', { name: /^Toggle grid/ });
    expect(row).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(row);
    expect(onToggleGrid).toHaveBeenCalledTimes(1);
    expect(names(onRail(rail))).toEqual(shown);
  });

  it('takes the keyboard back to the rail when everything fits again', () => {
    const resized: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    try {
      const rail = renderWithRoomFor(5);
      const grow = (places_: number) =>
        act(() => {
          places = places_;
          for (const callback of resized) callback();
        });
      const more = screen.getByRole('button', { name: 'More view tools' });
      const [first] = [
        ...rail.querySelectorAll<HTMLElement>('button[data-rail-overflow]')
      ];
      act(() => more.focus());
      grow(40);
      expect(first).toHaveFocus();

      // And from a row of the open menu to that row's own button.
      grow(5);
      fireEvent.click(more);
      const row = within(
        screen.getByRole('group', { name: 'More view tools' })
      ).getByRole('button', { name: /^Toggle grid/ });
      act(() => row.focus());
      grow(40);
      expect(
        screen.queryByRole('group', { name: 'More view tools' })
      ).toBeNull();
      expect(rail.querySelector('[data-rail-tool="grid"]')).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hands the keyboard past a tool that is off, which cannot take it', () => {
    const resized: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    try {
      const rail = renderWithRoomFor(5);
      const grow = (places_: number) =>
        act(() => {
          places = places_;
          for (const callback of resized) callback();
        });
      const more = screen.getByRole('button', { name: 'More view tools' });
      const [first, second] = [
        ...rail.querySelectorAll<HTMLButtonElement>(
          'button[data-rail-overflow]'
        )
      ];
      first!.disabled = true;
      act(() => more.focus());
      grow(40);
      expect(second).toHaveFocus();

      // A row's own button that is off leaves it to the next that is not.
      grow(5);
      fireEvent.click(more);
      const row = within(
        screen.getByRole('group', { name: 'More view tools' })
      ).getByRole('button', { name: first!.getAttribute('aria-label')! });
      act(() => row.focus());
      grow(40);
      expect(second).toHaveFocus();

      // With nothing to take it, the rail itself, until the keyboard goes on.
      grow(5);
      act(() => more.focus());
      for (const button of rail.querySelectorAll('button'))
        if (button !== more) button.disabled = true;
      grow(40);
      expect(rail).toHaveFocus();
      act(() => (rail as HTMLElement).blur());
      expect(rail).not.toHaveAttribute('tabindex');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gives the keyboard to the open flyout’s button where that has the place of "…"', async () => {
    const resized: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    try {
      const rail = renderWithRoomFor(6);
      const resize = (places_: number) =>
        act(() => {
          places = places_;
          for (const callback of resized) callback();
        });
      const views = rail.querySelector<HTMLElement>(
        '[data-rail-tool="views"]'
      )!;
      const more = screen.getByRole('button', { name: 'More view tools' });
      resize(40);
      fireEvent.click(views);
      expect(views).toHaveAttribute('aria-expanded', 'true');
      // On to another tool, whose place then goes with that of "…".
      const fit = rail.querySelector<HTMLElement>('[data-rail-tool="fit"]')!;
      act(() => fit.focus());
      resize(3);
      expect(onRail(rail)).toContain(views);
      expect(onRail(rail)).not.toContain(more);
      expect(views).toHaveFocus();
      // The flyout closes, and "…" has its place and the keyboard again.
      fireEvent.click(views);
      await waitFor(() => expect(onRail(rail)).toContain(more));
      expect(more).toHaveFocus();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the keyboard when a shortcut closes the menu it was in', () => {
    renderWithRoomFor(5);
    const more = screen.getByRole('button', { name: 'More view tools' });
    fireEvent.click(more);
    const row = within(
      screen.getByRole('group', { name: 'More view tools' })
    ).getByRole('button', { name: /^Toggle grid/ });
    act(() => row.focus());
    fireEvent.keyDown(row, { key: 'g' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).toHaveFocus();
  });

  it('presses the tool its row names, and closes', () => {
    const onFit = vi.fn();
    renderWithRoomFor(3, { onFit });
    fireEvent.click(screen.getByRole('button', { name: 'More view tools' }));
    fireEvent.click(
      within(screen.getByRole('group', { name: 'More view tools' })).getByRole(
        'button',
        { name: /^Fit view/ }
      )
    );
    expect(onFit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('group', { name: 'More view tools' })).toBeNull();
  });

  it('closes on a press elsewhere, and on Escape with the keyboard back on it', () => {
    renderWithRoomFor(5);
    const more = screen.getByRole('button', { name: 'More view tools' });
    fireEvent.click(more);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(more).toHaveFocus();
  });
});

describe("the viewer bar's groups", () => {
  it('keeps every button in the bar, undo and redo apart from the view controls', () => {
    renderToolbar({ kind: 'clipping' });
    const bar = screen.getByRole('toolbar', { name: 'Viewer bar' });
    const edit = within(bar).getByRole('group', { name: 'Edit' });
    const view = within(bar).getByRole('group', { name: 'View' });
    expect(
      within(edit)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Undo', 'Redo']);
    expect(within(view).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(
      within(view).getByRole('button', { name: 'Standard views' })
    ).toBeTruthy();
    // The hairline between the groups stays for the layouts that draw the
    // bar as one surface.
    expect(edit.nextElementSibling).toHaveClass('rail-group-break');
    expect(edit.nextElementSibling?.nextElementSibling).toBe(view);
  });
});

/**
 * UX-009: a command card holding the right lane (Measure's workbench among
 * them) hides the section panel by CSS. The button announced the controls
 * expanded while they were display: none; now it says what is on screen,
 * and pressing it while measuring puts Measure away for the controls.
 */
describe('the section button under a card that holds the lane', () => {
  function renderInLane({
    measuring,
    onMeasure = vi.fn()
  }: {
    measuring: boolean;
    onMeasure?: (next: boolean) => void;
  }) {
    const noop = () => undefined;
    const view = render(
      <div className="viewer-area has-command">
        <div className="instrument-rail">
          <ViewerToolbar
            settings={settings}
            projection="perspective"
            canUndo={false}
            canRedo={false}
            sectionRange={{ min: 0, max: 6 }}
            onUndo={noop}
            onRedo={noop}
            onToggleGrid={noop}
            onFit={noop}
            onView={noop}
            onDisplayMode={noop}
            onToggleXray={noop}
            onToggleProjection={noop}
            onToggleSection={noop}
            onSectionPlane={noop}
            onSectionOffset={noop}
            onSectionCommit={noop}
            onExportSectionDxf={noop}
            sectionOutline={{ kind: 'clipping' }}
            measuring={measuring}
            onMeasure={onMeasure}
            units="mm"
          />
        </div>
      </div>
    );
    const viewer = view.container.querySelector('.viewer-area')!;
    const section = () => screen.getByRole('button', { name: /^Section view/ });
    return { ...view, viewer, section, onMeasure };
  }

  it('is not expanded while the lane hides its controls', () => {
    const { section } = renderInLane({ measuring: true });
    expect(section()).toHaveAttribute('aria-expanded', 'false');
    expect(section()).not.toHaveClass('open');
  });

  it('expands again when the card gives the lane back', async () => {
    const { viewer, section } = renderInLane({ measuring: false });
    expect(section()).toHaveAttribute('aria-expanded', 'false');
    await act(async () => {
      viewer.classList.remove('has-command');
    });
    expect(section()).toHaveAttribute('aria-expanded', 'true');
  });

  it('puts Measure away when pressed for the controls', () => {
    const { section, onMeasure } = renderInLane({ measuring: true });
    fireEvent.click(section());
    expect(onMeasure).toHaveBeenCalledWith(false);
  });

  it('leaves a command card alone and says the controls wait for it', () => {
    const onMeasure = vi.fn();
    const { section } = renderInLane({ measuring: false, onMeasure });
    fireEvent.click(section());
    expect(onMeasure).not.toHaveBeenCalled();
    expect(section()).toHaveAttribute('aria-expanded', 'false');
  });
});
