import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ParameterNode } from '@openzcad/shared';
import { describe, expect, it, vi } from 'vitest';
import { TweakPanel } from './TweakPanel';

const width = {
  id: 'node_width',
  parentId: null,
  revisionId: null,
  kind: 'parameter',
  parameterId: 'parameter_width',
  name: 'width',
  expression: '80',
  value: 80
} as ParameterNode;

function renderPanel(parameters: ParameterNode[]) {
  return render(
    <TweakPanel
      parameters={parameters}
      parameterValues={{ width: 80 }}
      canExport
      exportScope={null}
      onSetParameter={vi.fn()}
      onViewActivityLog={vi.fn()}
      onExportStep={vi.fn()}
      onOpenMeshExport={vi.fn()}
      share={null}
      panelOpen
      onTogglePanel={vi.fn()}
    />
  );
}

describe('TweakPanel', () => {
  // The model stays where the user left it when the table opens (no Fit on
  // a panel change). Only where the table stands on the model (a phone's
  // sheet, the card over a third of an upright tablet) does it say that it
  // came up, so the model can move clear of it once.
  it.each([
    [1180, 0],
    [768, 1],
    [390, 1]
  ])('%i px wide reports a shown table %i time(s)', (windowWidth, calls) => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches:
            windowWidth <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? 0),
          addEventListener: () => undefined,
          removeEventListener: () => undefined
        }) as unknown as MediaQueryList
    );
    try {
      const onPhoneSheetShown = vi.fn();
      const { rerender } = render(
        <TweakPanel
          onPhoneSheetShown={onPhoneSheetShown}
          parameters={[width]}
          parameterValues={{ width: 80 }}
          canExport
          exportScope={null}
          onSetParameter={vi.fn()}
          onViewActivityLog={vi.fn()}
          onExportStep={vi.fn()}
          onOpenMeshExport={vi.fn()}
          share={null}
          panelOpen
          onTogglePanel={vi.fn()}
        />
      );
      // A value typed into the open sheet is not the sheet coming up again.
      rerender(
        <TweakPanel
          onPhoneSheetShown={onPhoneSheetShown}
          parameters={[width]}
          parameterValues={{ width: 81 }}
          canExport
          exportScope={null}
          onSetParameter={vi.fn()}
          onViewActivityLog={vi.fn()}
          onExportStep={vi.fn()}
          onOpenMeshExport={vi.fn()}
          share={null}
          panelOpen
          onTogglePanel={vi.fn()}
        />
      );
      expect(onPhoneSheetShown).toHaveBeenCalledTimes(calls);
    } finally {
      media.mockRestore();
    }
  });
  it('shows one list at a time in a short window, and both in a tall one', () => {
    const shown = (short: boolean) => {
      const media = vi.spyOn(window, 'matchMedia').mockImplementation(
        (query) =>
          ({
            matches: short && query.includes('max-height: 540px'),
            addEventListener: () => undefined,
            removeEventListener: () => undefined
          }) as unknown as MediaQueryList
      );
      const { unmount } = render(
        <TweakPanel
          parameters={[width]}
          parameterValues={{ width: 80 }}
          canExport
          exportScope={null}
          onSetParameter={vi.fn()}
          onViewActivityLog={vi.fn()}
          onExportStep={vi.fn()}
          onOpenMeshExport={vi.fn()}
          share={null}
          panelOpen
          onTogglePanel={vi.fn()}
          parts={{
            open: true,
            buttons: () => null,
            list: <p>Every part</p>
          }}
        />
      );
      const lists = [
        screen.queryByRole('complementary', { name: 'Parameters' }),
        screen.queryByText('Every part')
      ].map((list) => list !== null);
      unmount();
      media.mockRestore();
      return lists;
    };
    // On a phone on its side Parameters had room for its hint and no value.
    expect(shown(true)).toEqual([true, false]);
    expect(shown(false)).toEqual([true, true]);
  });

  /*
    A model with no parameters used to get the how-to intro ("Change a value
    and press Enter…") over an empty table and a two-sentence empty state:
    three sentences explaining nothing to do. One short line now.
  */
  it('says only that there is nothing to adjust when the model has no parameters', () => {
    renderPanel([]);
    const panel = screen.getByRole('complementary', { name: 'Parameters' });
    // The rail button names the table it opened (#2630).
    expect(screen.getByRole('button', { name: 'Parameters' })).toHaveAttribute(
      'aria-controls',
      panel.id
    );
    const lines = [...panel.querySelectorAll('p')].map(
      (line) => line.textContent
    );
    expect(lines).toEqual(['This model offers no parameters to adjust.']);
    expect(panel.querySelector('.param-list')).toBeNull();
  });

  /*
    A standing "Change a value and press Enter…" took two lines of a tablet's
    panel for good, and each row said its name twice: in words and, in mono
    under it, as an expression spells it.
  */
  it('is a table of values and nothing else, one line a row', () => {
    renderPanel([
      width,
      {
        ...width,
        id: 'node_inset',
        parameterId: 'parameter_inset',
        name: 'mount_inset'
      } as ParameterNode
    ]);
    const panel = screen.getByRole('complementary', { name: 'Parameters' });
    expect(panel.querySelector('p')).toBeNull();
    expect(within(panel).getByText('Mount inset')).toBeInTheDocument();
    expect(panel.querySelector('code')).toBeNull();
    // The name an expression uses is still the field's, and the row's title.
    expect(
      within(panel)
        .getByRole('textbox', { name: 'Expression for mount_inset' })
        .closest('.param-row')
    ).toHaveAttribute('title', 'mount_inset = 80');
  });
});

describe('TweakPanel mesh export', () => {
  it('names every format the export dialog offers', () => {
    renderPanel([]);
    // It said "3MF or STL" after OBJ, glTF and PLY had shipped.
    expect(
      screen.getByRole('button', {
        name: 'Export mesh… — 3MF, STL, OBJ, glTF or PLY'
      })
    ).toBeInTheDocument();
  });
});

describe('TweakPanel refusals', () => {
  it('keeps what was typed while explaining the rejected edit', async () => {
    const user = userEvent.setup();
    render(
      <TweakPanel
        parameters={[width]}
        parameterValues={{ width: 80 }}
        canExport
        exportScope={null}
        onSetParameter={async () =>
          'Parameter "width": Unknown identifier "abc" in expression.'
        }
        onViewActivityLog={vi.fn()}
        onExportStep={vi.fn()}
        onOpenMeshExport={vi.fn()}
        share={null}
        panelOpen
        onTogglePanel={vi.fn()}
        units="mm"
      />
    );
    const field = screen.getByRole('textbox', { name: 'Expression for width' });
    await user.clear(field);
    await user.type(field, 'abc{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'No parameter called abc. No change applied.'
      )
    );
    expect(field).toHaveValue('abc');
    expect(field).toHaveAttribute('aria-invalid', 'true');
  });
  function parameter(name: string, expression: string): ParameterNode {
    return {
      ...width,
      id: `node_${name}`,
      parameterId: `parameter_${name}`,
      name,
      expression,
      value: Number(expression)
    } as ParameterNode;
  }

  /*
    Three refused base sizes kept their "No change applied" lines after a
    later fin_h edit went through, so the table read as three live errors
    beside a model that had moved on. A refusal answers the table it was
    measured against; the next successful change makes it stale.
  */
  it('clears stale refusals once another parameter change goes through', async () => {
    const user = userEvent.setup();
    const onSetParameter = vi.fn(async (name: string) =>
      name === 'fin_h' ? null : `Changing ${name} would break Fillet 1.`
    );
    const props = {
      parameterValues: { base_w: 60, base_t: 6, fin_h: 20 },
      canExport: true,
      exportScope: null,
      onSetParameter,
      onViewActivityLog: vi.fn(),
      onExportStep: vi.fn(),
      onOpenMeshExport: vi.fn(),
      share: null,
      panelOpen: true,
      onTogglePanel: vi.fn()
    };
    const before = [
      parameter('base_w', '60'),
      parameter('base_t', '6'),
      parameter('fin_h', '20')
    ];
    const { rerender } = render(<TweakPanel {...props} parameters={before} />);
    for (const [name, typed] of [
      ['base_w', '70'],
      ['base_t', '8']
    ] as const) {
      const field = screen.getByLabelText(`Expression for ${name}`);
      await user.clear(field);
      await user.type(field, `${typed}{Enter}`);
    }
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));

    const finHeight = screen.getByLabelText('Expression for fin_h');
    await user.clear(finHeight);
    await user.type(finHeight, '24{Enter}');
    expect(onSetParameter).toHaveBeenLastCalledWith('fin_h', '24');
    // The accepted edit comes back as the new document's table.
    rerender(
      <TweakPanel
        {...props}
        parameterValues={{ base_w: 60, base_t: 6, fin_h: 24 }}
        parameters={[before[0]!, before[1]!, parameter('fin_h', '24')]}
      />
    );
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
    expect(screen.getByLabelText('Expression for base_w')).not.toHaveAttribute(
      'aria-invalid'
    );
  });

  it('keeps a refusal while the table it was measured against stands', async () => {
    const user = userEvent.setup();
    const props = {
      parameterValues: { width: 80 },
      canExport: true,
      exportScope: null,
      onSetParameter: vi.fn(async () => 'width must be at most 90 mm.'),
      onViewActivityLog: vi.fn(),
      onExportStep: vi.fn(),
      onOpenMeshExport: vi.fn(),
      share: null,
      panelOpen: true,
      onTogglePanel: vi.fn()
    };
    const { rerender } = render(<TweakPanel {...props} parameters={[width]} />);
    const field = screen.getByLabelText('Expression for width');
    await user.clear(field);
    await user.type(field, '95{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'width must be at most 90 mm. No change applied.'
      )
    );
    // A re-render with the same table, as any unrelated app update makes.
    rerender(<TweakPanel {...props} parameters={[{ ...width }]} />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'width must be at most 90 mm.'
    );
  });

  it('switches configurations from a picker above the parameters (F06)', async () => {
    const onActivate = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      <TweakPanel
        parameters={[width]}
        parameterValues={{ width: 80 }}
        canExport
        exportScope={null}
        onSetParameter={vi.fn()}
        onViewActivityLog={vi.fn()}
        onExportStep={vi.fn()}
        onOpenMeshExport={vi.fn()}
        share={null}
        configuration={{
          rows: [
            { id: 'small', name: 'Small' },
            { id: 'large', name: 'Large' }
          ],
          activeRowId: 'small',
          onActivate
        }}
        panelOpen
        onTogglePanel={vi.fn()}
      />
    );
    const picker = screen.getByRole('combobox', { name: 'Configuration' });
    expect(picker).toHaveValue('small');
    await user.selectOptions(picker, 'Large');
    expect(onActivate).toHaveBeenCalledWith('large');
    // No table: no picker.
    rerender(
      <TweakPanel
        parameters={[width]}
        parameterValues={{ width: 80 }}
        canExport
        exportScope={null}
        onSetParameter={vi.fn()}
        onViewActivityLog={vi.fn()}
        onExportStep={vi.fn()}
        onOpenMeshExport={vi.fn()}
        share={null}
        panelOpen
        onTogglePanel={vi.fn()}
      />
    );
    expect(
      screen.queryByRole('combobox', { name: 'Configuration' })
    ).not.toBeInTheDocument();
  });
  it('lets the active row overtake a pending switch, then shows the model row (F06)', async () => {
    const user = userEvent.setup();
    const pending: Array<(refused: string | null) => void> = [];
    const onActivate = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          pending.push(resolve);
        })
    );
    render(
      <TweakPanel
        parameters={[width]}
        parameterValues={{ width: 80 }}
        canExport
        exportScope={null}
        onSetParameter={vi.fn()}
        onViewActivityLog={vi.fn()}
        onExportStep={vi.fn()}
        onOpenMeshExport={vi.fn()}
        share={null}
        configuration={{
          rows: [
            { id: 'small', name: 'Small' },
            { id: 'large', name: 'Large' }
          ],
          activeRowId: 'small',
          onActivate
        }}
        panelOpen
        onTogglePanel={vi.fn()}
      />
    );
    const picker = screen.getByRole('combobox', { name: 'Configuration' });
    await user.selectOptions(picker, 'Large');
    expect(onActivate).toHaveBeenLastCalledWith('large');
    // Still solving: the picker shows the pick, so Small is a real change.
    expect(picker).toHaveValue('large');
    await user.selectOptions(picker, 'Small');
    expect(onActivate).toHaveBeenLastCalledWith('small');
    expect(picker).toHaveValue('small');

    // A refused switch falls back to the model's active row.
    await user.selectOptions(picker, 'Large');
    expect(picker).toHaveValue('large');
    pending.at(-1)?.('That configuration cannot be built.');
    await waitFor(() => expect(picker).toHaveValue('small'));
  });
});
