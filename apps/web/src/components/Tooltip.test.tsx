import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOOLTIP_OPEN_DELAY_MS, Tooltip } from './Tooltip';
import {
  installTouchLongPress,
  TOUCH_LONG_PRESS_MS
} from '../lib/touchLongPress';

describe('Tooltip', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits 300 ms before opening from pointer hover', () => {
    render(
      <Tooltip label="Box" shortcut="B" description="Create a box">
        <button type="button">Box tool</button>
      </Tooltip>
    );
    const trigger = screen.getByRole('button', { name: 'Box tool' });

    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS - 1);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('BoxBCreate a box');
    expect(trigger).toHaveAttribute(
      'aria-describedby',
      screen.getByRole('tooltip').id
    );
  });

  it('opens immediately from keyboard focus and closes on Escape', () => {
    const onKeyDown = vi.fn();
    render(
      <Tooltip label="Fit view" shortcut="F">
        <button type="button" onKeyDown={onKeyDown}>
          Fit
        </button>
      </Tooltip>
    );
    const trigger = screen.getByRole('button', { name: 'Fit' });

    fireEvent.focus(trigger);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Fit viewF');

    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(trigger).not.toHaveAttribute('aria-describedby');
    expect(onKeyDown).toHaveBeenCalledOnce();
  });

  it('puts a second fact on a line of its own, described with the rest', () => {
    render(
      <Tooltip label="Shell" description="Hollow a body" note="Suggested">
        <button type="button">Shell</button>
      </Tooltip>
    );
    const trigger = screen.getByRole('button', { name: 'Shell' });
    fireEvent.focus(trigger);
    const help = screen.getByRole('tooltip');
    expect(help.querySelector('.tooltip-description')).toHaveTextContent(
      /^Hollow a body$/
    );
    expect(help.querySelector('.tooltip-note')).toHaveTextContent(
      /^Suggested$/
    );
    expect(trigger).toHaveAttribute('aria-describedby', help.id);
  });

  it('opens when the keyboard moves focus onto the trigger', () => {
    render(
      <Tooltip label="Rectangle" shortcut="R">
        <button type="button">Rectangle</button>
      </Tooltip>
    );
    const trigger = screen.getByRole('button', { name: 'Rectangle' });

    act(() => {
      trigger.focus();
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('RectangleR');
  });

  it('does not leave help open behind a mouse click', () => {
    render(
      <Tooltip label="Rectangle" shortcut="R">
        <button type="button">Rectangle</button>
      </Tooltip>
    );
    const trigger = screen.getByRole('button', { name: 'Rectangle' });

    // Hover opens it; the press closes it at once.
    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS);
    });
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.pointerDown(trigger);
    expect(screen.queryByRole('tooltip')).toBeNull();

    // The focus the press leaves behind does not reopen it, and neither does
    // lingering over the button.
    act(() => {
      trigger.focus();
    });
    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS * 3);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(trigger).not.toHaveAttribute('aria-describedby');

    // Leaving and coming back is a fresh hover, even with focus still there.
    fireEvent.pointerLeave(trigger);
    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS);
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('RectangleR');

    // Leaving closes it even though the button kept focus.
    fireEvent.pointerLeave(trigger);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  // The UI review: one tap on the view cube left its keyboard help over the
  // model. A finger leaves the trigger as it lifts, and the browser moves
  // the focus only then.
  it('opens nothing for the focus a tap leaves behind', () => {
    render(
      <Tooltip label="Free orbit" shortcut="Shift+O">
        <button type="button">Cube</button>
      </Tooltip>
    );
    const trigger = screen.getByRole('button', { name: 'Cube' });
    const finger = { pointerType: 'touch', pointerId: 1 };
    fireEvent.pointerEnter(trigger, finger);
    fireEvent.pointerDown(trigger, finger);
    fireEvent.pointerUp(trigger, finger);
    fireEvent.pointerLeave(trigger, finger);
    act(() => trigger.focus());
    fireEvent.click(trigger);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS * 3);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();

    // A keyboard's focus later still opens it.
    act(() => trigger.blur());
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    act(() => trigger.focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('Free orbit');
  });

  it('cancels a pending hover open when the trigger is pressed', () => {
    const onPointerDown = vi.fn();
    render(
      <Tooltip label="More tools">
        <button type="button" onPointerDown={onPointerDown}>
          More
        </button>
      </Tooltip>
    );
    const trigger = screen.getByRole('button', { name: 'More' });

    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS - 50);
    });
    fireEvent.pointerDown(trigger);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(onPointerDown).toHaveBeenCalledOnce();
  });

  it('opens a sibling instantly during the 200 ms hand-off window', () => {
    render(
      <>
        <Tooltip label="Undo">
          <button type="button">Undo</button>
        </Tooltip>
        <Tooltip label="Redo">
          <button type="button">Redo</button>
        </Tooltip>
      </>
    );
    const undo = screen.getByRole('button', { name: 'Undo' });
    const redo = screen.getByRole('button', { name: 'Redo' });

    fireEvent.pointerEnter(undo);
    act(() => {
      vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS);
    });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Undo');

    fireEvent.pointerLeave(undo);
    fireEvent.pointerEnter(redo);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Redo');
  });

  describe('on a vertical rail', () => {
    const boxes: Record<string, DOMRect> = {};
    const box = (left: number, top: number, width: number, height: number) =>
      new DOMRect(left, top, width, height);

    beforeEach(() => {
      vi.spyOn(
        HTMLElement.prototype,
        'getBoundingClientRect'
      ).mockImplementation(function (this: HTMLElement) {
        const key =
          this.getAttribute('role') === 'tooltip'
            ? 'tooltip'
            : (this.getAttribute('aria-label') ?? '');
        return boxes[key] ?? box(0, 0, 0, 0);
      });
      boxes.tooltip = box(0, 0, 200, 24);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const renderRail = (style?: { flexDirection: 'column' | 'row' }) =>
      render(
        <div role="toolbar" aria-label="Rail" style={style}>
          <Tooltip label="Parts" description="Show the parts list">
            <button type="button" aria-label="Parts">
              P
            </button>
          </Tooltip>
        </div>
      );

    it('opens beside the rail instead of over its next buttons', () => {
      boxes.Rail = box(20, 300, 40, 120);
      boxes.Parts = box(25, 305, 30, 30);
      renderRail({ flexDirection: 'column' });

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'right');
      // Rail's right edge plus the 8 px gap, centred on the button.
      expect(parseFloat(tooltip.style.left)).toBeCloseTo(68, 6);
      expect(parseFloat(tooltip.style.top)).toBeCloseTo(320, 6);
    });

    it('drops the description beside an open flyout', () => {
      boxes.Rail = box(20, 300, 40, 120);
      boxes.Parts = box(25, 305, 30, 30);
      boxes.Flyout = box(70, 100, 320, 500);
      render(
        <>
          <div
            role="toolbar"
            aria-label="Rail"
            style={{ flexDirection: 'column' }}
          >
            <Tooltip label="Parts" description="Show the parts list">
              <button type="button" aria-label="Parts">
                P
              </button>
            </Tooltip>
          </div>
          <div data-rail-flyouts="">
            <aside aria-label="Flyout" />
          </div>
        </>
      );

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'right');
      expect(tooltip).toHaveTextContent(/^Parts$/);
    });

    it('re-measures when its own click opens and closes the flyout', () => {
      boxes.Rail = box(20, 300, 40, 120);
      boxes.Parts = box(25, 305, 30, 30);
      boxes.Flyout = box(70, 100, 320, 500);
      const renderWith = (flyoutOpen: boolean) => (
        <>
          <div
            role="toolbar"
            aria-label="Rail"
            style={{ flexDirection: 'column' }}
          >
            <Tooltip label="Parts" description="Toggle the parts list">
              <button type="button" aria-label="Parts">
                P
              </button>
            </Tooltip>
          </div>
          <div data-rail-flyouts="">
            {flyoutOpen && <aside aria-label="Flyout" />}
          </div>
        </>
      );
      const { rerender } = render(renderWith(false));

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      expect(screen.getByRole('tooltip')).toHaveTextContent(
        'PartsToggle the parts list'
      );

      rerender(renderWith(true));
      expect(screen.getByRole('tooltip')).toHaveTextContent(/^Parts$/);

      rerender(renderWith(false));
      expect(screen.getByRole('tooltip')).toHaveTextContent(
        'PartsToggle the parts list'
      );
    });

    describe('a toggle whose own flyout opens on its help’s side', () => {
      // Point relations on the sketch relations rail (#2630): the rail is in
      // the left-opening column, and its menu opens left, level with the
      // toggle, where the help opens too.
      const PointRelations = ({ expanded }: { expanded: boolean }) => (
        <div data-tooltip-side="left">
          <div
            role="toolbar"
            aria-label="Rail"
            style={{ flexDirection: 'column' }}
          >
            <Tooltip
              label="Point relations"
              description="Symmetric, point on curve, lock and disconnect"
            >
              <button
                type="button"
                aria-label="Point relations"
                aria-expanded={expanded}
                aria-controls={expanded ? 'point-relations' : undefined}
              >
                P
              </button>
            </Tooltip>
            {expanded && (
              <div
                id="point-relations"
                role="group"
                data-rail-flyout=""
                aria-label="Flyout"
              />
            )}
          </div>
        </div>
      );

      beforeEach(() => {
        const right = window.innerWidth;
        boxes.Rail = box(right - 50, 300, 40, 120);
        boxes['Point relations'] = box(right - 45, 305, 30, 30);
        // The menu's first row (Symmetric) is level with the toggle.
        boxes.Flyout = box(right - 260, 300, 200, 120);
      });

      const tooltipElement = () =>
        document.querySelector<HTMLElement>('[role="tooltip"]');

      it('hides its help while the keyboard has its flyout open', () => {
        const { rerender } = render(<PointRelations expanded={false} />);
        const toggle = screen.getByRole('button', { name: 'Point relations' });

        fireEvent.focus(toggle);
        expect(screen.getByRole('tooltip')).toHaveTextContent(
          'Point relationsSymmetric, point on curve, lock and disconnect'
        );
        expect(toggle).toHaveAttribute(
          'aria-describedby',
          screen.getByRole('tooltip').id
        );

        // Enter opens the menu; focus stays on the toggle.
        rerender(<PointRelations expanded />);
        expect(screen.queryByRole('tooltip')).toBeNull();
        expect(tooltipElement()?.style.visibility).toBe('hidden');
        expect(toggle).not.toHaveAttribute('aria-describedby');

        // Enter again closes it: the full help is back where it was.
        rerender(<PointRelations expanded={false} />);
        const tooltip = screen.getByRole('tooltip');
        expect(tooltip).toHaveTextContent(
          'Point relationsSymmetric, point on curve, lock and disconnect'
        );
        expect(tooltip).toHaveAttribute('data-placement', 'left');
        expect(toggle).toHaveAttribute('aria-describedby', tooltip.id);
      });

      it('keeps its help hidden from a hover while the flyout is open', () => {
        render(<PointRelations expanded />);
        const toggle = screen.getByRole('button', { name: 'Point relations' });

        fireEvent.pointerEnter(toggle);
        act(() => {
          vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS);
        });
        expect(tooltipElement()).not.toBeNull();
        expect(screen.queryByRole('tooltip')).toBeNull();
        expect(toggle).not.toHaveAttribute('aria-describedby');
      });

      it('hides its help over its flyout when neither side has room', () => {
        // A narrow window: the help falls back below the toggle, over the
        // menu's next rows.
        boxes.tooltip = box(0, 0, window.innerWidth, 24);
        const { rerender } = render(<PointRelations expanded={false} />);
        const toggle = screen.getByRole('button', { name: 'Point relations' });

        fireEvent.focus(toggle);
        expect(screen.getByRole('tooltip')).toHaveAttribute(
          'data-placement',
          'below'
        );

        rerender(<PointRelations expanded />);
        expect(screen.queryByRole('tooltip')).toBeNull();
        expect(toggle).not.toHaveAttribute('aria-describedby');

        rerender(<PointRelations expanded={false} />);
        expect(screen.getByRole('tooltip')).toHaveAttribute(
          'data-placement',
          'below'
        );
      });

      it('keeps the help of a toggle that reveals a flyout it does not own', () => {
        // The phone rail's More tools: expanding the fold shows a section
        // panel that Section opened, beside the rail, level with More.
        const MoreTools = ({ expanded }: { expanded: boolean }) => (
          <div data-tooltip-side="left">
            <div
              role="toolbar"
              aria-label="Rail"
              style={{ flexDirection: 'column' }}
            >
              <Tooltip label="More view tools">
                <button
                  type="button"
                  aria-label="Point relations"
                  aria-expanded={expanded}
                >
                  M
                </button>
              </Tooltip>
              {expanded && (
                <div id="section" data-rail-flyout="" aria-label="Flyout" />
              )}
            </div>
          </div>
        );
        const { rerender } = render(<MoreTools expanded={false} />);
        const more = screen.getByRole('button', { name: 'Point relations' });

        fireEvent.focus(more);
        rerender(<MoreTools expanded />);
        const tooltip = screen.getByRole('tooltip');
        expect(tooltip).toHaveTextContent(/^More view tools$/);
        expect(more).toHaveAttribute('aria-describedby', tooltip.id);
      });

      it('keeps the help of an expanded toggle with nothing beside it', () => {
        // The More tools toggle expands the rail itself, not a flyout.
        boxes.Flyout = box(0, 0, 0, 0);
        render(<PointRelations expanded />);

        fireEvent.focus(
          screen.getByRole('button', { name: 'Point relations' })
        );
        expect(screen.getByRole('tooltip')).toHaveTextContent(
          'Point relationsSymmetric, point on curve, lock and disconnect'
        );
      });

      it('keeps label-only help beside another toggle’s flyout', () => {
        // A neighbour of the open menu is not covering its own flyout.
        render(
          <>
            <PointRelations expanded={false} />
            <div data-rail-flyout="" aria-label="Flyout" />
          </>
        );

        fireEvent.focus(
          screen.getByRole('button', { name: 'Point relations' })
        );
        expect(screen.getByRole('tooltip')).toHaveTextContent(
          /^Point relations$/
        );
      });
    });

    describe('toggles whose panels share a flyout column', () => {
      // The Tweak rail: Parts and Parameters open panels into one flyout
      // column, both at once; each names its own in aria-controls.
      const TweakRail = ({
        partsOpen,
        parametersOpen
      }: {
        partsOpen: boolean;
        parametersOpen: boolean;
      }) => (
        <>
          <div
            role="toolbar"
            aria-label="Rail"
            style={{ flexDirection: 'column' }}
          >
            <Tooltip label="Parts" description="Show the parts list">
              <button
                type="button"
                aria-label="Parts"
                aria-expanded={partsOpen}
                aria-controls={partsOpen ? 'parts-list' : undefined}
              >
                P
              </button>
            </Tooltip>
            <Tooltip label="Parameters" description="Show the parameter table">
              <button
                type="button"
                aria-label="Parameters"
                aria-expanded={parametersOpen}
                aria-controls={parametersOpen ? 'parameter-table' : undefined}
              >
                T
              </button>
            </Tooltip>
          </div>
          <div data-rail-flyouts="">
            {partsOpen && <aside id="parts-list" aria-label="Parts list" />}
            {parametersOpen && (
              <aside id="parameter-table" aria-label="Parameter table" />
            )}
          </div>
        </>
      );

      beforeEach(() => {
        boxes.Rail = box(20, 300, 40, 120);
        boxes.Parts = box(25, 305, 30, 30);
        boxes.Parameters = box(25, 345, 30, 30);
        // The tall parts list is level with Parameters; the parameter
        // table sits lower down.
        boxes['Parts list'] = box(70, 100, 320, 500);
        boxes['Parameter table'] = box(70, 620, 320, 100);
      });

      it('keeps label-only help beside the other panel', () => {
        render(<TweakRail partsOpen parametersOpen />);

        fireEvent.focus(screen.getByRole('button', { name: 'Parameters' }));
        const tooltip = screen.getByRole('tooltip');
        expect(tooltip).toHaveTextContent(/^Parameters$/);
        expect(
          screen.getByRole('button', { name: 'Parameters' })
        ).toHaveAttribute('aria-describedby', tooltip.id);
      });

      it('keeps help hidden when focus comes back to an open toggle', () => {
        // Opened earlier (by a click, or Enter before tabbing away): the
        // list is still open when Parts takes focus again.
        render(<TweakRail partsOpen parametersOpen={false} />);
        const parts = screen.getByRole('button', { name: 'Parts' });

        fireEvent.focus(parts);
        expect(screen.queryByRole('tooltip')).toBeNull();
        expect(parts).not.toHaveAttribute('aria-describedby');
      });

      it('hides the help over the panel its keyboard activation opens', () => {
        boxes['Parts list'] = box(0, 0, 0, 0);
        boxes['Parameter table'] = box(70, 300, 320, 400);
        const { rerender } = render(
          <TweakRail partsOpen={false} parametersOpen={false} />
        );
        const parameters = screen.getByRole('button', { name: 'Parameters' });

        fireEvent.focus(parameters);
        expect(screen.getByRole('tooltip')).toHaveTextContent(
          'ParametersShow the parameter table'
        );

        rerender(<TweakRail partsOpen={false} parametersOpen />);
        expect(screen.queryByRole('tooltip')).toBeNull();
        expect(parameters).not.toHaveAttribute('aria-describedby');

        rerender(<TweakRail partsOpen={false} parametersOpen={false} />);
        expect(screen.getByRole('tooltip')).toHaveTextContent(
          'ParametersShow the parameter table'
        );
      });
    });

    it('treats a popover the rail mounts itself as a flyout', () => {
      const right = window.innerWidth;
      boxes.Rail = box(right - 50, 300, 40, 120);
      boxes.Parts = box(right - 45, 305, 30, 30);
      boxes.Flyout = box(right - 260, 290, 200, 80);
      render(
        <div
          role="toolbar"
          aria-label="Rail"
          style={{ flexDirection: 'column' }}
        >
          <Tooltip label="Parts" description="Show the parts list">
            <button type="button" aria-label="Parts">
              P
            </button>
          </Tooltip>
          <div data-rail-flyout="" aria-label="Flyout" />
        </div>
      );

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'left');
      expect(tooltip).toHaveTextContent(/^Parts$/);
    });

    it('keeps the description when the flyout is elsewhere', () => {
      boxes.Rail = box(20, 300, 40, 120);
      boxes.Parts = box(25, 305, 30, 30);
      boxes.Flyout = box(600, 100, 320, 500);
      render(
        <>
          <div
            role="toolbar"
            aria-label="Rail"
            style={{ flexDirection: 'column' }}
          >
            <Tooltip label="Parts" description="Show the parts list">
              <button type="button" aria-label="Parts">
                P
              </button>
            </Tooltip>
          </div>
          <div data-rail-flyouts="">
            <aside aria-label="Flyout" />
          </div>
        </>
      );

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      expect(screen.getByRole('tooltip')).toHaveTextContent(
        'PartsShow the parts list'
      );
    });

    it('opens to the left of a rail on the right edge', () => {
      boxes.Rail = box(window.innerWidth - 50, 300, 40, 120);
      boxes.Parts = box(window.innerWidth - 45, 305, 30, 30);
      renderRail({ flexDirection: 'column' });

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'left');
      expect(parseFloat(tooltip.style.left)).toBeCloseTo(
        window.innerWidth - 58,
        6
      );
    });

    it('opens a left-side rail’s help on its left even with room on the right', () => {
      // The viewer rail sits left of the panel column: short help (Measure)
      // fit on its right and opened over the panels, while longer help
      // (Panel layout) opened left. Both open toward the stage now.
      const right = window.innerWidth;
      boxes.Rail = box(right - 320, 300, 40, 120);
      boxes.Parts = box(right - 315, 305, 30, 30);
      render(
        <div data-tooltip-side="left">
          <div
            role="toolbar"
            aria-label="Rail"
            style={{ flexDirection: 'column' }}
          >
            <Tooltip label="Parts" description="Show the parts list">
              <button type="button" aria-label="Parts">
                P
              </button>
            </Tooltip>
          </div>
        </div>
      );

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'left');
      expect(parseFloat(tooltip.style.left)).toBeCloseTo(right - 328, 6);
    });

    it('keeps an unmarked rail’s help on the right past the viewport middle', () => {
      // Two wide panel columns docked on the left push the Build rail past
      // the viewport's middle; its help still opens over the stage.
      boxes.Rail = box(window.innerWidth / 2 + 20, 300, 40, 120);
      boxes.Parts = box(window.innerWidth / 2 + 25, 305, 30, 30);
      renderRail({ flexDirection: 'column' });

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      expect(screen.getByRole('tooltip')).toHaveAttribute(
        'data-placement',
        'right'
      );
    });

    it('steps over a neighbouring rail instead of covering it', () => {
      const right = window.innerWidth;
      boxes.Rail = box(right - 50, 300, 40, 120);
      boxes.Parts = box(right - 45, 305, 30, 30);
      // The sketch relations stand one island gap (10 px) left of the rail.
      boxes.Relations = box(right - 104, 300, 44, 200);
      render(
        <>
          <div
            role="toolbar"
            aria-label="Relations"
            aria-orientation="vertical"
          />
          <div
            role="toolbar"
            aria-label="Rail"
            style={{ flexDirection: 'column' }}
          >
            <Tooltip label="Parts" description="Show the parts list">
              <button type="button" aria-label="Parts">
                P
              </button>
            </Tooltip>
          </div>
        </>
      );

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'left');
      expect(parseFloat(tooltip.style.left)).toBeCloseTo(right - 112, 6);
      expect(tooltip).toHaveTextContent('PartsShow the parts list');
    });

    it('keeps the below placement on a horizontal toolbar', () => {
      boxes.Rail = box(20, 300, 120, 40);
      boxes.Parts = box(25, 305, 30, 30);
      renderRail({ flexDirection: 'row' });

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      expect(screen.getByRole('tooltip')).toHaveAttribute(
        'data-placement',
        'below'
      );
    });

    it('opens beside a rail that is a landmark rather than a toolbar', () => {
      // The Build rail was the "Feature tools" navigation (it is a toolbar
      // now): every tooltip on it fell through to below, over the next tool
      // and the open More fold. The mark still covers a rail of another role.
      boxes.Rail = box(20, 300, 40, 120);
      boxes.Parts = box(25, 305, 30, 30);
      render(
        <nav
          aria-label="Rail"
          data-tooltip-rail=""
          style={{ flexDirection: 'column' }}
        >
          <Tooltip label="Parts" description="Show the parts list">
            <button type="button" aria-label="Parts">
              P
            </button>
          </Tooltip>
        </nav>
      );

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'right');
      expect(parseFloat(tooltip.style.left)).toBeCloseTo(68, 6);
      expect(tooltip).toHaveTextContent('PartsShow the parts list');
    });

    it('drops the description beside the landmark rail’s open fold', () => {
      boxes.Rail = box(20, 300, 40, 120);
      boxes.Parts = box(25, 305, 30, 30);
      boxes.Fold = box(70, 290, 244, 300);
      render(
        <nav
          aria-label="Rail"
          data-tooltip-rail=""
          style={{ flexDirection: 'column' }}
        >
          <Tooltip label="Parts" description="Show the parts list">
            <button type="button" aria-label="Parts">
              P
            </button>
          </Tooltip>
          <div
            aria-label="Fold"
            data-rail-flyout=""
            data-tooltip-rail="vertical"
            style={{ display: 'grid' }}
          />
        </nav>
      );

      fireEvent.focus(screen.getByRole('button', { name: 'Parts' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'right');
      expect(tooltip).toHaveTextContent(/^Parts$/);
    });

    it('opens a fold tile’s help beside the fold, not over the next row', () => {
      boxes.Rail = box(20, 300, 40, 120);
      boxes.Fold = box(70, 290, 244, 300);
      boxes.Torus = box(74, 400, 118, 26);
      render(
        <nav
          aria-label="Rail"
          data-tooltip-rail=""
          style={{ flexDirection: 'column' }}
        >
          <div
            aria-label="Fold"
            data-rail-flyout=""
            data-tooltip-rail="vertical"
            style={{ display: 'grid' }}
          >
            <Tooltip label="Torus" description="A ring">
              <button type="button" aria-label="Torus">
                T
              </button>
            </Tooltip>
          </div>
        </nav>
      );

      fireEvent.focus(screen.getByRole('button', { name: 'Torus' }));
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveAttribute('data-placement', 'right');
      // The fold's right edge plus the 8 px gap, level with the tile.
      expect(parseFloat(tooltip.style.left)).toBeCloseTo(322, 6);
      expect(parseFloat(tooltip.style.top)).toBeCloseTo(413, 6);
      expect(tooltip).toHaveTextContent('TorusA ring');
    });
  });

  it('shows its help to a held finger, unless the trigger has a menu', () => {
    const uninstall = installTouchLongPress();
    try {
      const menu = vi.fn((event: { preventDefault(): void }) =>
        event.preventDefault()
      );
      render(
        <>
          <Tooltip label="Box" description="Create a box">
            <button type="button">Box tool</button>
          </Tooltip>
          <Tooltip label="Row">
            <button type="button" onContextMenu={menu}>
              Row with menu
            </button>
          </Tooltip>
        </>
      );
      const hold = (name: string) => {
        const trigger = screen.getByRole('button', { name });
        const init = {
          pointerId: 3,
          pointerType: 'touch',
          isPrimary: true,
          clientX: 10,
          clientY: 10
        };
        fireEvent.pointerEnter(trigger, init);
        fireEvent.pointerDown(trigger, init);
        act(() => {
          vi.advanceTimersByTime(TOUCH_LONG_PRESS_MS);
        });
      };
      hold('Box tool');
      expect(screen.getByRole('tooltip')).toHaveTextContent('BoxCreate a box');
      fireEvent.pointerLeave(screen.getByRole('button', { name: 'Box tool' }));
      hold('Row with menu');
      expect(menu).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('tooltip')).toBeNull();
    } finally {
      uninstall();
    }
  });
});
