import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceTour } from './WorkspaceTour';

const idle = {
  featureCount: 0,
  hasSelection: false,
  historyOpen: false,
  exportSeen: false
};

describe('WorkspaceTour', () => {
  it('minimizes guidance without dismissing or losing its step', () => {
    const onDismiss = vi.fn();
    render(<WorkspaceTour {...idle} onDismiss={onDismiss} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Minimize modeling guide' })
    );
    expect(
      screen.queryByRole('heading', { name: 'Make a shape' })
    ).not.toBeInTheDocument();
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Expand modeling guide' })
    );
    expect(screen.getByRole('heading', { name: 'Make a shape' })).toBeVisible();
  });
  it('folds for a phone command card and opens again when it goes (#1945)', () => {
    const onMinimizedChange = vi.fn();
    const props = { ...idle, onDismiss: vi.fn(), onMinimizedChange };
    const heading = () =>
      screen.queryByRole('heading', { name: 'Make a shape' });
    const { rerender } = render(<WorkspaceTour {...props} yieldTo="measure" />);
    expect(heading()).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Expand modeling guide' })
    ).toHaveAttribute('aria-expanded', 'false');
    // Expand opens it over this card without changing the saved choice.
    fireEvent.click(
      screen.getByRole('button', { name: 'Expand modeling guide' })
    );
    expect(heading()).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: 'Minimize modeling guide' })
    );
    expect(heading()).not.toBeInTheDocument();
    expect(onMinimizedChange).not.toHaveBeenCalled();
    // The card goes: the guide is back as it was.
    rerender(<WorkspaceTour {...props} yieldTo={null} />);
    expect(heading()).toBeVisible();
    // Opened over one card, it folds again for the next.
    rerender(<WorkspaceTour {...props} yieldTo="measure" />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Expand modeling guide' })
    );
    rerender(<WorkspaceTour {...props} yieldTo={null} />);
    rerender(<WorkspaceTour {...props} yieldTo="measure" />);
    expect(heading()).not.toBeInTheDocument();
    // Also when the next card replaces it in one update (PR review: from
    // Sketch's plane prompt straight to Measure).
    rerender(<WorkspaceTour {...props} yieldTo="prompt:sketch" />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Expand modeling guide' })
    );
    expect(heading()).toBeVisible();
    rerender(<WorkspaceTour {...props} yieldTo="measure" />);
    expect(heading()).not.toBeInTheDocument();
  });

  it('a guide minimized on purpose is minimized again after a card', () => {
    // PR review: expanded during Sketch's plane prompt, a guide the user
    // had minimized stayed open after Cancel.
    const onMinimizedChange = vi.fn();
    const props = {
      ...idle,
      minimized: true,
      onDismiss: vi.fn(),
      onMinimizedChange
    };
    const heading = () =>
      screen.queryByRole('heading', { name: 'Make a shape' });
    const { rerender } = render(
      <WorkspaceTour {...props} yieldTo="prompt:sketch" />
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Expand modeling guide' })
    );
    expect(heading()).toBeVisible();
    rerender(<WorkspaceTour {...props} yieldTo={null} />);
    expect(heading()).not.toBeInTheDocument();
    expect(onMinimizedChange).not.toHaveBeenCalled();
  });

  it('moves focus to Expand when the workspace folds it under the keyboard', () => {
    // A resize into a short phone's band, or a card on a phone, folds the
    // card with Next focused: focus went to the page (PR review).
    const props = { ...idle, onDismiss: vi.fn() };
    const { rerender } = render(<WorkspaceTour {...props} minimized={false} />);
    screen.getByRole('button', { name: 'Next' }).focus();
    rerender(<WorkspaceTour {...props} minimized />);
    expect(
      screen.getByRole('button', { name: 'Expand modeling guide' })
    ).toHaveFocus();
  });

  it('opens on the create step and auto-advances as work happens', () => {
    const { rerender } = render(
      <WorkspaceTour {...idle} onDismiss={vi.fn()} />
    );
    expect(screen.getByText('Make a shape')).toBeTruthy();

    rerender(<WorkspaceTour {...idle} featureCount={1} onDismiss={vi.fn()} />);
    expect(screen.getByText('Select to edit')).toBeTruthy();

    rerender(
      <WorkspaceTour
        {...idle}
        featureCount={1}
        hasSelection
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getByText('The history is the model')).toBeTruthy();
  });

  it('comes back at the step it had reached after leaving the stage', () => {
    // The card unmounts while a command or a sketch runs. It used to count
    // its steps again from the first on return: past "Select to edit" by
    // hand, then a Box, and it was back at "Select to edit".
    let reached = 0;
    const props = {
      ...idle,
      featureCount: 1,
      onDismiss: vi.fn(),
      onIndexChange: (index: number) => {
        reached = index;
      }
    };
    const first = render(<WorkspaceTour {...props} />);
    expect(screen.getByText('Select to edit')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Next/ }));
    expect(screen.getByText('Take it with you')).toBeTruthy();
    expect(reached).toBe(3);
    first.unmount();

    render(<WorkspaceTour {...props} featureCount={2} startIndex={reached} />);
    expect(screen.getByText('Take it with you')).toBeTruthy();
  });

  it('still skips ahead from the step it kept', () => {
    render(
      <WorkspaceTour
        {...idle}
        featureCount={1}
        startIndex={0}
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getByText('Select to edit')).toBeTruthy();
  });

  it('starts past the steps a resumed session already did', () => {
    render(<WorkspaceTour {...idle} featureCount={3} onDismiss={vi.fn()} />);
    expect(screen.getByText('Select to edit')).toBeTruthy();
  });

  it('walks the manual steps with Next and finishes into the dismissal', () => {
    const onDismiss = vi.fn();
    render(
      <WorkspaceTour
        {...idle}
        featureCount={1}
        hasSelection
        onDismiss={onDismiss}
      />
    );
    // Next moves on from the history step without opening History.
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Take it with you')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('holds the history step over the panel History opens, until Next (I16)', async () => {
    // It moved on the moment History opened, so the grip, row and rollback
    // tips vanished while the panel was still arriving.
    const rail = document.createElement('div');
    rail.className = 'rail-panels';
    const button = document.createElement('button');
    button.setAttribute('aria-label', 'History panel');
    rail.appendChild(button);
    const panel = document.createElement('section');
    panel.className = 'model-panel model-panel-history';
    const file = document.createElement('details');
    file.className = 'file-menu';
    const summary = document.createElement('summary');
    file.appendChild(summary);
    document.body.append(rail, panel, file);
    const props = { ...idle, featureCount: 1, hasSelection: true };
    const { rerender, unmount } = render(
      <WorkspaceTour {...props} onDismiss={vi.fn()} />
    );
    try {
      expect(button).toHaveClass('tour-target');
      rerender(<WorkspaceTour {...props} historyOpen onDismiss={vi.fn()} />);
      expect(screen.getByText('The history is the model')).toBeTruthy();
      expect(screen.getByText(/Drag a grip to reorder/)).toBeTruthy();
      // The panel that opened is the lesson; it takes no ring, and the
      // button that opened it gives its ring up.
      await waitFor(() => expect(button).not.toHaveClass('tour-target'));
      expect(panel).not.toHaveClass('tour-target');
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(screen.getByText('Take it with you')).toBeTruthy();
      expect(panel).not.toHaveClass('tour-target');
      // The last step shows where Export is.
      await waitFor(() => expect(summary).toHaveClass('tour-target'));
    } finally {
      unmount();
      rail.remove();
      panel.remove();
      file.remove();
    }
  });

  it('rings neither the rail nor its More tools button (owner review)', () => {
    // The dashed ring round the whole rail and the ⋯ at its foot read as a
    // drop zone; the first step points at the stage's own invitation.
    const palette = document.createElement('nav');
    palette.className = 'tool-palette';
    const more = document.createElement('button');
    more.className = 'command-more-toggle';
    palette.appendChild(more);
    document.body.appendChild(palette);
    try {
      const { unmount } = render(
        <WorkspaceTour {...idle} onDismiss={vi.fn()} />
      );
      expect(screen.getByText(/Start in the middle of the stage/)).toBeTruthy();
      expect(palette).not.toHaveClass('tour-target');
      expect(more).not.toHaveClass('tour-target');
      unmount();
    } finally {
      palette.remove();
    }
  });

  it('names the step on its folded line, and the guide when open', () => {
    const props = { ...idle, featureCount: 1, onDismiss: vi.fn() };
    const { rerender, container } = render(
      <WorkspaceTour {...props} minimized />
    );
    const label = () =>
      container.querySelector('.workspace-tour-label')?.textContent;
    expect(label()).toBe('Select to edit');
    expect(container.querySelector('.workspace-tour-count')).toHaveTextContent(
      '2/4'
    );
    rerender(<WorkspaceTour {...props} minimized={false} />);
    expect(label()).toBe('Modeling guide');
    // The section keeps its name either way, for whoever looks for it.
    expect(
      screen.getByRole('region', { name: 'Modeling guide' })
    ).toBeInTheDocument();
  });

  it('tells its ending apart: closed part way, or finished', () => {
    const onDismiss = vi.fn();
    const { unmount } = render(
      <WorkspaceTour {...idle} featureCount={1} onDismiss={onDismiss} />
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Close modeling guide' })
    );
    expect(onDismiss).toHaveBeenLastCalledWith('closed');
    unmount();
    render(
      <WorkspaceTour
        {...idle}
        featureCount={1}
        hasSelection
        startIndex={3}
        onDismiss={onDismiss}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(onDismiss).toHaveBeenLastCalledWith('finished');
  });

  it('finishes by itself once the last step is done', () => {
    const onDismiss = vi.fn();
    const props = { ...idle, featureCount: 1, hasSelection: true };
    const { rerender } = render(
      <WorkspaceTour {...props} startIndex={3} onDismiss={onDismiss} />
    );
    rerender(
      <WorkspaceTour
        {...props}
        exportSeen
        startIndex={3}
        onDismiss={onDismiss}
      />
    );
    expect(onDismiss).toHaveBeenCalledWith('finished');
  });

  it('still teaches the history step when History was already open', () => {
    const { rerender } = render(
      <WorkspaceTour
        {...idle}
        featureCount={1}
        historyOpen
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getByText('Select to edit')).toBeTruthy();
    rerender(
      <WorkspaceTour
        {...idle}
        featureCount={1}
        hasSelection
        historyOpen
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getByText('The history is the model')).toBeTruthy();
  });

  it('hands the keyboard back to where it came from when skipped', () => {
    // Skip unmounted the card with the focus inside it: <body> had it next.
    const onDismiss = vi.fn();
    render(
      <>
        <button type="button">Origin</button>
        <WorkspaceTour {...idle} onDismiss={onDismiss} />
      </>
    );
    const origin = screen.getByRole('button', { name: 'Origin' });
    const skip = screen.getByRole('button', { name: 'Close modeling guide' });
    skip.focus();
    fireEvent.focus(skip, { relatedTarget: origin });
    fireEvent.click(skip);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith('closed');
    expect(origin).toHaveFocus();
  });

  it('finishes into the workspace, not the command bar, when the keyboard came from nowhere', () => {
    // The command bar was the fallback, so "press B" — the first step's own
    // advice — typed a B into search instead of opening Box.
    render(
      <>
        <input className="command-bar-input" aria-label="Command" />
        <WorkspaceTour
          {...idle}
          featureCount={1}
          hasSelection
          onDismiss={vi.fn()}
        />
      </>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const finish = screen.getByRole('button', { name: 'Finish' });
    finish.focus();
    fireEvent.click(finish);
    expect(screen.getByRole('textbox', { name: 'Command' })).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it('skips into the workspace when the keyboard came from nowhere', () => {
    render(
      <>
        <input className="command-bar-input" aria-label="Command" />
        <WorkspaceTour {...idle} onDismiss={vi.fn()} />
      </>
    );
    const skip = screen.getByRole('button', { name: 'Close modeling guide' });
    skip.focus();
    fireEvent.click(skip);
    expect(screen.getByRole('textbox', { name: 'Command' })).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });

  it('announces a step that changes on its own', () => {
    const { rerender } = render(
      <WorkspaceTour {...idle} onDismiss={vi.fn()} />
    );
    const title = screen.getByRole('heading', {
      name: 'Make a shape'
    });
    expect(title.closest('[aria-live="polite"]')).not.toBeNull();
    rerender(<WorkspaceTour {...idle} featureCount={1} onDismiss={vi.fn()} />);
    expect(
      screen
        .getByRole('heading', { name: 'Select to edit' })
        .closest('[aria-live="polite"]')
    ).not.toBeNull();
  });

  it('announces progress while minimized without reopening its content', () => {
    const { rerender } = render(
      <WorkspaceTour {...idle} minimized onDismiss={vi.fn()} />
    );
    rerender(
      <WorkspaceTour {...idle} minimized featureCount={1} onDismiss={vi.fn()} />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'step 2 of 4: Select to edit'
    );
    expect(
      screen.queryByRole('heading', { name: 'Select to edit' })
    ).not.toBeInTheDocument();
  });

  it('skips on the close control without walking anywhere', () => {
    const onDismiss = vi.fn();
    render(<WorkspaceTour {...idle} onDismiss={onDismiss} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Close modeling guide' })
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('marks a target that mounts after the step starts', async () => {
    // The top bar's File menu can land a moment after the card.
    const { unmount } = render(
      <WorkspaceTour
        {...idle}
        featureCount={1}
        hasSelection
        startIndex={3}
        onDismiss={vi.fn()}
      />
    );
    const file = document.createElement('details');
    file.className = 'file-menu';
    const summary = document.createElement('summary');
    file.appendChild(summary);
    document.body.appendChild(file);
    try {
      await waitFor(() =>
        expect(summary.classList.contains('tour-target')).toBe(true)
      );
      unmount();
      expect(summary.classList.contains('tour-target')).toBe(false);
    } finally {
      file.remove();
    }
  });

  it('points to the History rail button with the panel closed and releases it on Next', async () => {
    const { unmount } = render(
      <WorkspaceTour
        {...idle}
        featureCount={1}
        hasSelection
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getByText('The history is the model')).toBeTruthy();
    expect(document.querySelector('.model-panel')).toBeNull();

    // The rail can arrive after the tour, just like the first step's palette.
    const rail = document.createElement('div');
    rail.className = 'rail-panels';
    const history = document.createElement('button');
    history.setAttribute('aria-label', 'History panel');
    rail.appendChild(history);
    document.body.appendChild(rail);
    try {
      await waitFor(() => expect(history).toHaveClass('tour-target'));
      expect(screen.getByText(/in build order/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      expect(screen.getByText('Take it with you')).toBeTruthy();
      expect(history).not.toHaveClass('tour-target');
    } finally {
      unmount();
      rail.remove();
    }
  });
});

describe('WorkspaceTour over a phone stage', () => {
  // happy-dom lays nothing out: the stage and the card report where they
  // stand, a phone's 390 px stage under a 246 px card across its middle.
  function layOut(cardWidth: number, cardLeft = 72) {
    return vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        // The stage and its canvas share one rectangle.
        return this.classList.contains('viewer-area') ||
          this.tagName === 'CANVAS'
          ? DOMRect.fromRect({ x: 0, y: 0, width: 390, height: 844 })
          : DOMRect.fromRect({
              x: cardLeft,
              y: 404,
              width: cardWidth,
              height: 250
            });
      });
  }

  it('asks for the model to be framed clear when its step moves on', () => {
    // A box dragged out in the card's company lands as the step moves to
    // "Select to edit", under the expanded card (preview check on #1964).
    const spy = layOut(246);
    const onCoverStage = vi.fn();
    const { rerender, container } = render(
      <div className="viewer-area">
        <canvas />
        <WorkspaceTour
          {...idle}
          onDismiss={vi.fn()}
          onCoverStage={onCoverStage}
        />
      </div>
    );
    expect(container.textContent).not.toContain('Select to edit');
    const asked = onCoverStage.mock.calls.length;
    rerender(
      <div className="viewer-area">
        <canvas />
        <WorkspaceTour
          {...idle}
          featureCount={1}
          onDismiss={vi.fn()}
          onCoverStage={onCoverStage}
        />
      </div>
    );
    expect(container.textContent).toContain('Select to edit');
    expect(onCoverStage.mock.calls.length).toBeGreaterThan(asked);
    spy.mockRestore();
  });

  it('asks nothing for a card that leaves the clear stage as it was', () => {
    // Off the stage's edge: framing clear of it changes nothing, and a
    // request could only undo the user's pan.
    const spy = layOut(150, 400);
    const onCoverStage = vi.fn();
    const { rerender } = render(
      <div className="viewer-area">
        <canvas />
        <WorkspaceTour
          {...idle}
          onDismiss={vi.fn()}
          onCoverStage={onCoverStage}
        />
      </div>
    );
    rerender(
      <div className="viewer-area">
        <canvas />
        <WorkspaceTour
          {...idle}
          featureCount={1}
          onDismiss={vi.fn()}
          onCoverStage={onCoverStage}
        />
      </div>
    );
    expect(onCoverStage).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('asks for a corner card that stood over the new box', () => {
    // A tablet's or a desktop's 296 px card in its corner, narrower than
    // half the stage (preview check on #1969's parent).
    const spy = layOut(150);
    const onCoverStage = vi.fn();
    const { rerender } = render(
      <div className="viewer-area">
        <canvas />
        <WorkspaceTour
          {...idle}
          onDismiss={vi.fn()}
          onCoverStage={onCoverStage}
        />
      </div>
    );
    const asked = onCoverStage.mock.calls.length;
    rerender(
      <div className="viewer-area">
        <canvas />
        <WorkspaceTour
          {...idle}
          featureCount={1}
          onDismiss={vi.fn()}
          onCoverStage={onCoverStage}
        />
      </div>
    );
    expect(onCoverStage.mock.calls.length).toBeGreaterThan(asked);
    spy.mockRestore();
  });
});
