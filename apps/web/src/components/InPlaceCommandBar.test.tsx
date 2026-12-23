import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import {
  toBodyId,
  type FaceTopologyReferenceV5,
  type FeatureId
} from '@openzcad/shared';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { InPlaceCommandBar } from './InPlaceCommandBar';
import type { FacePick } from '../lib/inPlace/tools';
import { foldCommandOptions } from '../lib/inPlace/optionsFold';
import { SectionHidesEditNotice } from './SectionHidesEditNotice';
import { previewExpression } from '../lib/model';
import { typedExpressionText } from '../lib/typedNumber';
import type { EntryRefusal } from '../hooks/useInPlaceCommand';
import { SPLIT_EDGE_PLANE_SENTENCES } from '../lib/refusalLanguage';
import {
  ParameterDefinitionProvider,
  type ParameterDefinition
} from './forms/parameterDefinition';

describe('InPlaceCommandBar', () => {
  it('reads a notice on its own row, beside a refusal as well as a preview', () => {
    const turnOff = vi.fn();
    const notice = <SectionHidesEditNotice onTurnOff={turnOff} />;
    const command = (refusal: string | null, shown: boolean) => (
      <InPlaceCommandBar
        title="Shell"
        hint="1 open · drag the wall"
        canFinish={refusal === null}
        refusal={refusal}
        notice={shown ? notice : null}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const { container, rerender } = render(command(null, false));
    expect(container.querySelector('.in-place-command-notice')).toBeNull();
    rerender(command(null, true));
    const bar = screen.getByRole('group', { name: 'Shell command' });
    const row = bar.querySelector('.in-place-command-notice');
    expect(row).toHaveTextContent('Section view hides part of this face');
    rerender(command('The wall is too thick for this body.', true));
    expect(bar).toHaveClass('refused');
    fireEvent.click(
      within(bar).getByRole('button', { name: 'Turn off section' })
    );
    expect(turnOff).toHaveBeenCalledOnce();
  });

  it('says why a row has nothing to choose, and what a preview only draws wrong', () => {
    const { container } = render(
      <InPlaceCommandBar
        title="Extrude"
        hint="Drag the arrow"
        previewDetail="Its display mesh has gaps."
        canFinish={false}
        options={[
          {
            id: 'target',
            label: 'Target body',
            value: '',
            choices: [],
            empty: 'No other body to cut'
          }
        ]}
        onOption={vi.fn()}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByText('No other body to cut')).toBeInTheDocument();
    expect(container.querySelector('.in-place-param-segments')).toBeNull();
    expect(container.querySelector('.in-place-command-hint')).toHaveTextContent(
      /^Drag the arrow$/
    );
    expect(screen.getByText('Details').closest('details')).toHaveTextContent(
      'Its display mesh has gaps.'
    );
  });

  it('lists Boolean operands by role and removes the named tool pick', () => {
    const base = {
      bodyId: toBodyId('base'),
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 10, z: 10 }
    };
    const tool = { ...base, bodyId: toBodyId('tool') };
    const remove = vi.fn();
    render(
      <InPlaceCommandBar
        title="Union"
        hint="2 bodies"
        canFinish
        booleanOperands={{
          bodies: [base, tool],
          name: (id) => (id === base.bodyId ? 'Plate' : 'Boss'),
          remove
        }}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    screen.getByLabelText('Union options').closest('details')!.open = true;
    const list = within(screen.getByRole('list', { name: 'Boolean operands' }));
    const [first, second] = list.getAllByRole('listitem');
    expect(first).toHaveTextContent('Base · Plate');
    expect(second).toHaveTextContent('Tool · Boss');
    fireEvent.click(list.getByRole('button', { name: 'Remove 2 Tool · Boss' }));
    expect(remove).toHaveBeenCalledExactlyOnceWith(tool);
  });

  it('swaps the Base and first Tool in one press, once there are two', () => {
    const body = (id: string) => ({
      bodyId: toBodyId(id),
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 10, z: 10 }
    });
    const swap = vi.fn();
    const command = (bodies: ReturnType<typeof body>[]) => (
      <InPlaceCommandBar
        title="Subtract"
        hint="Cut Peg from Block · pick more"
        canFinish
        booleanOperands={{ bodies, name: (id) => id, remove: vi.fn(), swap }}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const { rerender } = render(command([body('Block')]));
    screen.getByLabelText('Subtract options').closest('details')!.open = true;
    expect(
      screen.queryByRole('button', { name: 'Swap base and tool' })
    ).toBeNull();
    rerender(command([body('Block'), body('Peg')]));
    fireEvent.click(screen.getByRole('button', { name: 'Swap base and tool' }));
    expect(swap).toHaveBeenCalledOnce();
  });

  it('shows a refused re-pick whole, naming what reads the moved operand (M11)', () => {
    const sentence =
      'Subtract cannot change its bodies this way: Offset face uses faces or edges from Post Body, which would move onto another body. Edit or delete Offset face first.';
    render(
      <InPlaceCommandBar
        title="Edit Subtract"
        hint="2 bodies"
        canFinish={false}
        refusal={sentence}
        refusalFeatureName="Subtract"
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const bar = screen.getByRole('group', { name: 'Edit Subtract command' });
    expect(within(bar).getByRole('status')).toHaveTextContent(sentence);
    expect(within(bar).getByRole('button', { name: /Done/ })).toBeDisabled();
  });

  it('switches the Base and Tool labels on the model off and on (M11)', () => {
    const base = {
      bodyId: toBodyId('plate'),
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 10, z: 10 }
    };
    const onToggle = vi.fn();
    const command = (shown: boolean, bodies = [base]) => (
      <InPlaceCommandBar
        title="Subtract"
        hint="1 body"
        canFinish={false}
        booleanOperands={{
          bodies,
          name: () => 'Plate',
          remove: vi.fn(),
          labels: { shown, onToggle }
        }}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const { rerender } = render(command(true));
    screen.getByLabelText('Subtract options').closest('details')!.open = true;
    const box = screen.getByRole('checkbox', {
      name: 'Base and Tool labels on the model'
    });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(command(false));
    expect(box).not.toBeChecked();
    // Nothing picked, nothing to label: no switch.
    rerender(command(true, []));
    expect(
      screen.queryByRole('checkbox', {
        name: 'Base and Tool labels on the model'
      })
    ).toBeNull();
  });

  it('confirms from the focused instructions only when ready and leaves child controls their Enter key', () => {
    const onDone = vi.fn();
    const command = (canFinish: boolean, locked = false) => (
      <InPlaceCommandBar
        title="Box"
        hint="Drag a footprint"
        canFinish={canFinish}
        locked={locked}
        onDone={onDone}
        onCancel={vi.fn()}
      />
    );
    const { rerender } = render(command(false));
    const instructions = screen.getByRole('group', { name: 'Box command' });
    fireEvent.keyDown(instructions, { key: 'Enter' });
    rerender(command(true, true));
    fireEvent.keyDown(instructions, { key: 'Enter' });
    rerender(command(true));
    fireEvent.keyDown(screen.getByRole('button', { name: /Cancel/ }), {
      key: 'Enter'
    });
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.keyDown(instructions, { key: 'Enter' });
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('focuses the new command with its instructions and returns to the viewport on dismissal', () => {
    const workspace = (open: boolean) => (
      <div className="viewer-area">
        <section
          className="viewer-shell"
          aria-label="3D viewport"
          tabIndex={-1}
        />
        {open && (
          <InPlaceCommandBar
            title="Fillet"
            hint="Click the edges to fillet"
            canFinish={false}
            onDone={vi.fn()}
            onCancel={vi.fn()}
          />
        )}
      </div>
    );
    const { rerender } = render(workspace(true));
    const command = screen.getByRole('group', { name: 'Fillet command' });
    expect(command).toHaveFocus();
    expect(command).toHaveAccessibleDescription('Click the edges to fillet');
    screen.getByRole('button', { name: /Cancel/ }).focus();
    rerender(workspace(false));
    expect(screen.getByRole('region', { name: '3D viewport' })).toHaveFocus();
  });

  // QA 2026-11-14 finding #18: the bar's status line showed the rebuild's
  // warning as written, kernel ids and all.
  it.each([
    [
      'Draft',
      'Remus draft refused: the draft moves a corner of curved face 139; re-trimming a curved neighbour against the taper is not implemented',
      "A face next to this one is curved, and re-trimming a curved face to fit isn't supported yet. Try faces that only meet flat faces."
    ],
    [
      'Split',
      'the cutting plane crosses curved edge 36; trimming a curve to the plane is not implemented here, and a chord across it would not be the same edge',
      "The cutting plane crosses a curved edge, which splitting can't trim yet. Move the plane so it misses fillets and curved edges."
    ],
    [
      'Solid offset',
      'Remus solid offset refused: assembly failed: wire loop walk: no unvisited edge from vertex 2685',
      'Solid offset could not rebuild this body exactly. The kernel did not name an unsupported face or a size limit.'
    ]
  ])(
    'leads a %s refusal with plain words and keeps the kernel text behind details',
    (title, diagnostic, sentence) => {
      render(
        <InPlaceCommandBar
          title={title}
          hint="Pick faces"
          refusal={diagnostic}
          canFinish={false}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      expect(screen.getByRole('status').textContent).toBe(sentence);
      const disclosure = screen.getByText('Why?').closest('details');
      expect(disclosure).toHaveProperty('open', false);
      expect(disclosure?.textContent).toContain(diagnostic);
    }
  );

  // U11: a kernel refusal names the input to change, ahead of the sentence
  // its translation writes (a prefix on the raw text would be rewritten away).
  it('names the refused input ahead of a translated kernel sentence', () => {
    const diagnostic =
      'Remus draft refused: the draft moves a corner of curved face 139; re-trimming a curved neighbour against the taper is not implemented';
    render(
      <InPlaceCommandBar
        title="Draft"
        hint="Pick faces"
        refusal={diagnostic}
        refusalInput="Draft angle"
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status').textContent).toBe(
      "Draft angle: A face next to this one is curved, and re-trimming a curved face to fit isn't supported yet. Try faces that only meet flat faces."
    );
    expect(screen.getByText('Why?').closest('details')?.textContent).toContain(
      diagnostic
    );
  });

  // M11 (D2): a Split plane picked as two edges that give none is refused
  // by its own code, before any rebuild: its sentence is the product's own,
  // shown as written under the Plane input, with no Why? of its own.
  it.each(Object.entries(SPLIT_EDGE_PLANE_SENTENCES))(
    'shows the %s edge-plane refusal as written, after Plane',
    (_code, sentence) => {
      render(
        <InPlaceCommandBar
          title="Split"
          hint="Pick a plane or flat face, or two straight edges"
          refusal={sentence}
          refusalInput="Plane"
          canFinish={false}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      expect(screen.getByRole('status').textContent).toBe(`Plane: ${sentence}`);
      expect(screen.queryByText('Why?')).toBeNull();
      expect(screen.getByRole('button', { name: /Done/ })).toBeDisabled();
    }
  );

  // M11 (D4): a Mirror of several bodies names the body it could not
  // mirror, and says to take it out, around whatever the kernel's sentence
  // translates to; neither is left to its Why?.
  it.each([
    [
      'an untyped',
      'Feature "Mirror 3": Mirror plane normal must be finite and non-zero.',
      null
    ],
    [
      'the typed missing-source',
      'Feature "Mirror 3": Mirror target is unavailable.',
      { category: 'invalid_input', code: 'mirror_source_unavailable' }
    ],
    [
      'a typed',
      'Remus mirror refused: the shell is open',
      { category: 'invalid-input', code: 'open-shell' }
    ]
  ] as const)(
    'names a refused pick ahead of %s kernel sentence, with its advice',
    (_kind, diagnostic, classification) => {
      render(
        <InPlaceCommandBar
          title="Mirror"
          hint="2 bodies · Slide the plane, or pick another"
          refusal={diagnostic}
          refusalClassification={classification}
          refusalPick={{
            name: 'Back block',
            advice: 'Remove it from the picks, or pick another plane.'
          }}
          canFinish={false}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      const headline = screen.getByRole('status').textContent ?? '';
      expect(headline).toMatch(/^Back block: \S/);
      expect(headline).toMatch(
        / Remove it from the picks, or pick another plane\.$/
      );
    }
  );

  // The typed sentence reads on after the body's name, then the advice.
  it('reads a missing Mirror source as one line after its name', () => {
    render(
      <InPlaceCommandBar
        title="Mirror"
        hint="2 bodies · Slide the plane, or pick another"
        refusal={'Feature "Mirror 3": Mirror target is unavailable.'}
        refusalClassification={{
          category: 'invalid_input',
          code: 'mirror_source_unavailable'
        }}
        refusalPick={{
          name: 'Back block',
          advice: 'Remove it from the picks, or pick another plane.'
        }}
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status').textContent).toBe(
      "Back block: The body to mirror isn't built at this point in the history. It may be suppressed, or its feature may have failed. Remove it from the picks, or pick another plane."
    );
  });

  it('shows an adapter sentence as it is, with nothing to disclose', () => {
    const sentence =
      'Fillet could not be created on 1 selected edge with radius 30. Try a smaller radius: radius 15 builds here.';
    render(
      <InPlaceCommandBar
        title="Fillet"
        hint="Pick edges"
        refusal={sentence}
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
        unitLabel="mm"
      />
    );
    expect(screen.getByRole('status').textContent).toBe(
      'Fillet could not be created on 1 selected edge with radius 30 mm. Try a smaller radius: radius 15 mm builds here.'
    );
    expect(screen.queryByText('Why?')).toBeNull();
  });

  it('explains a body-removing cut and preserves its diagnostic behind details', () => {
    const diagnostic = 'Empty result: cut target fully contained in tool';
    render(
      <InPlaceCommandBar
        title="Hole"
        hint="Drag the diameter"
        refusal={diagnostic}
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status').textContent).toContain(
      'This cut would remove the entire target body'
    );
    const disclosure = screen.getByText('Why?').closest('details');
    expect(disclosure).toHaveProperty('open', false);
    expect(disclosure?.textContent).toContain(diagnostic);
  });

  it('answers Why? in plain words first, and Escape closes it before the command', () => {
    // It opened on the kernel's text alone, and Escape over it ended the
    // command.
    const diagnostic = 'Empty result: cut target fully contained in tool';
    const onCancel = vi.fn();
    const onEscape = vi.fn();
    window.addEventListener('keydown', onEscape);
    render(
      <InPlaceCommandBar
        title="Hole"
        hint="Drag the diameter"
        refusal={diagnostic}
        canFinish={false}
        onDone={vi.fn()}
        onCancel={onCancel}
      />
    );
    const why = screen.getByText('Why?');
    const disclosure = why.closest('details')!;
    disclosure.open = true;
    fireEvent(disclosure, new Event('toggle'));
    const [explanation, unchanged, technical] = [
      ...disclosure.querySelectorAll('p')
    ].map((paragraph) => paragraph.textContent);
    expect(explanation).toMatch(/^This cut would remove the entire target/);
    expect(unchanged).toBe('The model is unchanged.');
    expect(screen.getByText('Technical details')).toBeInTheDocument();
    expect(technical).toBe(diagnostic);
    fireEvent.keyDown(why, { key: 'Escape' });
    expect(disclosure.open).toBe(false);
    expect(onEscape).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    window.removeEventListener('keydown', onEscape);
  });

  it('puts a menu with nothing chosen on no entry of its own', () => {
    const onOption = vi.fn();
    render(
      <InPlaceCommandBar
        title="Move"
        hint="Pick a body to move"
        options={[
          {
            id: 'body',
            label: 'Body',
            value: '',
            choices: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((name) => ({
              value: name,
              label: `Box ${name}`
            }))
          }
        ]}
        onOption={onOption}
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const menu = screen.getByRole('combobox', { name: 'Body', hidden: true });
    expect(menu).toHaveDisplayValue('Choose…');
    fireEvent.change(menu, { target: { value: 'A' } });
    expect(onOption).toHaveBeenCalledWith('body', 'A');
  });

  it('names the size a preview kept under the refusal shows', () => {
    const props = {
      title: 'Fillet',
      hint: 'Drag the radius',
      canFinish: false,
      onDone: vi.fn(),
      onCancel: vi.fn()
    };
    const shows = 'Showing Radius 2 mm, the last size that builds';
    const view = render(
      <InPlaceCommandBar {...props} refusal="Too big." refusalShows={shows} />
    );
    expect(screen.getByText(shows)).toBeVisible();
    // It goes with the refusal it stands under.
    view.rerender(<InPlaceCommandBar {...props} refusalShows={shows} />);
    expect(screen.queryByText(shows)).toBeNull();
  });

  it('offers the rest of a refusal too long for its three lines', () => {
    // F014: an oversized fillet's "Try a smaller radius: radius 11.8 builds
    // here." sat past the one-line ellipsis, reachable only by tooltip.
    const refusal =
      'Feature "Fillet": Fillet could not be created on 1 selected edge with radius 1000. Try a smaller radius: radius 11.8 builds here.';
    const scrollHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollHeight'
    );
    const clientHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientHeight'
    );
    // Laid out, the clamped hint holds 3 of its 4 lines.
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return 64;
      }
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return 48;
      }
    });
    try {
      render(
        <InPlaceCommandBar
          title="Fillet"
          hint="Drag the radius"
          refusal={refusal}
          canFinish={false}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      const status = screen.getByRole('status');
      // The bar's title already names the feature.
      expect(status.textContent).toBe(
        refusal.replace('Feature "Fillet": ', '')
      );
      const more = screen.getByRole('button', { name: 'More' });
      expect(more).toHaveAttribute('aria-expanded', 'false');
      expect(more).toHaveAttribute('aria-controls', status.id);
      fireEvent.click(more);
      expect(status).toHaveClass('is-expanded');
      expect(screen.getByRole('button', { name: 'Less' })).toHaveAttribute(
        'aria-expanded',
        'true'
      );
    } finally {
      for (const [name, descriptor] of [
        ['scrollHeight', scrollHeight],
        ['clientHeight', clientHeight]
      ] as const) {
        if (descriptor) {
          Object.defineProperty(HTMLElement.prototype, name, descriptor);
        } else {
          Reflect.deleteProperty(HTMLElement.prototype, name);
        }
      }
    }
  });

  it('shows no More while the refusal fits, nor for a plain hint', () => {
    const { rerender } = render(
      <InPlaceCommandBar
        title="Fillet"
        hint="Drag the radius"
        refusal="Radius must be positive."
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    rerender(
      <InPlaceCommandBar
        title="Fillet"
        hint="Drag the radius"
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
  });

  it('offers precise values before Done without committing', () => {
    const precise = vi.fn();
    const done = vi.fn();
    render(
      <InPlaceCommandBar
        title="Hole"
        hint="Drag the diameter"
        canFinish
        onPreciseValues={precise}
        onDone={done}
        onCancel={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Precise values…' }));
    expect(precise).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
  });

  it.each(['Enter', 'Space'])(
    'activates recovery with native %s and hands focus back to the bar',
    async (key) => {
      const user = userEvent.setup();
      const recover = vi.fn();
      const done = vi.fn();
      const workspaceKey = vi.fn((event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') event.preventDefault();
      });
      function Command() {
        const [show, setShow] = useState(true);
        return (
          <InPlaceCommandBar
            title="Extrude"
            hint="Cut · Plate"
            canFinish
            recovery={
              show
                ? {
                    hint: 'Section view hides this change',
                    label: 'Show full model',
                    onActivate: () => {
                      recover();
                      setShow(false);
                    }
                  }
                : undefined
            }
            onDone={done}
            onCancel={vi.fn()}
          />
        );
      }
      window.addEventListener('keydown', workspaceKey);
      window.addEventListener('keyup', workspaceKey);
      try {
        render(<Command />);
        const bar = screen.getByRole('group', { name: 'Extrude command' });
        const button = screen.getByRole('button', { name: 'Show full model' });
        await user.tab();
        expect(button).toHaveFocus();
        workspaceKey.mockClear();
        await user.keyboard('{Escape}');
        expect(workspaceKey).toHaveBeenCalledTimes(2);
        workspaceKey.mockClear();

        await user.keyboard(key === 'Enter' ? '{Enter>}' : ' ');
        expect(recover).toHaveBeenCalledOnce();
        expect(bar).toHaveFocus();
        if (key === 'Enter') {
          fireEvent.keyDown(bar, { key: 'Enter', repeat: true });
          await user.keyboard('{/Enter}');
        }
        expect(workspaceKey).not.toHaveBeenCalled();
        expect(done).not.toHaveBeenCalled();
        await user.keyboard('{Enter}');
        expect(done).toHaveBeenCalledOnce();
      } finally {
        window.removeEventListener('keydown', workspaceKey);
        window.removeEventListener('keyup', workspaceKey);
      }
    }
  );

  it('keeps the keypad focused with its typed value during pointer recovery', async () => {
    const user = userEvent.setup();
    const recover = vi.fn();
    const done = vi.fn();
    const command = (show: boolean) => (
      <>
        <div className="numeric-keypad">
          <input aria-label="Distance" defaultValue="2 - thickness" />
        </div>
        <InPlaceCommandBar
          title="Extrude"
          hint="Cut · Plate"
          canFinish
          recovery={
            show
              ? {
                  hint: 'Section view hides this change',
                  label: 'Show full model',
                  onActivate: recover
                }
              : undefined
          }
          onDone={done}
          onCancel={vi.fn()}
        />
      </>
    );
    const { rerender } = render(command(true));
    recover.mockImplementation(() => rerender(command(false)));
    const entry = screen.getByRole('textbox', { name: 'Distance' });
    entry.focus();
    await user.click(screen.getByRole('button', { name: 'Show full model' }));
    expect(recover).toHaveBeenCalledOnce();
    expect(entry).toHaveFocus();
    expect(entry).toHaveValue('2 - thickness');
    expect(done).not.toHaveBeenCalled();
  });

  it('names the command and its step, with no fields', () => {
    render(
      <InPlaceCommandBar
        title="Revolve"
        hint="Pick the axis to turn around"
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const bar = screen.getByRole('group', { name: 'Revolve command' });
    expect(bar.textContent).toContain('Pick the axis to turn around');
    expect(bar.querySelector('input, select, textarea')).toBeNull();
  });

  it('holds Done until the command can finish', () => {
    const onDone = vi.fn();
    const { rerender } = render(
      <InPlaceCommandBar
        title="Revolve"
        hint="Drag the angle"
        canFinish={false}
        onDone={onDone}
        onCancel={vi.fn()}
      />
    );
    const done = screen.getByRole('button', { name: /Done/ });
    expect(done).toHaveProperty('disabled', true);
    rerender(
      <InPlaceCommandBar
        title="Revolve"
        hint="Drag the angle"
        canFinish
        onDone={onDone}
        onCancel={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Done/ }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('takes nothing but Cancel while locked', () => {
    const onOption = vi.fn();
    const onValue = vi.fn();
    const onAction = vi.fn();
    const onCancel = vi.fn();
    render(
      <InPlaceCommandBar
        title="Extrude"
        hint="Checking"
        canFinish
        locked
        options={[
          {
            id: 'operation',
            label: 'Operation',
            value: 'automatic',
            choices: [
              { value: 'automatic', label: 'Automatic' },
              { value: 'cut', label: 'Cut' }
            ]
          }
        ]}
        onOption={onOption}
        values={[{ id: 'distance', label: 'Distance', text: '10 mm' }]}
        onValue={onValue}
        actions={[{ id: 'reverse', label: 'Reverse direction' }]}
        onAction={onAction}
        onDone={vi.fn()}
        onCancel={onCancel}
      />
    );
    for (const name of ['Cut', 'Distance', 'Reverse direction', 'Done']) {
      const control = screen.getByRole(name === 'Cut' ? 'radio' : 'button', {
        name: new RegExp(name),
        hidden: true
      });
      expect(control).toHaveProperty('disabled', true);
      fireEvent.click(control);
    }
    expect(onOption).not.toHaveBeenCalled();
    expect(onValue).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('shows a refusal in place of the hint and still cancels', () => {
    const onCancel = vi.fn();
    render(
      <InPlaceCommandBar
        title="Revolve"
        hint="Drag the angle"
        refusal="This revolve did not produce a valid body."
        canFinish={false}
        onDone={vi.fn()}
        onCancel={onCancel}
      />
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(
      'This revolve did not produce a valid body.'
    );
    expect(status.closest('.in-place-command')?.className).toContain('refused');
    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  // One Escape with Options open used to cancel the command itself.
  it('closes open Options on Escape, and leaves the next to cancel', () => {
    const escaped = vi.fn();
    window.addEventListener('keydown', escaped);
    const { container } = render(
      <InPlaceCommandBar
        title="Hole"
        hint="Drag the diameter"
        canFinish
        options={[
          {
            id: 'depth',
            label: 'Depth',
            value: 'through',
            choices: [
              { value: 'through', label: 'Through all' },
              { value: 'blind', label: 'Blind' }
            ]
          }
        ]}
        onOption={vi.fn()}
        onPreciseValues={vi.fn()}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    // Its numbers are in Options: the bar offers them once.
    expect(
      screen.queryByRole('button', { name: 'Precise values…' })
    ).toBeNull();
    const details = container.querySelector('details')!;
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(details.open).toBe(false);
    expect(escaped).not.toHaveBeenCalled();
    act(() => {
      details.dispatchEvent(new Event('toggle'));
    });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(escaped).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', escaped);
  });

  it('offers rare choices behind Options and reports a pick', () => {
    const onOption = vi.fn();
    render(
      <InPlaceCommandBar
        title="Hole"
        hint="Drag the diameter"
        canFinish
        options={[
          {
            id: 'depthMode',
            label: 'Depth',
            value: 'through',
            choices: [
              { value: 'through', label: 'Through all' },
              { value: 'blind', label: 'Blind' }
            ]
          }
        ]}
        onOption={onOption}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const group = screen.getByRole('radiogroup', { name: 'Depth' });
    expect(
      screen
        .getByRole('radio', { name: 'Through all' })
        .getAttribute('aria-checked')
    ).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Blind' }));
    expect(onOption).toHaveBeenCalledWith('depthMode', 'blind');
    expect(group).toBeTruthy();
  });
  it('explains the chosen choice where the card did', () => {
    const options = (value: string) => [
      {
        id: 'mode',
        label: 'Mode',
        value,
        choices: [
          { value: 'standard', label: 'Standard' },
          { value: 'smooth', label: 'Smooth', note: 'Not exact surfaces.' }
        ]
      }
    ];
    const { rerender } = render(
      <InPlaceCommandBar
        title="Sweep"
        hint="Pick the path"
        canFinish={false}
        options={options('standard')}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.queryByText('Not exact surfaces.')).toBeNull();
    rerender(
      <InPlaceCommandBar
        title="Sweep"
        hint="Pick the path"
        canFinish={false}
        options={options('smooth')}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByText('Not exact surfaces.')).toBeTruthy();
  });

  it('keeps a tip-only choice terse: its explanation is the tooltip', () => {
    render(
      <InPlaceCommandBar
        title="Thread"
        hint="Pick a face"
        canFinish={false}
        options={[
          {
            id: 'fit',
            label: 'Fit',
            value: 'print',
            choices: [
              { value: 'print', label: 'Print', tip: '0.1 mm radial gap' },
              { value: 'exact', label: 'Exact' }
            ]
          }
        ]}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(
      screen.getByRole('radio', { name: 'Print' }).getAttribute('title')
    ).toBe('0.1 mm radial gap');
    expect(screen.queryByText('0.1 mm radial gap')).toBeNull();
  });

  it('puts exact numbers behind Options, each opening entry where it sits', () => {
    const onValue = vi.fn();
    render(
      <InPlaceCommandBar
        title="Box"
        hint="Drag a footprint"
        canFinish
        values={[
          { id: 'x', label: 'Corner X', text: '0 mm' },
          { id: 'y', label: 'Corner Y', text: 'gap' }
        ]}
        onValue={onValue}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Corner Y' }).textContent).toBe(
      'gap'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Corner X' }));
    expect(onValue).toHaveBeenCalledWith('x', { x: 0, y: 0 });
  });

  it('names glyph-labelled values in words, keeping the glyph on screen', () => {
    const { unmount } = render(
      <InPlaceCommandBar
        title="Hole"
        hint="Click a flat face"
        canFinish
        values={[
          { id: 'diameter', label: '⌀', text: '6 mm' },
          { id: 'counterboreDiameter', label: 'Counterbore ⌀', text: '10.8 mm' }
        ]}
        onValue={vi.fn()}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Diameter' }).textContent).toBe(
      '6 mm'
    );
    expect(
      screen.getByRole('button', { name: 'Counterbore diameter' })
    ).toBeTruthy();
    // The glyph stays visible beside the value.
    expect(screen.getByText('⌀')).toBeTruthy();
    unmount();

    render(
      <InPlaceCommandBar
        title="Fillet"
        hint="Drag the radius"
        canFinish
        values={[
          { id: 'radius', label: 'R', text: '2', value: 2, step: 0.5, min: 0 }
        ]}
        onValueCommit={vi.fn(() => true)}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('textbox', { name: 'Radius' })).toHaveValue('2');
  });

  it('types a value in place, with its own unit beside it', () => {
    const onValueCommit = vi.fn((_id: string, text: string) => text !== 'x');
    const onCancel = vi.fn();
    render(
      <InPlaceCommandBar
        title="Gear"
        hint="Drag the face width"
        canFinish
        values={[
          {
            id: 'pressureAngleDeg',
            label: 'Pressure angle',
            text: '20',
            suffix: '°',
            value: 20,
            step: 1,
            min: 0,
            max: 45
          }
        ]}
        onValueCommit={onValueCommit}
        onDone={vi.fn()}
        onCancel={onCancel}
      />
    );
    const field = screen.getByRole('textbox', { name: 'Pressure angle' });
    expect(field).toHaveValue('20');
    // The unit is the value's own: an angle reads in degrees, never "mm".
    expect(field.parentElement?.textContent).toBe('°');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '25' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onValueCommit).toHaveBeenLastCalledWith('pressureAngleDeg', '25');
    // A refused entry is marked and kept for correcting.
    fireEvent.change(field, { target: { value: 'x' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveValue('x');
    // Escape puts the field back without committing or canceling.
    onValueCommit.mockClear();
    fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.blur(field);
    expect(onValueCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(field).toHaveValue('20');
  });

  it('says why an entry left in the field was not taken, and asks for a keyboard that types names and signs', () => {
    const onValueRestore = vi.fn();
    render(
      <InPlaceCommandBar
        title="Box"
        hint="Drag a size"
        canFinish
        values={[
          { id: 'x', label: 'X', text: '10', suffix: 'mm', value: 10, step: 1 },
          { id: 'w', label: 'Width', text: '20', value: 20, step: 1, min: 0 }
        ]}
        onValueCommit={() => false}
        onValueRestore={onValueRestore}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const field = screen.getByRole('textbox', { name: 'X' });
    // An iPhone's decimal pad has no minus, and none of the letters and
    // signs of `plate_t * 2`, which a size takes too.
    expect(field).toHaveAttribute('inputmode', 'text');
    expect(screen.getByRole('textbox', { name: 'Width' })).toHaveAttribute(
      'inputmode',
      'text'
    );
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '1,234' } });
    fireEvent.blur(field);
    expect(field).toHaveValue('10');
    expect(onValueRestore).toHaveBeenLastCalledWith('x');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'X was not applied: 1,234 could mean 1.234 or 1234. Type one of those. 1,234 was not applied; X is 10 mm again.'
    );
  });

  describe('a value shown rounded', () => {
    // #2190: a helical sweep stored at 1.001 turns shows "1". Typing 1 over
    // it read as the held value entered again and was dropped, while 1.0
    // was taken; the stored feature stayed at 1.001.
    function turnsField(onValueCommit: (id: string, text: string) => boolean) {
      render(
        <InPlaceCommandBar
          title="Helical sweep"
          hint="Drag the arrow for the pitch"
          canFinish
          values={[
            {
              id: 'turns',
              label: 'Turns',
              text: '1',
              value: 1.001,
              rounded: true,
              step: 0.1,
              min: 0,
              max: 200
            }
          ]}
          onValueCommit={onValueCommit}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      );
      return screen.getByRole('textbox', { name: 'Turns' });
    }

    it.each(['1', '1.0'])('takes %s typed over a held 1.001', (entry) => {
      const onValueCommit = vi.fn(() => true);
      const field = turnsField(onValueCommit);
      expect(field).toHaveValue('1');
      fireEvent.focus(field);
      fireEvent.input(field, { target: { value: entry } });
      fireEvent.blur(field);
      expect(onValueCommit).toHaveBeenCalledOnce();
      expect(onValueCommit).toHaveBeenCalledWith('turns', entry);
    });

    it('takes the same text on Enter, once', () => {
      const onValueCommit = vi.fn(() => true);
      const field = turnsField(onValueCommit);
      fireEvent.focus(field);
      fireEvent.input(field, { target: { value: '1' } });
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(onValueCommit).toHaveBeenCalledOnce();
      expect(onValueCommit).toHaveBeenCalledWith('turns', '1');
      // Leaving the field afterwards enters nothing a second time.
      fireEvent.blur(field);
      expect(onValueCommit).toHaveBeenCalledOnce();
    });

    it.each([
      ['typed', 'insertText'],
      ['pasted', 'insertFromPaste']
    ])(
      'takes 1 %s over the selection after Enter on the untouched field',
      (_how, inputType) => {
        // Enter on the field as it stands enters nothing and leaves no
        // entry in progress, with the text selected. The same text put
        // over that selection changes nothing React reports as a change:
        // the entry is whatever the input event itself delivered.
        const onValueCommit = vi.fn(() => true);
        const field = turnsField(onValueCommit);
        fireEvent.focus(field);
        fireEvent.keyDown(field, { key: 'Enter' });
        expect(onValueCommit).not.toHaveBeenCalled();
        fireEvent.input(field, { target: { value: '1' }, inputType });
        // Tab out.
        fireEvent.blur(field);
        expect(onValueCommit).toHaveBeenCalledOnce();
        expect(onValueCommit).toHaveBeenCalledWith('turns', '1');
      }
    );

    it('applies 1 typed after Enter on the untouched field when Done is pressed', () => {
      const onValueCommit = vi.fn(() => true);
      const field = turnsField(onValueCommit);
      fireEvent.focus(field);
      fireEvent.keyDown(field, { key: 'Enter' });
      fireEvent.input(field, { target: { value: '1' } });
      fireEvent.pointerDown(screen.getByRole('button', { name: /Done/ }), {
        button: 0
      });
      expect(onValueCommit).toHaveBeenCalledOnce();
      expect(onValueCommit).toHaveBeenCalledWith('turns', '1');
    });

    it('leaves the held value alone when the field is only visited', () => {
      const onValueCommit = vi.fn(() => true);
      const field = turnsField(onValueCommit);
      fireEvent.focus(field);
      fireEvent.keyDown(field, { key: 'Enter' });
      fireEvent.blur(field);
      // And when an entry is given up with Escape.
      fireEvent.focus(field);
      fireEvent.input(field, { target: { value: '1' } });
      fireEvent.keyDown(field, { key: 'Escape' });
      fireEvent.blur(field);
      expect(onValueCommit).not.toHaveBeenCalled();
      expect(field).toHaveValue('1');
    });

    it('applies the same text typed in when Done is pressed', () => {
      const onValueCommit = vi.fn(() => true);
      const field = turnsField(onValueCommit);
      fireEvent.focus(field);
      fireEvent.input(field, { target: { value: '1' } });
      // The press applies the entry before the field loses focus.
      fireEvent.pointerDown(screen.getByRole('button', { name: /Done/ }), {
        button: 0
      });
      expect(onValueCommit).toHaveBeenCalledOnce();
      expect(onValueCommit).toHaveBeenCalledWith('turns', '1');
    });
  });

  it('keeps a value shown exactly when its own text is typed again', () => {
    const onValueCommit = vi.fn(() => true);
    render(
      <InPlaceCommandBar
        title="Helical sweep"
        hint="Drag the arrow for the pitch"
        canFinish
        values={[{ id: 'turns', label: 'Turns', text: '3', value: 3 }]}
        onValueCommit={onValueCommit}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const field = screen.getByRole('textbox', { name: 'Turns' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '3' } });
    fireEvent.blur(field);
    expect(onValueCommit).not.toHaveBeenCalled();
  });

  it('steps a value with the arrow keys, within its limits', () => {
    const onValueCommit = vi.fn(() => true);
    render(
      <InPlaceCommandBar
        title="Gear"
        hint="Drag the face width"
        canFinish
        values={[
          {
            id: 'teeth',
            label: 'Teeth',
            text: '20',
            value: 20,
            step: 1,
            min: 1,
            max: 21,
            integer: true
          }
        ]}
        onValueCommit={onValueCommit}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const field = screen.getByRole('textbox', { name: 'Teeth' });
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    expect(onValueCommit).toHaveBeenLastCalledWith('teeth', '21');
    // Ten at a time with Shift, held to the maximum.
    fireEvent.keyDown(field, { key: 'ArrowUp', shiftKey: true });
    expect(onValueCommit).toHaveBeenLastCalledWith('teeth', '21');
    fireEvent.keyDown(field, { key: 'ArrowDown', shiftKey: true });
    expect(onValueCommit).toHaveBeenLastCalledWith('teeth', '10');
  });

  it('scrubs a value on its name, previewing until the release', () => {
    const onValueCommit = vi.fn(() => true);
    const onValuePreview = vi.fn();
    render(
      <InPlaceCommandBar
        title="Gear"
        hint="Drag the face width"
        canFinish
        values={[
          {
            id: 'faceWidth',
            label: 'Face width',
            text: '10',
            suffix: 'mm',
            value: 10,
            step: 1,
            min: 0
          }
        ]}
        onValueCommit={onValueCommit}
        onValuePreview={onValuePreview}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const label = screen.getByText('Face width');
    fireEvent.pointerDown(label, { pointerId: 1, button: 0, clientX: 100 });
    fireEvent.pointerMove(label, { pointerId: 1, clientX: 112 });
    expect(onValuePreview).toHaveBeenLastCalledWith('faceWidth', 13);
    expect(onValueCommit).not.toHaveBeenCalled();
    fireEvent.pointerMove(label, { pointerId: 1, clientX: 20 });
    expect(onValuePreview).toHaveBeenLastCalledWith('faceWidth', 0);
    fireEvent.pointerUp(label, { pointerId: 1, clientX: 20 });
    expect(onValueCommit).toHaveBeenCalledWith('faceWidth', '0');
  });

  it('lays rows out by section, folding the rarely changed away', () => {
    render(
      <InPlaceCommandBar
        title="Gear"
        hint="Drag the face width"
        canFinish
        summary="Module 2 mm · Pitch Ø 40 mm"
        options={[
          {
            id: 'gearType',
            label: 'Gear',
            value: 'external',
            choices: [
              { value: 'external', label: 'External' },
              { value: 'internal', label: 'Internal (ring)' },
              { value: 'rack', label: 'Rack' },
              { value: 'bevel', label: 'Bevel' },
              { value: 'worm', label: 'Worm' },
              { value: 'worm-wheel', label: 'Worm wheel' }
            ]
          }
        ]}
        values={[
          { id: 'teeth', label: 'Teeth', text: '20', value: 20 },
          { id: 'backlash', label: 'Backlash', text: '0', value: 0 },
          { id: 'x', label: 'Corner X', text: '1', value: 1 },
          { id: 'y', label: 'Corner Y', text: '2', value: 2 }
        ]}
        sections={[
          {
            rows: [
              { kind: 'option', id: 'gearType' },
              { kind: 'value', id: 'teeth' },
              {
                kind: 'vector',
                label: 'Corner',
                ids: ['x', 'y'],
                axes: ['X', 'Y']
              }
            ]
          },
          {
            label: 'Tooth form',
            collapsed: true,
            compact: true,
            rows: [{ kind: 'value', id: 'backlash' }]
          }
        ]}
        onValueCommit={vi.fn(() => true)}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByText('Module 2 mm · Pitch Ø 40 mm')).toBeTruthy();
    // Six or more choices are a menu, not a row of buttons.
    expect(screen.getByRole('combobox', { name: 'Gear' })).toHaveValue(
      'external'
    );
    expect(screen.queryByRole('radiogroup', { name: 'Gear' })).toBeNull();
    // Folded by a button: the bar's Options stay its only summary.
    const fold = screen.getByRole('button', { name: 'Tooth form' });
    const folded = document.getElementById(
      fold.getAttribute('aria-controls')!
    )!;
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(folded.hidden).toBe(true);
    expect(folded.textContent).toContain('Backlash');
    // A compact section pairs its numbers; the others keep the label column.
    expect(folded.classList.contains('is-compact')).toBe(true);
    expect(document.querySelectorAll('.is-compact')).toHaveLength(1);
    expect(document.querySelectorAll('summary')).toHaveLength(1);
    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(folded.hidden).toBe(false);
    // A point's fields share its row, each named for its axis.
    expect(screen.getByRole('textbox', { name: 'Corner X' })).toHaveValue('1');
    expect(screen.getByRole('textbox', { name: 'Corner Y' })).toHaveValue('2');
    const rows = document.querySelectorAll('.in-place-param-row');
    expect(
      [...rows].map(
        (row) => row.querySelector('.in-place-option-label')?.textContent
      )
    ).toEqual(['Gear', 'Teeth', 'Corner', 'Backlash']);
  });

  it('#2393: marks a typed normal of 0, 0, 0 and says why under its row', () => {
    const why =
      'The plane normal needs at least one nonzero component: type a nonzero Normal X, Y or Z.';
    const normal = (invalid: boolean) =>
      (['X', 'Y', 'Z'] as const).map((axis) => ({
        id: `planeN${axis}`,
        label: axis,
        text: '0',
        value: 0,
        ...(invalid ? { invalid: why } : {})
      }));
    const bar = (invalid: boolean) => (
      <InPlaceCommandBar
        title="Mirror"
        hint="Slide the plane, or tap its chips to type"
        canFinish={false}
        refusal={invalid ? why : null}
        values={normal(invalid)}
        sections={[
          {
            rows: [
              {
                kind: 'vector',
                label: 'Normal',
                ids: ['planeNX', 'planeNY', 'planeNZ'],
                axes: ['X', 'Y', 'Z']
              }
            ]
          }
        ]}
        onValueCommit={vi.fn(() => true)}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const { rerender } = render(bar(true));
    // The command status says it, in place of the slide hint.
    expect(screen.getByRole('status')).toHaveTextContent(why);
    expect(screen.getByRole('status')).not.toHaveTextContent('Slide the plane');
    // Each field is marked and described by one line under the row.
    const fields = ['X', 'Y', 'Z'].map((axis) =>
      screen.getByRole('textbox', { name: `Normal ${axis}` })
    );
    const lines = document.querySelectorAll(
      '.in-place-param-row > .in-place-param-error'
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveTextContent(why);
    for (const field of fields) {
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAccessibleDescription(why);
      expect(field.closest('.in-place-param-field')).toHaveClass('is-refused');
    }
    rerender(bar(false));
    for (const field of fields) {
      expect(field).not.toHaveAttribute('aria-invalid');
      expect(field.closest('.in-place-param-field')).not.toHaveClass(
        'is-refused'
      );
    }
    expect(document.querySelector('.in-place-param-error')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Slide the plane, or tap its chips to type'
    );
  });

  it('explains one refused coordinate under the row, not in its third of it', async () => {
    const user = userEvent.setup();
    render(
      <InPlaceCommandBar
        title="Box"
        hint="Drag footprint"
        canFinish
        values={['X', 'Y', 'Z'].map((axis) => ({
          id: `corner${axis}`,
          label: `Corner ${axis}`,
          text: '0',
          value: 0,
          suffix: 'mm'
        }))}
        sections={[
          {
            rows: [
              {
                kind: 'vector',
                label: 'Corner',
                ids: ['cornerX', 'cornerY', 'cornerZ'],
                axes: ['X', 'Y', 'Z']
              }
            ]
          }
        ]}
        onValueCommit={vi.fn(() => false)}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const x = screen.getByRole('textbox', { name: 'Corner X' });
    await user.clear(x);
    await user.type(x, '4 +{Enter}');
    const alert = screen.getByRole('alert');
    expect(alert.closest('.in-place-param-field')).toBeNull();
    expect(alert.parentElement).toHaveClass('in-place-param-notes');
    expect(alert.closest('.in-place-param-row')).toContainElement(x);
    expect(x).toHaveAttribute('aria-invalid', 'true');
    expect(x).toHaveAccessibleDescription(alert.textContent);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(x).toHaveValue('0');
  });

  it('names Done and Cancel by their verbs, their keys as shortcuts', () => {
    render(
      <InPlaceCommandBar
        title="Box"
        hint="Drag a footprint"
        canFinish
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(
      screen
        .getByRole('button', { name: 'Done' })
        .getAttribute('aria-keyshortcuts')
    ).toBe('Enter');
    expect(
      screen
        .getByRole('button', { name: 'Cancel' })
        .getAttribute('aria-keyshortcuts')
    ).toBe('Escape');
  });
});

describe('Enter while the preview is still being checked', () => {
  it('is held and applies once the preview is valid, saying Applying…', () => {
    // 13 November review: "100 Tab 60 Tab 6 Enter" then Enter again lost
    // the second Enter while the last value's preview was checked.
    const onDone = vi.fn();
    const props = {
      title: 'Box',
      hint: 'Drag a footprint',
      onDone,
      onCancel: vi.fn()
    };
    const { rerender } = render(
      <InPlaceCommandBar {...props} canFinish={false} previewPending />
    );
    const command = screen.getByRole('group', { name: 'Box command' });
    fireEvent.keyDown(command, { key: 'Enter' });
    expect(onDone).not.toHaveBeenCalled();
    expect(command).toHaveTextContent('Applying…');
    rerender(<InPlaceCommandBar {...props} canFinish previewPending />);
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('is not held when nothing is waiting to preview, or a refusal stands', () => {
    // An Enter before the edges are picked must not finish the command at
    // the first pick.
    const onDone = vi.fn();
    const props = {
      title: 'Fillet',
      hint: 'Click the edges',
      onDone,
      onCancel: vi.fn()
    };
    const { rerender } = render(
      <InPlaceCommandBar {...props} canFinish={false} />
    );
    const command = screen.getByRole('group', { name: 'Fillet command' });
    fireEvent.keyDown(command, { key: 'Enter' });
    rerender(<InPlaceCommandBar {...props} canFinish previewPending />);
    expect(onDone).not.toHaveBeenCalled();

    rerender(
      <InPlaceCommandBar
        {...props}
        canFinish={false}
        previewPending
        refusal="Fillet could not be created."
      />
    );
    fireEvent.keyDown(command, { key: 'Enter' });
    rerender(<InPlaceCommandBar {...props} canFinish previewPending />);
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('Done with a number still being typed in Options', () => {
  // QA 2026-11-14 #16 (P3): a Grid pattern's Count typed in Options and then
  // Done left the old count's pattern open: leaving the field applied 10 as
  // the press went on, which disabled Done for that value's preview and
  // swallowed the click. Enter first worked.
  function GridPattern({ onDone }: { onDone(count: number): void }) {
    const [count, setCount] = useState(3);
    const [previewed, setPreviewed] = useState(true);
    // As the app holds a refused entry: Done waits until it is taken or the
    // field gives it up (`inPlace.refuseValue` / `dropRefusal`).
    const [refused, setRefused] = useState(false);
    return (
      <>
        <InPlaceCommandBar
          title="Grid pattern"
          hint="Drag the spacings · tap the counts"
          canFinish={previewed && !refused}
          previewPending
          values={[
            {
              id: 'count',
              label: 'Count',
              text: String(count),
              value: count,
              step: 1,
              min: 2,
              max: 100,
              integer: true
            }
          ]}
          onValueCommit={(_id, text) => {
            const next = Number(text);
            if (!Number.isInteger(next)) {
              setRefused(true);
              return false;
            }
            setRefused(false);
            setCount(next);
            // A new request: Done waits for its own preview.
            setPreviewed(false);
            return true;
          }}
          onValueRestore={() => setRefused(false)}
          onDone={() => onDone(count)}
          onCancel={vi.fn()}
        />
        <button type="button" onClick={() => setPreviewed(true)}>
          preview built
        </button>
      </>
    );
  }

  /** A press as a browser delivers it: the field loses focus on mousedown. */
  function pressDone(field: HTMLElement) {
    const done = screen.getByRole('button', { name: /Done/ });
    fireEvent.pointerDown(done, { button: 0 });
    fireEvent.mouseDown(done, { button: 0 });
    fireEvent.blur(field);
    fireEvent.pointerUp(done, { button: 0 });
    fireEvent.mouseUp(done, { button: 0 });
    fireEvent.click(done);
  }

  it('applies the typed count and finishes once its preview is checked', () => {
    const onDone = vi.fn();
    render(<GridPattern onDone={onDone} />);
    const field = screen.getByRole('textbox', { name: 'Count' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '10' } });
    pressDone(field);
    // Not with the old count while the new one is still being previewed.
    expect(onDone).not.toHaveBeenCalled();
    expect(
      screen.getByRole('group', { name: 'Grid pattern command' })
    ).toHaveTextContent('Applying…');
    fireEvent.click(screen.getByRole('button', { name: 'preview built' }));
    expect(onDone).toHaveBeenCalledOnce();
    expect(onDone).toHaveBeenCalledWith(10);
  });

  it('finishes at once when the field holds its value unchanged', () => {
    const onDone = vi.fn();
    render(<GridPattern onDone={onDone} />);
    const field = screen.getByRole('textbox', { name: 'Count' });
    fireEvent.focus(field);
    pressDone(field);
    expect(onDone).toHaveBeenCalledOnce();
    expect(onDone).toHaveBeenCalledWith(3);
  });

  it('does not finish over a refused entry, even once leaving the field gives it up', () => {
    // Review of #1501: 3 held, 2.5 typed, Done pressed. The refusal held
    // Done at pointerdown, but leaving the field on mousedown gave the entry
    // up and cleared it, and the click then finished with 3.
    const onDone = vi.fn();
    render(<GridPattern onDone={onDone} />);
    const field = screen.getByRole('textbox', { name: 'Count' });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '2.5' } });
    const done = screen.getByRole('button', { name: /Done/ });
    fireEvent.pointerDown(done, { button: 0 });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.mouseDown(done, { button: 0 });
    // Leaving the field gives the entry up and restores 3, enabling Done
    // again; the press that was refused still finishes nothing.
    fireEvent.blur(field);
    expect(done).toBeEnabled();
    fireEvent.pointerUp(done, { button: 0 });
    fireEvent.mouseUp(done, { button: 0 });
    fireEvent.click(done);
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'preview built' }));
    expect(onDone).not.toHaveBeenCalled();
    // A press refused with no click to follow does not swallow the keyboard.
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '2.5' } });
    fireEvent.pointerDown(done, { button: 0 });
    fireEvent.blur(field);
    fireEvent.keyDown(done, { key: 'Enter' });
    fireEvent.click(done);
    expect(onDone).toHaveBeenCalledWith(3);
  });
});

describe('a refusal naming something that reads like an entry lead (re-check of #3181)', () => {
  it('keeps a sketch name whole', () => {
    // The adapter names a Hole's points sketch as the user wrote it.
    render(
      <InPlaceCommandBar
        title="Hole"
        hint="Pick points"
        canFinish={false}
        refusal={
          "Pilot layout diameter is 2; rough is not parallel to the hole's entry face, so its points cannot place the hole."
        }
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const command = screen.getByRole('group', { name: 'Hole command' });
    expect(command).toHaveTextContent(
      "Pilot layout diameter is 2; rough is not parallel to the hole's entry face"
    );
    // Read as itself, not cut at "is 2; " into a kernel failure.
    expect(command).not.toHaveTextContent(/exact kernel/i);
  });

  it('keeps a name that reads like an entry lead', () => {
    // An entry's "N; " or "reach is N; " lead is stripped; a feature named
    // `Radius is 2; finish` is not one.
    render(
      <InPlaceCommandBar
        title="Fillet"
        hint="Drag the arrow for the radius"
        canFinish={false}
        refusal={'Feature "Radius is 2; finish": Pick a smaller radius here.'}
        refusalFeatureName="Radius is 2; finish"
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const command = screen.getByRole('group', { name: 'Fillet command' });
    expect(command).toHaveTextContent('Pick a smaller radius here.');
    expect(command).not.toHaveTextContent(/exact kernel/i);
  });
});

describe('a refused Options entry given up on leaving the field (#2211)', () => {
  // A two-start internal thread on an 18 mm bore face, Length 10 at Offset
  // 1.5: the face leaves at most 16.5 mm. As the app holds them, a typed
  // value the thread refuses is held by its value id and holds Done until it
  // is taken or given up (`entryRefusals`, `dropRefusal`); the bar shows the
  // last one, under any warning about the edit itself.
  const lineage = (lineageName: string, currentHash: number) => ({
    kind: 'face' as const,
    producingFeatureId: 'feature_plate' as FeatureId,
    lineageName,
    currentHash,
    witnessVersion: 1 as const,
    witness: {} as FaceTopologyReferenceV5['witness']
  });
  const BORE: FacePick = {
    bodyId: toBodyId('plate'),
    hash: 31,
    topologyId: 'f31',
    reference: lineage('bore', 31)
  };
  function ThreadEdit({
    onRefusal,
    hideRef,
    standing = null,
    warning = null,
    face = BORE,
    live,
    unit = 'mm'
  }: {
    onRefusal?(refusal: string | null): void;
    hideRef?: { current: (() => void) | null };
    /** A length's refusal already standing (refused on its chip). */
    standing?: string | null;
    /** A warning that outranks an entry's refusal (a missing target). */
    warning?: string | null;
    /** The face the thread is on. */
    face?: FacePick;
    /** The length a live edit of the model holds instead. */
    live?: number;
    /** The display unit. */
    unit?: string;
  } = {}) {
    const [ownLength, setLength] = useState(10);
    const length = live ?? ownLength;
    const [starts, setStarts] = useState(2);
    const [entryRefusals, setEntryRefusals] = useState<readonly EntryRefusal[]>(
      standing === null ? [] : [{ valueId: 'length', message: standing }]
    );
    const drop = (id: string) =>
      setEntryRefusals((held) => held.filter((entry) => entry.valueId !== id));
    const refuse = (valueId: string, message: string) => {
      drop(valueId);
      setEntryRefusals((held) => [...held, { valueId, message }]);
      return false;
    };
    const refusal = warning ?? entryRefusals.at(-1)?.message ?? null;
    const [hidden, setHidden] = useState(false);
    if (hideRef) hideRef.current = () => setHidden(true);
    onRefusal?.(refusal);
    if (hidden) return null;
    return (
      <InPlaceCommandBar
        title="Thread"
        hint="Drag the arrow for a partial thread"
        canFinish={refusal === null}
        refusal={refusal}
        entryRefusals={entryRefusals}
        sessionId={1}
        slots={{ faces: [face], edges: [], bodies: [] }}
        unitLabel="mm"
        values={[
          {
            id: 'length',
            label: 'Length',
            text: String(length),
            suffix: unit,
            value: length,
            min: 0
          },
          {
            id: 'starts',
            label: 'Starts',
            text: String(starts),
            value: starts,
            min: 1,
            max: 16,
            integer: true
          }
        ]}
        onValueCommit={(id, text) => {
          const next = Number(text);
          if (id === 'starts') {
            if (!Number.isInteger(next) || next < 1 || next > 16) {
              return refuse(
                id,
                `${text}; Thread starts takes whole numbers 1 to 16.`
              );
            }
            setStarts(next);
          } else {
            // Parameters `reach` (16.51) and `huge` (1e21); two inches.
            const parameters: Record<string, number> = {
              reach: 16.51,
              huge: 1e21,
              '2 * 1"': 50.8
            };
            // Read, but not as a length: the app's own sentence, no lead.
            if (text === '90deg') {
              return refuse(id, 'Length was not applied: 90deg is an angle.');
            }
            const parameter = parameters[text];
            const value = parameter ?? next;
            if (!Number.isFinite(value)) {
              return refuse(
                id,
                'Length was not applied: Unexpected end of expression.'
              );
            }
            if (value > 16.5) {
              // As the hook leads it: the number, not the text typed.
              return refuse(
                id,
                `${parameter === undefined ? value : `${text} is ${value}`}; A thread here runs at most 16.5, to the face's far end.`
              );
            }
            setLength(next);
          }
          drop(id);
          return true;
        }}
        onValueRestore={drop}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
  }

  /** Types `text` into the field and tabs out of it. */
  function typeAndLeave(field: HTMLElement, text: string) {
    fireEvent.focus(field);
    fireEvent.input(field, { target: { value: text } });
    fireEvent.blur(field);
  }

  it.each([
    ['2.5', 'a fraction'],
    ['17', 'more than 16']
  ])('says why Starts %s (%s) was put back, and what it holds', (entry) => {
    render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Starts' });
    typeAndLeave(field, entry);
    // Put back, as before: the last valid value stands and Done takes it.
    expect(field).toHaveValue('2');
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('button', { name: /Done/ })).toBeEnabled();
    // But not silently: the field says the rule, the entry and the value.
    const note = screen.getByRole('alert');
    expect(note).toHaveTextContent(
      `Starts must be a whole number from 1 to 16. ${entry} was not applied; Starts is 2 again.`
    );
    expect(field).toHaveAttribute('aria-describedby', note.id);
  });

  it('says the most the face leaves for a Length past it, from the bar refusal', () => {
    render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Length' });
    typeAndLeave(field, '16.51');
    expect(field).toHaveValue('10');
    expect(screen.getByRole('button', { name: /Done/ })).toBeEnabled();
    const note = screen.getByRole('alert');
    // The bar's reason, as it reads there (it is no kernel failure).
    expect(note).toHaveTextContent(
      "A thread here runs at most 16.5, to the face's far end. 16.51 mm was not applied; Length is 10 mm again."
    );
    expect(field).toHaveAttribute('aria-describedby', note.id);
    // Laid out as a refusal is, under the field across the row, so the
    // field keeps its width; but not outlined as one.
    expect(field.parentElement).toHaveClass('is-noted');
    expect(field.parentElement).not.toHaveClass('is-refused');
    // Entering the field again starts a new entry: the note goes.
    fireEvent.focus(field);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field).not.toHaveAttribute('aria-describedby');
  });

  it('keeps the same reason when Enter refused the entry before Tab', () => {
    render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Length' });
    fireEvent.focus(field);
    fireEvent.input(field, { target: { value: '16.51' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: /Done/ })).toBeDisabled();
    fireEvent.blur(field);
    expect(field).toHaveValue('10');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "A thread here runs at most 16.5, to the face's far end. 16.51 mm was not applied; Length is 10 mm again."
    );
  });

  it('says the limit when the same refusal already stood (review of #3181)', () => {
    // 16.51 refused on the length's chip; 16.52 typed in Options reads the
    // same sentence in the bar, and is still this entry's reason.
    render(
      <ThreadEdit standing="16.51; A thread here runs at most 16.5, to the face's far end." />
    );
    const field = screen.getByRole('textbox', { name: 'Length' });
    typeAndLeave(field, '16.52');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "A thread here runs at most 16.5, to the face's far end. 16.52 mm was not applied; Length is 10 mm again."
    );
  });

  it('says the limit for an expression past it, not a kernel failure (review of #3181)', () => {
    render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Length' });
    // Its refusal opens "reach is 16.51; ": the note gives what follows.
    typeAndLeave(field, 'reach');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "A thread here runs at most 16.5, to the face's far end. reach was not applied; Length is 10 mm again."
    );
  });

  it('says the limit for an expression worth 1e+21 (re-check of #3181)', () => {
    render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Length' });
    typeAndLeave(field, 'huge');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "A thread here runs at most 16.5, to the face's far end. huge was not applied; Length is 10 mm again."
    );
  });

  it('gives its own reason when another warning outranks its refusal (re-check of #3181)', () => {
    render(
      <ThreadEdit warning="The body this thread was on no longer exists." />
    );
    const field = screen.getByRole('textbox', { name: 'Length' });
    typeAndLeave(field, '2 +');
    const note = screen.getByRole('alert');
    expect(note).toHaveTextContent(
      /^Length was not applied: .+\. 2 \+ was not applied; Length is 10 mm again\.$/
    );
    expect(note).not.toHaveTextContent(/no longer exists/);
  });

  it.each([
    [
      '2 * 1"',
      `A thread here runs at most 16.5, to the face's far end. 2 * 1" was not applied; Length is 10 mm again.`
    ],
    [
      '90deg',
      'Length was not applied: 90deg is an angle. 90deg was not applied; Length is 10 mm again.'
    ]
  ])(
    'says the reason its own refusal gave for %s (second re-check of #3181)',
    (entry, said) => {
      render(<ThreadEdit />);
      const field = screen.getByRole('textbox', { name: 'Length' });
      typeAndLeave(field, entry);
      expect(screen.getByRole('alert')).toHaveTextContent(said);
    }
  );

  it('gives its own reason after Enter when another warning outranks its refusal (third re-check of #3181)', () => {
    render(
      <ThreadEdit warning="The body this thread was on no longer exists." />
    );
    const field = screen.getByRole('textbox', { name: 'Length' });
    fireEvent.focus(field);
    fireEvent.input(field, { target: { value: '2 +' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.blur(field);
    const note = screen.getByRole('alert');
    expect(note).toHaveTextContent(
      /^Length was not applied: .+\. 2 \+ was not applied; Length is 10 mm again\.$/
    );
    expect(note).not.toHaveTextContent(/no longer exists/);
  });

  it('keeps the limit when the same length is typed another way (fourth re-check of #3181)', () => {
    render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Length' });
    fireEvent.focus(field);
    // Both refusals read "16.51; …": the second changes nothing in the bar.
    for (const text of ['16.51', '16.510']) {
      fireEvent.input(field, { target: { value: text } });
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(field).toHaveAttribute('aria-invalid', 'true');
    }
    fireEvent.blur(field);
    expect(screen.getByRole('alert')).toHaveTextContent(
      "A thread here runs at most 16.5, to the face's far end. 16.510 mm was not applied; Length is 10 mm again."
    );
  });

  it('gives its own reason when the target goes missing before Tab (fourth re-check of #3181)', () => {
    const { rerender } = render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Length' });
    fireEvent.focus(field);
    fireEvent.input(field, { target: { value: '2 +' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    // A collaborator's change takes the body away: that warning is the
    // bar's now, and still not why the entry was refused.
    rerender(
      <ThreadEdit warning="The body this thread was on no longer exists." />
    );
    fireEvent.blur(field);
    const note = screen.getByRole('alert');
    expect(note).toHaveTextContent(
      'Length was not applied: Unexpected end of expression. 2 + was not applied; Length is 10 mm again.'
    );
    expect(note).not.toHaveTextContent(/no longer exists/);
  });

  it("never gives another value's refusal as its own", () => {
    // The length's stands from its chip; Starts gives its own rule.
    render(
      <ThreadEdit standing="16.51; A thread here runs at most 16.5, to the face's far end." />
    );
    typeAndLeave(screen.getByRole('textbox', { name: 'Starts' }), '17');
    const note = screen.getByRole('alert');
    expect(note).toHaveTextContent(
      'Starts must be a whole number from 1 to 16. 17 was not applied; Starts is 2 again.'
    );
    expect(note).not.toHaveTextContent(/runs at most/);
  });

  /** A Length of 16.51 left refused, its note shown. */
  function leaveRefused() {
    const view = render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Length' });
    typeAndLeave(field, '16.51');
    expect(screen.getByRole('alert')).toHaveTextContent(/at most 16\.5/);
    return { ...view, field };
  }

  it('keeps the note while the same face is rebuilt, and drops it on another', () => {
    const { rerender, field } = leaveRefused();
    const note = screen.getByRole('alert');
    // Its lineage is the face's; a rebuild gives it another hash.
    rerender(
      <ThreadEdit
        face={{
          ...BORE,
          hash: 77,
          topologyId: 'f77',
          reference: lineage('bore', 77)
        }}
      />
    );
    expect(screen.getByRole('alert')).toBe(note);
    rerender(<ThreadEdit face={{ ...BORE, reference: lineage('boss', 31) }} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(field).not.toHaveAttribute('aria-describedby');
    // Back on the first face, it does not come again.
    rerender(<ThreadEdit />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not bring a note back when an undo restores the value (fifth re-check of #3181)', () => {
    const { rerender, field } = leaveRefused();
    rerender(<ThreadEdit live={9} />);
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<ThreadEdit live={10} />);
    expect(field).toHaveValue('10');
    expect(screen.queryByRole('alert')).toBeNull();
    // A new refused entry is said as ever.
    typeAndLeave(field, '16.51');
    expect(screen.getByRole('alert')).toHaveTextContent(/at most 16\.5/);
  });

  it('drops the note when the display unit changes, though the text is the same (fifth re-check of #3181)', () => {
    const { rerender, field } = leaveRefused();
    rerender(<ThreadEdit unit="in" />);
    expect(field).toHaveValue('10');
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<ThreadEdit />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['16.49', '16.5'])(
    'takes Length %s, up to the face end, with no note',
    (entry) => {
      render(<ThreadEdit />);
      const field = screen.getByRole('textbox', { name: 'Length' });
      typeAndLeave(field, entry);
      expect(field).toHaveValue(entry);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(field).not.toHaveAttribute('aria-describedby');
    }
  );

  it('still gives the entry up when the field goes in the same update', () => {
    // The note is read a layout pass later; a field gone by then must not
    // leave its refusal holding Done.
    let refusal: string | null = null;
    const hideRef: { current: (() => void) | null } = { current: null };
    render(
      <ThreadEdit
        hideRef={hideRef}
        onRefusal={(next) => {
          refusal = next;
        }}
      />
    );
    const field = screen.getByRole('textbox', { name: 'Starts' });
    fireEvent.focus(field);
    fireEvent.input(field, { target: { value: '17' } });
    act(() => {
      field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      hideRef.current?.();
    });
    expect(screen.queryByRole('textbox', { name: 'Starts' })).toBeNull();
    expect(refusal).toBeNull();
  });

  it('says nothing when Escape gives the entry up', () => {
    render(<ThreadEdit />);
    const field = screen.getByRole('textbox', { name: 'Starts' });
    fireEvent.focus(field);
    fireEvent.input(field, { target: { value: '2.5' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.blur(field);
    expect(field).toHaveValue('2');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the state pill', () => {
  it('counts the seconds of a preview that takes a while', () => {
    // QA 2026-11-14 #16: a 10 x 10 grid's preview built for 72 s behind a
    // still "Preview".
    vi.useFakeTimers();
    try {
      const props = {
        title: 'Grid pattern',
        hint: 'Drag the spacings · tap the counts',
        onDone: vi.fn(),
        onCancel: vi.fn()
      };
      const { container, rerender } = render(
        <InPlaceCommandBar {...props} canFinish={false} previewPending />
      );
      const pill = container.querySelector('.in-place-command-state');
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(pill).toHaveTextContent(/^Checking…$/);
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(pill).toHaveTextContent('Checking… 3 s');
      // Built: the count goes.
      rerender(<InPlaceCommandBar {...props} canFinish />);
      expect(pill).toHaveTextContent(/^Preview$/);
      // The next value's preview counts from nothing again.
      rerender(
        <InPlaceCommandBar {...props} canFinish={false} previewPending />
      );
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(pill).toHaveTextContent('Checking… 2 s');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays empty until there is something to preview', () => {
    const props = {
      title: 'Fillet',
      hint: 'Click the edges',
      onDone: vi.fn(),
      onCancel: vi.fn()
    };
    const { container, rerender } = render(
      <InPlaceCommandBar {...props} canFinish={false} />
    );
    const pill = container.querySelector('.in-place-command-state');
    expect(pill).toBeEmptyDOMElement();
    rerender(<InPlaceCommandBar {...props} canFinish={false} previewPending />);
    expect(pill).toHaveTextContent('Checking…');
  });
});

describe('a blend refused at a size another builds at', () => {
  it('quotes both sizes in the document unit and offers the one that builds', () => {
    // 13 November review: 'Feature "Fillet": … with radius 50. Try a smaller
    // radius: radius 6.25 builds here.' — no units, and retyped by hand.
    const onTrySize = vi.fn();
    render(
      <InPlaceCommandBar
        title="Edit Fillet"
        hint="Drag the radius"
        refusal={
          'Feature "Fillet": Fillet could not be created on 12 selected edges with radius 50. Try a smaller radius: radius 6.25 builds here.'
        }
        refusalFeatureName="Fillet"
        unitLabel="mm"
        onTrySize={onTrySize}
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      /^Fillet could not be created on 12 selected edges with radius 50 mm\. Try a smaller radius: radius 6\.25 mm builds here\.$/
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use 6.25 mm' }));
    expect(onTrySize).toHaveBeenCalledWith('radius', 6.25);
  });

  // Preview check of #2440: an inch view of a millimetre model quoted the
  // sizes in millimetres. The proved size is still handed back stored.
  it("writes the sizes in the document's display unit", () => {
    const onTrySize = vi.fn();
    render(
      <InPlaceCommandBar
        title="Edit Fillet"
        hint="Drag the radius"
        refusal={
          'Feature "Fillet": Fillet could not be created on 12 selected edges with radius 12.7. Try a smaller radius: radius 6.35 builds here.'
        }
        refusalFeatureName="Fillet"
        unitLabel={{ units: 'mm', displayUnits: 'inch' }}
        onTrySize={onTrySize}
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      /^Fillet could not be created on 12 selected edges with radius 0\.5 in\. Try a smaller radius: radius 0\.25 in builds here\.$/
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use 0.25 in' }));
    expect(onTrySize).toHaveBeenCalledWith('radius', 6.35);
  });

  // Review of #2466: the button offered "Use 0.5 in" for a retry that only
  // builds at 12.699 mm, beside a refusal at 12.701 mm that read the same.
  it('offers a size that reads apart from the refused one', () => {
    const onTrySize = vi.fn();
    render(
      <InPlaceCommandBar
        title="Edit Fillet"
        hint="Drag the radius"
        refusal={
          'Feature "Fillet": Fillet could not be created on 1 selected edge with radius 12.701. Try a smaller radius: radius 12.699 builds here.'
        }
        refusalFeatureName="Fillet"
        unitLabel={{ units: 'mm', displayUnits: 'inch' }}
        onTrySize={onTrySize}
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'radius 0.50004 in. Try a smaller radius: radius 0.49996 in builds here.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use 0.49996 in' }));
    expect(onTrySize).toHaveBeenCalledWith('radius', 12.699);
  });

  // Re-check of #2405: a name holding `": ` read like the adapter's
  // sentence, so the bar's fallback put the unit after the name's size.
  const SPOOF =
    'Rough": Chamfer could not be created on 1 selected edge with distance 2.';
  const SPOOFED = `Feature "${SPOOF}": Chamfer could not be created on 1 selected edge with distance 1.5. Try a smaller distance: distance 0.985 builds here.`;

  it('writes units after the refused size once the attributed name is removed', () => {
    render(
      <InPlaceCommandBar
        title="Edit Chamfer"
        hint="Drag the distance"
        refusal={SPOOFED}
        refusalFeatureName={SPOOF}
        unitLabel="in"
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status').textContent).toBe(
      'Chamfer could not be created on 1 selected edge with distance 1.5 in. Try a smaller distance: distance 0.985 in builds here.'
    );
  });

  it("writes no unit into a lead it could not remove as the feature's name", () => {
    render(
      <InPlaceCommandBar
        title="Edit Chamfer"
        hint="Drag the distance"
        refusal={SPOOFED}
        unitLabel="in"
        canFinish={false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('status').textContent).not.toMatch(/\d in\b/);
  });
});

describe('a typed Options value that does not evaluate', () => {
  /** A Box's Width typed in Options, against a parameter table. */
  function Harness({
    onValueCommit
  }: {
    onValueCommit: (id: string, text: string, accepted: boolean) => void;
  }) {
    const [scope, setScope] = useState<Record<string, number>>({});
    const [text, setText] = useState('30');
    const definition: ParameterDefinition = {
      has: (name) => name in scope,
      define: async (name, expression) => {
        setScope((current) => ({ ...current, [name]: Number(expression) }));
        return null;
      }
    };
    return (
      <ParameterDefinitionProvider value={definition}>
        <InPlaceCommandBar
          title="Box"
          hint="Drag a footprint"
          canFinish
          values={[
            {
              id: 'width',
              label: 'Width',
              text,
              suffix: 'mm',
              value: 30,
              step: 1,
              min: 0.001
            }
          ]}
          scope={scope}
          onValueCommit={(id, typed) => {
            const accepted = previewExpression(
              typedExpressionText(typed),
              scope
            ).ok;
            onValueCommit(id, typed, accepted);
            if (accepted) setText(typed);
            return accepted;
          }}
          onDone={vi.fn()}
          onCancel={vi.fn()}
        />
      </ParameterDefinitionProvider>
    );
  }

  it('offers to define a missing name, then applies the entry', async () => {
    // "Width was not applied" never named `depthx`, and offered no Define.
    const onValueCommit = vi.fn();
    render(<Harness onValueCommit={onValueCommit} />);
    const field = screen.getByRole('textbox', { name: 'Width' });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: 'depthx * 2' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    const value = await screen.findByRole('textbox', {
      name: 'Value for new parameter depthx'
    });
    expect(value).toHaveValue('30');
    expect(field).toHaveAccessibleDescription('depthx is not defined yet');
    expect(screen.getByText(/Esc restores 30 mm/)).toBeInTheDocument();
    // Into the offer, the entry waits for its name rather than being dropped.
    act(() => value.focus());
    fireEvent.blur(field, { relatedTarget: value });
    expect(field).toHaveValue('depthx * 2');
    fireEvent.change(value, { target: { value: '9' } });
    await act(async () => {
      fireEvent.keyDown(value, { key: 'Enter' });
    });
    await waitFor(() =>
      expect(onValueCommit).toHaveBeenLastCalledWith(
        'width',
        'depthx * 2',
        true
      )
    );
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(field).toHaveValue('depthx * 2');
  });

  it('reads a decimal comma in a refused sum as it reads it in one it takes', async () => {
    // The note told of brackets there are none of, and Define stayed away.
    const onValueCommit = vi.fn();
    render(<Harness onValueCommit={onValueCommit} />);
    const field = screen.getByRole('textbox', { name: 'Width' });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: '2,5*foo' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    const value = await screen.findByRole('textbox', {
      name: 'Value for new parameter foo'
    });
    expect(field).toHaveAccessibleDescription('foo is not defined yet');
    act(() => value.focus());
    fireEvent.blur(field, { relatedTarget: value });
    fireEvent.change(value, { target: { value: '9' } });
    await act(async () => {
      fireEvent.keyDown(value, { key: 'Enter' });
    });
    await waitFor(() =>
      expect(onValueCommit).toHaveBeenLastCalledWith('width', '2,5*foo', true)
    );
    expect(field).not.toHaveAttribute('aria-invalid');
  });

  it('names the limit a sum comes to more than, however it is written', () => {
    render(
      <InPlaceCommandBar
        title="Box"
        hint="Drag a footprint"
        canFinish
        values={[
          {
            id: 'width',
            label: 'Width',
            text: '30',
            suffix: 'mm',
            value: 30,
            step: 1,
            max: 500
          }
        ]}
        scope={{}}
        onValueCommit={() => false}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const field = screen.getByRole('textbox', { name: 'Width' });
    act(() => field.focus());
    for (const text of ['2.5*400', '2,5*400', '1000,5']) {
      fireEvent.change(field, { target: { value: text } });
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(screen.getByRole('alert')).toHaveTextContent(
        /^Width must be at most 500 mm\./
      );
    }
  });

  it('says why any other entry was not applied', () => {
    const onValueCommit = vi.fn();
    render(<Harness onValueCommit={onValueCommit} />);
    const field = screen.getByRole('textbox', { name: 'Width' });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: '2 *' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Width was not applied: .+\. Correct it or press Esc to restore 30 mm\.$/
    );
    expect(
      screen.queryByRole('textbox', { name: /Value for new parameter/ })
    ).toBeNull();
  });

  // #2472: on a phone the Options stand over the model panels' lane above
  // the bar. A panel asked for there folds them, and only them; their
  // summary opens them again as they were. An entry still being typed in
  // them keeps them open: folding would take its focus and end it.
  it('folds its Options for a panel, keeping the refusal, its Why? and an entry in progress', () => {
    const onValueCommit = vi.fn(() => true);
    const onCancel = vi.fn();
    // Kernel words, so the refusal also carries its Why?.
    const refusal =
      'Remus draft refused: the draft moves a corner of curved face 139; re-trimming a curved neighbour against the taper is not implemented';
    const { container } = render(
      <InPlaceCommandBar
        title="Edit Sweep"
        hint="Path of 3"
        canFinish={false}
        refusal={refusal}
        options={[
          {
            id: 'corners',
            label: 'Corners',
            value: 'round',
            choices: [
              { value: 'mitre', label: 'Mitre' },
              { value: 'round', label: 'Round' }
            ]
          }
        ]}
        onOption={vi.fn()}
        values={[
          {
            id: 'cornerRadius',
            label: 'Corner radius',
            text: '3',
            suffix: 'mm',
            value: 3,
            step: 0.1,
            min: 0
          }
        ]}
        onValueCommit={onValueCommit}
        onDone={vi.fn()}
        onCancel={onCancel}
      />
    );
    const bar = screen.getByRole('group', { name: 'Edit Sweep command' });
    const options = bar.querySelector<HTMLDetailsElement>(
      'details.in-place-command-parameters'
    )!;
    const summary = options.querySelector('summary')!;
    // Nothing open, nothing to fold.
    expect(foldCommandOptions(container)).toBe(false);
    fireEvent.click(summary);
    expect(options.open).toBe(true);
    const technical = [
      ...bar.querySelectorAll<HTMLDetailsElement>('details')
    ].filter((details) => details !== options);
    expect(technical.length).toBeGreaterThan(0);
    for (const details of technical) details.open = true;

    // Typing in the Options (Ctrl+\ reaches the workspace from a field):
    // they stay open, and the entry stays the field's.
    const field = screen.getByRole('textbox', { name: 'Corner radius' });
    act(() => field.focus());
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'missingRadius' } });
    expect(foldCommandOptions(container)).toBe(false);
    expect(options.open).toBe(true);
    expect(field).toHaveFocus();
    expect(field).toHaveValue('missingRadius');
    expect(onValueCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field).toHaveValue('3');
    // Focus back in the field with nothing typed (the palette hands it
    // back): nothing is in progress, so the Options fold.
    act(() => field.focus());
    fireEvent.focus(field);
    expect(field).toHaveFocus();
    expect(foldCommandOptions(container)).toBe(true);
    expect(options.open).toBe(false);
    fireEvent.click(summary);
    expect(options.open).toBe(true);

    // Focus on a choice, not in a field: the Options fold for the panel.
    const round = within(bar).getByRole('radio', { name: 'Round' });
    act(() => round.focus());
    expect(foldCommandOptions(container)).toBe(true);
    expect(options.open).toBe(false);
    // Only the Options fold: the refusal's own disclosure stays as it was.
    for (const details of technical) expect(details.open).toBe(true);
    expect(bar).toHaveClass('refused');
    expect(within(bar).getByRole('status')).toHaveTextContent(
      'A face next to this one is curved'
    );
    expect(onValueCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    // Opened again from the bar, the Options are as they were.
    fireEvent.click(summary);
    expect(options.open).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Corner radius' })).toBe(field);
    expect(field).toHaveValue('3');
    expect(round).toHaveAttribute('aria-checked', 'true');
  });

  // Review of #2917: an entry in progress is the define offer's too, and a
  // value typed over its own rounded display is an entry.
  it('keeps its Options open over a refused entry whose name is being defined', async () => {
    const { container } = render(<Harness onValueCommit={vi.fn()} />);
    const options = container.querySelector<HTMLDetailsElement>(
      'details.in-place-command-parameters'
    )!;
    fireEvent.click(options.querySelector('summary')!);
    const field = screen.getByRole('textbox', { name: 'Width' });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: 'depthx * 2' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    const value = await screen.findByRole('textbox', {
      name: 'Value for new parameter depthx'
    });
    act(() => value.focus());
    fireEvent.blur(field, { relatedTarget: value });
    expect(foldCommandOptions(container)).toBe(false);
    expect(options.open).toBe(true);
    expect(value).toHaveFocus();
    expect(field).toHaveValue('depthx * 2');
  });

  it('keeps its Options open over a value typed over its rounded display', () => {
    const { container } = render(
      <InPlaceCommandBar
        title="Helical sweep"
        hint="Drag the arrow for the pitch"
        canFinish
        values={[
          {
            id: 'turns',
            label: 'Turns',
            text: '1',
            value: 1.001,
            rounded: true,
            step: 0.1,
            min: 0,
            max: 200
          }
        ]}
        onValueCommit={vi.fn(() => true)}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const options = container.querySelector<HTMLDetailsElement>(
      'details.in-place-command-parameters'
    )!;
    fireEvent.click(options.querySelector('summary')!);
    const field = screen.getByRole('textbox', { name: 'Turns' });
    act(() => field.focus());
    fireEvent.focus(field);
    // Only focused, nothing new: the Options fold.
    expect(foldCommandOptions(container)).toBe(true);
    fireEvent.click(options.querySelector('summary')!);
    act(() => field.focus());
    fireEvent.input(field, { target: { value: '1' } });
    expect(foldCommandOptions(container)).toBe(false);
    expect(options.open).toBe(true);
  });
});
