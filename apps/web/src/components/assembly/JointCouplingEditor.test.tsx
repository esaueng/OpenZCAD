import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import {
  screwOfCoupling,
  toUserId,
  type AssemblyFrame,
  type AssemblyJointKind,
  type BodyId
} from '@openzcad/shared';
import { recordingExecute, withLiveBodies } from '../../test/assemblyFixture';
import { assemblyRuntime } from '../../lib/assembly/assemblyRuntime';
import { AssemblyPanel } from './AssemblyPanel';

afterEach(() => {
  act(() => {
    assemblyRuntime.reset();
    assemblyRuntime.setActive(false);
  });
});

/** A number matcher typed as the number it stands for. */
const near = (value: number, digits = 12): number =>
  expect.closeTo(value, digits) as number;

const UP: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};
const ACROSS: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 1, y: 0, z: 0 },
  xAxis: { x: 0, y: 0, z: 1 }
};

/**
 * A fixed housing with a lead screw turning in it, a nut sliding along the
 * screw, a dial turning beside it and a carriage sliding across it.
 */
function renderVice() {
  const manager = new CommandManager(
    createProjectDocument('Vice', toUserId('user_vice'))
  );
  const names = ['Housing', 'Screw', 'Nut', 'Dial', 'Carriage'];
  for (const name of names)
    manager.execute(
      commandFactories.addPrimitive({
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      })
    );
  const bodies = manager.document.bodyOrder;
  manager.execute(
    commandFactories.addAssemblyComponents({
      components: names.map((name, index) => ({
        componentId: `comp_${name.toLowerCase()}`,
        name,
        bodyId: bodies[index] as BodyId,
        grounded: index === 0
      }))
    })
  );
  const add = (
    id: string,
    name: string,
    kind: AssemblyJointKind,
    child: string,
    frame: AssemblyFrame
  ) =>
    manager.execute(
      commandFactories.addAssemblyJoint({
        joint: {
          id,
          name,
          kind,
          parent: { componentId: 'comp_housing', frame },
          child: { componentId: child, frame },
          values: [0],
          limits: [null]
        }
      })
    );
  add('turn', 'Screw turn', 'revolute', 'comp_screw', UP);
  add('slide', 'Nut slide', 'slider', 'comp_nut', UP);
  add('dial', 'Dial turn', 'revolute', 'comp_dial', UP);
  add('cross', 'Carriage slide', 'slider', 'comp_carriage', ACROSS);
  const recorder = recordingExecute(manager);
  const status: string[] = [];
  const live = () =>
    withLiveBodies(
      manager.document,
      Object.fromEntries(bodies.map((id, index) => [id, names[index]!]))
    );
  const element = () => (
    <AssemblyPanel
      document={live()}
      execute={recorder.execute}
      onStatus={(message) => status.push(message)}
    />
  );
  const view = render(element());
  return {
    ...recorder,
    manager,
    status,
    rerender: () => view.rerender(element())
  };
}

const details = (name: string) => screen.getByLabelText(`${name} details`);

describe('coupling a joint by hand (AS08)', () => {
  it('adds a screw, edits its lead and hand, and undoes each as one step', () => {
    act(() => assemblyRuntime.selectJoint('turn'));
    const { commands, manager, rerender, status } = renderVice();
    fireEvent.click(
      within(details('Screw turn')).getByRole('button', {
        name: 'Couple with another joint'
      })
    );
    const form = screen.getByRole('form', { name: 'Couple Screw turn' });
    fireEvent.change(
      within(form).getByRole('combobox', { name: 'Coupling type' }),
      { target: { value: 'screw' } }
    );
    // Sliders are offered as the nut; the first is the nut's.
    const partner = within(form).getByRole('combobox', {
      name: 'Slider joint'
    });
    expect(partner).toHaveValue('slide');
    expect(
      within(partner)
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['Nut slide', 'Carriage slide']);
    expect(within(form).getByText('mm per turn')).toBeInTheDocument();
    fireEvent.change(within(form).getByRole('textbox', { name: 'Lead' }), {
      target: { value: '2' }
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Couple' }));
    expect(commands.map((c) => c.kind)).toEqual(['assembly.coupling.add']);
    const stored = manager.document.assembly!.couplings![0]!;
    expect(stored.name).toBe('Screw');
    expect(screwOfCoupling(manager.document.assembly!, stored)).toEqual({
      lead: near(2, 12),
      hand: 'right'
    });
    expect(status.at(-1)).toBe(
      'Screw is in place: moving one joint moves the other.'
    );
    rerender();
    expect(
      within(details('Screw turn')).getByText(
        /Screw: moves with Nut slide · screw, 2 mm lead, right-hand/
      )
    ).toBeVisible();

    // Edit: a 5 mm left-hand thread, keeping the joints and their pose.
    fireEvent.click(
      within(details('Screw turn')).getByRole('button', { name: 'Edit Screw' })
    );
    const edit = screen.getByRole('form', { name: 'Edit Screw' });
    expect(within(edit).getByRole('textbox', { name: 'Lead' })).toHaveValue(
      '2'
    );
    fireEvent.change(within(edit).getByRole('textbox', { name: 'Lead' }), {
      target: { value: '5' }
    });
    fireEvent.change(
      within(edit).getByRole('combobox', { name: 'Thread hand' }),
      { target: { value: 'left' } }
    );
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    expect(commands.at(-1)?.kind).toBe('assembly.coupling.update');
    rerender();
    expect(
      within(details('Screw turn')).getByText(/screw, 5 mm lead, left-hand/)
    ).toBeVisible();
    manager.undo();
    expect(
      screwOfCoupling(
        manager.document.assembly!,
        manager.document.assembly!.couplings![0]!
      )
    ).toEqual({ lead: near(2, 12), hand: 'right' });
    manager.undo();
    expect(manager.document.assembly!.couplings).toBeUndefined();
  });

  it('names why a pair is no screw and keeps the form open', () => {
    act(() => assemblyRuntime.selectJoint('turn'));
    const { commands } = renderVice();
    fireEvent.click(
      screen.getByRole('button', { name: 'Couple with another joint' })
    );
    const form = screen.getByRole('form', { name: 'Couple Screw turn' });
    fireEvent.change(
      within(form).getByRole('combobox', { name: 'Coupling type' }),
      { target: { value: 'screw' } }
    );
    fireEvent.change(
      within(form).getByRole('combobox', { name: 'Slider joint' }),
      { target: { value: 'cross' } }
    );
    fireEvent.click(within(form).getByRole('button', { name: 'Couple' }));
    expect(within(form).getByRole('alert')).toHaveTextContent(
      'Carriage slide must slide along the axis Screw turn turns about.'
    );
    fireEvent.change(
      within(form).getByRole('combobox', { name: 'Slider joint' }),
      { target: { value: 'slide' } }
    );
    fireEvent.change(within(form).getByRole('textbox', { name: 'Lead' }), {
      target: { value: '0' }
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Couple' }));
    expect(within(form).getByRole('alert')).toHaveTextContent(
      'A screw needs a lead (travel per turn) greater than zero.'
    );
    expect(commands).toEqual([]);
  });

  it('couples any two motions by a ratio in their own units', () => {
    act(() => assemblyRuntime.selectJoint('turn'));
    const { commands, manager, rerender } = renderVice();
    fireEvent.click(
      screen.getByRole('button', { name: 'Couple with another joint' })
    );
    const form = screen.getByRole('form', { name: 'Couple Screw turn' });
    const driven = within(form).getByRole('combobox', {
      name: 'Driven motion'
    });
    // Every other joint's motion is offered; ratio is the default.
    expect(
      within(driven)
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['Nut slide', 'Dial turn', 'Carriage slide']);
    fireEvent.change(driven, { target: { value: 'dial/0' } });
    expect(within(form).getByText('° per °')).toBeInTheDocument();
    fireEvent.change(within(form).getByRole('textbox', { name: 'Ratio' }), {
      target: { value: '0' }
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Couple' }));
    expect(within(form).getByRole('alert')).toHaveTextContent(
      'A coupling needs a ratio that is a number and not zero.'
    );
    fireEvent.change(within(form).getByRole('textbox', { name: 'Ratio' }), {
      target: { value: '-0.5' }
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Couple' }));
    expect(commands.at(-1)).toMatchObject({
      kind: 'assembly.coupling.add',
      payload: {
        coupling: {
          name: 'Ratio',
          driver: { jointId: 'turn', dof: 0 },
          driven: { jointId: 'dial', dof: 0 },
          ratio: -0.5,
          units: { driver: 'deg', driven: 'deg' }
        }
      }
    });
    rerender();
    expect(
      within(details('Screw turn')).getByText(
        /Ratio: moves with Dial turn · -0\.5 ° per °$/
      )
    ).toBeVisible();
    // A turn to a slide across it is a plain ratio, in mm per degree.
    fireEvent.click(
      screen.getByRole('button', { name: 'Couple with another joint' })
    );
    const next = screen.getByRole('form', { name: 'Couple Screw turn' });
    fireEvent.change(
      within(next).getByRole('combobox', { name: 'Driven motion' }),
      { target: { value: 'cross/0' } }
    );
    expect(within(next).getByText('mm per °')).toBeInTheDocument();
    fireEvent.change(within(next).getByRole('textbox', { name: 'Ratio' }), {
      target: { value: '-0.1' }
    });
    fireEvent.click(within(next).getByRole('button', { name: 'Couple' }));
    expect(manager.document.assembly!.couplings!.map((c) => c.name)).toEqual([
      'Ratio',
      'Ratio 2'
    ]);
    // Its summary keeps the sign and the units it was typed in.
    rerender();
    expect(
      within(details('Screw turn')).getByText(
        /Ratio 2: moves with Carriage slide · -0\.1 mm per °$/
      )
    ).toBeVisible();
  });

  it('reopens a ratio between a screw’s joints as that ratio, exactly', () => {
    act(() => assemblyRuntime.selectJoint('turn'));
    const { commands, manager, rerender } = renderVice();
    // A short type list: the screw's explanation sits under it, not in it.
    fireEvent.click(
      screen.getByRole('button', { name: 'Couple with another joint' })
    );
    const form = screen.getByRole('form', { name: 'Couple Screw turn' });
    const type = within(form).getByRole('combobox', { name: 'Coupling type' });
    expect(
      within(type)
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['Ratio', 'Screw']);
    fireEvent.change(type, { target: { value: 'screw' } });
    expect(
      within(form).getByText(/turn drives the nut’s slide by the lead/)
    ).toBeVisible();
    fireEvent.change(type, { target: { value: 'ratio' } });
    // 0.2512345678901 mm per degree to the nut's parallel slide: the same
    // relation a screw would store, made as a ratio.
    expect(
      within(form).getByRole('combobox', { name: 'Driven motion' })
    ).toHaveValue('slide/0');
    fireEvent.change(within(form).getByRole('textbox', { name: 'Ratio' }), {
      target: { value: '0.2512345678901' }
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Couple' }));
    const stored = () => manager.document.assembly!.couplings![0]!;
    expect(stored().ratio).toBe(0.2512345678901);
    expect(stored().kind).toBeUndefined();
    rerender();
    expect(
      within(details('Screw turn')).getByText(
        /Ratio: moves with Nut slide · 0\.251235 mm per °$/
      )
    ).toBeVisible();
    // Edit reopens it as the ratio it was made as, shown rounded; saved
    // untouched, the stored ratio stays exact.
    fireEvent.click(screen.getByRole('button', { name: 'Edit Ratio' }));
    const edit = screen.getByRole('form', { name: 'Edit Ratio' });
    expect(
      within(edit).queryByRole('textbox', { name: 'Lead' })
    ).not.toBeInTheDocument();
    expect(within(edit).getByText('mm per °')).toBeInTheDocument();
    expect(within(edit).getByRole('textbox', { name: 'Ratio' })).toHaveValue(
      '0.2512345679'
    );
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    expect(commands.at(-1)).toMatchObject({
      kind: 'assembly.coupling.update',
      payload: { ratio: 0.2512345678901 }
    });
    expect(stored().ratio).toBe(0.2512345678901);
    // A new value typed is saved as typed, and it stays a ratio.
    rerender();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Ratio' }));
    const again = screen.getByRole('form', { name: 'Edit Ratio' });
    fireEvent.change(within(again).getByRole('textbox', { name: 'Ratio' }), {
      target: { value: '-0.1' }
    });
    fireEvent.click(within(again).getByRole('button', { name: 'Save' }));
    expect(stored().ratio).toBe(-0.1);
    expect(stored().kind).toBeUndefined();
  });

  it('saves an untouched screw exactly', () => {
    act(() => assemblyRuntime.selectJoint('turn'));
    const { manager, rerender } = renderVice();
    fireEvent.click(
      screen.getByRole('button', { name: 'Couple with another joint' })
    );
    const form = screen.getByRole('form', { name: 'Couple Screw turn' });
    fireEvent.change(
      within(form).getByRole('combobox', { name: 'Coupling type' }),
      { target: { value: 'screw' } }
    );
    fireEvent.change(within(form).getByRole('textbox', { name: 'Lead' }), {
      target: { value: '1.234567890123' }
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Couple' }));
    const stored = () => manager.document.assembly!.couplings![0]!;
    const ratio = stored().ratio;
    expect(stored().kind).toBe('screw');
    rerender();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Screw' }));
    const edit = screen.getByRole('form', { name: 'Edit Screw' });
    expect(within(edit).getByRole('textbox', { name: 'Lead' })).toHaveValue(
      '1.23456789'
    );
    fireEvent.click(within(edit).getByRole('button', { name: 'Save' }));
    expect(stored().ratio).toBe(ratio);
    expect(stored().kind).toBe('screw');
  });
});
