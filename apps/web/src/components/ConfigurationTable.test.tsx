import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  BodyRepresentation,
  ConfigurationSet,
  FeatureNode,
  ParameterNode
} from '@openzcad/shared';
import {
  ConfigurationTable,
  type ConfigurationActions
} from './ConfigurationTable';

const width = {
  id: 'node_width',
  kind: 'parameter',
  parameterId: 'parameter_width',
  name: 'width',
  expression: '20',
  value: 20
} as unknown as ParameterNode;

const lug = {
  id: 'node_lug',
  kind: 'feature',
  featureId: 'feature_lug',
  name: 'Lug'
} as unknown as FeatureNode;

const lugBody = {
  bodyId: 'body_lug',
  name: 'Lug body'
} as unknown as BodyRepresentation;

const set: ConfigurationSet = {
  columns: [
    { kind: 'parameter', parameterId: width.parameterId },
    { kind: 'suppression', featureId: lug.featureId },
    { kind: 'body', bodyId: lugBody.bodyId },
    { kind: 'material' }
  ],
  rows: [
    {
      id: 'small',
      name: 'Small',
      parameters: { [width.parameterId]: '20' },
      suppressed: { [lug.featureId]: false },
      bodies: { [lugBody.bodyId]: true },
      material: { kind: 'unit' }
    },
    {
      id: 'large',
      name: 'Large',
      parameters: { [width.parameterId]: '45' },
      suppressed: { [lug.featureId]: true },
      bodies: { [lugBody.bodyId]: false },
      material: { kind: 'preset', presetId: 'steel' }
    }
  ],
  activeRowId: 'small'
};

function actions(): ConfigurationActions {
  return {
    create: vi.fn().mockReturnValue(null),
    remove: vi.fn().mockReturnValue(null),
    addRow: vi.fn().mockReturnValue(null),
    renameRow: vi.fn().mockReturnValue(null),
    deleteRow: vi.fn().mockReturnValue(null),
    addColumn: vi.fn().mockReturnValue(null),
    deleteColumn: vi.fn().mockReturnValue(null),
    setCell: vi.fn().mockReturnValue(null),
    activate: vi.fn().mockReturnValue(null)
  };
}

function renderTable(
  configurations: ConfigurationSet | undefined,
  run: ConfigurationActions | null = actions()
) {
  render(
    <ConfigurationTable
      configurations={configurations}
      parameters={[width]}
      features={[lug]}
      bodies={[lugBody]}
      {...(run ? { actions: run } : {})}
    />
  );
  return run;
}

describe('ConfigurationTable', () => {
  it('offers to start a table on a model without one', async () => {
    const run = renderTable(undefined)!;
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /Add configurations/ })
      );
    });
    expect(run.create).toHaveBeenCalledWith('Default');
  });

  it('shows each row against each column, with the active row checked', () => {
    renderTable(set);
    expect(screen.getByRole('radio', { name: 'Use Small' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Use Large' })).not.toBeChecked();
    expect(screen.getByLabelText('width, Large')).toHaveValue('45');
    expect(screen.getByLabelText('Lug built, Small')).toBeChecked();
    expect(screen.getByLabelText('Lug built, Large')).not.toBeChecked();
    expect(screen.getByLabelText('Lug body shown, Large')).not.toBeChecked();
    expect(screen.getByLabelText('Material, Large')).toHaveValue(
      'preset:steel'
    );
    // The active row cannot be deleted; another can.
    expect(screen.queryByRole('button', { name: 'Delete Small' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete Large' })).toBeEnabled();
  });

  it('passes a click on the active row on, so it overtakes a pending switch', async () => {
    const run = actions();
    // Large is still solving: the model, and so the radio, stays on Small.
    vi.mocked(run.activate).mockReturnValue(new Promise(() => {}));
    renderTable(set, run);
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Use Large' }));
    });
    expect(screen.getByRole('radio', { name: 'Use Small' })).toBeChecked();
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Use Small' }));
    });
    expect(vi.mocked(run.activate).mock.calls).toEqual([['large'], ['small']]);
  });

  it('passes a click on Large on exactly once', async () => {
    const run = renderTable(set)!;
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Use Large' }));
    });
    expect(run.activate).toHaveBeenCalledTimes(1);
  });

  it('activates, edits cells and adds rows and columns through its actions', async () => {
    const run = renderTable(set)!;
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Use Large' }));
    });
    expect(run.activate).toHaveBeenCalledWith('large');
    const cell = screen.getByLabelText('width, Large');
    await act(async () => {
      fireEvent.change(cell, { target: { value: '50' } });
      fireEvent.keyDown(cell, { key: 'Enter' });
    });
    expect(run.setCell).toHaveBeenCalledWith('large', set.columns[0], '50');
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Lug built, Small'));
    });
    expect(run.setCell).toHaveBeenCalledWith('small', set.columns[1], true);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Material, Small'), {
        target: { value: 'preset:brass' }
      });
    });
    expect(run.setCell).toHaveBeenCalledWith('small', set.columns[3], {
      kind: 'preset',
      presetId: 'brass'
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /Add configuration$/ })
      );
    });
    expect(run.addRow).toHaveBeenCalledWith('Configuration 3');
    // Every column is already used, so the picker offers none.
    expect(
      screen
        .getByRole('combobox', { name: 'Add column' })
        .querySelectorAll('option')
    ).toHaveLength(1);
  });

  it('hands a new configuration’s name field the focus, its name selected', async () => {
    const table = (configurations: ConfigurationSet) => (
      <ConfigurationTable
        configurations={configurations}
        parameters={[width]}
        features={[lug]}
        bodies={[lugBody]}
        actions={run}
      />
    );
    const run = actions();
    const { rerender } = render(table(set));
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Add configuration' })
      );
    });
    rerender(
      table({
        ...set,
        rows: [...set.rows, { ...set.rows[0]!, id: 'third', name: 'Third' }]
      })
    );
    const field = screen.getByLabelText<HTMLInputElement>('Name of Third');
    expect(field).toHaveFocus();
    expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe(
      'Third'
    );
  });

  it.each([
    ['Add configuration', set],
    ['Add configurations', undefined]
  ])(
    'leaves the focus alone when a row arrives after a refused “%s”',
    async (name, before) => {
      const run = actions();
      const refusal = vi.fn().mockReturnValue('The model is still updating.');
      run.addRow = refusal;
      run.create = refusal;
      const page = (configurations: ConfigurationSet | undefined) => (
        <>
          <input aria-label="Elsewhere" />
          <ConfigurationTable
            configurations={configurations}
            parameters={[width]}
            features={[lug]}
            bodies={[lugBody]}
            actions={run}
          />
        </>
      );
      const { rerender } = render(page(before));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name }));
      });
      expect(refusal).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert')).toHaveTextContent('still updating');

      const elsewhere = screen.getByLabelText('Elsewhere');
      elsewhere.focus();
      // A redo, or someone else's row.
      rerender(
        page({
          ...set,
          rows: [...set.rows, { ...set.rows[0]!, id: 'third', name: 'Third' }]
        })
      );
      expect(screen.getByLabelText('Name of Third')).toBeInTheDocument();
      expect(elsewhere).toHaveFocus();
    }
  );

  it('keeps a refused value to be corrected, marked, and says why', async () => {
    const run = actions();
    run.setCell = vi.fn().mockReturnValue('Configuration "Large": bad value');
    renderTable(set, run);
    const cell = screen.getByLabelText('width, Large');
    await act(async () => {
      fireEvent.change(cell, { target: { value: 'oops' } });
      fireEvent.blur(cell);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('bad value');
    expect(cell).toHaveValue('oops');
    expect(cell).toHaveAttribute('aria-invalid', 'true');
    // Leaving it again asks nothing; correcting it takes the mark off.
    await act(async () => {
      fireEvent.blur(cell);
    });
    expect(run.setCell).toHaveBeenCalledTimes(1);
    fireEvent.change(cell, { target: { value: 'oop' } });
    expect(cell).not.toHaveAttribute('aria-invalid');
    // Escape gives the value back, and the reason goes.
    fireEvent.keyDown(cell, { key: 'Escape' });
    expect(cell).toHaveValue('45');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('gives back one refused value without taking another cell’s reason', async () => {
    renderTable(set, actions());
    const [large, small] = ['width, Large', 'width, Small'].map((label) =>
      screen.getByLabelText(label)
    );
    const before = (large as HTMLInputElement).value;
    for (const [cell, value] of [
      [large!, '1,234'],
      [small!, '5,678']
    ] as const) {
      await act(async () => {
        fireEvent.change(cell, { target: { value } });
        fireEvent.blur(cell);
      });
    }
    fireEvent.keyDown(large!, { key: 'Escape' });
    expect(large).toHaveValue(before);
    expect(small).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('5,678');
    fireEvent.keyDown(small!, { key: 'Escape' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a number it cannot read, and reverts a refused name', async () => {
    const run = actions();
    run.renameRow = vi.fn().mockReturnValue('That name is taken.');
    renderTable(set, run);
    const cell = screen.getByLabelText('width, Large');
    await act(async () => {
      fireEvent.change(cell, { target: { value: '1,234' } });
      fireEvent.blur(cell);
    });
    expect(run.setCell).not.toHaveBeenCalled();
    expect(cell).toHaveValue('1,234');
    expect(cell).toHaveAttribute('aria-invalid', 'true');
    const name = screen.getByLabelText('Name of Large');
    await act(async () => {
      fireEvent.change(name, { target: { value: 'Small' } });
      fireEvent.blur(name);
    });
    expect(name).toHaveValue('Large');
    expect(name).not.toHaveAttribute('aria-invalid');
  });

  it('is read-only without actions', () => {
    renderTable(set, null);
    expect(screen.getByRole('radio', { name: 'Use Large' })).toBeDisabled();
    expect(screen.getByLabelText('width, Large')).toHaveAttribute('readonly');
    expect(
      screen.queryByRole('button', { name: /Add configuration/ })
    ).toBeNull();
  });

  it('exports any row, even read-only (F06 slice 2)', async () => {
    const onExportRow = vi.fn();
    render(
      <ConfigurationTable
        configurations={set}
        parameters={[width]}
        features={[lug]}
        bodies={[lugBody]}
        onExportRow={onExportRow}
      />
    );
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Export Large'), {
        target: { value: 'step' }
      });
    });
    expect(onExportRow).toHaveBeenCalledWith('large', 'step');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Export Small'), {
        target: { value: 'mesh' }
      });
    });
    expect(onExportRow).toHaveBeenCalledWith('small', 'mesh');
    // The picker resets, ready for the next export.
    expect(screen.getByLabelText('Export Large')).toHaveValue('');
  });

  it("offers a row's STEP as its exact scope allows (#2097, #2102)", () => {
    const only =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    const note =
      'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';
    render(
      <ConfigurationTable
        configurations={set}
        parameters={[width]}
        features={[lug]}
        bodies={[lugBody]}
        onExportRow={vi.fn()}
        stepExport={(rowId) =>
          rowId === 'small'
            ? { unavailableReason: only, note: null }
            : { unavailableReason: null, note }
        }
      />
    );
    const option = (row: string) =>
      screen
        .getByLabelText(`Export ${row}`)
        .querySelector<HTMLOptionElement>('option[value="step"]')!;
    expect(option('Small')).toBeDisabled();
    expect(option('Small')).toHaveAttribute('title', only);
    expect(option('Large')).toBeEnabled();
    expect(option('Large')).toHaveAttribute('title', note);
    // The mesh export stays on for a row of mesh references alone.
    expect(
      screen
        .getByLabelText('Export Small')
        .querySelector('option[value="mesh"]')
    ).toBeEnabled();
  });

  it("reads a row's STEP plan while its selector is open, by the row's own id (#2097, #2102)", () => {
    const released = vi.fn();
    const shown = vi.fn((_rowId: string) => released);
    const { unmount } = render(
      <ConfigurationTable
        configurations={set}
        parameters={[width]}
        features={[lug]}
        bodies={[lugBody]}
        onExportRow={vi.fn()}
        onStepExportShown={shown}
      />
    );
    expect(shown).not.toHaveBeenCalled();
    const large = screen.getByLabelText('Export Large');
    fireEvent.focus(large);
    expect(shown).toHaveBeenCalledWith('large');
    fireEvent.blur(large);
    expect(released).toHaveBeenCalledTimes(1);
    // Still open when the table goes: released then.
    fireEvent.focus(large);
    unmount();
    expect(released).toHaveBeenCalledTimes(2);
  });
});
