import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createProjectDocument,
  documentForConfiguration,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId,
  type ProjectDocument
} from '@openzcad/shared';
import { DrawingWorkspace, resetRetainedProjections } from './DrawingWorkspace';
import { projectionBodyInput } from '../lib/drawing/sheetSources';
import type { ProjectionBodyInput } from '../lib/drawing/projectView';
import type { SheetBomRows } from '../lib/drawing/annotations';
import { assemblyComponentRows } from '../lib/assembly/componentRowDraw';
import type * as DesktopBridge from '../lib/desktopBridge';

/**
 * #2805: a sheet's parts list and balloons list an assembly part pinned to
 * another configuration as that configuration shows it, the table Assemble
 * lists and exports (#2390), never as the active row builds it. While the
 * part's row is still being built, the sheet states no line for it and
 * exports nothing.
 */

const saved = vi.hoisted(() => [] as string[]);
vi.mock('../lib/desktopBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof DesktopBridge>();
  return {
    ...actual,
    saveCadTextFile: vi.fn((_name: string, _format: string, text: string) => {
      saved.push(text);
      return Promise.resolve(true);
    })
  };
});

/** An `x0`-based box `width` × 20 × 10, its hashes offset by `salt`. */
function box(
  bodyId: BodyId,
  name: string,
  x0: number,
  width: number,
  salt: number
): BodyRepresentation {
  const [a, b, d, h] = [x0, x0 + width, 20, 10];
  const corners = [
    [a, 0, 0],
    [b, 0, 0],
    [b, d, 0],
    [a, d, 0],
    [a, 0, h],
    [b, 0, h],
    [b, d, h],
    [a, d, h]
  ];
  const quads = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [1, 2, 6, 5],
    [0, 4, 7, 3]
  ];
  const pairs = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7]
  ];
  return {
    bodyId,
    name,
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from(corners.flat()),
      indices: Uint32Array.from(
        quads.flatMap(([p, q, r, s]) => [p!, q!, r!, p!, r!, s!])
      )
    },
    faceCount: 6,
    color: '#888888',
    exportableStep: true,
    consumed: false,
    volume: width * d * h,
    bbox: { min: { x: a, y: 0, z: 0 }, max: { x: b, y: d, z: h } },
    topology: {
      faces: quads.map((_, index) => ({
        topologyId: `f${index}`,
        hash: salt + 100 + index,
        triangleStart: index * 2,
        triangleCount: 2
      })),
      edges: pairs.map(([p, q], index) => ({
        topologyId: `e${index}`,
        hash: salt + 200 + index,
        points: [...corners[p!]!, ...corners[q!]!]
      }))
    }
  };
}

/**
 * A base and an indicator lug that Narrow builds and the active Wide
 * suppresses; the lug's part shows Narrow. The sheet draws the base, lists
 * the parts with their status, and balloons the base.
 */
function configuredAssembly() {
  const manager = new CommandManager(
    createProjectDocument('Bracket', toUserId('test'))
  );
  for (const name of ['Base', 'Indicator lug'])
    manager.execute(
      commandFactories.addPrimitive({
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 20 }
      })
    );
  const [base, lug] = manager.document.bodyOrder as [BodyId, BodyId];
  const featureId = listFeaturesInOrder(manager.document).find(
    (feature) => feature.bodyId === lug
  )!.featureId;
  const column = { kind: 'suppression' as const, featureId };
  for (const command of [
    commandFactories.createConfigurations({ rowId: 'narrow', name: 'Narrow' }),
    commandFactories.addConfigurationColumn({ column }),
    commandFactories.addConfigurationRow({ rowId: 'wide', name: 'Wide' }),
    commandFactories.setConfigurationCell({
      rowId: 'wide',
      column,
      value: true
    }),
    commandFactories.activateConfiguration({ rowId: 'wide' }),
    commandFactories.addAssemblyComponents({
      components: [
        { componentId: 'c_base', name: 'Base', bodyId: base, grounded: true },
        { componentId: 'c_lug', name: 'Lug', bodyId: lug, grounded: true }
      ]
    }),
    commandFactories.updateAssemblyComponent({
      componentId: 'c_lug',
      configurationId: 'narrow'
    })
  ])
    manager.execute(command);
  // The active Wide row builds the base alone.
  const bodies: Record<string, BodyRepresentation> = {
    [base]: box(base, 'Base Body', 0, 60, 0)
  };
  const narrowBodies: Record<string, BodyRepresentation> = {
    ...bodies,
    [lug]: box(lug, 'Indicator lug Body', 70, 10, 1000)
  };
  const sheet: DrawingSheet = {
    sheetId: 'dsht_bracket' as DrawingSheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 2 },
    projectionAngle: 'first',
    titleBlock: {},
    source: { fingerprint: 'v1:pending' },
    views: [
      {
        viewId: 'dvw_front' as DrawingViewId,
        orientation: 'front',
        bodyIds: [base],
        centerMm: { x: 200, y: 170 },
        hiddenLines: false
      }
    ],
    annotations: [
      {
        annotationId: 'dann_list' as DrawingAnnotationId,
        kind: 'bom-table',
        placementMm: { x: 20, y: 120 },
        columns: ['item', 'quantity', 'part', 'status']
      },
      {
        annotationId: 'dann_base' as DrawingAnnotationId,
        kind: 'balloon',
        viewId: 'dvw_front' as DrawingViewId,
        leader: { bodyId: base, hash: 204 },
        componentId: 'c_base',
        placementMm: { x: 60, y: 30 }
      }
    ] satisfies DrawingAnnotation[]
  };
  return { manager, bodies, narrowBodies, sheet, base, lug };
}

/** What App hands Draw: the pinned parts as Assemble reads them. */
function assemblyRows(
  document: ProjectDocument,
  narrow: ProjectDocument | null
): SheetBomRows {
  const rows = assemblyComponentRows(document, {
    builds: narrow
      ? new Map([
          [
            'narrow',
            {
              document: narrow,
              contentKey: 'k',
              standIn: false,
              waiting: false,
              retry: '',
              epoch: 0,
              workerDowns: 0
            }
          ]
        ])
      : new Map(),
    contentKey: 'k'
  });
  return { parts: rows.bom, checking: rows.checking };
}

function tessellation(bodies: Record<string, BodyRepresentation>) {
  return (
    _document: ProjectDocument,
    bodyIds: BodyId[]
  ): Promise<Record<string, ProjectionBodyInput>> =>
    Promise.resolve(
      Object.fromEntries(
        bodyIds.flatMap((id) => {
          const input = bodies[id] ? projectionBodyInput(bodies[id]) : null;
          return input ? [[id, input]] : [];
        })
      )
    );
}

function workspace(
  document: ProjectDocument,
  bodies: Record<string, BodyRepresentation>,
  rows?: SheetBomRows,
  onCommand: (command: unknown) => boolean = vi.fn(() => true),
  extra: Partial<Parameters<typeof DrawingWorkspace>[0]> = {}
) {
  const shown = {
    ...document,
    derived: { ...document.derived, bodyRepresentations: bodies }
  };
  return (
    <DrawingWorkspace
      document={shown}
      bodies={bodies}
      geometryPending={false}
      defaultBodyIds={Object.keys(bodies) as BodyId[]}
      requestTessellation={tessellation(bodies)}
      editDisabledReason={null}
      onCommand={onCommand}
      onStatus={vi.fn()}
      {...(rows ? { assemblyRows: rows } : {})}
      {...extra}
    />
  );
}

function svgTexts(svg: string): string[] {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);
}

async function exportedSvg(): Promise<string> {
  const before = saved.length;
  const button = screen.getByRole('button', { name: 'Export SVG' });
  await waitFor(() => expect(button).not.toBeDisabled());
  await userEvent.click(button);
  await waitFor(() => expect(saved.length).toBe(before + 1));
  return saved.at(-1)!;
}

/** The sheet fenced to the model as drawn, by its own Update. */
async function fencedSheet(
  document: ProjectDocument,
  bodies: Record<string, BodyRepresentation>,
  sheet: DrawingSheet,
  rows: SheetBomRows
): Promise<DrawingSheet> {
  const onCommand = vi.fn((_command: unknown) => true);
  const first = render(
    workspace(
      { ...document, drawings: { sheets: [sheet] } },
      bodies,
      rows,
      onCommand
    )
  );
  await userEvent.click(screen.getByRole('button', { name: /Update/ }));
  const { source } = (
    onCommand.mock.calls[0] as unknown as [
      { payload: { source: DrawingSheet['source'] } }
    ]
  )[0].payload;
  first.unmount();
  return { ...sheet, source };
}

describe('DrawingWorkspace: a part shown in another configuration (#2805)', () => {
  beforeEach(() => {
    resetRetainedProjections();
    saved.length = 0;
  });
  afterEach(cleanup);

  it('lists and balloons it as its own configuration shows it, on the sheet and in the export', async () => {
    const { manager, bodies, narrowBodies, sheet } = configuredAssembly();
    const document = manager.document;
    const narrow = {
      ...documentForConfiguration(document, 'narrow'),
      derived: { ...document.derived, bodyRepresentations: narrowBodies }
    };
    const rows = assemblyRows(document, narrow);
    const fenced = await fencedSheet(document, bodies, sheet, rows);
    render(
      workspace({ ...document, drawings: { sheets: [fenced] } }, bodies, rows)
    );
    const texts = svgTexts(await exportedSvg());
    // The parts list: header, then each part as Assemble lists it.
    const list = texts.slice(
      texts.indexOf('Item'),
      texts.indexOf('Item') + 4 * 3
    );
    expect(list).toEqual([
      'Item',
      '1',
      '2',
      'Qty',
      '1',
      '1',
      'Part',
      'Base Body',
      'Indicator lug Body (Narrow)',
      'Status',
      'ready',
      'ready'
    ]);
    expect(texts).not.toContain('missing');
    // Then the base's balloon, numbered as its row: item 1.
    expect(texts.slice(12, 14)).toEqual(['1', 'Bracket']);
  });

  it('keeps the complete drawing, never a checking one, to fall back on once the model changes', async () => {
    const { manager, bodies, narrowBodies, sheet, base } = configuredAssembly();
    const document = manager.document;
    const narrow = {
      ...documentForConfiguration(document, 'narrow'),
      derived: { ...document.derived, bodyRepresentations: narrowBodies }
    };
    const built = assemblyRows(document, narrow);
    const checking = assemblyRows(document, null);
    const fenced = await fencedSheet(document, bodies, sheet, built);
    const shown = { ...document, drawings: { sheets: [fenced] } };
    // Drawn complete, and kept.
    const complete = render(workspace(shown, bodies, built));
    const drawn = await exportedSvg();
    complete.unmount();
    // The lug's row is being built again (its configuration changed): the
    // sheet says so and is not kept as drawn.
    const waiting = render(workspace(shown, bodies, checking));
    await waitFor(() =>
      expect(screen.getAllByText('checking').length).toBeGreaterThan(0)
    );
    waiting.unmount();
    // The base is resized before the row lands: the stale sheet falls back
    // on its kept drawing, whose parts list is the complete one.
    const resized = { ...bodies, [base]: box(base, 'Base Body', 0, 70, 0) };
    render(workspace(shown, resized, built));
    expect(screen.getByRole('status')).toHaveTextContent('Model changed');
    const stale = await exportedSvg();
    expect(svgTexts(stale)).toEqual(svgTexts(drawn));
    expect(svgTexts(stale)).not.toContain('checking');
  });

  it('stops all sheets at once when the configurations its parts list checks could not be loaded (#2855)', async () => {
    const { manager, bodies, sheet } = configuredAssembly();
    const document = manager.document;
    const rows = assemblyRows(document, null);
    const fenced = await fencedSheet(document, bodies, sheet, rows);
    const second = {
      ...fenced,
      sheetId: 'dsht_second' as DrawingSheet['sheetId'],
      name: 'Sheet 2'
    };
    const onStatus = vi.fn();
    const stalled = 'The configurations could not be loaded. Trying again…';
    render(
      workspace(
        { ...document, drawings: { sheets: [fenced, second] } },
        bodies,
        rows,
        undefined,
        { onStatus, assemblyRowsStalled: stalled }
      )
    );
    // No part is being checked while the rows' chunk is not loaded: the
    // batch says why, instead of waiting for a check that is not running.
    await userEvent.click(
      screen.getByRole('button', { name: 'Export all sheets PDF' })
    );
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(`${fenced.name}: ${stalled}`)
    );
    expect(screen.queryByRole('button', { name: 'Cancel export' })).toBeNull();
  });

  it('stops all sheets on a stalled parts list without waiting for its views to draw (#2855 re-check)', async () => {
    const { manager, bodies, sheet } = configuredAssembly();
    const document = manager.document;
    const rows = assemblyRows(document, null);
    const fenced = await fencedSheet(document, bodies, sheet, rows);
    const second = {
      ...fenced,
      sheetId: 'dsht_second' as DrawingSheet['sheetId'],
      name: 'Sheet 2'
    };
    const onStatus = vi.fn();
    const stalled = 'The configurations could not be loaded. Trying again…';
    // The views are never drawn: only the stalled parts list can end it.
    render(
      workspace(
        { ...document, drawings: { sheets: [fenced, second] } },
        bodies,
        rows,
        undefined,
        {
          onStatus,
          assemblyRowsStalled: stalled,
          requestTessellation: () => new Promise<never>(() => {})
        }
      )
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Export all sheets PDF' })
    );
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(`${fenced.name}: ${stalled}`)
    );
    expect(screen.queryByRole('button', { name: 'Cancel export' })).toBeNull();
  });

  it('states no line for it and exports nothing while its configuration is being built', async () => {
    const { manager, bodies, sheet } = configuredAssembly();
    const document = manager.document;
    const rows = assemblyRows(document, null);
    const fenced = await fencedSheet(document, bodies, sheet, rows);
    render(
      workspace({ ...document, drawings: { sheets: [fenced] } }, bodies, rows)
    );
    const reason =
      'A part this sheet lists shows a configuration that is still being built. Export once it has.';
    for (const name of ['Export SVG', 'Export DXF']) {
      const button = screen.getByRole('button', { name });
      await waitFor(() => expect(button).toHaveAttribute('title', reason));
      expect(button).toBeDisabled();
    }
    // On the sheet, its line says it is being checked, never missing.
    await waitFor(() =>
      expect(screen.getAllByText('checking').length).toBeGreaterThan(0)
    );
    expect(screen.queryByText('missing')).toBeNull();
    expect(saved).toEqual([]);
  });
});
