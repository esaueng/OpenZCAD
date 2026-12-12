import {
  act,
  cleanup,
  fireEvent,
  render,
  screen
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnyCommand } from '@openzcad/command-system';
import type {
  GeometryBodyRepresentation,
  ModelPmiAnnotation,
  ModelPmiId,
  ProjectDocument
} from '@openzcad/shared';
import { setPmiFace, setSelectedPmiId } from '../../lib/pmi/pmiSelection';
import { PmiRows } from './PmiRows';

/**
 * The model PMI editor in Objects: a frame never moves to a face its
 * characteristic cannot control (#2321), a datum's new letter carries its
 * frames (#2375), and a broken frame's repair names its cause (#2260).
 */

const BODY = 'body_pin';
const BARREL = 101;
const CAP = 202;
/** An imported B-spline face, whose class says nothing of its shape. */
const FREEFORM = 404;

const face = (hash: number, surfaceType: string) => ({
  topologyId: `face_${hash}`,
  hash,
  triangleStart: 0,
  triangleCount: 0,
  geometry: {
    surfaceType,
    area: 1,
    center: { x: 0, y: 0, z: hash === CAP ? 16 : 8 }
  }
});

const representations = {
  [BODY]: {
    exportableStep: true,
    topology: {
      faces: [
        face(BARREL, 'cylinder'),
        face(CAP, 'plane'),
        face(FREEFORM, 'bspline')
      ],
      edges: []
    }
  }
} as unknown as Record<string, GeometryBodyRepresentation>;

const id = (name: string) => `pmi_${name}` as ModelPmiId;

function documentWith(annotations: ModelPmiAnnotation[]): ProjectDocument {
  return {
    units: 'mm',
    pmi: { annotations },
    derived: { bodyRepresentations: representations, warnings: [] }
  } as unknown as ProjectDocument;
}

const cylindricity: ModelPmiAnnotation = {
  pmiId: id('cyl'),
  kind: 'feature-control-frame',
  face: { bodyId: BODY, hash: BARREL } as ModelPmiAnnotation['face'],
  anchor: { x: 0, y: 0, z: 8 },
  characteristic: 'cylindricity',
  amount: 0.004
};

function renderRows(annotations: ModelPmiAnnotation[]) {
  const onCommand = vi.fn((_command: AnyCommand) => true);
  render(
    <PmiRows
      document={documentWith(annotations)}
      representations={representations}
      bodyNames={new Map([[BODY, 'Pin']])}
      editable
      onCommand={onCommand}
    />
  );
  return onCommand;
}

afterEach(() => {
  act(() => {
    setPmiFace(null);
    setSelectedPmiId(null);
  });
});

describe('PmiRows', () => {
  it('tags an annotation the previewed version does not have (#3001)', () => {
    const datum: ModelPmiAnnotation = {
      pmiId: id('a'),
      kind: 'datum-feature',
      face: { bodyId: BODY, hash: CAP } as ModelPmiAnnotation['face'],
      anchor: { x: 0, y: 0, z: 16 },
      letter: 'A'
    };
    render(
      <PmiRows
        document={documentWith([datum, cylindricity])}
        representations={representations}
        bodyNames={new Map([[BODY, 'Pin']])}
        editable={false}
        onCommand={() => true}
        liveOnlyTag={(pmiId) =>
          pmiId === id('cyl') ? (
            <span className="feature-flag is-live-only" title="Added since">
              not in version
            </span>
          ) : null
        }
      />
    );
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    const [kept, added] = rows as [HTMLElement, HTMLElement];
    expect(kept).not.toHaveClass('is-live-only');
    expect(kept).not.toHaveTextContent('not in version');
    expect(added).toHaveClass('is-live-only');
    expect(added.querySelector('.feature-flag.is-live-only')).toHaveAttribute(
      'title',
      'Added since'
    );
    expect(added).toHaveTextContent('not in version');
  });

  it('refuses to move a cylindricity frame to a flat cap, and offers no form tolerance the bore cannot take', () => {
    act(() => {
      setSelectedPmiId(id('cyl'));
      setPmiFace({ bodyId: BODY, hash: CAP });
    });
    const onCommand = renderRows([cylindricity]);
    const characteristic = screen.getByRole('combobox', {
      name: 'Characteristic'
    });
    const option = (value: string) =>
      characteristic.querySelector<HTMLOptionElement>(
        `option[value="${value}"]`
      )!;
    expect(option('cylindricity').disabled).toBe(false);
    expect(option('flatness').disabled).toBe(true);
    expect(option('circularity').disabled).toBe(false);
    fireEvent.click(
      screen.getByRole('button', { name: /Move to selected face/ })
    );
    expect(onCommand).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Cylindricity applies to a cylindrical face, and this face is planar. Pick a face it applies to, or change the characteristic first.'
    );
  });

  it('shows a stored cylindricity frame on a flat cap broken, with its own repair', () => {
    act(() => setSelectedPmiId(id('cyl')));
    renderRows([
      {
        ...cylindricity,
        face: { bodyId: BODY, hash: CAP } as ModelPmiAnnotation['face']
      }
    ]);
    expect(
      screen.getByRole('button', { name: 'Cylindricity | 0.004 (broken)' })
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Broken: Cylindricity applies to a cylindrical face, and this face is planar. Select a face it applies to and move it there, choose another characteristic, or delete it.'
    );
  });

  it('renames a datum with its frames following, in one command', () => {
    act(() => setSelectedPmiId(id('a')));
    const onCommand = renderRows([
      {
        pmiId: id('a'),
        kind: 'datum-feature',
        face: { bodyId: BODY, hash: CAP } as ModelPmiAnnotation['face'],
        anchor: { x: 0, y: 0, z: 16 },
        letter: 'A'
      }
    ]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Letter' }), {
      target: { value: 'F' }
    });
    expect(onCommand).toHaveBeenCalledTimes(1);
    const command = onCommand.mock.calls[0]![0];
    expect(command.kind).toBe('pmi.update');
    expect(command.payload).toMatchObject({
      annotation: { pmiId: id('a'), letter: 'F' },
      followReferences: true
    });
  });

  it('directs an undeclared datum to its slot rather than to the face', () => {
    act(() => setSelectedPmiId(id('pos')));
    renderRows([
      {
        pmiId: id('a'),
        kind: 'datum-feature',
        face: { bodyId: BODY, hash: CAP } as ModelPmiAnnotation['face'],
        anchor: { x: 0, y: 0, z: 16 },
        letter: 'A'
      },
      {
        pmiId: id('pos'),
        kind: 'feature-control-frame',
        face: { bodyId: BODY, hash: BARREL } as ModelPmiAnnotation['face'],
        anchor: { x: 0, y: 0, z: 8 },
        characteristic: 'position',
        amount: 0.1,
        datums: [{ letter: 'A' }, { letter: 'C' }]
      }
    ]);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(
      "Broken: This frame's secondary datum C is not declared on the model. Add a datum feature C to a face, or choose a declared datum in that slot. Or delete the frame."
    );
    expect(alert).not.toHaveTextContent(/re-pick/);
  });

  it('lets a frame move to a B-spline face and offers every characteristic there', () => {
    const flatness: ModelPmiAnnotation = {
      ...cylindricity,
      face: { bodyId: BODY, hash: CAP } as ModelPmiAnnotation['face'],
      characteristic: 'flatness',
      amount: 0.1
    };
    act(() => {
      setSelectedPmiId(id('cyl'));
      setPmiFace({ bodyId: BODY, hash: FREEFORM });
    });
    const onCommand = renderRows([flatness]);
    fireEvent.click(
      screen.getByRole('button', { name: /Move to selected face/ })
    );
    // Nothing shows flatness cannot control the face; AP242 says it was
    // not verified instead.
    expect(onCommand).toHaveBeenCalledTimes(1);
    cleanup();
    act(() => setPmiFace(null));
    renderRows([
      {
        ...cylindricity,
        face: { bodyId: BODY, hash: FREEFORM } as ModelPmiAnnotation['face']
      }
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
    const menu = screen.getByRole('combobox', { name: 'Characteristic' });
    const disabled = (value: string) =>
      menu.querySelector<HTMLOptionElement>(`option[value="${value}"]`)!
        .disabled;
    for (const characteristic of [
      'flatness',
      'cylindricity',
      'circularity',
      'straightness',
      'profile-surface'
    ])
      expect(disabled(characteristic)).toBe(false);
  });

  it('shows a frame out of AP242 when Objects folders put its datum on another part (#2262)', () => {
    const PLATE = 'body_plate';
    const TOP = 303;
    const twoBodies = {
      ...representations,
      [PLATE]: {
        exportableStep: true,
        topology: { faces: [face(TOP, 'plane')], edges: [] }
      }
    } as unknown as Record<string, GeometryBodyRepresentation>;
    const annotations: ModelPmiAnnotation[] = [
      {
        pmiId: id('a'),
        kind: 'datum-feature',
        face: { bodyId: PLATE, hash: TOP } as ModelPmiAnnotation['face'],
        anchor: { x: 0, y: 0, z: 0 },
        letter: 'A'
      },
      {
        pmiId: id('d'),
        kind: 'datum-feature',
        face: { bodyId: BODY, hash: BARREL } as ModelPmiAnnotation['face'],
        anchor: { x: 0, y: 0, z: 8 },
        letter: 'D'
      },
      {
        pmiId: id('par'),
        kind: 'feature-control-frame',
        face: { bodyId: BODY, hash: CAP } as ModelPmiAnnotation['face'],
        anchor: { x: 0, y: 0, z: 16 },
        characteristic: 'parallelism',
        amount: 0.1,
        datums: [{ letter: 'A' }]
      }
    ];
    const document = (folders: boolean) =>
      ({
        units: 'mm',
        bodyOrder: [PLATE, BODY],
        parameterOrder: [],
        featureOrder: [],
        nodes: {
          plate: { kind: 'body', bodyId: PLATE, name: 'Datum plate' },
          pin: { kind: 'body', bodyId: BODY, name: 'Gauge block' }
        },
        objectFolders: {
          folders: folders
            ? [
                { id: 'f_plate', name: 'Fixture', parentId: null },
                { id: 'f_gauge', name: 'Gauge', parentId: null }
              ]
            : [],
          placements: folders ? { [PLATE]: 'f_plate', [BODY]: 'f_gauge' } : {}
        },
        pmi: { annotations },
        derived: { bodyRepresentations: twoBodies, warnings: [] }
      }) as unknown as ProjectDocument;
    act(() => setSelectedPmiId(id('par')));
    const props = {
      representations: twoBodies,
      bodyNames: new Map([
        [PLATE, 'Datum plate'],
        [BODY, 'Gauge block']
      ]),
      editable: true,
      onCommand: () => true
    };
    const { rerender } = render(
      <PmiRows document={document(false)} {...props} />
    );
    // Ungrouped: one product, the frame plainly resolved.
    const plain = screen.getByRole('button', { name: 'Parallelism | 0.1 | A' });
    expect(plain.closest('.pmi-row')).not.toHaveClass('is-out-of-scope');
    expect(
      screen.getByRole('combobox', { name: 'Primary datum' })
    ).toHaveTextContent(/^NoneAD$/);

    rerender(<PmiRows document={document(true)} {...props} />);
    const row = screen
      .getByRole('button', { name: 'Parallelism | 0.1 | A (not in AP242)' })
      .closest('.pmi-row');
    expect(row).toHaveClass('is-out-of-scope');
    expect(row).not.toHaveClass('is-broken');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'AP242 leaves this frame out: its primary datum A is on Datum plate, and with Objects folders the file writes Datum plate and Gauge block as separate parts. Choose a datum on Gauge block, or take the bodies out of folders so the file writes one part.'
    );
    // The editor still offers A, and says what choosing it means; D, on the
    // gauge itself, is offered plainly.
    const primary = screen.getByRole('combobox', { name: 'Primary datum' });
    const option = (value: string) =>
      primary.querySelector<HTMLOptionElement>(`option[value="${value}"]`)!;
    expect(option('A')).toHaveTextContent('A (on Datum plate: not in AP242)');
    expect(option('D')).toHaveTextContent(/^D$/);
  });

  it('edits each datum boundary by its slot, starting from the stored modifier (#2259)', () => {
    const declare = (letter: string, hash: number): ModelPmiAnnotation => ({
      pmiId: id(letter.toLowerCase()),
      kind: 'datum-feature',
      face: { bodyId: BODY, hash } as ModelPmiAnnotation['face'],
      anchor: { x: 0, y: 0, z: 0 },
      letter
    });
    const position = (
      datums: (ModelPmiAnnotation & {
        kind: 'feature-control-frame';
      })['datums']
    ): ModelPmiAnnotation => ({
      pmiId: id('pos'),
      kind: 'feature-control-frame',
      face: { bodyId: BODY, hash: BARREL } as ModelPmiAnnotation['face'],
      anchor: { x: 0, y: 0, z: 8 },
      characteristic: 'position',
      amount: 0.2032,
      diameterZone: true,
      datums
    });
    const datums = [
      declare('A', CAP),
      declare('B', FREEFORM),
      declare('C', BARREL)
    ];
    act(() => setSelectedPmiId(id('pos')));
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const props = {
      representations,
      bodyNames: new Map([[BODY, 'Pin']]),
      editable: true,
      onCommand
    };
    const { rerender } = render(
      <PmiRows
        document={documentWith([
          ...datums,
          position([{ letter: 'A' }, { letter: 'C' }, { letter: 'B' }])
        ])}
        {...props}
      />
    );
    const modifier = (slot: string) =>
      screen.getByRole<HTMLSelectElement>('combobox', {
        name: `${slot} datum modifier`
      });
    // Authoring: C to least material boundary, in the secondary slot only.
    expect(modifier('Secondary')).toHaveValue('');
    expect(
      [...modifier('Secondary').options].map((option) => option.text)
    ).toEqual(['RMB', 'MMB (M)', 'LMB (L)']);
    fireEvent.change(modifier('Secondary'), { target: { value: 'lmc' } });
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand.mock.calls[0]![0].payload).toMatchObject({
      annotation: {
        datums: [
          { letter: 'A' },
          { letter: 'C', material: 'lmc' },
          { letter: 'B' }
        ]
      }
    });

    // A stored A | C(L) | B(M): each slot shows its own boundary, and
    // setting B to MMB leaves A and C as they are.
    rerender(
      <PmiRows
        document={documentWith([
          ...datums,
          position([
            { letter: 'A' },
            { letter: 'C', material: 'lmc' },
            { letter: 'B', material: 'mmc' }
          ])
        ])}
        {...props}
      />
    );
    expect(
      screen.getByRole('button', {
        name: 'Position | Ø0.2032 | A | C (L) | B (M)'
      })
    ).toBeInTheDocument();
    expect(modifier('Primary')).toHaveValue('');
    expect(modifier('Secondary')).toHaveValue('lmc');
    expect(modifier('Tertiary')).toHaveValue('mmc');
    fireEvent.change(modifier('Primary'), { target: { value: 'mmc' } });
    expect(onCommand.mock.calls[1]![0].payload).toMatchObject({
      annotation: {
        datums: [
          { letter: 'A', material: 'mmc' },
          { letter: 'C', material: 'lmc' },
          { letter: 'B', material: 'mmc' }
        ]
      }
    });
    fireEvent.change(modifier('Tertiary'), { target: { value: '' } });
    expect(
      (
        onCommand.mock.calls[2]![0].payload as {
          annotation: { datums: unknown };
        }
      ).annotation.datums
    ).toEqual([
      { letter: 'A' },
      { letter: 'C', material: 'lmc' },
      { letter: 'B' }
    ]);

    // An empty slot has nothing to modify; a characteristic whose datums
    // take no boundary (runout) offers none.
    rerender(
      <PmiRows
        document={documentWith([...datums, position([{ letter: 'A' }])])}
        {...props}
      />
    );
    expect(modifier('Primary')).toBeEnabled();
    expect(modifier('Secondary')).toBeDisabled();
    rerender(
      <PmiRows
        document={documentWith([
          ...datums,
          {
            pmiId: id('pos'),
            kind: 'feature-control-frame',
            face: { bodyId: BODY, hash: BARREL } as ModelPmiAnnotation['face'],
            anchor: { x: 0, y: 0, z: 8 },
            characteristic: 'circular-runout',
            amount: 0.05,
            datums: [{ letter: 'A' }]
          }
        ])}
        {...props}
      />
    );
    expect(
      screen.getByRole('combobox', { name: 'Primary datum' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', { name: /datum modifier/ })
    ).toBeNull();
  });

  it('keeps judging a frame by its face while a datum it names is undeclared', () => {
    act(() => setSelectedPmiId(id('pos')));
    // Position on the flat cap, its datum A deleted.
    renderRows([
      {
        pmiId: id('pos'),
        kind: 'feature-control-frame',
        face: { bodyId: BODY, hash: CAP } as ModelPmiAnnotation['face'],
        anchor: { x: 0, y: 0, z: 16 },
        characteristic: 'position',
        amount: 0.1,
        datums: [{ letter: 'A' }]
      }
    ]);
    expect(screen.getByRole('alert')).toHaveTextContent(
      "This frame's primary datum A is not declared on the model."
    );
    const characteristic = screen.getByRole('combobox', {
      name: 'Characteristic'
    });
    const option = (value: string) =>
      characteristic.querySelector<HTMLOptionElement>(
        `option[value="${value}"]`
      )!;
    expect(option('cylindricity').disabled).toBe(true);
    expect(option('circularity').disabled).toBe(true);
    expect(option('flatness').disabled).toBe(false);
  });
});
