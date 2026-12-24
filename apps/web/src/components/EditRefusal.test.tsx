import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SelectionCalloutOperation } from '../lib/selectionCallout';
import { enterSkipsExactEntry } from '../lib/exactEntryShortcut';
import { EditRefusal } from './EditRefusal';
import { COMPACT_SHEET_RAISE_EVENT } from './compact/compactSlots';
import { CHANGE_IN_SOURCE_FILE } from '../lib/refusalLanguage';

function refused(
  overrides: Partial<SelectionCalloutOperation> = {}
): SelectionCalloutOperation {
  return {
    title: 'Resize Cylinder',
    phase: 'failed',
    error: { message: 'Refused.', detail: 'kernel words' },
    onEditCulprit: vi.fn(),
    onViewDetails: vi.fn(),
    onKeepLastValid: vi.fn(),
    onSelectAllEdges: vi.fn(),
    ...overrides
  };
}

describe('EditRefusal reproduction export', () => {
  it('offers Save reproduction beside Technical details when one is held', () => {
    const onSaveReproduction = vi.fn();
    render(
      <EditRefusal
        operation={refused({ onSaveReproduction })}
        variant="control"
        unitLabel="mm"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(
      screen.getByRole('button', { name: 'Technical details' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save reproduction' }));
    expect(onSaveReproduction).toHaveBeenCalledOnce();
  });

  // QA 2026-11-14 finding #18: "Technical details" navigated away from the
  // workspace to Settings › Activity log. It now opens the kernel's words in
  // place, and leaves the workspace only when asked to.
  it('shows the technical details in place without leaving the workspace', () => {
    const operation = refused({
      error: {
        message: 'A face next to this one is curved.',
        detail:
          'Remus draft refused: the draft moves a corner of curved face 139'
      }
    });
    render(
      <EditRefusal operation={operation} variant="control" unitLabel="mm" />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(screen.queryByText(/curved face 139/)).toBeNull();
    const technical = screen.getByRole('button', { name: 'Technical details' });
    expect(technical).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(technical);
    expect(technical).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByText(
        'Remus draft refused: the draft moves a corner of curved face 139'
      )
    ).toBeVisible();
    expect(operation.onViewDetails).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open activity log' }));
    expect(operation.onViewDetails).toHaveBeenCalledOnce();
    fireEvent.click(technical);
    expect(screen.queryByText(/curved face 139/)).toBeNull();
  });

  it('offers no export when no refused rebuild is held', () => {
    render(
      <EditRefusal operation={refused()} variant="control" unitLabel="mm" />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(
      screen.queryByRole('button', { name: 'Save reproduction' })
    ).toBeNull();
  });
});

// Recording review: "Edit not applied" in the top bar led only to the log;
// it now reopens the failed edit and asks its Why to open.
describe('EditRefusal reveal request', () => {
  it('opens the Why when asked, on mount and again after it was closed', () => {
    const { rerender } = render(
      <EditRefusal
        operation={refused()}
        variant="bar"
        unitLabel="mm"
        revealRequest={1}
      />
    );
    const why = screen.getByRole('button', { name: 'Why?' });
    expect(why).toHaveAttribute('aria-expanded', 'true');
    expect(why).toHaveFocus();
    fireEvent.click(why);
    expect(why).toHaveAttribute('aria-expanded', 'false');
    rerender(
      <EditRefusal
        operation={refused()}
        variant="bar"
        unitLabel="mm"
        revealRequest={2}
      />
    );
    expect(why).toHaveAttribute('aria-expanded', 'true');
  });

  it('stays closed without a request', () => {
    render(<EditRefusal operation={refused()} variant="bar" unitLabel="mm" />);
    expect(screen.getByRole('button', { name: 'Why?' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });
});

describe('EditRefusal keeps Enter on its own buttons', () => {
  // On a phone the compact sheet carries the refusal while the pick stays
  // armed, and the workspace's key handler took Enter on a focused Why? as
  // the pick's value entry: it opened the keypad and cancelled the press.
  it.each(['control', 'bar'] as const)(
    'leaves Enter on Why? and Use to them, %s variant',
    (variant) => {
      render(
        <EditRefusal
          operation={refused({ keepLastValidLabel: 'Use 4 mm' })}
          variant={variant}
          unitLabel="mm"
        />
      );
      const why = screen.getByRole('button', { name: 'Why?' });
      expect(enterSkipsExactEntry(why)).toBe(true);
      expect(
        enterSkipsExactEntry(screen.getByRole('button', { name: 'Use 4 mm' }))
      ).toBe(true);
      fireEvent.click(why);
      expect(
        enterSkipsExactEntry(
          screen.getByRole('button', { name: 'Close explanation' })
        )
      ).toBe(true);
    }
  );
});

// Preview check of #2466: in an inch view of a millimetre model the card
// named a refused fillet's sizes in millimetres. They read in inches now,
// and Use hands back the proved stored size itself.
describe('EditRefusal in the display unit', () => {
  const inch = { units: 'mm', displayUnits: 'inch' } as const;
  const fillet = (refused: number, proven: number) =>
    refused_({
      title: 'Fillet',
      error: {
        message: `Fillet could not be created on 1 selected edge with radius ${refused}. Try a smaller radius: radius ${proven} builds here.`,
        advice: {
          operation: 'fillet',
          edges: 1,
          kind: 'smaller-size',
          size: proven,
          reason: `Radius ${refused} is too large here; radius ${proven} builds.`
        }
      }
    });
  const refused_ = (overrides: Partial<SelectionCalloutOperation>) =>
    ({
      phase: 'failed' as const,
      onEditCulprit: vi.fn(),
      onViewDetails: vi.fn(),
      onKeepLastValid: vi.fn(),
      onSelectAllEdges: vi.fn(),
      ...overrides
    }) as SelectionCalloutOperation;

  it('names both sizes in inches and tries the proved stored size', () => {
    const onTrySize = vi.fn();
    render(
      <EditRefusal
        operation={fillet(17.75, 12.5)}
        variant="control"
        unitLabel={inch}
        onTrySize={onTrySize}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Why?' }));
    expect(
      screen.getByText(
        'Radius 0.699 in is too large here; radius 0.492 in builds.'
      )
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Use 0.492 in' })[0]!
    );
    expect(onTrySize).toHaveBeenCalledWith(12.5);
  });

  it('keeps the size it offers apart from the refused one', () => {
    render(
      <EditRefusal
        operation={fillet(12.701, 12.699)}
        variant="control"
        unitLabel={inch}
        onTrySize={vi.fn()}
      />
    );
    expect(
      screen.getAllByRole('button', { name: 'Use 0.49996 in' }).length
    ).toBeGreaterThan(0);
  });
});

// A refused drag left the last preview that built on the stage beside the
// refused value, and nothing said which size the shape was.
describe('EditRefusal over a preview kept on the stage', () => {
  it.each(['bar', 'control'] as const)('names its size (%s)', (variant) => {
    render(
      <EditRefusal
        operation={refused({
          shownSizeLabel: 'Showing 4 mm, the last size that builds'
        })}
        variant={variant}
        unitLabel="mm"
      />
    );
    // Seen without opening Why?.
    expect(
      screen.getByText('Showing 4 mm, the last size that builds')
    ).toBeVisible();
    expect(screen.queryByText('Solid unchanged')).toBeNull();
  });

  it('says the solid is unchanged where no preview is kept', () => {
    render(
      <EditRefusal operation={refused()} variant="control" unitLabel="mm" />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Solid unchanged');
    expect(screen.queryByText(/^Showing/)).toBeNull();
  });
});

// Issue #3309: in the compact sheet a refused drag's line stood at peek with
// its Why? cut off under it, and the explanation it opened stood below the
// fold. The refusal now asks the sheet for room, as a command's does.
describe('EditRefusal in the compact sheet', () => {
  it('asks the sheet for room when it appears and when its Why opens', () => {
    const raises: string[] = [];
    const host = document.createElement('div');
    host.addEventListener(COMPACT_SHEET_RAISE_EVENT, (event) =>
      raises.push((event as CustomEvent<string>).detail)
    );
    document.body.append(host);
    const { rerender } = render(
      <EditRefusal operation={refused()} variant="control" unitLabel="mm" />,
      { container: host }
    );
    expect(raises).toEqual(['half']);
    const why = screen.getByRole('button', { name: 'Why?' });
    fireEvent.click(why);
    expect(raises).toEqual(['half', 'half']);
    // The explanation stays the accessible group Why? controls.
    expect(why).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('group', { name: 'Can’t resize this cylinder here' })
    ).toHaveTextContent('Refused.');
    // Rendering the same refusal again asks for nothing more.
    rerender(
      <EditRefusal operation={refused()} variant="control" unitLabel="mm" />
    );
    expect(raises).toEqual(['half', 'half']);
    host.remove();
  });
});

// Review of #3314: a held drag of an imported tee's wall reports its
// refusal whole (`reportRadiusPreviewFailure`). Its Why explains all of it,
// the way out included, wherever the refusal stands.
describe('a held imported-wall refusal', () => {
  const cause =
    "This wall meets another curved face along a curve, such as where a tee's branch joins its run. Resizing can't follow that curve yet.";
  const held = refused({
    error: {
      message: `${cause} ${CHANGE_IN_SOURCE_FILE}`,
      detail:
        'offset: move-face does not support face Id(1) (cylinder): partial-wall boundaries must be lines and circles',
      category: 'unsupported',
      code: 'unsupported_move_face'
    }
  });

  it.each(['control', 'bar'] as const)(
    'explains the cause and the way out in full (%s)',
    (variant) => {
      const sheet = document.createElement('div');
      // The compact sheet's page, which the bar stands in on a phone.
      if (variant === 'bar') sheet.className = 'compact-sheet';
      document.body.append(sheet);
      render(
        <EditRefusal operation={held} variant={variant} unitLabel="mm" />,
        {
          container: sheet
        }
      );
      const why = screen.getByRole('button', { name: 'Why?' });
      fireEvent.click(why);
      expect(why).toHaveAttribute('aria-expanded', 'true');
      const card = document.getElementById(why.getAttribute('aria-controls')!);
      expect(card).toHaveAttribute('role', 'group');
      expect(card).toHaveTextContent(cause);
      expect(card).toHaveTextContent(CHANGE_IN_SOURCE_FILE);
      expect(card).not.toHaveTextContent(/History instead/);
      sheet.remove();
    }
  );
});
