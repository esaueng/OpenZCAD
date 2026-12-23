import {
  cleanup,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeshQualityReport } from '@openzcad/kernel-adapter/exact';
import { toBodyId } from '@openzcad/shared';
import { ExportDialog, type ExportDialogProps } from './ExportDialog';

function measured(triangleCount: number, maxDeviation: number) {
  return {
    triangleCount,
    maxDeviation,
    sampledTriangles: triangleCount,
    totalTriangles: triangleCount
  };
}

function renderDialog(overrides: Partial<ExportDialogProps> = {}) {
  const props: ExportDialogProps = {
    scopeLabel: 'all bodies (2)',
    bodies: [
      { bodyId: 'body_a', name: 'Base' },
      { bodyId: 'body_b', name: 'Boss' }
    ],
    revision: 7,
    onClose: vi.fn(),
    onExport: vi.fn(),
    onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
      watertight: true,
      triangleCount: 1_248,
      maxDeviation: 0.0712,
      sampled: false,
      bodies: [
        {
          bodyId: toBodyId('body_a'),
          boundaryEdges: 0,
          nonManifoldEdges: 0,
          watertight: true,
          ...measured(1_000, 0.0712)
        },
        {
          bodyId: toBodyId('body_b'),
          boundaryEdges: 3,
          nonManifoldEdges: 1,
          watertight: false,
          ...measured(248, 0)
        }
      ]
    })),
    ...overrides
  };
  const { rerender } = render(<ExportDialog {...props} />);
  return {
    ...props,
    rerender: (next: Partial<ExportDialogProps>) =>
      rerender(<ExportDialog {...props} {...next} />)
  };
}

const watertight = (...bodyIds: string[]): MeshQualityReport => ({
  watertight: true,
  triangleCount: 12 * bodyIds.length,
  maxDeviation: 0,
  sampled: false,
  bodies: bodyIds.map((bodyId) => ({
    bodyId: toBodyId(bodyId),
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    watertight: true,
    ...measured(12, 0)
  }))
});

/** The options argument every printability check carries. */
function exportOptions() {
  return expect.anything() as unknown;
}

// I04: the dialog remembers its choices; every test starts from none.
beforeEach(() => localStorage.clear());

describe('ExportDialog', () => {
  it('offers STL export for references and explains unavailable CAD checks', async () => {
    const user = userEvent.setup();
    const { onExport } = renderDialog({
      bodies: [{ bodyId: 'mesh', name: 'Mesh reference', meshReference: true }]
    });
    expect(screen.getByRole('radio', { name: 'STL (binary)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '3MF' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Check watertightness' })
    ).toBeDisabled();
    expect(
      screen.getByText(
        /Mesh references can’t be checked; that needs a CAD shell\./
      )
    ).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'STL (ASCII)' }));
    await user.click(screen.getByRole('button', { name: 'Export STL' }));
    expect(onExport).toHaveBeenCalledWith('stl', 0.08);
  });
  it('reports the visible scope and refuses an empty export', () => {
    const dialog = renderDialog({
      scopeLabel: 'visible bodies (1, 1 hidden left out)',
      bodies: [{ bodyId: 'body_a', name: 'Base' }]
    });
    expect(
      screen.getByText(/Exports visible bodies \(1, 1 hidden left out\)/)
    ).toBeVisible();
    expect(
      screen.queryByRole('checkbox', { name: /Include.*hidden/ })
    ).toBeNull();
    dialog.rerender({
      scopeLabel: 'visible bodies (0, 1 hidden left out)',
      bodies: []
    });
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();
    // Nothing to check either.
    expect(screen.getByRole('button', { name: /watertight/i })).toBeDisabled();
  });

  it('shows no hidden-body choice when nothing is hidden', () => {
    renderDialog();
    expect(screen.queryByRole('checkbox', { name: /hidden/i })).toBeNull();
  });

  it('exports 3MF at the standard preset by default', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(screen.getByRole('button', { name: /Export 3MF/ }));

    await waitFor(() => expect(props.onExport).toHaveBeenCalledOnce());
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08);
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it('sends the chosen format and preset deflection', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(screen.getByRole('radio', { name: /STL \(binary\)/ }));
    await user.click(screen.getByRole('button', { name: /Fine/ }));
    await user.click(screen.getByRole('button', { name: /Export STL/ }));

    await waitFor(() =>
      expect(props.onExport).toHaveBeenCalledWith('stl-binary', 0.02)
    );
  });

  it('offers OBJ and glTF formats', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(screen.getByRole('radio', { name: /glTF \(GLB\)/ }));
    await user.click(screen.getByRole('button', { name: /Export glTF/ }));

    await waitFor(() =>
      expect(props.onExport).toHaveBeenCalledWith('glb', 0.08)
    );
    expect(screen.queryByRole('radio', { name: /OBJ/ })).not.toBeNull();
  });

  it('names glTF’s own unit rather than the slicers’ millimeters', async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(screen.getByText(/in millimeters, ready for slicing/)).toBeVisible();

    await user.click(screen.getByRole('radio', { name: 'glTF (GLB)' }));

    expect(screen.getByText(/in meters, the unit glTF defines/)).toBeVisible();
  });

  /** The selected preset was shown by its colour alone. */
  it('exposes the selected quality preset as pressed', async () => {
    const user = userEvent.setup();
    renderDialog();
    const standard = screen.getByRole('button', { name: /Standard/ });
    const fine = screen.getByRole('button', { name: /Fine/ });
    const custom = screen.getByRole('button', { name: 'Custom' });
    expect(standard).toHaveAttribute('aria-pressed', 'true');
    expect(fine).toHaveAttribute('aria-pressed', 'false');
    expect(custom).toHaveAttribute('aria-pressed', 'false');

    await user.click(fine);
    expect(fine).toHaveAttribute('aria-pressed', 'true');
    expect(standard).toHaveAttribute('aria-pressed', 'false');
    await user.click(custom);
    expect(custom).toHaveAttribute('aria-pressed', 'true');
    expect(fine).toHaveAttribute('aria-pressed', 'false');
  });

  it('offers binary PLY at the standard preset', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(screen.getByRole('radio', { name: /PLY \(binary\)/ }));
    await user.click(screen.getByRole('button', { name: /Export PLY/ }));

    await waitFor(() =>
      expect(props.onExport).toHaveBeenCalledWith('ply', 0.08)
    );
  });

  it('blocks export while a custom deviation is out of range', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(screen.getByRole('button', { name: 'Custom' }));
    const input = screen.getByLabelText(/Max chord deviation/);
    await user.clear(input);
    await user.type(input, '7');

    expect(screen.getByRole('alert')).toHaveTextContent(/between 0.001 and 1/);
    expect(screen.getByRole('button', { name: /Export 3MF/ })).toBeDisabled();

    await user.clear(input);
    await user.type(input, '0.5');
    await user.click(screen.getByRole('button', { name: /Export 3MF/ }));
    await waitFor(() =>
      expect(props.onExport).toHaveBeenCalledWith('3mf', 0.5)
    );
  });

  it('names each body in the printability report', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );

    await waitFor(() =>
      expect(props.onCheckQuality).toHaveBeenCalledWith(0.08, exportOptions())
    );
    expect(screen.getByText('Base')).toBeInTheDocument();
    expect(screen.getByText('Boss')).toBeInTheDocument();
    expect(
      screen.getByText('3 open edges, 1 non-manifold edge')
    ).toBeInTheDocument();
  });

  it('reports the measured deviation and triangle count of the checked mesh', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );

    expect(
      await screen.findByText(
        '1,248 triangles · measured deviation 0.071 mm of 0.08 mm allowed'
      )
    ).toBeInTheDocument();
  });

  it('sends a tighter facet angle to the check and the export, in radians', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Max facet angle' }),
      '5'
    );
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await waitFor(() =>
      expect(props.onCheckQuality).toHaveBeenCalledWith(
        0.08,
        expect.objectContaining({ angularTolerance: (5 * Math.PI) / 180 })
      )
    );
    await user.click(screen.getByRole('button', { name: /Export 3MF/ }));
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08, {
      angularTolerance: (5 * Math.PI) / 180
    });
  });

  it('keeps the default angle off the wire so default exports are unchanged', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await waitFor(() => expect(props.onCheckQuality).toHaveBeenCalledOnce());
    const [deflection, options] = vi.mocked(props.onCheckQuality).mock
      .calls[0]!;
    expect(deflection).toBe(0.08);
    expect(options).not.toHaveProperty('angularTolerance');
  });

  it('checks in the unit the file will be meshed in, and goes stale when it changes', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      exportUnits: 'inch',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await waitFor(() =>
      expect(props.onCheckQuality).toHaveBeenCalledWith(
        0.08,
        expect.objectContaining({ units: 'inch' })
      )
    );
    await screen.findByText(/measured deviation/);
    // Another export unit is another float32 mesh, which no check has
    // measured: no verdict, and the check asks for it (#2498).
    props.rerender({ exportUnits: 'cm' });
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    expect(
      screen.getByText(
        'Not checked yet: 3MF in centimeters. Re-check to include it.'
      )
    ).toBeVisible();
    expect(screen.queryByText(/Quality changed/)).toBeNull();
    // glTF meshes in millimetres whatever the preference says.
    await user.click(screen.getByRole('radio', { name: 'glTF (GLB)' }));
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await waitFor(() => expect(props.onCheckQuality).toHaveBeenCalledTimes(2));
    expect(
      vi.mocked(props.onCheckQuality).mock.calls[1]![1]
    ).not.toHaveProperty('units');
  });

  it('marks a report stale when the facet angle changes', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/measured deviation/);
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Max facet angle' }),
      '10'
    );
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    expect(screen.getByText(/Quality changed/)).toBeVisible();
  });

  it('writes in the export unit and offers the preference beside the format', async () => {
    const user = userEvent.setup();
    const onExportUnitsChange = vi.fn();
    const props = renderDialog({
      exportUnits: 'document',
      documentUnits: 'inch',
      onExportUnitsChange
    });

    expect(
      screen.getByText(/in inches, declared in the package\./)
    ).toBeInTheDocument();
    const units = screen.getByRole('combobox', { name: 'Units' });
    expect(units).toHaveValue('document');
    expect(
      screen.getByRole('option', { name: 'Project (inches)' })
    ).toBeInTheDocument();
    await user.selectOptions(units, 'mm');
    expect(onExportUnitsChange).toHaveBeenCalledWith('mm');

    props.rerender({ exportUnits: 'cm' });
    await user.click(screen.getByRole('radio', { name: 'OBJ' }));
    expect(
      screen.getByText(/in centimeters\. The file does not record its unit\./)
    ).toBeInTheDocument();
    // glTF is metres by definition: the unit choice stands aside.
    await user.click(screen.getByRole('radio', { name: 'glTF (GLB)' }));
    expect(screen.getByText(/in meters, the unit glTF defines/)).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Units' })).toBeDisabled();
  });

  /**
   * #2095: a glTF-led package still writes its OBJ and PLY in the export
   * unit, so the choice stays live and the scope line says which file is in
   * which unit.
   */
  it('lets a glTF-led package choose the unit its OBJ and PLY are written in', async () => {
    const user = userEvent.setup();
    const onExportUnitsChange = vi.fn();
    renderDialog({ exportUnits: 'inch', onExportUnitsChange });

    await user.click(screen.getByRole('radio', { name: 'glTF (GLB)' }));
    const units = screen.getByRole('combobox', { name: 'Units' });
    expect(units).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export PLY (binary)' })
    );
    expect(units).toBeEnabled();
    expect(
      screen.getByText(
        'Exports all bodies (2): OBJ and PLY (binary) in inches, which those files do not record; glTF (GLB) in meters, the unit glTF defines.'
      )
    ).toBeVisible();
    await user.selectOptions(units, 'cm');
    expect(onExportUnitsChange).toHaveBeenCalledWith('cm');
  });

  /**
   * #2369: a 3MF declares its unit, its STL companion does not — the 3MF's
   * declaration must not stand in for both.
   */
  it('warns that STL beside a 3MF does not record its unit', async () => {
    const user = userEvent.setup();
    renderDialog({ exportUnits: 'inch', onExportUnitsChange: vi.fn() });
    expect(
      screen.getByText(
        'Exports all bodies (2) in inches, declared in the package.'
      )
    ).toBeVisible();

    await user.click(
      screen.getByRole('checkbox', { name: 'Also export STL (binary)' })
    );
    expect(
      screen.getByText(
        'Exports all bodies (2): 3MF in inches, declared in the package; STL (binary) in inches, which the file does not record.'
      )
    ).toBeVisible();
  });

  /**
   * The same disclosure in millimetres: a 3MF that declares millimetres does
   * not make its STL companion say so. Only a single-format export keeps the
   * slicer sentence.
   */
  it('names each format’s unit in a mixed millimetre package too', async () => {
    const user = userEvent.setup();
    renderDialog({ onExportUnitsChange: vi.fn() });
    expect(
      screen.getByText(
        'Exports all bodies (2) in millimeters, ready for slicing.'
      )
    ).toBeVisible();
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export STL (binary)' })
    );
    expect(
      screen.getByText(
        'Exports all bodies (2): 3MF in millimeters, declared in the package; STL (binary) in millimeters, which the file does not record.'
      )
    ).toBeVisible();

    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(
      screen.getByText(
        'Exports all bodies (2): 3MF in millimeters, declared in the package; STL (binary) and OBJ in millimeters, which those files do not record.'
      )
    ).toBeVisible();
  });

  /**
   * #2080: watertight is not within tolerance. The pump housing of the
   * issue checked watertight at 10,136 triangles but measured 0.099 mm
   * against the 0.08 mm allowed, and the dialog still said "ready for
   * slicing" and exported as an ordinary success. The two are separate
   * results, and an over-limit mesh exports only once it is accepted.
   */
  it('reports an over-limit mesh apart from its watertightness and holds the export until accepted', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      bodies: [{ bodyId: 'body_a', name: 'Housing' }],
      scopeLabel: 'Housing',
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a'),
        triangleCount: 10_136,
        maxDeviation: 0.0991
      }))
    });
    expect(
      screen.getByText('Exports Housing in millimeters, ready for slicing.')
    ).toBeVisible();

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );

    expect(
      await screen.findByText(
        '10,136 triangles · measured deviation 0.099 mm exceeds the 0.08 mm allowed'
      )
    ).toBeInTheDocument();
    const results = within(screen.getByRole('list', { name: 'Check results' }));
    expect(results.getByText('Watertight')).toBeInTheDocument();
    expect(
      results.getByText('no open or non-manifold edges')
    ).toBeInTheDocument();
    expect(results.getByText('Over tolerance')).toBeInTheDocument();
    expect(
      results.getByText('0.099 mm measured, 0.08 mm allowed')
    ).toBeInTheDocument();
    // Not "ready for slicing" while the mesh is over its limit.
    expect(screen.queryByText(/ready for slicing/)).toBeNull();
    expect(
      screen.getByText('Exports Housing in millimeters.')
    ).toBeInTheDocument();

    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeDisabled();
    await user.click(exportButton);
    expect(props.onExport).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole('checkbox', {
        name: 'Accept the 0.099 mm deviation and export'
      })
    );
    expect(exportButton).toBeEnabled();
    await user.click(exportButton);
    // At the deflection chosen, with the accepted overrun for the summary.
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08, {
      overLimit: { measured: 0.0991, limit: 0.08, units: 'mm' }
    });
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  /** A within-limit, watertight mesh reads and exports as it always has. */
  it('leaves a watertight mesh within its limit exactly as before', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      bodies: [{ bodyId: 'body_a', name: 'Housing' }],
      scopeLabel: 'Housing',
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a'),
        triangleCount: 34_766,
        maxDeviation: 0.0712
      }))
    });

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );

    expect(
      await screen.findByText(
        '34,766 triangles · measured deviation 0.071 mm of 0.08 mm allowed'
      )
    ).toBeInTheDocument();
    const results = within(screen.getByRole('list', { name: 'Check results' }));
    expect(results.getByText('Watertight')).toBeInTheDocument();
    expect(results.getByText('Within tolerance')).toBeInTheDocument();
    expect(
      results.getByText('0.071 mm measured, 0.08 mm allowed')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Exports Housing in millimeters, ready for slicing.')
    ).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: /Accept/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refine mesh' })).toBeNull();

    await user.click(screen.getByRole('button', { name: /^Export 3MF/ }));
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08);
  });

  it('does not call an open mesh ready for slicing either', async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    const results = within(
      await screen.findByRole('list', { name: 'Check results' })
    );
    expect(results.getByText('Not watertight')).toBeInTheDocument();
    expect(
      results.getByText('1 of 2 bodies with open or non-manifold edges')
    ).toBeInTheDocument();
    // Within its limit, so the tolerance verdict and the export stand.
    expect(results.getByText('Within tolerance')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();
    expect(screen.queryByText(/ready for slicing/)).toBeNull();
  });

  /**
   * #2367: three closed boxes stacked into one another each checked
   * watertight, and the dialog called them ready for slicing while their
   * meshes shared 12 mm³ a pair. Overlap is its own verdict: the pairs are
   * named, touching is told apart from shared material, and the export
   * stays open for an overlap the user intends.
   */
  it('warns of bodies that overlap, names each pair, and still exports', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      scopeLabel: 'all bodies (4)',
      bodies: [
        { bodyId: 'body_a', name: 'Slab A' },
        { bodyId: 'body_b', name: 'Slab B' },
        { bodyId: 'body_c', name: 'Slab C' },
        { bodyId: 'body_d', name: 'Pin' }
      ],
      onCheckQuality: vi.fn(async () => ({
        ...watertight('body_a', 'body_b', 'body_c', 'body_d'),
        overlaps: [
          {
            a: toBodyId('body_a'),
            b: toBodyId('body_b'),
            kind: 'overlap' as const,
            volume: 12
          },
          {
            a: toBodyId('body_a'),
            b: toBodyId('body_c'),
            kind: 'unknown' as const,
            volume: null
          },
          {
            a: toBodyId('body_c'),
            b: toBodyId('body_d'),
            kind: 'touching' as const,
            volume: null
          }
        ]
      }))
    });
    expect(
      screen.getByText(
        'Exports all bodies (4) in millimeters, ready for slicing.'
      )
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    const results = within(
      await screen.findByRole('list', { name: 'Check results' })
    );
    expect(results.getByText('Watertight')).toBeInTheDocument();
    expect(results.getByText('Bodies overlap')).toBeInTheDocument();
    expect(results.getByText('1 pair shares material')).toBeInTheDocument();
    const pairs = within(
      screen.getByRole('list', { name: 'Overlapping bodies' })
    );
    expect(pairs.getAllByRole('listitem')).toHaveLength(2);
    expect(pairs.getByText('Slab A and Slab B')).toBeInTheDocument();
    expect(pairs.getByText('share 12 mm³')).toBeInTheDocument();
    expect(pairs.getByText('Slab A and Slab C')).toBeInTheDocument();
    expect(pairs.getByText('could not be checked')).toBeInTheDocument();
    // Touching is not overlap: that pair is not listed as one.
    expect(pairs.queryByText('Slab C and Pin')).toBeNull();
    expect(screen.queryByText(/ready for slicing/)).toBeNull();
    expect(screen.getByText(/Combine the bodies/)).toBeInTheDocument();
    // A warning, not a hold: an intended overlap exports as it is.
    await user.click(screen.getByRole('button', { name: /^Export 3MF/ }));
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08);
  });

  it('reads touching bodies as no overlap, and an unsettled pair as not ruled out', async () => {
    const user = userEvent.setup();
    const touching = {
      a: toBodyId('body_a'),
      b: toBodyId('body_b'),
      kind: 'touching' as const,
      volume: null
    };
    const onCheckQuality = vi
      .fn<ExportDialogProps['onCheckQuality']>()
      .mockResolvedValueOnce({
        ...watertight('body_a', 'body_b'),
        overlaps: [touching]
      })
      .mockResolvedValueOnce({
        ...watertight('body_a', 'body_b'),
        overlaps: [{ ...touching, kind: 'unknown' }]
      });
    renderDialog({ onCheckQuality });
    await user.click(
      screen.getByRole('button', { name: 'Check watertightness' })
    );
    let results = within(
      await screen.findByRole('list', { name: 'Check results' })
    );
    expect(results.getByText('No overlap')).toBeInTheDocument();
    expect(
      results.getByText('1 pair touches, no shared material')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('list', { name: 'Overlapping bodies' })
    ).toBeNull();
    expect(
      screen.getByText(
        'Exports all bodies (2) in millimeters, ready for slicing.'
      )
    ).toBeVisible();

    await user.click(
      screen.getByRole('button', { name: 'Re-check watertightness' })
    );
    results = within(
      await screen.findByRole('list', { name: 'Check results' })
    );
    expect(
      await results.findByText('Overlap not ruled out')
    ).toBeInTheDocument();
    expect(
      results.getByText('1 pair could not be checked')
    ).toBeInTheDocument();
    expect(screen.queryByText(/ready for slicing/)).toBeNull();
    // Not established, so not called an overlap to combine away.
    expect(
      screen.getByText(/may or may not share material/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Combine the bodies/)).toBeNull();
  });

  /**
   * #2080: the mesher takes its chord deviation as a target, so Refine
   * remakes the mesh tighter until it measures within the limit chosen,
   * and the export writes that mesh, with no overrun to report.
   */
  it('refines an over-limit mesh until it fits and exports the mesh it checked', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi.fn(
      async (deflection: number): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        triangleCount: deflection >= 0.08 ? 10_136 : 14_020,
        maxDeviation: deflection >= 0.08 ? 0.0991 : 0.0712
      })
    );
    const props = renderDialog({ onCheckQuality });

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('button', { name: 'Refine mesh' })
    );

    expect(
      await screen.findByText(
        '14,020 triangles · measured deviation 0.071 mm of 0.08 mm allowed'
      )
    ).toBeInTheDocument();
    // 0.08 × 0.9 × 0.08 / 0.0991, to three significant digits.
    expect(onCheckQuality).toHaveBeenLastCalledWith(0.0581, exportOptions());
    expect(onCheckQuality).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText(
        '0.071 mm measured, 0.08 mm allowed, meshed at 0.0581 mm'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Accept/ })).toBeNull();
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeEnabled();
    // The Refine control left with the warning; focus went on to Export.
    expect(exportButton).toHaveFocus();

    await user.click(exportButton);
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.0581);
  });

  it('says when refining could not bring the mesh within its limit', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async () => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991
      })
    );
    const props = renderDialog({ onCheckQuality });

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('button', { name: 'Refine mesh' })
    );

    expect(
      await screen.findByText(
        /Still over 0\.08 mm after refining the mesh to [\d.]+ mm\. Choose a finer quality, or accept the deviation\./
      )
    ).toBeInTheDocument();
    // The first check, then at most three tighter meshes.
    expect(onCheckQuality).toHaveBeenCalledTimes(4);
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeDisabled();

    await user.click(
      screen.getByRole('checkbox', {
        name: 'Accept the 0.099 mm deviation and export'
      })
    );
    await user.click(exportButton);
    const tightest = onCheckQuality.mock.calls.at(-1)![0];
    expect(tightest).toBeLessThan(0.08);
    expect(props.onExport).toHaveBeenCalledWith('3mf', tightest, {
      overLimit: { measured: 0.0991, limit: 0.08, units: 'mm' }
    });
  });

  it('asks again for a mesh it has not accepted', async () => {
    const user = userEvent.setup();
    renderDialog({
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991
      }))
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('checkbox', { name: /Accept the 0\.099 mm/ })
    );
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();

    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    await waitFor(() =>
      expect(
        screen.getByRole('checkbox', { name: /Accept the 0\.099 mm/ })
      ).not.toBeChecked()
    );
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();
  });

  it('holds the slicer hand-off of an over-limit mesh until it is accepted', async () => {
    const user = userEvent.setup();
    const onOpenInSlicer = vi.fn();
    renderDialog({
      slicerTargets: [
        { id: 'download', label: 'Download for slicer', hint: 'Downloads.' }
      ],
      onOpenInSlicer,
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991
      }))
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    const handOff = await screen.findByRole('button', {
      name: 'Download for slicer'
    });
    expect(handOff).toBeDisabled();

    await user.click(
      screen.getByRole('checkbox', { name: /Accept the 0\.099 mm/ })
    );
    await user.click(handOff);
    expect(onOpenInSlicer).toHaveBeenCalledWith('download', 0.08, {
      overLimit: { measured: 0.0991, limit: 0.08, units: 'mm' }
    });
  });

  /**
   * #2080 review: a re-check that fails must not lift the hold a known
   * over-limit mesh put on the export. It used to clear the verdict, which
   * enabled Export and the slicer hand-off at the original deviation.
   */
  it('keeps an over-limit mesh held when a re-check fails', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi
      .fn<ExportDialogProps['onCheckQuality']>()
      .mockResolvedValueOnce({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991
      })
      .mockRejectedValueOnce(new Error('kernel: distance query failed'));
    const props = renderDialog({
      onCheckQuality,
      slicerTargets: [
        { id: 'download', label: 'Download for slicer', hint: 'Downloads.' }
      ],
      onOpenInSlicer: vi.fn()
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('checkbox', { name: /Accept the 0\.099 mm/ })
    );
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();

    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The watertightness check could not run on this model.'
    );
    // The last verdict stands, and the acceptance went with the re-check.
    expect(screen.getByText('Over tolerance')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: /Accept the 0\.099 mm/ })
    ).not.toBeChecked();
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Download for slicer' })
    ).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(props.onExport).not.toHaveBeenCalled();
    expect(props.onOpenInSlicer).not.toHaveBeenCalled();
  });

  it('keeps an over-limit mesh held when a refine fails', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi
      .fn<ExportDialogProps['onCheckQuality']>()
      .mockResolvedValueOnce({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991
      })
      .mockRejectedValueOnce(new Error('kernel: mesher ran out of memory'));
    const props = renderDialog({ onCheckQuality });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('checkbox', { name: /Accept the 0\.099 mm/ })
    );
    await user.click(screen.getByRole('button', { name: 'Refine mesh' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('Over tolerance')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: /Accept the 0\.099 mm/ })
    ).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /^Export 3MF/ }));
    expect(props.onExport).not.toHaveBeenCalled();
  });

  /**
   * #2080 review: a glTF meshes in millimetres and an STL beside it in the
   * export unit, so the package is two meshes. On the far, tilted plate of
   * the tolerance suite the glTF's measured 0.00922 mm of 0.010 and the
   * centimetre STL's 0.01052: the check measures both and holds the ZIP on
   * the worse, naming it.
   */
  it('checks the export’s request: each unit’s formats and one file per body, and says its refusal (#2860)', async () => {
    const user = userEvent.setup();
    const refusal =
      'Export refused: Pocket part is shown in configuration “Broken”, which cannot be built.';
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (_deflection, options) => {
        if (options?.perBody) return watertight('body_a', 'body_b');
        throw Object.assign(new Error(refusal), { exportRefusal: true });
      }
    );
    renderDialog({
      onCheckQuality,
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    // One file of them all: the export would refuse it, and the check says
    // so in the export's words rather than as a check that could not run.
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(screen.queryByText(/could not run/)).toBeNull();
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    // Each unit's check carries the formats meshed in it; a refusal ends
    // the check.
    expect(onCheckQuality).toHaveBeenCalledOnce();
    expect(onCheckQuality).toHaveBeenCalledWith(0.08, {
      onProgress: expect.any(Function) as unknown,
      formats: ['3mf'],
      units: 'cm'
    });
    // Other formats are another request too: the refusal answered the
    // package it was asked of, and comes back with it.
    const glb = screen.getByRole('checkbox', {
      name: 'Also export glTF (GLB)'
    });
    await user.click(glb);
    expect(screen.queryByText(refusal)).toBeNull();
    await user.click(glb);
    expect(screen.getByRole('alert')).toHaveTextContent(refusal);
    // One file per body is another request: the refusal of one file of
    // them all says nothing of it, and the files it writes pass.
    await user.click(
      screen.getByRole('checkbox', { name: 'One file per body' })
    );
    expect(screen.queryByText(refusal)).toBeNull();
    await user.click(
      screen.getByRole('checkbox', { name: 'One file per body' })
    );
    expect(screen.getByRole('alert')).toHaveTextContent(refusal);
    await user.click(
      screen.getByRole('checkbox', { name: 'One file per body' })
    );
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    expect(await screen.findByText(/measured deviation/)).toBeInTheDocument();
    expect(screen.queryByText(refusal)).toBeNull();
    expect(onCheckQuality).toHaveBeenCalledWith(0.08, {
      onProgress: expect.any(Function) as unknown,
      formats: ['3mf'],
      perBody: true,
      units: 'cm'
    });
    expect(onCheckQuality).toHaveBeenCalledWith(0.08, {
      onProgress: expect.any(Function) as unknown,
      formats: ['glb'],
      perBody: true
    });
  });

  it('checks every unit a package meshes in and holds it on the worst', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (_deflection, options) => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: options?.units === 'cm' ? 0.01052 : 0.00922
      })
    );
    const props = renderDialog({
      onCheckQuality,
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(screen.getByRole('radio', { name: 'glTF (GLB)' }));
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export STL (binary)' })
    );
    await user.click(screen.getByRole('button', { name: 'Custom' }));
    const input = screen.getByLabelText(/Max chord deviation/);
    await user.clear(input);
    await user.type(input, '0.01');

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );

    expect(
      await screen.findByText(
        '24 triangles · measured deviation 0.011 mm exceeds the 0.01 mm allowed, worst in the STL (binary) in centimeters'
      )
    ).toBeInTheDocument();
    expect(onCheckQuality).toHaveBeenCalledTimes(2);
    expect(onCheckQuality).toHaveBeenCalledWith(
      0.01,
      expect.objectContaining({ units: 'cm' })
    );
    expect(onCheckQuality).toHaveBeenCalledWith(
      0.01,
      expect.not.objectContaining({ units: expect.anything() as unknown })
    );
    expect(screen.getByText('Over tolerance')).toBeInTheDocument();
    const exportButton = screen.getByRole('button', { name: /^Export glTF/ });
    expect(exportButton).toBeDisabled();

    await user.click(
      screen.getByRole('checkbox', {
        name: 'Accept the 0.011 mm deviation and export'
      })
    );
    await user.click(exportButton);
    expect(props.onExport).toHaveBeenCalledWith('glb', 0.01, {
      extraFormats: ['stl-binary'],
      overLimit: {
        measured: 0.01052,
        limit: 0.01,
        units: 'cm',
        where: 'STL (binary) in centimeters'
      }
    });
  });

  /**
   * #2080 review round 2: each unit's check stands on its own. A 3MF in
   * centimetres within its limit keeps its verdict when a glTF is added
   * beside it: a millimetre mesh nobody checked, which does not hold the
   * export but keeps the check asking. #2926: so is an OBJ added in the
   * same unit, a different mesh (face by face), while the 3MF's verdict
   * stands.
   */
  it('keeps what each unit’s check found as the files change', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (_deflection, options) => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: options?.units === 'cm' ? 0.0712 : 0.0991
      })
    );
    renderDialog({
      onCheckQuality,
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(
      /measured deviation 0\.071 mm of 0\.08 mm allowed$/
    );
    expect(onCheckQuality).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(
      screen.getByText(/measured deviation 0\.071 mm of 0\.08 mm allowed$/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Not checked yet: OBJ in centimeters. Re-check to include it.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();
    // Back to the 3MF alone: nothing is unchecked.
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(
      screen.getByText(/measured deviation 0\.071 mm of 0\.08 mm allowed$/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Not checked yet/)).toBeNull();

    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    expect(
      screen.getByText(/measured deviation 0\.071 mm of 0\.08 mm allowed/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Not checked yet: glTF (GLB) in millimeters. Re-check to include it.'
      )
    ).toBeInTheDocument();
    // Unchecked is not over: the export is not held for it.
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();

    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    expect(screen.queryByText(/Not checked yet/)).toBeNull();
  });

  /**
   * #2926: within one unit, formats write different meshes (an OBJ is
   * meshed face by face, a 3MF from one shared-edge mesh), and the check
   * reports each one's own figures. The dialog holds the files selected
   * now to the figures of those files: a format removed takes its overrun
   * with it, one added is not checked yet and lifts no known overrun.
   */
  it('holds each file to its own format’s figures', async () => {
    const user = userEvent.setup();
    const figures: Record<
      string,
      { maxDeviation: number; triangleCount: number; sampled: boolean }
    > = {
      '3mf': { maxDeviation: 0.0712, triangleCount: 1200, sampled: false },
      obj: { maxDeviation: 0.0991, triangleCount: 900, sampled: false }
    };
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (_deflection, options) => {
        const own = (options?.formats ?? []).map((format) => figures[format]!);
        return {
          ...watertight('body_a', 'body_b'),
          maxDeviation: Math.max(...own.map((f) => f.maxDeviation)),
          triangleCount: own[0]!.triangleCount,
          formats: own
        };
      }
    );
    renderDialog({ onCheckQuality });
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/measured deviation 0\.099 mm exceeds/);
    expect(onCheckQuality).toHaveBeenLastCalledWith(
      0.08,
      expect.objectContaining({ formats: ['3mf', 'obj'] })
    );
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();

    // The OBJ removed: the 3MF is held to its own figures, within.
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(
      screen.getByText(
        /^1,200 triangles · measured deviation 0\.071 mm of 0\.08 mm allowed/
      )
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();

    // A file the check never meshed: the 3MF's figures stand beside it.
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export PLY (binary)' })
    );
    expect(screen.getByText(/measured deviation 0\.071 mm/)).toBeVisible();
    expect(
      screen.getByText(
        'Not checked yet: PLY (binary) in millimeters. Re-check to include it.'
      )
    ).toBeVisible();
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export PLY (binary)' })
    );

    // The OBJ alone: its own overrun and triangles.
    await user.click(screen.getByRole('radio', { name: 'OBJ' }));
    expect(
      screen.getByText(/^900 triangles · measured deviation 0\.099 mm exceeds/)
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /^Export OBJ/ })).toBeDisabled();
    expect(onCheckQuality).toHaveBeenCalledTimes(1);
  });

  /** #2926: a file added after an over-limit check lifts no known overrun. */
  it('keeps an over-limit file held when a format is added beside it', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991,
        formats: [{ maxDeviation: 0.0991, triangleCount: 24, sampled: false }]
      }))
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/measured deviation 0\.099 mm exceeds/);
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(
      screen.getByText(/measured deviation 0\.099 mm exceeds/)
    ).toBeVisible();
    expect(
      screen.getByText(
        'Not checked yet: OBJ in millimeters. Re-check to include it.'
      )
    ).toBeVisible();
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeDisabled();
    await user.click(exportButton);
    expect(props.onExport).not.toHaveBeenCalled();
  });

  /**
   * #2926: a re-check of some formats keeps what is known of the others at
   * the same quality: an OBJ measured over the limit stays over when a
   * 3MF-only re-check runs while it is out of the package.
   */
  it('keeps a format’s overrun through a re-check of the others', async () => {
    const user = userEvent.setup();
    const own: Record<
      string,
      { maxDeviation: number; triangleCount: number; sampled: boolean }
    > = {
      '3mf': { maxDeviation: 0.0712, triangleCount: 1200, sampled: true },
      obj: { maxDeviation: 0.0991, triangleCount: 900, sampled: false }
    };
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (_deflection, options) => {
        const figures = (options?.formats ?? []).map((format) => own[format]!);
        return {
          ...watertight('body_a', 'body_b'),
          maxDeviation: Math.max(...figures.map((f) => f.maxDeviation)),
          triangleCount: figures[0]!.triangleCount,
          sampled: figures.some((f) => f.sampled),
          formats: figures
        };
      }
    );
    const props = renderDialog({ onCheckQuality });
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/measured deviation 0\.099 mm exceeds/);
    // The OBJ out: the 3MF's own figures, sampled as its mesh was.
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(
      screen.getByText(
        /measured deviation 0\.071 mm of 0\.08 mm allowed \(sampled\)/
      )
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    await waitFor(() => expect(onCheckQuality).toHaveBeenCalledTimes(2));
    expect(onCheckQuality).toHaveBeenLastCalledWith(
      0.08,
      expect.objectContaining({ formats: ['3mf'] })
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Re-check watertightness/ })
      ).not.toHaveAttribute('aria-disabled')
    );
    // The OBJ back: still over, as measured before, and held.
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(
      screen.getByText(/measured deviation 0\.099 mm exceeds/)
    ).toBeVisible();
    expect(screen.queryByText(/Not checked yet/)).toBeNull();
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeDisabled();
    await user.click(exportButton);
    expect(props.onExport).not.toHaveBeenCalled();
  });

  /**
   * #2950: a refused re-check answers the request it was asked of. It must
   * not forget an overrun already known for a file still selected: with the
   * refused format removed, the over-limit 3MF stays held until accepted,
   * and its acceptance still travels with the export.
   */
  it('keeps a known overrun held through a refused re-check (#2950)', async () => {
    const user = userEvent.setup();
    const refusal =
      'Export refused: OBJ cannot record the active-configuration substitution.';
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (_deflection, options) => {
        if (options?.formats?.includes('obj')) {
          throw Object.assign(new Error(refusal), { exportRefusal: true });
        }
        return {
          ...watertight('body_a', 'body_b'),
          maxDeviation: 0.0991,
          formats: [{ maxDeviation: 0.0991, triangleCount: 24, sampled: false }]
        };
      }
    );
    const props = renderDialog({ onCheckQuality });
    const exportButton = () =>
      screen.getByRole('button', { name: /^Export 3MF/ });
    // 1. The 3MF measures over the limit: Export is held.
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/measured deviation 0\.099 mm exceeds/);
    expect(exportButton()).toBeDisabled();
    // 2–3. An OBJ the export refuses, re-checked: the refusal is said, and
    // the 3MF's overrun still holds the export.
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(onCheckQuality).toHaveBeenLastCalledWith(
      0.08,
      expect.objectContaining({ formats: ['3mf', 'obj'] })
    );
    expect(exportButton()).toBeDisabled();
    // No earlier passing verdict stands beside the refusal (#2860).
    expect(screen.queryByText('Watertight')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Bodies' })).toBeNull();
    // 4. The OBJ out: the refusal belonged to the other request, but the
    // overrun known for the 3MF stands and holds it.
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(screen.queryByText(refusal)).toBeNull();
    expect(
      screen.getByText(/measured deviation 0\.099 mm exceeds/)
    ).toBeVisible();
    expect(screen.getByText('Over tolerance')).toBeVisible();
    expect(exportButton()).toBeDisabled();
    await user.click(exportButton());
    expect(props.onExport).not.toHaveBeenCalled();
    // Accepting it releases the export, with the overrun for the summary.
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Accept the 0.099 mm deviation and export'
      })
    );
    expect(exportButton()).toBeEnabled();
    await user.click(exportButton());
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08, {
      overLimit: { measured: 0.0991, limit: 0.08, units: 'mm' }
    });
  });

  /**
   * #2950 review: a refine adopted a tighter mesh because the one chosen
   * measured over the limit. A refused re-check must not drop the files
   * back to that mesh unaccepted: they still export at the refined one.
   */
  it('keeps a refined mesh through a refused re-check (#2950)', async () => {
    const user = userEvent.setup();
    const refusal =
      'Export refused: OBJ cannot record the active-configuration substitution.';
    const props = renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (deflection, options) => {
          if (options?.formats?.includes('obj')) {
            throw Object.assign(new Error(refusal), { exportRefusal: true });
          }
          const maxDeviation = deflection >= 0.08 ? 0.0991 : 0.0712;
          return {
            ...watertight('body_a', 'body_b'),
            maxDeviation,
            formats: [{ maxDeviation, triangleCount: 24, sampled: false }]
          };
        }
      )
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('button', { name: 'Refine mesh' })
    );
    await screen.findByText(
      '0.071 mm measured, 0.08 mm allowed, meshed at 0.0581 mm'
    );
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(props.onCheckQuality).toHaveBeenLastCalledWith(
      0.0581,
      expect.objectContaining({ formats: ['3mf', 'obj'] })
    );
    // The refused request's passing verdict is gone (#2860).
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(screen.queryByText(refusal)).toBeNull();
    // The 3MF is written at the refined mesh, never at the 0.08 mm one a
    // check found over the limit.
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeEnabled();
    await user.click(exportButton);
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.0581);
  });

  /**
   * #2950: with no overrun known, a refusal clears the earlier verdict as
   * before (#2860), and the export is not held on it.
   */
  it('clears a passing verdict on a refused re-check, as before (#2950)', async () => {
    const user = userEvent.setup();
    const refusal =
      'Export refused: OBJ cannot record the active-configuration substitution.';
    const props = renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (_deflection, options) => {
          if (options?.formats?.includes('obj')) {
            throw Object.assign(new Error(refusal), { exportRefusal: true });
          }
          return {
            ...watertight('body_a', 'body_b'),
            maxDeviation: 0.0712,
            formats: [
              { maxDeviation: 0.0712, triangleCount: 24, sampled: false }
            ]
          };
        }
      )
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/measured deviation 0\.071 mm of 0\.08 mm/);
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(screen.queryByText(refusal)).toBeNull();
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    // #2981: nothing found it unfit, so the line keeps its claim.
    expect(
      screen.getByText(
        'Exports all bodies (2) in millimeters, ready for slicing.'
      )
    ).toBeVisible();
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeEnabled();
    await user.click(exportButton);
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08);
  });

  /**
   * #2981: a refusal clears the passing verdicts (#2860), but the dialog
   * still knows the mesh it found open. With the refused format removed the
   * scope line must not call that mesh ready for slicing again.
   */
  it('does not call a mesh found open ready for slicing after a refused re-check (#2981)', async () => {
    const user = userEvent.setup();
    const refusal =
      'Export refused: OBJ cannot record the active-configuration substitution.';
    const props = renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (deflection, options) => {
          if (options?.formats?.includes('obj')) {
            throw Object.assign(new Error(refusal), { exportRefusal: true });
          }
          const maxDeviation = deflection >= 0.08 ? 0.0991 : 0.0712;
          const report = watertight('body_a', 'body_b');
          return {
            ...report,
            watertight: false,
            maxDeviation,
            bodies: [
              report.bodies[0]!,
              {
                ...report.bodies[1]!,
                boundaryEdges: 3,
                watertight: false
              }
            ],
            formats: [{ maxDeviation, triangleCount: 24, sampled: false }]
          };
        }
      )
    });
    const scopeLine = 'Exports all bodies (2) in millimeters.';
    // 1. Checked and refined within the limit: still open, so not ready.
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('button', { name: 'Refine mesh' })
    );
    await screen.findByText(
      '0.071 mm measured, 0.08 mm allowed, meshed at 0.0581 mm'
    );
    expect(screen.getByText('Not watertight')).toBeVisible();
    expect(screen.getByText(scopeLine)).toBeVisible();
    // 2. An OBJ the export refuses, re-checked: the passing verdicts go.
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    // 3. The OBJ out: the mesh is still the one found open.
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(screen.queryByText(refusal)).toBeNull();
    expect(screen.getByText(scopeLine)).toBeVisible();
    expect(screen.queryByText(/ready for slicing/)).toBeNull();
    // Wording only: the export is not held on it.
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeEnabled();
    await user.click(exportButton);
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.0581);
  });

  /** #2981: the same with no refine, from the first check's own mesh. */
  it('keeps a known-open verdict through a refused re-check with no refine (#2981)', async () => {
    const user = userEvent.setup();
    const refusal =
      'Export refused: OBJ cannot record the active-configuration substitution.';
    const props = renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (_deflection, options) => {
          if (options?.formats?.includes('obj')) {
            throw Object.assign(new Error(refusal), { exportRefusal: true });
          }
          const report = watertight('body_a', 'body_b');
          return {
            ...report,
            watertight: false,
            maxDeviation: 0.0712,
            bodies: [
              report.bodies[0]!,
              { ...report.bodies[1]!, nonManifoldEdges: 2, watertight: false }
            ],
            formats: [
              { maxDeviation: 0.0712, triangleCount: 24, sampled: false }
            ]
          };
        }
      )
    });
    expect(
      screen.getByText(
        'Exports all bodies (2) in millimeters, ready for slicing.'
      )
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText('Not watertight');
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(screen.queryByText(refusal)).toBeNull();
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    expect(
      screen.getByText('Exports all bodies (2) in millimeters.')
    ).toBeVisible();
    expect(screen.queryByText(/ready for slicing/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Export 3MF/ }));
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08);
  });

  /** #2981: bodies found sharing material stay unready through a refusal. */
  it('keeps a known overlap through a refused re-check (#2981)', async () => {
    const user = userEvent.setup();
    const refusal =
      'Export refused: OBJ cannot record the active-configuration substitution.';
    renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (_deflection, options) => {
          if (options?.formats?.includes('obj')) {
            throw Object.assign(new Error(refusal), { exportRefusal: true });
          }
          return {
            ...watertight('body_a', 'body_b'),
            maxDeviation: 0.0712,
            overlaps: [
              {
                a: toBodyId('body_a'),
                b: toBodyId('body_b'),
                kind: 'overlap' as const,
                volume: 12
              }
            ],
            formats: [
              { maxDeviation: 0.0712, triangleCount: 24, sampled: false }
            ]
          };
        }
      )
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText('Bodies overlap');
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(screen.queryByText(refusal)).toBeNull();
    expect(
      screen.getByText('Exports all bodies (2) in millimeters.')
    ).toBeVisible();
  });

  /** #2926: an overrun is blamed on the files a check measured, not one added. */
  it('names only measured files as the worst', async () => {
    const user = userEvent.setup();
    renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (_deflection, options) => {
          const deviation = options?.units === 'cm' ? 0.0991 : 0.0712;
          return {
            ...watertight('body_a', 'body_b'),
            maxDeviation: deviation,
            formats: (options?.formats ?? []).map(() => ({
              maxDeviation: deviation,
              triangleCount: 24,
              sampled: false
            }))
          };
        }
      ),
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/worst in the 3MF in centimeters$/);
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    expect(screen.getByText(/worst in the 3MF in centimeters$/)).toBeVisible();
    expect(
      screen.getByText(
        'Not checked yet: OBJ in centimeters. Re-check to include it.'
      )
    ).toBeVisible();
  });

  /**
   * #2926: the slicer hand-off writes the 3MF alone, so it is held on the
   * 3MF's own check, not on an OBJ checked before it.
   */
  it('holds the slicer hand-off on the 3MF’s own check only', async () => {
    const user = userEvent.setup();
    const onOpenInSlicer = vi.fn();
    renderDialog({
      slicerTargets: [
        { id: 'download', label: 'Download for slicer', hint: 'Downloads.' }
      ],
      onOpenInSlicer,
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991,
        formats: [{ maxDeviation: 0.0991, triangleCount: 24, sampled: false }]
      }))
    });
    await user.click(screen.getByRole('radio', { name: 'OBJ' }));
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/measured deviation 0\.099 mm exceeds/);
    await user.click(screen.getByRole('radio', { name: '3MF' }));
    expect(
      screen.getByText(
        'Not checked yet: 3MF in millimeters. Re-check to include it.'
      )
    ).toBeVisible();
    const handOff = screen.getByRole('button', { name: 'Download for slicer' });
    expect(handOff).toBeEnabled();
    await user.click(handOff);
    expect(onOpenInSlicer).toHaveBeenCalledWith('download', 0.08);
  });

  /**
   * #2498: a selection none of whose files was checked keeps the hint. A
   * centimetre 3MF was checked; glTF alone is a millimetre mesh no check
   * measured, at the same quality, so it is "Not checked yet", not stale,
   * and nothing reads as checked.
   */
  it('says a wholly unchecked selection is not checked yet', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async () => ({ ...watertight('body_a', 'body_b'), maxDeviation: 0.0712 })
    );
    renderDialog({
      onCheckQuality,
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/measured deviation 0\.071 mm/);

    await user.click(screen.getByRole('radio', { name: 'glTF (GLB)' }));
    expect(
      screen.getByText(
        'Not checked yet: glTF (GLB) in millimeters. Re-check to include it.'
      )
    ).toBeVisible();
    expect(screen.queryByText(/Quality changed/)).toBeNull();
    expect(screen.queryByText(/measured deviation/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Bodies' })).toBeNull();
    expect(
      screen.getByRole('button', { name: /^Check watertightness/ })
    ).toBeEnabled();

    // Back to the 3MF: its check still stands, and nothing is unchecked.
    await user.click(screen.getByRole('radio', { name: '3MF' }));
    expect(screen.getByText(/measured deviation 0\.071 mm/)).toBeVisible();
    expect(screen.queryByText(/Not checked yet/)).toBeNull();
    expect(onCheckQuality).toHaveBeenCalledTimes(1);
  });

  /**
   * Round 2, P1: a centimetre 3MF with a glTF extra at 0.08 mm. The cm check
   * measured 0.0991 mm, then the mm check threw, and Export was enabled with
   * nothing accepted.
   */
  it('holds the export on a unit found over the limit when another unit’s check fails', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (_deflection, options) => {
        if (options?.units !== 'cm') throw new Error('kernel: mm mesh failed');
        return { ...watertight('body_a', 'body_b'), maxDeviation: 0.0991 };
      }
    );
    const props = renderDialog({
      onCheckQuality,
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The watertightness check could not run on this model.'
    );
    expect(screen.getByText('Over tolerance')).toBeInTheDocument();
    expect(
      screen.getByText(
        /measured deviation 0\.099 mm exceeds the 0\.08 mm allowed, worst in the 3MF in centimeters$/
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(props.onExport).not.toHaveBeenCalled();
  });

  /**
   * Round 2, P1: a centimetre 3MF over the limit, not accepted. Adding a
   * glTF extra made the verdict stale and enabled Export and the slicer
   * hand-off.
   */
  it('keeps an over-limit unit held when a format is added', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(async () => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991
      })),
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn(),
      slicerTargets: [
        { id: 'download', label: 'Download for slicer', hint: 'Downloads.' }
      ],
      onOpenInSlicer: vi.fn()
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText('Over tolerance');

    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );

    expect(screen.getByText('Over tolerance')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Download for slicer' })
    ).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(props.onExport).not.toHaveBeenCalled();
  });

  /**
   * Round 2, P2: the glTF is over the limit and the centimetre 3MF within
   * it. The slicer hand-off writes the 3MF alone, so it neither waits for
   * an acceptance nor reports the glTF's deviation.
   */
  it('gates the slicer hand-off on the 3MF’s own mesh', async () => {
    const user = userEvent.setup();
    const onOpenInSlicer = vi.fn();
    const props = renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (_deflection, options) => ({
          ...watertight('body_a', 'body_b'),
          maxDeviation: options?.units === 'cm' ? 0.0712 : 0.0991
        })
      ),
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn(),
      slicerTargets: [
        { id: 'download', label: 'Download for slicer', hint: 'Downloads.' }
      ],
      onOpenInSlicer
    });
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    expect(
      await screen.findByText(
        /measured deviation 0\.099 mm exceeds the 0\.08 mm allowed, worst in the glTF \(GLB\) in millimeters$/
      )
    ).toBeInTheDocument();
    // The ZIP holds the glTF: it waits for an acceptance.
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();
    // The slicer gets the 3MF, within its limit: no acceptance, no note.
    const handOff = screen.getByRole('button', { name: 'Download for slicer' });
    expect(handOff).toBeEnabled();
    await user.click(handOff);
    expect(onOpenInSlicer).toHaveBeenCalledWith('download', 0.08);
    expect(props.onExport).not.toHaveBeenCalled();
  });

  /**
   * Round 2, P2: the files an overrun is blamed on are the ones selected
   * when the export runs. After the STL was removed, the summary still
   * named it from the check. (#2926: the OBJ comes first, so the check of
   * both still stands for it alone.)
   */
  it('names the files selected now, not those of the check', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (_deflection, options) => ({
          ...watertight('body_a', 'body_b'),
          maxDeviation: options?.units === 'cm' ? 0.0991 : 0.0712
        })
      ),
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(screen.getByRole('radio', { name: 'glTF (GLB)' }));
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export STL (binary)' })
    );
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(
      /worst in the OBJ and STL \(binary\) in centimeters$/
    );

    await user.click(
      screen.getByRole('checkbox', { name: 'Also export STL (binary)' })
    );
    expect(
      screen.getByText(/worst in the OBJ in centimeters$/)
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Accept the 0.099 mm deviation and export'
      })
    );
    await user.click(screen.getByRole('button', { name: /^Export glTF/ }));
    expect(props.onExport).toHaveBeenCalledWith('glb', 0.08, {
      extraFormats: ['obj'],
      overLimit: {
        measured: 0.0991,
        limit: 0.08,
        units: 'cm',
        where: 'OBJ in centimeters'
      }
    });
  });

  it('asks for a new acceptance when a worse overrun becomes known', async () => {
    const user = userEvent.setup();
    let glbDeviation = 0.0712;
    renderDialog({
      onCheckQuality: vi.fn<ExportDialogProps['onCheckQuality']>(
        async (_deflection, options) => ({
          ...watertight('body_a', 'body_b'),
          maxDeviation: options?.units === 'cm' ? 0.0991 : glbDeviation
        })
      ),
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('checkbox', { name: /Accept the 0\.099 mm/ })
    );
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();

    glbDeviation = 0.1204;
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    // Not yet measured: the accepted overrun is still the worst known.
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();
    await user.click(
      screen.getByRole('button', { name: /Re-check watertightness/ })
    );
    expect(
      await screen.findByRole('checkbox', { name: /Accept the 0\.120 mm/ })
    ).not.toBeChecked();
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();
  });

  /**
   * #2080 review round 3, P1: an acceptance is spent once the overrun it
   * covered changes, without any re-check. Accepting the glTF's 0.1204 mm,
   * removing the glTF (0.0991 mm now gates), then adding it back used to
   * bring the old acceptance back and let the export through.
   */
  it('does not bring an acceptance back when the overrun it covered returns', async () => {
    const user = userEvent.setup();
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (_deflection, options) => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: options?.units === 'cm' ? 0.0991 : 0.1204
      })
    );
    const props = renderDialog({
      onCheckQuality,
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    const glb = screen.getByRole('checkbox', {
      name: 'Also export glTF (GLB)'
    });
    await user.click(glb);
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('checkbox', { name: /Accept the 0\.120 mm/ })
    );
    const exportButton = screen.getByRole('button', { name: /^Export 3MF/ });
    expect(exportButton).toBeEnabled();

    await user.click(glb);
    expect(
      screen.getByRole('checkbox', { name: /Accept the 0\.099 mm/ })
    ).not.toBeChecked();
    expect(exportButton).toBeDisabled();

    await user.click(glb);
    expect(
      screen.getByRole('checkbox', { name: /Accept the 0\.120 mm/ })
    ).not.toBeChecked();
    expect(exportButton).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(props.onExport).not.toHaveBeenCalled();
    // No re-check ran: the selection alone spent the acceptance.
    expect(onCheckQuality).toHaveBeenCalledTimes(2);
  });

  /**
   * Round 3, P2: a refine adopts a tighter mesh only when every unit the
   * selection writes was checked at it. A glTF added while the centimetre
   * 3MF's refine step ran was never meshed at 0.0581 mm, so the dialog
   * keeps the checks in force and asks for the glTF's.
   */
  it('does not adopt a refined mesh a format added during the refine was not checked at', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (deflection) => {
        if (deflection < 0.08) {
          await held;
          return { ...watertight('body_a', 'body_b'), maxDeviation: 0.0712 };
        }
        return { ...watertight('body_a', 'body_b'), maxDeviation: 0.0991 };
      }
    );
    const props = renderDialog({
      onCheckQuality,
      exportUnits: 'cm',
      documentUnits: 'mm',
      onExportUnitsChange: vi.fn()
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('button', { name: 'Refine mesh' })
    );
    await waitFor(() =>
      expect(onCheckQuality).toHaveBeenLastCalledWith(
        0.0581,
        expect.objectContaining({ units: 'cm' })
      )
    );
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    release();

    expect(
      await screen.findByText(
        'Not checked yet: glTF (GLB) in millimeters. Re-check to include it.'
      )
    ).toBeInTheDocument();
    // The refine has finished: the check control is live again.
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Re-check watertightness/ })
      ).not.toHaveAttribute('aria-disabled')
    );
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();
    expect(screen.getByText('Over tolerance')).toBeInTheDocument();
    expect(
      screen.getByText(/measured deviation 0\.099 mm exceeds the 0\.08 mm/)
    ).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(props.onExport).not.toHaveBeenCalled();
    expect(onCheckQuality).toHaveBeenCalledTimes(2);
  });

  /**
   * #2926: a format added in the same unit while a refine runs was never
   * meshed at the tighter deviation: the refine is not adopted for it.
   */
  it('does not adopt a refined mesh for a same-unit format added during the refine', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const onCheckQuality = vi.fn<ExportDialogProps['onCheckQuality']>(
      async (deflection) => {
        if (deflection < 0.08) {
          await held;
          return {
            ...watertight('body_a', 'body_b'),
            maxDeviation: 0.0712,
            formats: [
              { maxDeviation: 0.0712, triangleCount: 48, sampled: false }
            ]
          };
        }
        return {
          ...watertight('body_a', 'body_b'),
          maxDeviation: 0.0991,
          formats: [{ maxDeviation: 0.0991, triangleCount: 24, sampled: false }]
        };
      }
    );
    const props = renderDialog({ onCheckQuality });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await user.click(
      await screen.findByRole('button', { name: 'Refine mesh' })
    );
    await waitFor(() =>
      expect(onCheckQuality).toHaveBeenLastCalledWith(
        0.0581,
        expect.objectContaining({ formats: ['3mf'] })
      )
    );
    await user.click(screen.getByRole('checkbox', { name: 'Also export OBJ' }));
    release();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /Re-check watertightness/ })
      ).not.toHaveAttribute('aria-disabled')
    );
    // The checks at the original deviation stay in force.
    expect(
      screen.getByText(/measured deviation 0\.099 mm exceeds the 0\.08 mm/)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(props.onExport).not.toHaveBeenCalled();
    expect(onCheckQuality).toHaveBeenCalledTimes(2);
  });

  it('lets a quality change clear an over-limit verdict as stale', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0991
      }))
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await screen.findByText(/exceeds the 0\.08 mm allowed/);

    await user.click(screen.getByRole('button', { name: /Draft/ }));
    expect(screen.queryByText(/exceeds/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Export 3MF/ }));
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.2);
  });

  /**
   * The comparison is on the measured value, not on its three-decimal
   * rendering: 0.0804 mm is over a 0.08 mm limit although it rounds to
   * 0.080, and the text carries the digits that show the overrun.
   */
  it('flags a deviation over the limit by less than the usual precision shows', async () => {
    const user = userEvent.setup();
    renderDialog({
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.0804
      }))
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    expect(
      await screen.findByText(
        '24 triangles · measured deviation 0.0804 mm exceeds the 0.08 mm allowed'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', {
        name: 'Accept the 0.0804 mm deviation and export'
      })
    ).toBeInTheDocument();
  });

  it('shows as many digits as it takes to read above the limit', async () => {
    const user = userEvent.setup();
    renderDialog({
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.08000004
      }))
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    expect(
      await screen.findByText(
        /measured deviation 0\.08000004 mm exceeds the 0\.08 mm allowed$/
      )
    ).toBeInTheDocument();
  });

  it('does not flag a deviation that is the limit itself', async () => {
    const user = userEvent.setup();
    renderDialog({
      onCheckQuality: vi.fn(async (): Promise<MeshQualityReport> => ({
        ...watertight('body_a', 'body_b'),
        maxDeviation: 0.08
      }))
    });
    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    expect(
      await screen.findByText(
        '24 triangles · measured deviation 0.080 mm of 0.08 mm allowed'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Within tolerance')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Export 3MF/ })).toBeEnabled();
  });

  it('says a failed check left the export alone, with the kernel text under Details', async () => {
    // 13 November review I3: "check: distance computation failed: circular
    // trim ray-event endpoint is unresolved" was the whole message, in red.
    const user = userEvent.setup();
    renderDialog({
      onCheckQuality: vi.fn(async () => {
        throw new Error(
          'check: distance computation failed: circular trim ray-event endpoint is unresolved'
        );
      })
    });

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'The watertightness check could not run on this model. The export is unaffected.'
    );
    expect(screen.getByText('Details')).toBeVisible();
    expect(alert).toHaveTextContent(/ray-event endpoint is unresolved/);
    expect(screen.getByRole('button', { name: /^Export / })).toBeEnabled();
  });

  it('marks a report stale when the quality changes', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    await waitFor(() => expect(props.onCheckQuality).toHaveBeenCalledOnce());
    await user.click(screen.getByRole('button', { name: /Draft/ }));
    expect(
      screen.getByText('Quality changed. Check again to update.')
    ).toBeVisible();
  });

  it('marks a report stale when the exported bodies change', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      scopeLabel: 'Base',
      bodies: [{ bodyId: 'body_a', name: 'Base' }],
      onCheckQuality: vi.fn(async () => watertight('body_a'))
    });

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    expect(await screen.findByText('watertight')).toBeVisible();

    props.rerender({
      scopeLabel: 'all bodies (2)',
      bodies: [
        { bodyId: 'body_a', name: 'Base' },
        { bodyId: 'body_b', name: 'Boss' }
      ]
    });
    expect(screen.queryByText('watertight')).toBeNull();
    expect(
      screen.getByText(/The bodies changed\. Check again to update\./)
    ).toBeVisible();
  });

  it('marks a report stale when the model changes under it', async () => {
    const user = userEvent.setup();
    const props = renderDialog({
      onCheckQuality: vi.fn(async () => watertight('body_a', 'body_b'))
    });

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    expect(await screen.findAllByText('watertight')).toHaveLength(2);

    props.rerender({ revision: 8 });
    expect(screen.queryByText('watertight')).toBeNull();
  });

  it('reads a verdict that lands after the scope moved as stale', async () => {
    const user = userEvent.setup();
    let resolve: (report: MeshQualityReport) => void = () => {};
    const props = renderDialog({
      onCheckQuality: vi.fn(
        () =>
          new Promise<MeshQualityReport>((done) => {
            resolve = done;
          })
      )
    });

    await user.click(
      screen.getByRole('button', { name: /Check watertightness/ })
    );
    props.rerender({ revision: 8 });
    resolve(watertight('body_a', 'body_b'));

    expect(
      await screen.findByText(/The bodies changed\. Check again to update\./)
    ).toBeVisible();
    expect(screen.queryByText('watertight')).toBeNull();
  });

  /**
   * Disabling the focused check button dropped focus on the body, so Escape
   * reached the workspace behind the modal and cleared its selection.
   */
  it('keeps focus on the check button while the check runs', async () => {
    const user = userEvent.setup();
    let resolve: (report: MeshQualityReport) => void = () => {};
    renderDialog({
      onCheckQuality: vi.fn(
        () =>
          new Promise<MeshQualityReport>((done) => {
            resolve = done;
          })
      )
    });
    const check = screen.getByRole('button', {
      name: /Check watertightness/
    });

    await user.click(check);
    expect(check).toHaveAttribute('aria-disabled', 'true');
    expect(check).toHaveFocus();
    resolve(watertight('body_a', 'body_b'));

    expect(await screen.findByRole('button', { name: /Re-check/ })).toBe(check);
    expect(check).toHaveFocus();
    expect(check).not.toHaveAttribute('aria-disabled');
  });

  it('closes on Escape when focus has left the dialog', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    await user.keyboard('{Escape}');

    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it('closes once on Escape from a control inside it', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    screen.getByRole('button', { name: /Draft/ }).focus();
    await user.keyboard('{Escape}');

    expect(props.onClose).toHaveBeenCalledOnce();
  });

  /**
   * The export is the host's from the moment it starts: the dialog holds
   * choices, not progress, and a modal over the pill that reports the run
   * would hide the workspace the export leaves live.
   */
  it('hands the export to the host and closes at once', async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.click(screen.getByRole('button', { name: /Export 3MF/ }));

    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.08);
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('names each format radio and the printability check', async () => {
    const user = userEvent.setup();
    renderDialog();

    // Each radio is named by its format, described by its hint, and carries
    // a value of its own: every one used to report the default value "on".
    const stl = screen.getByRole('radio', { name: 'STL (binary)' });
    expect(stl).toHaveAttribute('value', 'stl-binary');
    expect(stl).toHaveAccessibleDescription('Single merged mesh, compact');
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).not.toHaveAttribute('value', 'on');
      expect(radio.getAttribute('aria-label')).toBeTruthy();
    }

    const check = screen.getByRole('button', { name: 'Check watertightness' });
    expect(check).toHaveAttribute('aria-label', 'Check watertightness');
    await user.click(check);
    expect(
      await screen.findByRole('button', { name: 'Re-check watertightness' })
    ).toBe(check);
    // The visible label fills the width it reserves; a bare "Re-check" sat
    // in a button sized for the longer label.
    expect(check).toHaveTextContent('Re-check watertightness');
  });

  // I67: the dialog had no form, so Enter exported nothing.
  it('exports with Enter on the focused format', async () => {
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('radio', { name: 'STL (binary)' }));
    await user.keyboard('{Enter}');
    expect(props.onExport).toHaveBeenCalledOnce();
    expect(props.onExport).toHaveBeenCalledWith('stl-binary', 0.08);
    expect(props.onClose).toHaveBeenCalled();
  });

  it('keeps Enter from exporting a custom deviation out of range', async () => {
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByRole('button', { name: 'Custom' }));
    const input = screen.getByLabelText(/Max chord deviation/);
    await user.clear(input);
    await user.type(input, '7{Enter}');
    expect(props.onExport).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, '0.5{Enter}');
    expect(props.onExport).toHaveBeenCalledWith('3mf', 0.5);
  });

  it('leaves Enter on a quality preset to choose the preset', async () => {
    const user = userEvent.setup();
    const props = renderDialog();
    screen.getByRole('button', { name: /^Fine/ }).focus();
    await user.keyboard('{Enter}');
    expect(props.onExport).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: /^Fine/ }).getAttribute('aria-pressed')
    ).toBe('true');
  });

  describe('Open in slicer (L09)', () => {
    const SLICERS = [
      { id: 'bambu-studio', label: 'Bambu Studio', hint: 'Bambu hint' },
      { id: 'orcaslicer', label: 'OrcaSlicer', hint: 'Orca hint' }
    ];

    it('offers no hand-off without a route, or for a format other than 3MF', async () => {
      const user = userEvent.setup();
      renderDialog();
      expect(
        screen.queryByRole('region', { name: 'Open in slicer' })
      ).toBeNull();
      renderDialog({ slicerTargets: SLICERS, onOpenInSlicer: vi.fn() });
      expect(
        screen.getByRole('region', { name: 'Open in slicer' })
      ).toBeInTheDocument();
      await user.click(screen.getByRole('radio', { name: 'OBJ' }));
      expect(
        screen.queryByRole('region', { name: 'Open in slicer' })
      ).toBeNull();
    });

    it('hands the 3MF to the chosen slicer at the dialog’s quality and closes', async () => {
      const user = userEvent.setup();
      const onOpenInSlicer = vi.fn();
      const props = renderDialog({ slicerTargets: SLICERS, onOpenInSlicer });
      const region = screen.getByRole('region', { name: 'Open in slicer' });
      expect(region).toHaveTextContent('Bambu hint');
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Slicer' }),
        'orcaslicer'
      );
      expect(region).toHaveTextContent('Orca hint');
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Max facet angle' }),
        '5'
      );
      await user.click(
        screen.getByRole('button', { name: 'Open in OrcaSlicer' })
      );
      expect(onOpenInSlicer).toHaveBeenCalledWith('orcaslicer', 0.08, {
        angularTolerance: (5 * Math.PI) / 180
      });
      expect(props.onExport).not.toHaveBeenCalled();
      expect(props.onClose).toHaveBeenCalledOnce();
    });

    it('names a lone route by what it does', async () => {
      const user = userEvent.setup();
      const onOpenInSlicer = vi.fn();
      renderDialog({
        slicerTargets: [
          { id: 'download', label: 'Download for slicer', hint: 'Downloads' }
        ],
        onOpenInSlicer
      });
      expect(screen.queryByRole('combobox', { name: 'Slicer' })).toBeNull();
      await user.click(
        screen.getByRole('button', { name: 'Download for slicer' })
      );
      expect(onOpenInSlicer).toHaveBeenCalledWith('download', 0.08);
    });
  });

  it('names the configuration it writes and lets another be picked (F06)', async () => {
    const onSelect = vi.fn();
    renderDialog({
      configuration: {
        rows: [
          { id: 'small', name: 'Small' },
          { id: 'large', name: 'Large' }
        ],
        selectedRowId: 'large',
        onSelect
      }
    });
    const picker = screen.getByRole('combobox', {
      name: 'Configuration to export'
    });
    expect(picker).toHaveValue('large');
    await userEvent.selectOptions(picker, 'small');
    expect(onSelect).toHaveBeenCalledWith('small');
  });

  it('shows no configuration picker for a model without one', () => {
    renderDialog();
    expect(
      screen.queryByRole('combobox', { name: 'Configuration to export' })
    ).toBeNull();
  });
});

describe('ExportDialog package (I04)', () => {
  const bodies = [
    { bodyId: 'body_a', name: 'Block' },
    { bodyId: 'body_b', name: 'Pin' }
  ];

  function renderPackageDialog(onExport = vi.fn()) {
    render(
      <ExportDialog
        scopeLabel="all bodies (2)"
        bodies={bodies as never}
        revision={1}
        onClose={vi.fn()}
        onExport={onExport}
        onCheckQuality={vi.fn()}
      />
    );
    return onExport;
  }

  it('sends a per-body split, more formats and OBJ colors as one package', async () => {
    const user = userEvent.setup();
    const onExport = renderPackageDialog();
    await user.click(screen.getByRole('radio', { name: 'OBJ' }));
    await user.click(
      screen.getByRole('checkbox', { name: 'One file per body' })
    );
    await user.click(
      screen.getByRole('checkbox', { name: 'OBJ colors (.mtl)' })
    );
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export STL (binary)' })
    );
    expect(
      screen.getByText('The files download together as one .zip.')
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Export OBJ/ }));
    expect(onExport).toHaveBeenCalledWith('obj', expect.any(Number), {
      perBody: true,
      extraFormats: ['stl-binary'],
      objMaterials: true
    });
  });

  it('remembers the last choices as this browser’s favourite', async () => {
    const user = userEvent.setup();
    renderPackageDialog();
    await user.click(screen.getByRole('radio', { name: 'PLY (binary)' }));
    await user.click(
      screen.getByRole('checkbox', { name: 'Also export glTF (GLB)' })
    );
    await user.click(screen.getByRole('button', { name: /^Export PLY/ }));
    cleanup();
    const onExport = renderPackageDialog();
    expect(screen.getByRole('radio', { name: 'PLY (binary)' })).toHaveProperty(
      'checked',
      true
    );
    await user.click(screen.getByRole('button', { name: /^Export PLY/ }));
    expect(onExport).toHaveBeenCalledWith('ply', expect.any(Number), {
      extraFormats: ['glb']
    });
  });
});
