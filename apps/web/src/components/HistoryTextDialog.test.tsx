import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch,
  setParameter
} from '@openzcad/document-core';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import { printHistory, readHistoryText } from '@openzcad/scripting';
import { MAX_SKETCH_SPLINE_POINTS, toUserId } from '@openzcad/shared';
import type { ProjectDocument } from '@openzcad/shared';
import HistoryTextDialog from './HistoryTextDialog';
import type { PatchSource } from './modelPanels/modelPanelProps';
import { HistoryTextHost } from './modelPanels/HistoryTextHost';
import { useHistoryText } from './modelPanels/panelViews';

function block(width: string) {
  let document = createProjectDocument('Bracket', toUserId('owner'));
  document = setParameter(document, {
    name: 'width',
    expression: width,
    quantity: 'length'
  });
  return addPrimitiveFeature(document, {
    name: 'Block',
    primitiveKind: 'box',
    dimensions: { width: 'width', height: 20, depth: 10 }
  });
}

function textArea(): HTMLTextAreaElement {
  return screen.getByLabelText(/History text, \d+ lines/);
}

/** The dialog drawn from workspace-held state, as HistoryTextHost does. */
function Held({
  document,
  onApply
}: {
  document: ProjectDocument;
  onApply(proposal: CadPatchProposal, source: PatchSource): Promise<boolean>;
}) {
  const view = useHistoryText(document.projectId);
  return (
    <>
      <button type="button" onClick={view.toggle}>
        Open history text
      </button>
      {view.open && (
        <HistoryTextDialog
          document={document}
          onApply={onApply}
          session={view}
          onClose={view.close}
        />
      )}
    </>
  );
}

/** The workspace's own host, with the notice it can put up. */
function Hosted({
  document,
  onAnnounce
}: {
  document: ProjectDocument;
  onAnnounce(message: string, action: { label: string; run(): void }): void;
}) {
  const view = useHistoryText(document.projectId);
  return (
    <>
      <button type="button" onClick={view.toggle}>
        Open history text
      </button>
      <HistoryTextHost
        view={view}
        document={document}
        onApply={vi.fn()}
        onAnnounce={onAnnounce}
      />
    </>
  );
}

/** What selecting everything and copying puts on the clipboard. */
function copied(): string {
  let text = '';
  textArea().setSelectionRange(0, textArea().value.length);
  fireEvent.copy(textArea(), {
    clipboardData: {
      setData: (_type: string, value: string) => {
        text = value;
      }
    }
  });
  return text;
}

function type(value: string) {
  fireEvent.change(textArea(), { target: { value } });
}

describe('HistoryTextDialog', () => {
  it('says a closed edit is kept, and opens it again from there', async () => {
    // Escape took the dialog and the edit off the screen without a word.
    const user = userEvent.setup();
    const onAnnounce =
      vi.fn<
        (message: string, action: { label: string; run(): void }) => void
      >();
    render(<Hosted document={block('40')} onAnnounce={onAnnounce} />);
    const open = () =>
      user.click(screen.getByRole('button', { name: 'Open history text' }));
    await open();
    await screen.findByRole('dialog', { name: 'History as text' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onAnnounce).not.toHaveBeenCalled();

    await open();
    const edited = textArea().value.replace('height: 20', 'height: 25');
    type(edited);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onAnnounce).toHaveBeenCalledExactlyOnceWith(
      'Text edit kept, not applied.',
      expect.objectContaining({ label: 'Reopen' })
    );
    act(() => {
      onAnnounce.mock.calls[0]![1].run();
    });
    expect(textArea().value).toBe(edited);
  });

  it('shows the history as text that reads back to the same document', () => {
    const document = block('40 mm');
    render(<HistoryTextDialog document={document} onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'History as text' });
    expect(dialog).toHaveAccessibleDescription(
      /Every parameter and step of Bracket.*read only/
    );
    expect(textArea().value).toMatch(/param #\S+ width: length = `40 mm`/);
    expect(textArea().value).toMatch(/primitive #\S+ "Block" -> #\S+/);
    expect(textArea()).toHaveAttribute('readonly');
    // Drawn with short ids, copied with whole ones.
    expect(textArea().value).toMatch(/param #[0-9a-f]{4} width/);
    expect(copied()).toBe(printHistory(document));
    expect(readHistoryText(copied(), document).diagnostics).toEqual([]);
    // Read only: no editing actions.
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  it('follows an edit made in the app while the text is unedited', () => {
    const document = block('40 mm');
    const view = render(
      <HistoryTextDialog
        document={document}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );
    view.rerender(
      <HistoryTextDialog
        document={{ ...block('55 mm'), version: document.version + 1 }}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(textArea().value).toContain('width: length = `55 mm`');
  });

  it('checks an edit, lists its problems by line and applies a clean one', async () => {
    const user = userEvent.setup();
    const document = block('40 mm');
    const onApply = vi.fn().mockResolvedValue(true);
    render(
      <HistoryTextDialog
        document={document}
        onApply={onApply}
        onClose={vi.fn()}
      />
    );
    const original = textArea().value;
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();

    type(original.replace('height: 20', 'height: `30 deg`'));
    await user.click(screen.getByRole('button', { name: 'Check' }));
    const problems = screen.getByRole('list', { name: 'Problems' });
    expect(problems).toHaveTextContent(/Line \d+, column \d+/);
    expect(screen.getByRole('status')).toHaveTextContent(
      '1 problem to fix before applying.'
    );
    expect(textArea()).toHaveAttribute('aria-invalid', 'true');
    await user.click(
      screen.getByRole('button', { name: /Line \d+, column \d+/ })
    );
    expect(
      textArea().value.slice(textArea().selectionStart, textArea().selectionEnd)
    ).toBe('`30 deg`');

    type(original.replace('height: 20', 'height: 25'));
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByRole('list', { name: 'Changes' })).toHaveTextContent(
      'Edit Block: dimensions'
    );
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledTimes(1);
    const [proposal, source] = onApply.mock.calls[0]! as [
      CadPatchProposal,
      PatchSource
    ];
    expect(source).toMatchObject({
      label: 'Edit history text',
      baseVersion: document.version
    });
    expect(proposal.operations).toEqual([
      expect.objectContaining({
        kind: 'update_feature',
        data: { dimensions: { width: 'width', height: 25, depth: 10 } }
      })
    ]);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Applied as one undo step.'
    );
  });

  it('keeps Apply unavailable while a spline holds too many points (#2303)', async () => {
    const user = userEvent.setup();
    const sketch = addSketchFeature(
      createProjectDocument('Outline', toUserId('owner')),
      {
        name: 'Outline',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          {
            objectKind: 'spline',
            method: 'control',
            degree: 3,
            closed: true,
            points: Array.from(
              { length: MAX_SKETCH_SPLINE_POINTS },
              (_, index) => {
                const angle = (2 * Math.PI * index) / MAX_SKETCH_SPLINE_POINTS;
                return {
                  x: Math.round(20 * Math.cos(angle)),
                  y: Math.round(20 * Math.sin(angle) * 10) / 10
                };
              }
            )
          }
        ]
      }
    );
    const document = extrudeSketch(sketch.document, {
      name: 'Pad',
      sketchId: sketch.sketchId,
      distance: 8
    }).document;
    const onApply = vi.fn();
    render(<Held document={document} onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    const apply = () => screen.getByRole('button', { name: 'Apply' });
    const original = textArea().value;
    const first = '{ x: 20, y: 0 }';
    expect(original).toContain(first);

    const tooMany = original.replace(first, `{ x: 0.5, y: 0.5 }, ${first}`);
    type(tooMany);
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByRole('list', { name: 'Problems' })).toHaveTextContent(
      `A spline holds at most ${MAX_SKETCH_SPLINE_POINTS} points; this one has ${MAX_SKETCH_SPLINE_POINTS + 1}.`
    );
    expect(apply()).toBeDisabled();
    expect(textArea()).not.toHaveAttribute('readonly');

    // Another edit that keeps all 65 points does not make Apply available,
    // and the status says what does.
    type(tooMany.replace('{ x: 0.5, y: 0.5 }', '{ x: 0.75, y: 0.5 }'));
    expect(apply()).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Check the edit again before applying.'
    );
    // Nor does closing the dialog and opening it again.
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    expect(textArea().value).toContain('{ x: 0.75, y: 0.5 }');
    expect(apply()).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();

    // Moving an existing point instead is a draft Apply takes once Check
    // passes.
    type(original.replace(first, '{ x: 21, y: 0 }'));
    expect(apply()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByRole('status')).toHaveTextContent(
      '1 change ready to apply.'
    );
    expect(apply()).toBeEnabled();
  });

  it('keeps an edit, and refuses to apply it, once the model changes under it', async () => {
    const user = userEvent.setup();
    const document = block('40 mm');
    const onApply = vi.fn();
    const view = render(
      <HistoryTextDialog
        document={document}
        onApply={onApply}
        onClose={vi.fn()}
      />
    );
    const edited = textArea().value.replace('height: 20', 'height: 25');
    type(edited);
    view.rerender(
      <HistoryTextDialog
        document={{ ...document, version: document.version + 1 }}
        onApply={onApply}
        onClose={vi.fn()}
      />
    );
    expect(textArea().value).toBe(edited);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The model changed since this draft was started'
    );
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Reload text' }));
    expect(textArea().value).not.toBe(edited);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('refuses an edit started against another copy of the same version', async () => {
    const user = userEvent.setup();
    const document = block('40 mm');
    const onApply = vi.fn();
    const view = render(
      <HistoryTextDialog
        document={document}
        onApply={onApply}
        onClose={vi.fn()}
      />
    );
    const edited = textArea().value.replace('height: 20', 'height: 25');
    type(edited);
    // A cloud copy taken in a conflict, or a collaborator's change, can
    // carry the same version number with other content: here another
    // parameter. Applied, the whole old text would write `40 mm` back.
    const other = block('55 mm');
    view.rerender(
      <HistoryTextDialog
        document={{
          ...other,
          projectId: document.projectId,
          version: document.version
        }}
        onApply={onApply}
        onClose={vi.fn()}
      />
    );
    expect(textArea().value).toBe(edited);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The model changed since this draft was started'
    );
    const apply = screen.getByRole('button', { name: 'Apply' });
    expect(apply).toBeDisabled();
    await user.click(apply);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('cannot apply while editing is blocked, and says why', () => {
    render(
      <HistoryTextDialog
        document={block('40 mm')}
        editBlocked="View mode is read-only — switch to Build to edit"
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );
    type(textArea().value.replace('height: 20', 'height: 25'));
    const apply = screen.getByRole('button', { name: 'Apply' });
    expect(apply).toBeDisabled();
    expect(apply).toHaveAttribute(
      'title',
      'View mode is read-only — switch to Build to edit'
    ); // Shown, not only in a tooltip a phone never displays.
    expect(screen.getByRole('status')).toHaveTextContent(
      'View mode is read-only — switch to Build to edit'
    );
  });

  it('copies the text and closes on Escape and Close', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });
    const onClose = vi.fn();
    const document = block('40 mm');
    render(<HistoryTextDialog document={document} onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    // The format's own text, whole ids included, not the short ones drawn.
    expect(writeText).toHaveBeenCalledWith(printHistory(document));
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
    await act(async () => {
      await user.keyboard('{Escape}');
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('cuts and drags a selection out with whole ids', () => {
    const document = block('40 mm');
    const { container } = render(
      <HistoryTextDialog
        document={document}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(container).toBeTruthy();
    const field = textArea();
    const short = field.value;
    const whole = printHistory(document);
    expect(short).not.toBe(whole);
    const taken: string[] = [];
    const transfer = {
      setData: (_type: string, value: string) => taken.push(value)
    };
    field.setSelectionRange(0, short.length);
    fireEvent.dragStart(field, { dataTransfer: transfer });
    fireEvent.cut(field, { clipboardData: transfer });
    expect(taken).toEqual([whole, whole]);
    expect(textArea()).toHaveValue('');
    // Pasted back, it is the text it was, with nothing to apply.
    type(taken[1]!);
    expect(textArea()).toHaveValue(short);
  });

  it('says so when copying is refused', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }
    });
    render(<HistoryTextDialog document={block('40 mm')} onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Copy failed; select the text instead.'
    );
  });

  it('keeps the exact rebuild refusal with the draft it refused (#2141)', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) }
    });
    const document = block('40 mm');
    const reason =
      'Feature "Path pattern": 8 copies 25 apart need 175 of path, and the path is 173.664 long all the way round.';
    const onApply = vi.fn(
      async (_proposal: CadPatchProposal, source: PatchSource) => {
        source.refused?.(reason);
        return false;
      }
    );
    render(<Held document={document} onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    const edited = textArea().value.replace('height: 20', 'height: 25');
    type(edited);
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledOnce();
    // Shown in the dialog itself, as an alert beside the retained draft.
    const refusal = () =>
      within(
        screen.getByRole('dialog', { name: 'History as text' })
      ).queryByRole('alert');
    expect(refusal()).toHaveTextContent(`Apply refused: ${reason}`);
    expect(screen.getByRole('status')).toHaveTextContent('Not applied.');
    expect(textArea().value).toBe(edited);
    // Check passes the text again but does not rebuild it, Copy only
    // copies, and closing keeps the draft: none of them drops the reason.
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByRole('status')).toHaveTextContent('ready to apply');
    expect(refusal()).toHaveTextContent(reason);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(refusal()).toHaveTextContent(reason);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    expect(refusal()).toHaveTextContent(reason);
    // A correction clears it: the reason belongs to the text refused.
    type(edited.replace('height: 25', 'height: 24'));
    expect(refusal()).toBeNull();
  });

  it('drops a refusal whose draft was reloaded while it was checked (#2141)', async () => {
    const user = userEvent.setup();
    const document = block('40 mm');
    let settle!: () => void;
    const onApply = vi.fn(
      (_proposal: CadPatchProposal, source: PatchSource) =>
        new Promise<boolean>((resolve) => {
          settle = () => {
            source.refused?.(
              'Feature "Hole": A selected face no longer exists.'
            );
            resolve(false);
          };
        })
    );
    const view = render(<Held document={document} onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    type(textArea().value.replace('height: 20', 'height: 25'));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    // A collaborator's edit lands meanwhile, and the draft is reloaded.
    const moved = { ...document, version: document.version + 1 };
    view.rerender(<Held document={moved} onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Reload text' }));
    await act(async () => settle());
    expect(screen.queryByText(/A selected face no longer exists/)).toBeNull();
    expect(textArea().value).toMatch(/height: 20/);
  });

  it('keeps a late refusal off the same text drafted in another project (#2141)', async () => {
    const user = userEvent.setup();
    const document = block('40 mm');
    let settle!: () => void;
    const onApply = vi.fn(
      (_proposal: CadPatchProposal, source: PatchSource) =>
        new Promise<boolean>((resolve) => {
          settle = () => {
            source.refused?.(
              'Feature "Shell": shell output is not a valid closed solid.'
            );
            resolve(false);
          };
        })
    );
    const view = render(<Held document={document} onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    const edited = textArea().value.replace('height: 20', 'height: 25');
    type(edited);
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    // A copy opened from the library prints the same history text.
    const copy = { ...document, projectId: 'project_copy' } as ProjectDocument;
    view.rerender(<Held document={copy} onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    type(edited);
    await act(async () => settle());
    expect(screen.queryByText(/not a valid closed solid/)).toBeNull();
    expect(textArea().value).toBe(edited);
  });

  it('shows how an Apply ended in a dialog opened again while it ran', async () => {
    const user = userEvent.setup();
    const document = block('40 mm');
    let refuse!: (applied: boolean) => void;
    const onApply = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          refuse = resolve;
        })
    );
    render(<Held document={document} onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    type(textArea().value.replace('height: 20', 'height: 25'));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(screen.getByRole('status')).toHaveTextContent('Checking');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Open history text' }));
    expect(screen.getByRole('status')).toHaveTextContent('Checking');
    await act(async () => refuse(false));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Not applied. The status bar says why.'
    );
  });
});
