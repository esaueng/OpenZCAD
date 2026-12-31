import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activateConfiguration,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  buildConfigurationRowWith,
  createConfigurations,
  createProjectDocument,
  getParameterScope,
  holeBody,
  listFeaturesInOrder,
  listParameters,
  setConfigurationCell,
  setParameter
} from '@openzcad/document-core';
import {
  IDENTITY_PLACEMENT,
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingLinearDimension,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import {
  DrawingWorkspace,
  resetRetainedProjections,
  retainedRowBodyIds
} from './DrawingWorkspace';
import {
  createStarterSheet,
  drawingSourceFingerprint,
  projectionBodyInput,
  sheetFenceParts
} from '../lib/drawing/sheetSources';
import {
  partSheetFingerprint,
  rowFenceKey,
  rowFencedFingerprint
} from '../lib/drawing/viewConfigurations';
import { rowBodiesBytes } from '../lib/drawing/rowBodies';
import { resetDrawRows } from '../lib/drawing/drawRows';
import type { ProjectionBodyInput } from '../lib/drawing/projectView';
import type { RequestDrawRow } from '../lib/drawing/rowBuild';
import type { DrawRowResult } from '@openzcad/kernel-adapter/exact';
import { isWorkerOutage, workerOutage } from '../lib/backgroundWork';
import { assemblyComponentRows } from '../lib/assembly/componentRowDraw';
import type { SheetBomRows } from '../lib/drawing/annotations';
import { geometryContentKey } from '../worker/exactRebuildCache';
import type * as DesktopBridge from '../lib/desktopBridge';

/**
 * F06 (#2111, #2113, #2235, #2236): a drawing view pinned to a configuration
 * row measures, dimensions and exports that row's geometry, never the
 * active row's, whichever row the model is on and whether or not the sheet
 * is up to date.
 */

const saved = vi.hoisted(() => [] as { name: string; text: string }[]);
const savePdf = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../lib/desktopBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof DesktopBridge>();
  return {
    ...actual,
    saveCadBinaryFile: savePdf,
    saveCadTextFile: vi.fn((name: string, _format: string, text: string) => {
      saved.push({ name, text });
      return Promise.resolve(true);
    })
  };
});

const bodyId = 'body_plate' as BodyId;
const WIDE = 'row_wide';
const NARROW = 'row_narrow';
/** A row that suppresses the plate. */
const BARE = 'row_bare';

/**
 * A `width` × 28 × 7 mm plate at the origin. Its faces and edges keep their
 * hashes whatever its width, as a configuration's do.
 */
function plate(width: number): BodyRepresentation {
  const [w, d, h] = [width, 28, 7];
  const corners = [
    [0, 0, 0],
    [w, 0, 0],
    [w, d, 0],
    [0, d, 0],
    [0, 0, h],
    [w, 0, h],
    [w, d, h],
    [0, d, h]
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
    name: 'Plate',
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from(corners.flat()),
      indices: Uint32Array.from(
        quads.flatMap(([a, b, c, e]) => [a!, b!, c!, a!, c!, e!])
      )
    },
    faceCount: 6,
    color: '#888888',
    exportableStep: true,
    consumed: false,
    volume: w * d * h,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: w, y: d, z: h } },
    topology: {
      // Exact planes, as the kernel publishes them: `quads` order.
      faces: (
        [
          [0, 0, -1, 0, w * d],
          [0, 0, 1, h, w * d],
          [0, -1, 0, 0, w * h],
          [0, 1, 0, d, w * h],
          [1, 0, 0, w, d * h],
          [-1, 0, 0, 0, d * h]
        ] as const
      ).map(([x, y, z, planeOffset, area], index) => ({
        topologyId: `f${index}`,
        hash: 100 + index,
        triangleStart: index * 2,
        triangleCount: 2,
        geometry: {
          surfaceType: 'plane',
          area,
          center: { x: 0, y: 0, z: 0 },
          normal: { x, y, z },
          planeOffset
        }
      })),
      edges: pairs.map(([a, b], index) => ({
        topologyId: `e${index}`,
        hash: 200 + index,
        points: [...corners[a!]!, ...corners[b!]!]
      }))
    }
  };
}

const WIDTHS: Record<string, number> = { [WIDE]: 70, [NARROW]: 40 };

/** What a row builds: the plate at that row's width, or nothing. */
function rowBodies(
  document: ProjectDocument
): Record<string, BodyRepresentation> {
  const width = WIDTHS[document.configurations!.activeRowId];
  return width ? { [bodyId]: plate(width) } : {};
}

type Build = (document: ProjectDocument) => Record<string, BodyRepresentation>;

const tessellateWith =
  (build: Build) =>
  (
    document: ProjectDocument,
    bodyIds: BodyId[]
  ): Promise<Record<string, ProjectionBodyInput>> => {
    const bodies = build(document);
    return Promise.resolve(
      Object.fromEntries(
        bodyIds.flatMap((id) => {
          const input = bodies[id] ? projectionBodyInput(bodies[id]) : null;
          return input ? [[id, input]] : [];
        })
      )
    );
  };

/** Wide and Narrow rows; the same project whichever row is active. */
const project = (() => {
  let document = createConfigurations(
    createProjectDocument('Bracket', toUserId('test')),
    { rowId: WIDE, name: 'Wide' }
  );
  document = addConfigurationRow(document, { rowId: NARROW, name: 'Narrow' });
  document = addConfigurationRow(document, { rowId: BARE, name: 'Bare' });
  return { ...document, bodyOrder: [bodyId] };
})();

function configured(active: string): ProjectDocument {
  return {
    ...project,
    configurations: { ...project.configurations!, activeRowId: active }
  };
}

/**
 * `sheet` saved as drawn of `document`: fenced to what each row its views
 * name builds there, as a sheet drawn or Updated in the workspace is.
 */
function fenced(
  sheet: DrawingSheet,
  document: ProjectDocument = project
): DrawingSheet {
  return {
    ...sheet,
    source: {
      fingerprint: rowFencedFingerprint(
        sheetFenceParts(sheet.source.fingerprint).base,
        sheet,
        document
      )
    }
  };
}

/** The plate's bottom front edge, (0,0,0)–(width,0,0), measured across. */
function across(viewId: DrawingViewId, id: string): DrawingLinearDimension {
  return {
    annotationId: id as DrawingAnnotationId,
    kind: 'linear',
    viewId,
    direction: 'horizontal',
    from: { edge: { bodyId, hash: 200 }, anchor: 'first' },
    to: { edge: { bodyId, hash: 200 }, anchor: 'second' },
    placementMm: { x: 0, y: -20 }
  };
}

/**
 * An A3 sheet of two Front views made while Wide is active: one on the
 * active row, one pinned to Narrow, each with a dimension across the plate.
 */
function twoFronts(activeRow = WIDE): DrawingSheet {
  const fingerprint = drawingSourceFingerprint(
    { [bodyId]: plate(WIDTHS[activeRow]!) },
    [bodyId]
  )!;
  const sheet = createStarterSheet({
    name: 'Sheet 1',
    bodyIds: [bodyId],
    bodies: { [bodyId]: plate(70) },
    units: 'mm',
    paper: { size: 'A3', orientation: 'landscape' },
    projectionAngle: 'first',
    fingerprint
  });
  const front = sheet.views.find((view) => view.orientation === 'front')!;
  const active: DrawingView = { ...front, centerMm: { x: 120, y: 150 } };
  const pinned: DrawingView = {
    ...active,
    viewId: 'dview_narrow' as DrawingViewId,
    centerMm: { x: 280, y: 150 },
    configurationId: NARROW
  };
  return fenced({
    ...sheet,
    scale: { numerator: 1, denominator: 1 },
    views: [active, pinned],
    annotations: [
      across(active.viewId, 'dann_a'),
      across(pinned.viewId, 'dann_b')
    ]
  });
}

type Props = Parameters<typeof DrawingWorkspace>[0];

/** What a test says a row's document builds. */
type RowBodiesRequest = (
  row: ProjectDocument,
  signal?: AbortSignal
) => Promise<{
  bodies: Readonly<Record<string, BodyRepresentation | undefined>>;
  failedBodies?: ReadonlyMap<BodyId, { featureName: string }>;
  failedFeatures?: readonly string[];
}>;

/** How a test's row build goes beside its bodies (`drawRowFrom`). */
interface DrawRowOptions {
  /** Each section view's cut, as the host's section request makes one. */
  section?: Props['requestSection'];
  /** The document its solve returns for the row applied. */
  solve?: (applied: ProjectDocument, rowId: string) => ProjectDocument;
  /** Whether the row's build waited on a font or a source. */
  waiting?: (rowId: string) => boolean;
}

/**
 * `request` as the worker's one build of a row (`drawConfigurationRow`):
 * applied, solved and built by the one row build
 * (`buildConfigurationRowWith`), failed with the reason where the row
 * cannot be applied or `request` throws, and otherwise answered whole: the
 * asked bodies, their tessellations and mass, and each section's cut, with
 * a feature `request` says failed in the build's own record (a stand-in).
 */
const drawRowFrom =
  (request: RowBodiesRequest, options: DrawRowOptions = {}): RequestDrawRow =>
  async (document, rowId, ask, signal) => {
    let answered: Awaited<ReturnType<RowBodiesRequest>> | undefined;
    const landed = await buildConfigurationRowWith(document, rowId, {
      ...(options.solve
        ? { solve: async (_source, applied) => options.solve!(applied, rowId) }
        : {}),
      build: async (row) => {
        answered = await request(row, signal);
        return { built: answered, clean: true, waiting: false };
      },
      rethrow: (error) =>
        (error instanceof Error && error.name === 'AbortError') ||
        isWorkerOutage(error)
    });
    if (landed.kind === 'failed') {
      const error = landed.error as { sketchId?: unknown; status?: unknown };
      return {
        kind: 'failed',
        stage: landed.stage,
        reason: landed.reason,
        ...(typeof error?.sketchId === 'string'
          ? { sketchId: error.sketchId }
          : {}),
        ...(typeof error?.status === 'string' ? { status: error.status } : {}),
        transient: false
      };
    }
    const built = answered!;
    // A failed feature on a body's branch, in the build's own record and
    // the row's history, as the worker's build would hold it.
    let row = landed.row;
    const featureWarnings: FeatureWarning[] = [];
    for (const [failedBody, { featureName }] of built.failedBodies ?? []) {
      const featureId = `feature_${featureName}` as FeatureId;
      row = {
        ...row,
        nodes: {
          ...row.nodes,
          [featureId]: {
            kind: 'feature',
            id: featureId,
            featureId,
            name: featureName,
            bodyId: failedBody,
            data: { featureKind: 'primitive' }
          } as never
        },
        featureOrder: [...row.featureOrder, featureId]
      };
      featureWarnings.push({
        kind: 'build-failed',
        featureId,
        featureName,
        message: `${featureName} fails.`
      });
    }
    for (const featureName of built.failedFeatures ?? [])
      featureWarnings.push({
        kind: 'build-failed',
        featureId: `feature_${featureName}` as FeatureId,
        featureName,
        message: `${featureName} fails.`
      });
    const asked = new Set<string>([
      ...ask.bodyIds,
      ...ask.sections.flatMap((section) => section.bodyIds)
    ]);
    const bodies = Object.fromEntries(
      Object.entries(built.bodies).filter(
        ([id, body]) => asked.has(id) && body !== undefined
      )
    ) as Record<string, BodyRepresentation>;
    const tessellations = Object.fromEntries(
      Object.entries(bodies).flatMap(([id, body]) => {
        const input = projectionBodyInput(body);
        return input ? [[id, input]] : [];
      })
    );
    const sections: Record<string, unknown> = {};
    for (const section of ask.sections) {
      if (!options.section) {
        sections[section.key] = {
          refusal: 'Section views cannot be drawn here.'
        };
        continue;
      }
      try {
        sections[section.key] = {
          bodies: await options.section(
            row,
            section.bodyIds,
            section.plane,
            signal
          )
        };
      } catch (error) {
        sections[section.key] = { refusal: (error as Error).message };
      }
    }
    const mass = Object.fromEntries(
      Object.entries(bodies).map(([id, body]) => [
        id,
        {
          status: 'ready',
          volume: body.volume,
          properties: {
            centerOfMass: {
              x: (body.bbox.min.x + body.bbox.max.x) / 2,
              y: (body.bbox.min.y + body.bbox.max.y) / 2,
              z: (body.bbox.min.z + body.bbox.max.z) / 2
            },
            inertia: [1, 1, 1, 0, 0, 0],
            principalMoments: [1, 1, 1],
            principalAxes: [
              { x: 1, y: 0, z: 0 },
              { x: 0, y: 1, z: 0 },
              { x: 0, y: 0, z: 1 }
            ]
          }
        }
      ])
    );
    const waiting = options.waiting?.(rowId) ?? false;
    return {
      kind: waiting || featureWarnings.length > 0 ? 'stand-in' : 'built',
      row,
      waiting,
      geometry: {
        bodyRepresentations: bodies,
        warnings: [],
        featureWarnings,
        updatedAt: '2026-12-01T00:00:00.000Z',
        analysis: 'pending'
      },
      tessellations,
      sections,
      mass
    } as unknown as DrawRowResult;
  };

function workspace(
  document: ProjectDocument,
  {
    requestBodies = true,
    requestSection,
    onCommand = vi.fn(() => true),
    onStatus = vi.fn(),
    build = rowBodies,
    failedFeatures,
    requestDrawRow,
    resources,
    workerSpawns,
    geometryPending = false,
    requestTessellation,
    rowOptions,
    assemblyRows
  }: {
    /** False for none; a function to answer a row's bodies another way. */
    requestBodies?: boolean | RowBodiesRequest;
    requestSection?: Props['requestSection'];
    onCommand?: Props['onCommand'];
    onStatus?: Props['onStatus'];
    /** What a row's document builds. */
    build?: Build;
    /** The features the active build failed, by name. */
    failedFeatures?: readonly string[];
    /** The worker's row answer itself, in place of `requestBodies`. */
    requestDrawRow?: Props['requestDrawRow'];
    /** Changes as a font lands in the worker. */
    resources?: string;
    /** Counts the worker's respawns. */
    workerSpawns?: number;
    /** How `requestBodies`' rows are built beside their bodies. */
    rowOptions?: DrawRowOptions;
    /** The model is being built (a worker restart, say). */
    geometryPending?: boolean;
    requestTessellation?: Props['requestTessellation'];
    /** #2805: the pinned parts' rows, as App builds them for parts lists. */
    assemblyRows?: SheetBomRows;
  } = {}
) {
  return (
    <DrawingWorkspace
      document={document}
      bodies={build(document)}
      geometryPending={geometryPending}
      defaultBodyIds={[bodyId]}
      {...(failedFeatures ? { failedFeatures } : {})}
      requestTessellation={requestTessellation ?? tessellateWith(build)}
      {...(requestSection ? { requestSection } : {})}
      {...(resources !== undefined ? { resources } : {})}
      {...(workerSpawns !== undefined ? { workerSpawns } : {})}
      {...(requestDrawRow
        ? { requestDrawRow }
        : requestBodies
          ? {
              requestDrawRow: drawRowFrom(
                typeof requestBodies === 'function'
                  ? requestBodies
                  : (row: ProjectDocument) =>
                      Promise.resolve({ bodies: build(row) }),
                { section: requestSection, ...rowOptions }
              )
            }
          : {})}
      {...(assemblyRows ? { assemblyRows } : {})}
      editDisabledReason={null}
      onCommand={onCommand}
      onStatus={onStatus}
    />
  );
}

/** The text of every SVG `<text>`. */
function svgTexts(svg: string): string[] {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]!);
}

/** The value of every DXF TEXT entity. */
function dxfTexts(dxf: string): string[] {
  const lines = dxf.split(/\r?\n/).map((line) => line.trim());
  const out: string[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2)
    if (lines[i] === '0' && lines[i + 1] === 'TEXT') {
      for (let j = i + 2; j + 1 < lines.length && lines[j] !== '0'; j += 2)
        if (lines[j] === '1') out.push(lines[j + 1]!);
    }
  return out;
}

async function exported(format: 'SVG' | 'DXF'): Promise<string> {
  const before = saved.length;
  const button = screen.getByRole('button', { name: `Export ${format}` });
  await waitFor(() => expect(button).not.toBeDisabled());
  await userEvent.click(button);
  await waitFor(() => expect(saved.length).toBe(before + 1));
  return saved[saved.length - 1]!.text;
}

/** `sheet` as the last command, an Update, rebinds it. */
function updatedSheet(
  sheet: DrawingSheet,
  onCommand: { mock: { calls: Parameters<Props['onCommand']>[] } }
): DrawingSheet {
  const { payload } = onCommand.mock.calls.at(-1)![0] as {
    payload: { sheetId: DrawingSheetId; source: DrawingSheet['source'] };
  };
  expect(payload.sheetId).toBe(sheet.sheetId);
  expect(payload.source.fingerprint).not.toBe(sheet.source.fingerprint);
  return { ...sheet, source: payload.source };
}

async function drawn(views = 2, sheet = 'Sheet 1'): Promise<HTMLElement> {
  const canvas = await screen.findByRole('application', {
    name: `Sheet ${sheet}`
  });
  await waitFor(() =>
    expect(canvas.querySelectorAll('.drawing-view')).toHaveLength(views)
  );
  await waitFor(() =>
    expect(
      canvas.querySelectorAll('.drawing-view.is-placeholder')
    ).toHaveLength(0)
  );
  return canvas;
}

describe('DrawingWorkspace: views pinned to a configuration row', () => {
  beforeEach(() => {
    resetRetainedProjections();
    saved.length = 0;
  });
  afterEach(cleanup);

  it('dimensions and exports each view at its own row’s width (#2111)', async () => {
    render(
      workspace({ ...configured(WIDE), drawings: { sheets: [twoFronts()] } })
    );
    const canvas = await drawn();
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    // The Narrow view's dimension reads the Narrow plate, not the active
    // Wide one it shares its edge's identity with.
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    const svg = svgTexts(await exported('SVG'));
    expect(svg).toContain('70');
    expect(svg).toContain('40');
    const dxf = dxfTexts(await exported('DXF'));
    expect(dxf).toContain('70');
    expect(dxf).toContain('40');
  });

  it('keeps both widths when the model switches to the pinned row', async () => {
    // Narrow active: both views draw Narrow, the pinned one as its own row
    // and the other as the model's.
    render(
      workspace({
        ...configured(NARROW),
        drawings: { sheets: [twoFronts(NARROW)] }
      })
    );
    const canvas = await drawn();
    await waitFor(() =>
      expect(
        within(canvas).getAllByRole('button', {
          name: 'Horizontal dimension 40'
        })
      ).toHaveLength(2)
    );
  });

  it('never draws or measures a pinned view from the active row when no row build is available', async () => {
    render(
      workspace(
        { ...configured(WIDE), drawings: { sheets: [twoFronts()] } },
        { requestBodies: false }
      )
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    // F06 (#2463): with no row build, Narrow's view is not drawn at all
    // and says why: nothing applies, solves or builds a row on its own.
    // Labelled short on the sheet; the reason is the view's tooltip.
    await within(canvas).findByText('Front · Narrow — Not built');
    expect(
      within(canvas)
        .getByText(
          'Front · Narrow — This view shows another configuration, which cannot be built here.'
        )
        .tagName.toLowerCase()
    ).toBe('title');
    // Broken, not 70: the active row is no stand-in for Narrow.
    expect(
      within(canvas).queryAllByRole('button', {
        name: 'Horizontal dimension 70'
      })
    ).toHaveLength(1);
    expect(
      within(canvas).queryByRole('button', { name: 'Horizontal dimension 40' })
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
  });

  it('keeps a stale sheet’s views on the rows they drew, and exports them as drawn (#2113)', async () => {
    const sheet = twoFronts();
    const first = render(
      workspace({ ...configured(WIDE), drawings: { sheets: [sheet] } })
    );
    const before = await drawn();
    await within(before).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    await within(before).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    first.unmount();
    // The model switches to Narrow; the sheet is not updated.
    render(workspace({ ...configured(NARROW), drawings: { sheets: [sheet] } }));
    expect(screen.getByRole('status')).toHaveTextContent('Model changed');
    const canvas = await drawn();
    // Each view keeps what it drew: the active-row view Wide's 70 mm, the
    // pinned one Narrow's 40 mm. Neither takes the other's drawing.
    expect(
      within(canvas).getByRole('button', { name: 'Horizontal dimension 70' })
    ).toBeTruthy();
    // #2112: and each is named by the row it shows, though the model is
    // now on Narrow: the unpinned view still shows Wide's drawing.
    const list = screen.getByRole('listbox', { name: 'Views on this sheet' });
    expect(
      within(list)
        .getAllByRole('option')
        .map((option) => option.textContent)
    ).toEqual(['Front · Wide', 'Front · Narrow']);
    expect(
      within(canvas).getByRole('button', { name: 'Horizontal dimension 40' })
    ).toBeTruthy();
    const svg = await exported('SVG');
    expect(svgTexts(svg)).toEqual(expect.arrayContaining(['70', '40']));
    // The outlines exported are those widths too: 70 and 40 paper mm at 1:1.
    const spans = [...svg.matchAll(/<polyline[^>]*points="([^"]+)"/g)].map(
      (m) => {
        const xs = m[1]!
          .trim()
          .split(/\s+/)
          .map((pair) => Number(pair.split(',')[0]));
        return Math.round(Math.max(...xs) - Math.min(...xs));
      }
    );
    expect(spans).toContain(70);
    expect(spans).toContain(40);
  });

  it('names the pinned view that runs off the paper (#2112)', async () => {
    const sheet = twoFronts();
    const offPaper: DrawingSheet = {
      ...sheet,
      views: sheet.views.map((view) =>
        view.configurationId === NARROW
          ? { ...view, centerMm: { x: 415, y: 150 } }
          : view
      )
    };
    render(
      workspace({ ...configured(WIDE), drawings: { sheets: [offPaper] } })
    );
    await drawn();
    // Of the two Front views, the banner says which one to move.
    expect(
      await screen.findByText(/^The Front · Narrow view runs off the paper\./)
    ).toBeTruthy();
  });

  /** `twoFronts()` as Sheet 2, after a Sheet 1 of one Front pinned to Wide. */
  const batchSheets = (): DrawingSheet[] => {
    const second = { ...twoFronts(), name: 'Sheet 2' };
    const front = second.views[0]!;
    const first = fenced({
      ...second,
      sheetId: 'dsht_wide' as DrawingSheetId,
      name: 'Sheet 1',
      views: [{ ...front, configurationId: WIDE }],
      annotations: [across(front.viewId, 'dann_wide')]
    });
    return [first, second];
  };

  it('exports all sheets from a deleted body’s kept drawing with a view on another row (#2855)', async () => {
    const sheets = batchSheets();
    const onStatus = vi.fn();
    const view = render(
      workspace({ ...configured(WIDE), drawings: { sheets } }, { onStatus })
    );
    await drawn(1);
    // Sheet 2 draws completely, so its drawing is kept.
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    const canvas = await drawn(2, 'Sheet 2');
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    // Bare is made active: the plate is deleted there, so Sheet 2 is out of
    // date for a deleted body, and shows and exports what it kept.
    view.rerender(
      workspace({ ...configured(BARE), drawings: { sheets } }, { onStatus })
    );
    await waitFor(() =>
      expect(
        document.querySelector('.drawing-banner.is-missing')
      ).not.toBeNull()
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export PDF' })).toBeEnabled()
    );
    savePdf.mockClear();
    await userEvent.click(
      screen.getByRole('button', { name: 'Export all sheets PDF' })
    );
    // The Narrow row is never built for a sheet whose body was deleted; the
    // batch does not wait for it.
    await waitFor(() => expect(savePdf).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(
        expect.stringMatching(
          /^Exported 2 sheets to .*\. Includes drawings from an earlier model\.$/
        )
      )
    );
  });

  it('stops all sheets at once on a deleted body with no kept drawing and a view on another row (#2855)', async () => {
    const sheets = batchSheets();
    const onStatus = vi.fn();
    // Never drawn while the plate was there: nothing is kept of Sheet 2.
    render(
      workspace({ ...configured(BARE), drawings: { sheets } }, { onStatus })
    );
    await drawn(1);
    savePdf.mockClear();
    await userEvent.click(
      screen.getByRole('button', { name: 'Export all sheets PDF' })
    );
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(
        expect.stringMatching(/^Sheet 2: .*deleted body/)
      )
    );
    expect(savePdf).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Cancel export' })).toBeNull();
  });

  it('stops all sheets at once on a pinned view with no row build available (#2855)', async () => {
    // No row is ever built, so none may be waited for. Sheet 2's refusal is
    // also first read in a render React bails out of (the batch's move to
    // it ends a tool that was never on): the batch still stops on it.
    const sheets = batchSheets();
    const onStatus = vi.fn();
    render(
      workspace(
        { ...configured(WIDE), drawings: { sheets } },
        { onStatus, requestBodies: false }
      )
    );
    savePdf.mockClear();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Export all sheets PDF' })
    );
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(
        expect.stringMatching(/^Sheet 2: Front cannot be drawn/)
      )
    );
    expect(savePdf).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Cancel export' })).toBeNull();
  });

  it('stops all sheets when a sheet it has yet to prepare is removed (#2855 review)', async () => {
    const sheets = batchSheets();
    const onStatus = vi.fn();
    // Narrow is never answered: Sheet 2 waits for it, as it should.
    const requestDrawRow: Props['requestDrawRow'] = () =>
      new Promise<never>(() => {});
    const view = render(
      workspace(
        { ...configured(WIDE), drawings: { sheets } },
        { onStatus, requestDrawRow }
      )
    );
    await drawn(1);
    savePdf.mockClear();
    await userEvent.click(
      screen.getByRole('button', { name: 'Export all sheets PDF' })
    );
    await screen.findByText('Preparing sheet 2 of 2: Sheet 2');
    // A collaborator deletes Sheet 2: one sheet is left, and one page is
    // collected, but it is not the set the batch was asked for.
    view.rerender(
      workspace(
        { ...configured(WIDE), drawings: { sheets: [sheets[0]!] } },
        { onStatus, requestDrawRow }
      )
    );
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(
        'The drawing changed during export. Export all sheets again.'
      )
    );
    expect(savePdf).not.toHaveBeenCalled();
    expect(screen.queryByText('Saving drawing PDF…')).toBeNull();
  });

  it('checks and Auto-dimensions a pinned view from its own row (#2236)', async () => {
    // Wide is active; the sheet's only views draw Narrow.
    const base = twoFronts();
    const pinned = base.views[1]!;
    const sheet = fenced({
      ...base,
      source: { fingerprint: 'v1:any' },
      views: [pinned],
      annotations: []
    });
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const document = { ...configured(WIDE), drawings: { sheets: [sheet] } };
    const first = render(workspace(document, { onCommand }));
    await drawn(1);
    const missing = await screen.findByRole('list', {
      name: 'Missing dimensions'
    });
    const asked = within(missing)
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');
    // The face the Narrow plate has, never the active Wide plate's.
    expect(asked.some((text) => text.includes('x = 40'))).toBe(true);
    expect(asked.some((text) => text.includes('x = 70'))).toBe(false);
    const auto = screen.getByRole('button', { name: 'Auto-dimension' });
    await waitFor(() => expect(auto).toBeEnabled());
    await userEvent.click(auto);
    const preview = screen.getByRole('group', {
      name: 'Auto-dimension preview'
    });
    await userEvent.click(
      within(preview).getByRole('button', { name: 'Apply' })
    );
    const added = onCommand.mock.calls[0]![0].commands!.map(
      (entry) =>
        (entry as { payload: { annotation: DrawingAnnotation } }).payload
          .annotation
    );
    expect(added.length).toBeGreaterThan(0);
    first.unmount();
    // The applied sheet states 40, and exports 40, nowhere 70.
    render(
      workspace({
        ...document,
        drawings: { sheets: [{ ...sheet, annotations: added }] }
      })
    );
    const canvas = await drawn(1);
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    expect(
      within(canvas).queryByRole('button', { name: /dimension 70$/ })
    ).toBeNull();
    const texts = svgTexts(await exported('SVG'));
    expect(texts).toContain('40');
    expect(texts).not.toContain('70');
    expect(
      await screen.findByText(/Every size and position it reads is stated once/)
    ).toBeTruthy();
  });

  it('measures a pinned section while the active row suppresses its body (#2235)', async () => {
    // Bare is active and builds no plate; the Front draws Wide, and its
    // section inherits Wide.
    const base = twoFronts();
    const front: DrawingView = { ...base.views[0]!, configurationId: WIDE };
    const section: DrawingView = {
      viewId: 'dvw_section' as DrawingViewId,
      orientation: 'right',
      bodyIds: [bodyId],
      centerMm: { x: front.centerMm.x + 140, y: front.centerMm.y },
      hiddenLines: false,
      section: { sourceViewId: front.viewId, label: 'A', depth: -35 }
    };
    // The Wide plate's x <= 35 half, cut at x = 35.
    const whole = plate(70);
    const clip = (values: ArrayLike<number>) =>
      Array.from(values, (value, index) =>
        index % 3 === 0 ? Math.min(value, 35) : value
      );
    const half = {
      ...projectionBodyInput({
        ...whole,
        mesh: {
          ...whole.mesh,
          vertices: Float32Array.from(clip(whole.mesh.vertices))
        }
      })!,
      cutFaces: [4],
      edgeTopology: whole.topology!.edges.map((edge) => ({
        ...edge,
        points: clip(edge.points)
      }))
    };
    const requestSection = vi.fn(() => Promise.resolve({ [bodyId]: half }));
    // The cut edge across the plate's depth, (35,0,0)–(35,28,0).
    const depth: DrawingLinearDimension = {
      ...across(section.viewId, 'dann_cut'),
      from: { edge: { bodyId, hash: 201 }, anchor: 'first' },
      to: { edge: { bodyId, hash: 201 }, anchor: 'second' }
    };
    const sheet = fenced({
      ...base,
      source: { fingerprint: 'v1:any' },
      views: [front, section],
      annotations: [across(front.viewId, 'dann_front'), depth]
    });
    render(
      workspace(
        { ...configured(BARE), drawings: { sheets: [sheet] } },
        { requestSection }
      )
    );
    const canvas = await drawn(2);
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 28'
    });
    const texts = svgTexts(await exported('SVG'));
    expect(texts).toEqual(expect.arrayContaining(['70', '28']));
  });
});

/**
 * Review of #2426: what else a pinned view reads from its row (hole sizes),
 * what its cache key must cover (the feature order), a row the model cannot
 * take, a check run before a row's geometry is in, and how much of a row's
 * build is kept.
 */
describe('DrawingWorkspace: pinned rows read, key, fail and keep their own row', () => {
  beforeEach(() => {
    resetRetainedProjections();
    saved.length = 0;
  });
  afterEach(cleanup);

  /**
   * A plate drilled with one through hole of diameter `bore`: 10 in Wide,
   * 6 in Narrow. The plate is `60 + bore` wide, so a row's body is its own.
   */
  const holed = (() => {
    let document = setParameter(
      createProjectDocument('Drilled', toUserId('test')),
      { name: 'bore', expression: '10' }
    );
    document = addPrimitiveFeature(document, {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 70, height: 28, depth: 7 }
    });
    const drilled = holeBody(document, {
      name: 'Hole',
      targetBodyId: document.bodyOrder.at(-1)!,
      faceHash: 101,
      style: 'simple',
      diameter: 'bore',
      depthMode: 'through',
      position: { u: 0, v: 0 }
    });
    document = drilled.document;
    const column = {
      kind: 'parameter' as const,
      parameterId: listParameters(document)[0]!.parameterId
    };
    document = createConfigurations(document, { rowId: WIDE, name: 'Wide' });
    document = addConfigurationColumn(document, { column });
    document = addConfigurationRow(document, { rowId: NARROW, name: 'Narrow' });
    document = setConfigurationCell(document, {
      rowId: NARROW,
      column,
      value: '6'
    });
    return {
      document,
      column,
      bodyId: drilled.bodyId,
      holeId: listFeaturesInOrder(document).at(-1)!.featureId
    };
  })();

  /** What a row of `holed` builds: the plate with its bore, at its size. */
  const holedBodies: Build = (document) => {
    const bore = getParameterScope(document).scope.bore!;
    const base = plate(60 + bore);
    return {
      [holed.bodyId]: {
        ...base,
        bodyId: holed.bodyId,
        topology: {
          ...base.topology!,
          faces: [
            ...base.topology!.faces,
            {
              topologyId: 'f_bore',
              hash: 150,
              triangleStart: 0,
              triangleCount: 0,
              reference: {
                kind: 'face',
                producingFeatureId: holed.holeId,
                lineageName: 'hole.face.bore'
              } as never,
              geometry: {
                surfaceType: 'cylinder',
                area: Math.PI * bore * 7,
                center: { x: 20, y: 14, z: 3.5 },
                axisStart: { x: 20, y: 14, z: 0 },
                axisEnd: { x: 20, y: 14, z: 7 },
                radius: bore / 2
              }
            }
          ]
        }
      }
    };
  };

  const top = (id: string, row?: string): DrawingView => ({
    viewId: id as DrawingViewId,
    orientation: 'top',
    bodyIds: [holed.bodyId],
    centerMm: { x: row ? 280 : 120, y: 150 },
    hiddenLines: false,
    ...(row ? { configurationId: row } : {})
  });

  const holeTable = (viewId: DrawingViewId, id: string): DrawingAnnotation => ({
    annotationId: id as DrawingAnnotationId,
    kind: 'hole-table',
    viewId,
    placementMm: { x: -40, y: -60 }
  });

  /** A sheet of `views` of the drilled plate, each with its hole table. */
  const holeSheet = (
    document: ProjectDocument,
    views: DrawingView[]
  ): DrawingSheet =>
    fenced(
      {
        ...twoFronts(),
        source: {
          fingerprint: drawingSourceFingerprint(holedBodies(document), [
            holed.bodyId
          ])!
        },
        views,
        annotations: views.map((view, index) =>
          holeTable(view.viewId, `dann_holes_${index}`)
        )
      },
      document
    );

  it('sizes a pinned view’s hole table from its own row, not the active one', async () => {
    // Wide (Ø10) is active; the sheet's only view draws Narrow's Ø6 bore.
    const sheet = holeSheet(holed.document, [top('dview_narrow', NARROW)]);
    render(
      workspace(
        { ...holed.document, drawings: { sheets: [sheet] } },
        { build: holedBodies }
      )
    );
    await drawn(1);
    const svg = svgTexts(await exported('SVG'));
    expect(svg).toContain('Ø6 THRU');
    expect(svg).not.toContain('Ø10 THRU');
    const dxf = dxfTexts(await exported('DXF')).join('\n');
    expect(dxf).toMatch(/6 THRU/);
    expect(dxf).not.toMatch(/10 THRU/);
  });

  it('keeps a stale sheet’s hole sizes as each row drew them', async () => {
    const sheet = holeSheet(holed.document, [
      top('dview_wide'),
      top('dview_narrow', NARROW)
    ]);
    const first = render(
      workspace(
        { ...holed.document, drawings: { sheets: [sheet] } },
        { build: holedBodies }
      )
    );
    await drawn();
    expect(svgTexts(await exported('SVG'))).toEqual(
      expect.arrayContaining(['Ø10 THRU', 'Ø6 THRU'])
    );
    first.unmount();
    // Both rows are resized; the sheet is not updated.
    let edited = setConfigurationCell(holed.document, {
      rowId: WIDE,
      column: holed.column,
      value: '12'
    });
    edited = setConfigurationCell(edited, {
      rowId: NARROW,
      column: holed.column,
      value: '4'
    });
    render(
      workspace(
        { ...edited, drawings: { sheets: [sheet] } },
        { build: holedBodies }
      )
    );
    expect(screen.getByRole('status')).toHaveTextContent('Model changed');
    await drawn();
    const texts = svgTexts(await exported('SVG'));
    expect(texts).toEqual(expect.arrayContaining(['Ø10 THRU', 'Ø6 THRU']));
    expect(texts).not.toContain('Ø12 THRU');
    expect(texts).not.toContain('Ø4 THRU');
  });

  it('redraws a pinned-only sheet from a changed feature order once it is Updated', async () => {
    // Narrow builds 40 mm wide with feat_a first, 55 mm with feat_b first:
    // two steps whose order decides the result.
    const build: Build = (document) =>
      document.configurations!.activeRowId === NARROW
        ? { [bodyId]: plate(document.featureOrder[0] === 'feat_a' ? 40 : 55) }
        : rowBodies(document);
    const pinned = twoFronts().views[1]!;
    const ordered = (...featureOrder: string[]): ProjectDocument => ({
      ...configured(WIDE),
      featureOrder: featureOrder as FeatureId[]
    });
    const sheet = fenced(
      {
        ...twoFronts(),
        source: { fingerprint: 'v1:any' },
        views: [pinned],
        annotations: [across(pinned.viewId, 'dann_b')]
      },
      ordered('feat_a', 'feat_b')
    );
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const drawing = (document: ProjectDocument, drawn: DrawingSheet) =>
      workspace(
        { ...document, drawings: { sheets: [drawn] } },
        { build, onCommand }
      );
    const view = render(drawing(ordered('feat_a', 'feat_b'), sheet));
    const canvas = await drawn(1);
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    // The order changes what Narrow builds: the sheet is outdated, and
    // keeps (and exports) the drawing it made until it is Updated.
    const reordered = ordered('feat_b', 'feat_a');
    view.rerender(drawing(reordered, sheet));
    await screen.findByText('Model changed');
    await drawn(1);
    expect(
      within(canvas).getByRole('button', { name: 'Horizontal dimension 40' })
    ).toBeTruthy();
    const before = svgTexts(await exported('SVG'));
    expect(before).toContain('40');
    expect(before).not.toContain('55');
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    view.rerender(drawing(reordered, updatedSheet(sheet, onCommand)));
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 55'
    });
    await drawn(1);
    expect(screen.queryByText('Model changed')).toBeNull();
    const texts = svgTexts(await exported('SVG'));
    expect(texts).toContain('55');
    expect(texts).not.toContain('40');
  });

  it('reports a row the model cannot take on its own views, and draws the rest', async () => {
    // Narrow's width names a parameter the model no longer has.
    let document = setParameter(
      createProjectDocument('Bracket', toUserId('test')),
      { name: 'width', expression: '70' }
    );
    const column = {
      kind: 'parameter' as const,
      parameterId: listParameters(document)[0]!.parameterId
    };
    document = createConfigurations(document, { rowId: WIDE, name: 'Wide' });
    document = addConfigurationColumn(document, { column });
    document = addConfigurationRow(document, { rowId: NARROW, name: 'Narrow' });
    const set = document.configurations!;
    const broken: ProjectDocument = {
      ...document,
      bodyOrder: [bodyId],
      configurations: {
        ...set,
        rows: set.rows.map((row) =>
          row.id === NARROW
            ? {
                ...row,
                parameters: {
                  ...row.parameters,
                  [column.parameterId]: 'deleted_name * 2'
                }
              }
            : row
        )
      },
      drawings: { sheets: [twoFronts()] }
    };
    broken.drawings = { sheets: [fenced(twoFronts(), broken)] };
    render(workspace(broken));
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    // The active row's view is drawn and dimensioned as ever.
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    // The Narrow view says why it is not, in the configuration table's
    // words (#2463): the one row build could not apply its values.
    await within(canvas).findByText('Front · Narrow — Not built');
    expect(
      within(canvas)
        .getByText(
          /^Front · Narrow — Failed — Narrow: its values can't be applied — /
        )
        .tagName.toLowerCase()
    ).toBe('title');
    // Nor is a sheet whose export that holds back called up to date.
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    expect(
      within(canvas).queryByRole('button', { name: 'Horizontal dimension 40' })
    ).toBeNull();
  });

  it('leaves a pinned view unchecked until its row’s geometry is in', async () => {
    const pinned = twoFronts().views[1]!;
    const sheet = fenced({
      ...twoFronts(),
      source: { fingerprint: 'v1:any' },
      views: [pinned],
      annotations: []
    });
    let release!: () => void;
    const built = new Promise<void>((resolve) => {
      release = resolve;
    });
    render(
      workspace(
        { ...configured(WIDE), drawings: { sheets: [sheet] } },
        {
          requestBodies: (row) => built.then(() => ({ bodies: rowBodies(row) }))
        }
      )
    );
    // Narrow is still building: nothing of it has been read, so the sheet
    // is not called complete.
    const unread = await screen.findByRole('list', {
      name: 'Views not checked'
    });
    expect(unread).toHaveTextContent('Front: its configuration is still');
    expect(screen.queryByText(/Every size and position/)).toBeNull();
    await act(async () => {
      release();
      await built;
    });
    const missing = await screen.findByRole('list', {
      name: 'Missing dimensions'
    });
    expect(missing).toHaveTextContent('x = 40');
    expect(
      screen.queryByRole('list', { name: 'Views not checked' })
    ).toBeNull();
  });

  it('keeps only the bodies a row’s views draw', async () => {
    // The row's build answers with the whole model: a large part no view
    // of the sheet draws comes with it.
    const other = { ...plate(500), bodyId: 'body_other' as BodyId };
    render(
      workspace(
        { ...configured(WIDE), drawings: { sheets: [twoFronts()] } },
        {
          requestBodies: (row) =>
            Promise.resolve({
              bodies: { ...rowBodies(row), body_other: other }
            })
        }
      )
    );
    const canvas = await drawn();
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    const held = retainedRowBodyIds(project.projectId);
    expect(Object.values(held.cached)).toEqual([[bodyId]]);
    expect(held.kept.flatMap((drawing) => Object.values(drawing))).toEqual([
      [bodyId]
    ]);
  });

  it('lets a sheet off screen go past the budget, and builds its row again when shown', async () => {
    resetRetainedProjections({ inactiveRowBodiesBytes: 0 });
    // Bare is active; one sheet draws Narrow, the other Wide.
    const front = twoFronts().views[0]!;
    const sheetOf = (
      name: string,
      row: string,
      dimension: string
    ): DrawingSheet => {
      const view: DrawingView = {
        ...front,
        viewId: `dview_${row}` as DrawingViewId,
        configurationId: row
      };
      return fenced({
        ...twoFronts(),
        sheetId: `dsht_${row}` as DrawingSheetId,
        name,
        source: { fingerprint: 'v1:any' },
        views: [view],
        annotations: [across(view.viewId, dimension)]
      });
    };
    const requestBodies = vi.fn((row: ProjectDocument) =>
      Promise.resolve({ bodies: rowBodies(row) })
    );
    const builds = (row: string) =>
      requestBodies.mock.calls.filter(
        ([document]) => document.configurations!.activeRowId === row
      ).length;
    render(
      workspace(
        {
          ...configured(BARE),
          drawings: {
            sheets: [
              sheetOf('Sheet 1', NARROW, 'dann_n'),
              sheetOf('Sheet 2', WIDE, 'dann_w')
            ]
          }
        },
        { requestBodies }
      )
    );
    await within(await drawn(1)).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    expect(builds(NARROW)).toBe(1);
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    await within(await drawn(1, 'Sheet 2')).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    // Sheet 1 is off screen and over budget: neither the row cache nor a
    // kept drawing holds Narrow's bodies any more.
    await waitFor(() => {
      const held = retainedRowBodyIds(project.projectId);
      expect(Object.keys(held.cached)).toHaveLength(1);
      expect(held.kept).toHaveLength(1);
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 1' }));
    await within(await drawn(1)).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    expect(builds(NARROW)).toBe(2);
  });
});

/**
 * Re-check of #2426: a sheet is stale by what each row it draws builds,
 * whichever row is active; a row build that comes in late is counted
 * against the budget; a body no view draws any more is let go; and a view
 * whose row does not build its body is reported unchecked.
 */
describe('DrawingWorkspace: pinned rows stay fenced, bounded and reported', () => {
  beforeEach(() => {
    resetRetainedProjections();
    saved.length = 0;
  });
  afterEach(cleanup);

  const THIRD = 'row_third';

  /** A plate as wide as `width`: 70 in Wide, 40 in Narrow, 55 in Third. */
  const sized = (() => {
    let document = setParameter(
      createProjectDocument('Sized', toUserId('test')),
      { name: 'width', expression: '70' }
    );
    const column = {
      kind: 'parameter' as const,
      parameterId: listParameters(document)[0]!.parameterId
    };
    document = createConfigurations(document, { rowId: WIDE, name: 'Wide' });
    document = addConfigurationColumn(document, { column });
    for (const [rowId, name, value] of [
      [NARROW, 'Narrow', '40'],
      [THIRD, 'Third', '55']
    ] as const) {
      document = addConfigurationRow(document, { rowId, name });
      document = setConfigurationCell(document, { rowId, column, value });
    }
    return { document: { ...document, bodyOrder: [bodyId] }, column };
  })();

  const sizedBodies: Build = (document) => ({
    [bodyId]: plate(getParameterScope(document).scope.width!)
  });

  /** A Front on each of `rows` (the model's row for null), dimensioned. */
  const fronts = (...rows: (string | null)[]): DrawingSheet => {
    const base = twoFronts();
    const views = rows.map((row, index): DrawingView => ({
      ...base.views[0]!,
      viewId: `dvw_${row ?? 'model'}` as DrawingViewId,
      centerMm: { x: 120 + index * 160, y: 150 },
      ...(row ? { configurationId: row } : {})
    }));
    return fenced(
      {
        ...base,
        source: {
          fingerprint: drawingSourceFingerprint(sizedBodies(sized.document), [
            bodyId
          ])!
        },
        views,
        annotations: views.map((view, index) =>
          across(view.viewId, `dann_${index}`)
        )
      },
      sized.document
    );
  };

  const sizedWorkspace = (
    document: ProjectDocument,
    sheet: DrawingSheet,
    options: Parameters<typeof workspace>[1] = {}
  ) =>
    workspace(
      { ...document, drawings: { sheets: [sheet] } },
      { build: sizedBodies, ...options }
    );

  const dimension = (canvas: HTMLElement, value: number) =>
    within(canvas).queryByRole('button', {
      name: `Horizontal dimension ${value}`
    });

  /** Wide resized to 90 mm while it is active. */
  const resized = () =>
    setConfigurationCell(sized.document, {
      rowId: WIDE,
      column: sized.column,
      value: '90'
    });

  it('keeps a sheet stale when another row is made active, and exports it as drawn', async () => {
    // Drawn while Wide is active: one view on Wide, one on Narrow.
    const sheet = fronts(WIDE, NARROW);
    const first = render(sizedWorkspace(sized.document, sheet));
    const before = await drawn();
    await waitFor(() => expect(dimension(before, 70)).toBeTruthy());
    await waitFor(() => expect(dimension(before, 40)).toBeTruthy());
    expect(screen.queryByText('Model changed')).toBeNull();
    first.unmount();
    // Wide is resized: the sheet is stale.
    const second = render(sizedWorkspace(resized(), sheet));
    await screen.findByText('Model changed');
    second.unmount();
    // A third row is made active, so every view now draws another row. The
    // sheet is no more current than it was: it shows and exports the
    // drawing it made, never the resized Wide as if it had been Updated.
    const third = activateConfiguration(resized(), { rowId: THIRD });
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const view = render(sizedWorkspace(third, sheet, { onCommand }));
    await screen.findByText('Model changed');
    const canvas = await drawn();
    expect(dimension(canvas, 70)).toBeTruthy();
    expect(dimension(canvas, 40)).toBeTruthy();
    expect(dimension(canvas, 90)).toBeNull();
    const kept = svgTexts(await exported('SVG'));
    expect(kept).toEqual(expect.arrayContaining(['70', '40']));
    expect(kept).not.toContain('90');
    // Updated, it draws Wide as it is now.
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    view.rerender(
      sizedWorkspace(third, updatedSheet(sheet, onCommand), { onCommand })
    );
    await waitFor(() => expect(dimension(canvas, 90)).toBeTruthy());
    await drawn();
    expect(screen.queryByText('Model changed')).toBeNull();
    const texts = svgTexts(await exported('SVG'));
    expect(texts).toEqual(expect.arrayContaining(['90', '40']));
    expect(texts).not.toContain('70');
  });

  it('draws nothing of a stale sheet’s rows once its kept drawing is gone', async () => {
    const sheet = fronts(WIDE, NARROW);
    const first = render(sizedWorkspace(sized.document, sheet));
    await drawn();
    first.unmount();
    // The kept drawing is evicted (a reload does the same).
    resetRetainedProjections();
    const requestBodies = vi.fn((row: ProjectDocument) =>
      Promise.resolve({ bodies: sizedBodies(row) })
    );
    render(
      sizedWorkspace(
        activateConfiguration(resized(), { rowId: THIRD }),
        sheet,
        {
          requestBodies
        }
      )
    );
    await screen.findByText('Model changed');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    // The current rows are built, to check them (#2439), but nothing is
    // drawn from them until an Update.
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    expect(dimension(canvas, 90)).toBeNull();
    expect(
      canvas.querySelectorAll('.drawing-view.is-placeholder')
    ).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
  });

  it('is stale once a row it draws is edited, though the model’s bodies are as drawn', async () => {
    // Wide is active and stays as it is; only Narrow's cell changes.
    const sheet = fronts(null, NARROW);
    const first = render(sizedWorkspace(sized.document, sheet));
    const before = await drawn();
    await waitFor(() => expect(dimension(before, 40)).toBeTruthy());
    first.unmount();
    const edited = setConfigurationCell(sized.document, {
      rowId: NARROW,
      column: sized.column,
      value: '45'
    });
    render(sizedWorkspace(edited, sheet));
    await screen.findByText('Model changed');
    const canvas = await drawn();
    expect(dimension(canvas, 40)).toBeTruthy();
    expect(dimension(canvas, 45)).toBeNull();
    const texts = svgTexts(await exported('SVG'));
    expect(texts).toContain('40');
    expect(texts).not.toContain('45');
  });

  it('stays current through a row switch that changes nothing it draws', async () => {
    // Every view draws Narrow; the model goes from Wide to Third.
    const sheet = fronts(NARROW);
    const view = render(sizedWorkspace(sized.document, sheet));
    const canvas = await drawn(1);
    await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
    view.rerender(
      sizedWorkspace(
        activateConfiguration(sized.document, { rowId: THIRD }),
        sheet
      )
    );
    await drawn(1);
    await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
    expect(screen.queryByText('Model changed')).toBeNull();
    // Renaming a row, or editing one the sheet does not draw, keeps it too.
    const other = setConfigurationCell(sized.document, {
      rowId: THIRD,
      column: sized.column,
      value: '60'
    });
    view.rerender(sizedWorkspace(other, sheet));
    await drawn(1);
    expect(screen.queryByText('Model changed')).toBeNull();
  });

  it('keeps a sheet whose every view is pinned current when the model switches rows, one of them the active one (#2435)', async () => {
    // Drawn while Wide is active: one view pinned to Wide, one to Narrow.
    const sheet = fronts(WIDE, NARROW);
    const view = render(sizedWorkspace(sized.document, sheet));
    const canvas = await drawn();
    await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
    await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
    expect(screen.queryByText('Model changed')).toBeNull();
    // Each view's outline, as projected: Wide's is 30 mm wider at 1:1.
    const outlines = () =>
      [...canvas.querySelectorAll('.drawing-view-hit')].map((hit) =>
        Number(hit.getAttribute('width'))
      );
    const [wide, narrow] = outlines();
    expect(wide! - narrow!).toBeCloseTo(30, 3);
    // Narrow, then a row no view draws, then Wide again is made active:
    // every view still draws the row it is pinned to, as it was drawn,
    // never the outline the other view drew from the active build.
    for (const rowId of [NARROW, THIRD, WIDE]) {
      view.rerender(
        sizedWorkspace(activateConfiguration(sized.document, { rowId }), sheet)
      );
      await drawn();
      await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      await waitFor(() => expect(outlines()).toEqual([wide, narrow]));
      expect(screen.queryByText('Model changed')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
      const texts = svgTexts(await exported('SVG'));
      expect(texts).toEqual(expect.arrayContaining(['70', '40']));
    }
  });

  it('keeps a fully pinned sheet’s drawing from before an Update through a row switch, for an Undo (#2435)', async () => {
    const sheet = fronts(WIDE, NARROW);
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const view = render(sizedWorkspace(sized.document, sheet, { onCommand }));
    const canvas = await drawn();
    await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
    // Narrow is widened and the sheet Updated to it.
    const edited = setConfigurationCell(sized.document, {
      rowId: NARROW,
      column: sized.column,
      value: '45'
    });
    view.rerender(sizedWorkspace(edited, sheet, { onCommand }));
    await screen.findByText('Model changed');
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    const updated = updatedSheet(sheet, onCommand);
    view.rerender(sizedWorkspace(edited, updated, { onCommand }));
    await waitFor(() => expect(dimension(canvas, 45)).toBeTruthy());
    await drawn();
    expect(screen.queryByText('Model changed')).toBeNull();
    // Narrow is made active: the Updated sheet is drawn again, from the
    // other active build, under the same saved fence.
    view.rerender(
      sizedWorkspace(
        activateConfiguration(edited, { rowId: NARROW }),
        updated,
        { onCommand }
      )
    );
    await drawn();
    await waitFor(() => expect(dimension(canvas, 45)).toBeTruthy());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeEnabled()
    );
    expect(screen.queryByText('Model changed')).toBeNull();
    // Both undone: the sheet is stale again, and still shows and exports
    // the drawing it had before the Update.
    view.rerender(sizedWorkspace(edited, sheet, { onCommand }));
    await screen.findByText('Model changed');
    const kept = await drawn();
    await waitFor(() => expect(dimension(kept, 40)).toBeTruthy());
    expect(dimension(kept, 45)).toBeNull();
    const texts = svgTexts(await exported('SVG'));
    expect(texts).toEqual(expect.arrayContaining(['70', '40']));
    expect(texts).not.toContain('45');
  });

  it('keeps what a fully pinned sheet drew under one active row through a switch away and back (#2435)', async () => {
    const sheet = fronts(WIDE, NARROW);
    const toggled: DrawingSheet = {
      ...sheet,
      views: sheet.views.map((entry, index) =>
        index === 0 ? { ...entry, hiddenLines: !entry.hiddenLines } : entry
      )
    };
    const view = render(sizedWorkspace(sized.document, sheet));
    const canvas = await drawn();
    await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
    // The Wide view's hidden lines are toggled, drawn, with Wide active;
    // then Narrow and Wide again are made active, each drawn.
    for (const rowId of [WIDE, NARROW, WIDE]) {
      view.rerender(
        sizedWorkspace(
          activateConfiguration(sized.document, { rowId }),
          toggled
        )
      );
      await drawn();
      await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Export SVG' })).toBeEnabled()
      );
    }
    // Narrow is edited, so the sheet is stale, and the toggle undone: its
    // kept drawing still has the Wide view as first drawn.
    const edited = setConfigurationCell(sized.document, {
      rowId: NARROW,
      column: sized.column,
      value: '45'
    });
    view.rerender(sizedWorkspace(edited, sheet));
    await screen.findByText('Model changed');
    const kept = await drawn();
    await waitFor(() => expect(dimension(kept, 40)).toBeTruthy());
    expect(dimension(kept, 70)).toBeTruthy();
    const texts = svgTexts(await exported('SVG'));
    expect(texts).toEqual(expect.arrayContaining(['70', '40']));
    expect(texts).not.toContain('45');
  });

  it('marks a sheet whose every view is pinned stale once the active row it draws is edited (#2435)', async () => {
    const sheet = fronts(WIDE, NARROW);
    const narrow = activateConfiguration(sized.document, { rowId: NARROW });
    const view = render(sizedWorkspace(narrow, sheet));
    const canvas = await drawn();
    await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
    expect(screen.queryByText('Model changed')).toBeNull();
    // Narrow is active and one view is pinned to it: editing its width
    // changes what that view draws.
    view.rerender(
      sizedWorkspace(
        setConfigurationCell(narrow, {
          rowId: NARROW,
          column: sized.column,
          value: '45'
        }),
        sheet
      )
    );
    await screen.findByText('Model changed');
  });

  it('marks a sheet with a view on the model’s row stale when another row is made active (#2435)', async () => {
    // One view draws whichever row is active; the other is pinned to Narrow.
    const sheet = fronts(null, NARROW);
    const view = render(sizedWorkspace(sized.document, sheet));
    const canvas = await drawn();
    await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
    expect(screen.queryByText('Model changed')).toBeNull();
    view.rerender(
      sizedWorkspace(
        activateConfiguration(sized.document, { rowId: THIRD }),
        sheet
      )
    );
    await screen.findByText('Model changed');
  });

  it('asks for an Update of a sheet saved without its rows’ content', async () => {
    // As saved before sheets were fenced to their rows: what Narrow built
    // when it was drawn is unknown, so it is not called current.
    const sheet: DrawingSheet = {
      ...fronts(NARROW),
      source: { fingerprint: 'v1:any' }
    };
    const requestBodies = vi.fn((row: ProjectDocument) =>
      Promise.resolve({ bodies: sizedBodies(row) })
    );
    render(sizedWorkspace(sized.document, sheet, { requestBodies }));
    await screen.findByText('Model changed');
    // Its row is built, to check it (#2439), and builds: the Update stays.
    await waitFor(() => expect(requestBodies).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
  });

  /**
   * Each row's build, with Narrow's plate standing in for its third bore
   * while `fails` says the bore fails there (#2382).
   */
  const boreFailsInNarrow =
    (fails: () => boolean = () => true): RowBodiesRequest =>
    (row) =>
      Promise.resolve({
        bodies: sizedBodies(row),
        ...(row.configurations!.activeRowId === NARROW && fails()
          ? { failedBodies: new Map([[bodyId, { featureName: 'Bore 3' }]]) }
          : {})
      });
  const narrowFailure = (then: string) =>
    `“Bore 3” failed to rebuild in the configuration “Narrow”, so Plate is not the design there and this sheet would not show it. Fix or suppress the failed feature, or change that configuration’s values, then ${then}.`;

  it('never marks current, exports or keeps a sheet whose pinned row’s feature failed (#2382)', async () => {
    // Wide is active and builds; the view pinned to Narrow draws a row
    // whose third bore fails, so its plate is the bore's unfinished input.
    const sheet = fronts(null, NARROW);
    const first = render(
      sizedWorkspace(sized.document, sheet, {
        requestBodies: boreFailsInNarrow()
      })
    );
    await drawn();
    const svg = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Export SVG'
    });
    await waitFor(() => expect(svg.title).toBe(narrowFailure('export')));
    expect(svg.disabled).toBe(true);
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    expect(screen.getByText(narrowFailure('export'))).toBeTruthy();
    first.unmount();
    // Not kept either: once the model moves on there is no drawing of the
    // failed row to fall back on and export as the earlier design.
    render(
      sizedWorkspace(resized(), sheet, { requestBodies: boreFailsInNarrow() })
    );
    await screen.findByText('Model changed');
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    expect(
      canvas.querySelectorAll('.drawing-view.is-placeholder')
    ).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
  });

  it('holds the same sheet to nothing once the pinned row builds (#2382)', async () => {
    render(
      sizedWorkspace(sized.document, fronts(null, NARROW), {
        requestBodies: boreFailsInNarrow(() => false)
      })
    );
    await drawn();
    await screen.findByText('Drawing up to date');
    expect(
      screen.getByRole('button', { name: 'Export SVG' })
    ).not.toBeDisabled();
  });

  it('holds a sheet back for a pinned row’s feature that failed with no body (#2382)', async () => {
    // A revolve swept through no angle fails in Narrow and leaves nothing
    // standing in for it on a view: the row is still not the design.
    const revolveFailsInNarrow: RowBodiesRequest = (row) =>
      Promise.resolve({
        bodies: sizedBodies(row),
        ...(row.configurations!.activeRowId === NARROW
          ? { failedFeatures: ['Revolve 1'] }
          : {})
      });
    const reason = (then: string) =>
      `The configuration “Narrow” cannot be built, so this sheet would not show it: “Revolve 1” failed to rebuild. Change that configuration’s values, then ${then}.`;
    const sheet = fronts(null, NARROW);
    const first = render(
      sizedWorkspace(sized.document, sheet, {
        requestBodies: revolveFailsInNarrow
      })
    );
    await drawn();
    const svg = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Export SVG'
    });
    await waitFor(() => expect(svg.title).toBe(reason('export')));
    expect(svg.disabled).toBe(true);
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    first.unmount();
    // An out-of-date sheet names it and offers no Update (#2439), so no
    // fence is saved.
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const edited = setConfigurationCell(sized.document, {
      rowId: NARROW,
      column: sized.column,
      value: '45'
    });
    render(
      sizedWorkspace(edited, sheet, {
        onCommand,
        requestBodies: revolveFailsInNarrow
      })
    );
    await screen.findByText(reason('Update the sheet to export it'));
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(onCommand).not.toHaveBeenCalled();
    expect(screen.queryByText('Drawing up to date')).toBeNull();
  });

  it('holds a view pinned to the active row back for a failure with no body, as it would any other row (#2382)', async () => {
    // A revolve swept through no angle fails in Narrow and leaves no body.
    const revolveFailsInNarrow: RowBodiesRequest = (row) =>
      Promise.resolve({
        bodies: sizedBodies(row),
        ...(row.configurations!.activeRowId === NARROW
          ? { failedFeatures: ['Revolve 1'] }
          : {})
      });
    const sheet = fronts(NARROW);
    // Wide active: the view's row is built on its own, and held back.
    const first = render(
      sizedWorkspace(sized.document, sheet, {
        requestBodies: revolveFailsInNarrow
      })
    );
    await drawn(1);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled()
    );
    first.unmount();
    // Narrow made active: the view draws the active build, whose revolve
    // fails the same way. The sheet is held back just the same.
    const narrow = activateConfiguration(sized.document, { rowId: NARROW });
    const reason = (then: string) =>
      `“Revolve 1” failed to rebuild, so this sheet would not show the design. Fix or suppress the failed feature in History, then ${then}.`;
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const second = render(
      sizedWorkspace(narrow, sheet, {
        onCommand,
        requestBodies: revolveFailsInNarrow,
        failedFeatures: ['Revolve 1']
      })
    );
    // Known as soon as the model is: the sheet names it, and offers no
    // Update that would fence it to that build. Its view still draws the
    // row it is pinned to, unchanged, so it is not out of date (#2435).
    await drawn(1);
    const held = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Export SVG'
    });
    await waitFor(() => expect(held.title).toBe(reason('export')));
    expect(held.disabled).toBe(true);
    expect(screen.queryByText('Model changed')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    expect(onCommand).not.toHaveBeenCalled();
    second.unmount();
    // And a sheet drawn from it is not exported.
    const current = fenced(
      {
        ...sheet,
        source: {
          fingerprint: drawingSourceFingerprint(sizedBodies(narrow), [bodyId])!
        }
      },
      narrow
    );
    render(
      sizedWorkspace(narrow, current, {
        requestBodies: revolveFailsInNarrow,
        failedFeatures: ['Revolve 1']
      })
    );
    await drawn(1);
    const svg = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Export SVG'
    });
    await waitFor(() => expect(svg.title).toBe(reason('export')));
    expect(svg.disabled).toBe(true);
    expect(screen.queryByText('Drawing up to date')).toBeNull();
  });

  it('holds a sheet with no view on the active row to none of its failures (#2439)', async () => {
    // Every view draws Narrow, which builds; Wide is active and a feature
    // fails there. The sheet draws nothing of Wide's build.
    const sheet = fronts(NARROW);
    const first = render(
      sizedWorkspace(sized.document, sheet, { failedFeatures: ['Edge bore'] })
    );
    await drawn(1);
    await screen.findByText('Drawing up to date');
    expect(
      screen.getByRole('button', { name: 'Export SVG' })
    ).not.toBeDisabled();
    expect(screen.queryByText(/Edge bore/)).toBeNull();
    first.unmount();
    // Out of date, it is offered its Update, which saves.
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const edited = setConfigurationCell(sized.document, {
      rowId: NARROW,
      column: sized.column,
      value: '45'
    });
    render(
      sizedWorkspace(edited, sheet, {
        onCommand,
        failedFeatures: ['Edge bore']
      })
    );
    await screen.findByText('Model changed');
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Edge bore/)).toBeNull();
  });

  it('names a pinned row’s failure on an out-of-date sheet, and offers no Update (#2439)', async () => {
    // Wide is active and builds; the sheet is out of date and the view
    // pinned to Narrow draws a row whose bore fails: held back at once, as
    // it would be with Narrow active.
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    render(
      sizedWorkspace(resized(), fronts(null, NARROW), {
        onCommand,
        requestBodies: boreFailsInNarrow()
      })
    );
    await screen.findByText(narrowFailure('Update the sheet to export it'));
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it('never lets an export’s substitution of a failed row offer the Update (#2463, review P2)', async () => {
    // Out of date, with the view pinned to Narrow, whose bore fails: the
    // export is refused, and offers to draw Narrow's views from Wide.
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    render(
      sizedWorkspace(resized(), fronts(null, NARROW), {
        onCommand,
        requestBodies: boreFailsInNarrow()
      })
    );
    await screen.findByText(narrowFailure('Update the sheet to export it'));
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Export using the active configuration…'
      })
    );
    const offer = screen.getByRole('dialog', {
      name: 'Drawing export refused'
    });
    await userEvent.click(within(offer).getByRole('checkbox'));
    await userEvent.click(
      within(offer).getByRole('button', { name: /^Draw with “/ })
    );
    // The sheet now holds the substitution for its next export.
    await waitFor(() =>
      expect(
        document.querySelector('.drawing-banner.is-substituting')
      ).not.toBeNull()
    );
    // The choice is the export's alone: Update still reads Narrow as it
    // is, so none is offered, nothing is saved, and the sheet is not
    // called up to date.
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it('refuses the Update that would fence a sheet to a pinned row’s failed feature (#2382)', async () => {
    const sheet = fronts(null, NARROW);
    const first = render(sizedWorkspace(sized.document, sheet));
    const before = await drawn();
    await waitFor(() => expect(dimension(before, 40)).toBeTruthy());
    first.unmount();
    // Narrow is edited while Wide stays active, and its bore now fails.
    const edit = (value: string) =>
      setConfigurationCell(sized.document, {
        rowId: NARROW,
        column: sized.column,
        value
      });
    let fails = true;
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const onStatus = vi.fn<Props['onStatus']>();
    const options = {
      onCommand,
      onStatus,
      requestBodies: vi.fn(boreFailsInNarrow(() => fails))
    };
    const view = render(sizedWorkspace(edit('45'), sheet, options));
    // The row is built as soon as the sheet is out of date (#2439): it
    // names the failure, and offers no Update that would fence it.
    await screen.findByText(narrowFailure('Update the sheet to export it'), {
      exact: false
    });
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(onCommand).not.toHaveBeenCalled();
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    // The drawing of the row as it last built still exports, as drawn.
    const kept = svgTexts(await exported('SVG'));
    expect(kept).toContain('40');
    expect(kept).not.toContain('45');
    // Once the row builds, the Update is offered again and saves.
    fails = false;
    view.rerender(sizedWorkspace(edit('46'), sheet, options));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Update' })
    );
    await waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    view.rerender(
      sizedWorkspace(edit('46'), updatedSheet(sheet, onCommand), options)
    );
    const canvas = await drawn();
    await waitFor(() => expect(dimension(canvas, 46)).toBeTruthy());
    await screen.findByText('Drawing up to date');
    // Each row was built once: the Update's check is the build it draws.
    expect(
      options.requestBodies.mock.calls.filter(
        ([row]) => getParameterScope(row).scope.width === 46
      )
    ).toHaveLength(1);
  });

  it('fences a current sheet to the row a view is moved to, in the same step', async () => {
    // One Front on the model's row; it is set to draw Narrow.
    const sheet = fronts(null);
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const requestBodies = vi.fn((row: ProjectDocument) =>
      Promise.resolve({ bodies: sizedBodies(row) })
    );
    const options = { onCommand, requestBodies };
    const view = render(sizedWorkspace(sized.document, sheet, options));
    const canvas = await drawn(1);
    await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front view' })
    );
    await userEvent.selectOptions(
      screen.getByLabelText('Configuration'),
      NARROW
    );
    // Saved once Narrow has built, not before.
    await waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    // One undoable step: the view's row, and the sheet's fence with it.
    const [edit, rebind] = onCommand.mock.calls
      .at(-1)![0]
      .commands!.map((entry) => entry.payload) as [
      { viewId: DrawingViewId; configurationId: string },
      { source: DrawingSheet['source'] }
    ];
    expect(edit).toMatchObject({
      viewId: sheet.views[0]!.viewId,
      configurationId: NARROW
    });
    const pinned: DrawingSheet = {
      ...sheet,
      source: rebind.source,
      views: [{ ...sheet.views[0]!, configurationId: NARROW }]
    };
    expect(pinned.source.fingerprint).toBe(
      fenced(pinned, sized.document).source.fingerprint
    );
    expect(pinned.source.fingerprint).not.toBe(sheet.source.fingerprint);
    // Still current, and drawn from Narrow.
    view.rerender(sizedWorkspace(sized.document, pinned, options));
    await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
    expect(screen.queryByText('Model changed')).toBeNull();
    // Narrow was built once: the check before the fence is the build drawn.
    expect(requestBodies).toHaveBeenCalledTimes(1);
    // An edit to Narrow now leaves it stale, as drawn.
    const edited = setConfigurationCell(sized.document, {
      rowId: NARROW,
      column: sized.column,
      value: '45'
    });
    view.rerender(sizedWorkspace(edited, pinned, options));
    await screen.findByText('Model changed');
    expect(dimension(canvas, 40)).toBeTruthy();
    expect(dimension(canvas, 45)).toBeNull();
  });

  /** `sized` with Narrow's width naming a parameter the model has not got. */
  const narrowUnbuildable = (): ProjectDocument => {
    const set = sized.document.configurations!;
    return {
      ...sized.document,
      configurations: {
        ...set,
        rows: set.rows.map((row) =>
          row.id === NARROW
            ? {
                ...row,
                parameters: {
                  ...row.parameters,
                  [sized.column.parameterId]: 'deleted_name * 2'
                }
              }
            : row
        )
      }
    };
  };
  const narrowUnbuildableReason = (then: string) =>
    new RegExp(
      `^The configuration “Narrow” cannot be built, so this sheet would not show it: .*deleted_name.*\\. Change that configuration’s values, then ${then}\\.$`
    );
  const statusWith = (
    onStatus: { mock: { calls: Parameters<Props['onStatus']>[] } },
    reason: RegExp
  ) => onStatus.mock.calls.some(([message]) => reason.test(message));

  it('refuses the Update that would fence a sheet to a row the model cannot take', async () => {
    const sheet = fronts(null, NARROW);
    const first = render(sizedWorkspace(sized.document, sheet));
    const before = await drawn();
    await waitFor(() => expect(dimension(before, 40)).toBeTruthy());
    first.unmount();
    // Narrow's width now names a parameter the model no longer has, while
    // Wide stays active and builds as it did.
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const onStatus = vi.fn<Props['onStatus']>();
    const options = { onCommand, onStatus };
    const view = render(sizedWorkspace(narrowUnbuildable(), sheet, options));
    // Known as soon as the sheet is out of date (#2439), with no Update.
    const reason = narrowUnbuildableReason('Update the sheet to export it');
    await screen.findByText(
      (text) =>
        reason.test(
          text.replace(/ Export uses the sheet as last drawn\.$/, '')
        ),
      { selector: 'p, span, div' }
    );
    // No fence is saved: the sheet stays as it was last verified, and its
    // drawing of the row as it last built still exports, as drawn.
    expect(onCommand).not.toHaveBeenCalled();
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(svgTexts(await exported('SVG'))).toContain('40');
    // Once the row can be built, the Update is offered again and saves.
    const mended = setConfigurationCell(sized.document, {
      rowId: NARROW,
      column: sized.column,
      value: '46'
    });
    view.rerender(sizedWorkspace(mended, sheet, options));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Update' })
    );
    await waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    updatedSheet(sheet, onCommand);
  });

  it('refuses to move a current view to a row whose feature fails, and keeps the sheet as it is', async () => {
    const sheet = fronts(null);
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const onStatus = vi.fn<Props['onStatus']>();
    render(
      sizedWorkspace(sized.document, sheet, {
        onCommand,
        onStatus,
        requestBodies: boreFailsInNarrow()
      })
    );
    const canvas = await drawn(1);
    await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
    await screen.findByText('Drawing up to date');
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front view' })
    );
    await userEvent.selectOptions(
      screen.getByLabelText('Configuration'),
      NARROW
    );
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(
        narrowFailure('draw the view from it'),
        { tone: 'warning' }
      )
    );
    // Neither the view's row nor a fence to its failed build is saved: the
    // sheet is still the verified drawing of the model, and still exports.
    expect(onCommand).not.toHaveBeenCalled();
    expect(screen.getByText('Drawing up to date')).toBeTruthy();
    expect(dimension(canvas, 70)).toBeTruthy();
    expect(svgTexts(await exported('SVG'))).toContain('70');
  });

  it('refuses to move a current view to a row the model cannot take', async () => {
    const sheet = fronts(null);
    const onCommand = vi.fn<Props['onCommand']>(() => true);
    const onStatus = vi.fn<Props['onStatus']>();
    const requestBodies = vi.fn((row: ProjectDocument) =>
      Promise.resolve({ bodies: sizedBodies(row) })
    );
    render(
      sizedWorkspace(narrowUnbuildable(), sheet, {
        onCommand,
        onStatus,
        requestBodies
      })
    );
    const canvas = await drawn(1);
    await screen.findByText('Drawing up to date');
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front view' })
    );
    await userEvent.selectOptions(
      screen.getByLabelText('Configuration'),
      NARROW
    );
    const reason = narrowUnbuildableReason('draw the view from it');
    await waitFor(() => expect(statusWith(onStatus, reason)).toBe(true));
    expect(onCommand).not.toHaveBeenCalled();
    expect(requestBodies).not.toHaveBeenCalled();
    expect(screen.getByText('Drawing up to date')).toBeTruthy();
  });

  it('counts a row build that comes in after its sheet left the screen', async () => {
    resetRetainedProjections({ inactiveRowBodiesBytes: 0 });
    // Bare is active; Sheet 1 draws Narrow, Sheet 2 Wide.
    const front = twoFronts().views[0]!;
    const sheetOf = (name: string, row: string): DrawingSheet => {
      const view: DrawingView = {
        ...front,
        viewId: `dview_${row}` as DrawingViewId,
        configurationId: row
      };
      return fenced({
        ...twoFronts(),
        sheetId: `dsht_${row}` as DrawingSheetId,
        name,
        source: { fingerprint: 'v1:any' },
        views: [view],
        annotations: [across(view.viewId, `dann_${row}`)]
      });
    };
    // Narrow's build is slow: it answers only once released.
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requestBodies = vi.fn((row: ProjectDocument) =>
      row.configurations!.activeRowId === NARROW
        ? slow.then(() => ({ bodies: rowBodies(row) }))
        : Promise.resolve({ bodies: rowBodies(row) })
    );
    render(
      workspace(
        {
          ...configured(BARE),
          drawings: {
            sheets: [sheetOf('Sheet 1', NARROW), sheetOf('Sheet 2', WIDE)]
          }
        },
        { requestBodies }
      )
    );
    await waitFor(() => expect(requestBodies).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    await within(await drawn(1, 'Sheet 2')).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    // Sheet 1 is off screen when its row's build arrives: over the budget,
    // it is not kept.
    await act(async () => {
      release();
      await slow;
    });
    await waitFor(() => {
      const held = Object.keys(retainedRowBodyIds(project.projectId).cached);
      expect(held).toHaveLength(1);
      expect(held[0]).toContain(WIDE);
    });
  });

  it('lets go of a body once no view of its row draws it', async () => {
    const otherId = 'body_other' as BodyId;
    const build: Build = (document) => {
      const bodies = rowBodies(document);
      return bodies[bodyId]
        ? { ...bodies, [otherId]: { ...plate(30), bodyId: otherId } }
        : bodies;
    };
    // Two views on Narrow: one draws the plate, the other the second body.
    const plateView = twoFronts().views[1]!;
    const otherView: DrawingView = {
      ...plateView,
      viewId: 'dview_other' as DrawingViewId,
      centerMm: { x: 120, y: 150 },
      bodyIds: [otherId]
    };
    const base = twoFronts();
    const sheetOf = (views: DrawingView[]): DrawingSheet =>
      fenced({
        ...base,
        source: { fingerprint: 'v1:any' },
        views,
        annotations: []
      });
    const drawing = (views: DrawingView[]) =>
      workspace(
        { ...configured(WIDE), drawings: { sheets: [sheetOf(views)] } },
        { build }
      );
    const held = () => retainedRowBodyIds(project.projectId);
    const view = render(drawing([plateView, otherView]));
    await drawn(2);
    await waitFor(() =>
      expect(Object.values(held().cached)).toEqual([[otherId, bodyId].sort()])
    );
    // The view of the second body is deleted: its mesh and topology go.
    view.rerender(drawing([plateView]));
    await drawn(1);
    await waitFor(() => {
      expect(Object.values(held().cached)).toEqual([[bodyId]]);
      expect(held().kept.flatMap((kept) => Object.values(kept))).toEqual([
        [bodyId]
      ]);
    });
  });

  it('lists a view whose row does not build its body as not checked', async () => {
    // Wide is active; the sheet's only view draws Bare, which builds no
    // plate: the row is in, and there is nothing in it to check.
    const pinned: DrawingView = {
      ...twoFronts().views[1]!,
      configurationId: BARE
    };
    const sheet = fenced({
      ...twoFronts(),
      source: { fingerprint: 'v1:any' },
      views: [pinned],
      annotations: []
    });
    render(workspace({ ...configured(WIDE), drawings: { sheets: [sheet] } }));
    // Said once the row is in (until then it is "still being built").
    await waitFor(() =>
      expect(
        screen.getByRole('list', { name: 'Views not checked' })
      ).toHaveTextContent('Front: its configuration does not build Plate')
    );
    expect(screen.queryByText(/Every size and position/)).toBeNull();
  });
  it('weighs nothing of a stale sheet’s row until it is Updated (#2463)', async () => {
    // Drawn with Narrow at 40 mm; Narrow is then made 55 mm. The sheet
    // still shows the 40 mm plate, so the 55 mm build is not weighed.
    const sheet = fronts(null, NARROW);
    const first = render(sizedWorkspace(sized.document, sheet));
    await drawn();
    first.unmount();
    const edited = setConfigurationCell(sized.document, {
      rowId: NARROW,
      column: sized.column,
      value: '55'
    });
    render(sizedWorkspace(edited, sheet));
    await screen.findByText('Model changed');
    const canvas = await drawn();
    expect(dimension(canvas, 40)).toBeTruthy();
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front · Narrow view' })
    );
    const readout = await screen.findByRole('group', {
      name: 'Mass properties · Narrow'
    });
    expect(readout).toHaveTextContent(
      'Update the sheet to measure Narrow as the model now stands.'
    );
    expect(within(readout).queryByText('volume')).toBeNull();
  });

  it('weighs a stand-in body the view draws from the row’s one answer, and says it is one (#2463)', async () => {
    // Narrow's third bore fails: its plate is the bore's unfinished input,
    // drawn under the bore's body, as Assemble draws it. So it is weighed,
    // in the same answer the view is drawn from, and said to be a stand-in.
    render(
      sizedWorkspace(sized.document, fronts(null, NARROW), {
        requestBodies: boreFailsInNarrow()
      })
    );
    const canvas = await drawn();
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front · Narrow view' })
    );
    const readout = await screen.findByRole('group', {
      name: 'Mass properties · Narrow'
    });
    await within(readout).findByText('volume');
    expect(readout).toHaveTextContent(
      "Stand-in: Bore 3 doesn't build in this configuration, so this is its unfinished input, as drawn."
    );
    expect(readout).toHaveTextContent('volume7840 mm³');
  });

  it('weighs a row’s bodies by their own material in the document (F02)', async () => {
    const document: ProjectDocument = {
      ...sized.document,
      bodyMaterials: { [bodyId]: { kind: 'preset', presetId: 'steel' } }
    };
    render(
      sizedWorkspace(document, fronts(null, NARROW), {
        requestBodies: boreFailsInNarrow()
      })
    );
    const canvas = await drawn();
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front · Narrow view' })
    );
    const readout = await screen.findByRole('group', {
      name: 'Mass properties · Narrow'
    });
    await within(readout).findByText('volume');
    // 7840 mm³ at 7850 kg/m³.
    expect(readout).toHaveTextContent('materialSteel · 7850 kg/m³');
    expect(readout).toHaveTextContent('mass61.544 g');
  });

  it('weighs by a remembered material only while the document holds none (F02)', async () => {
    window.localStorage.setItem(
      'openzcad-mass-density:v1',
      JSON.stringify({
        version: 1,
        selections: {
          [sized.document.projectId]: { kind: 'preset', presetId: 'steel' }
        }
      })
    );
    const weighed = async (document: ProjectDocument) => {
      const view = render(
        sizedWorkspace(document, fronts(null, NARROW), {
          requestBodies: boreFailsInNarrow()
        })
      );
      const canvas = await drawn();
      await userEvent.click(
        within(canvas).getByRole('button', { name: 'Front · Narrow view' })
      );
      const readout = await screen.findByRole('group', {
        name: 'Mass properties · Narrow'
      });
      await within(readout).findByText('volume');
      const text = readout.textContent;
      view.unmount();
      return text;
    };
    try {
      expect(await weighed(sized.document)).toContain('materialSteel');
      expect(
        await weighed({
          ...sized.document,
          bodyMaterials: {
            ['body_other' as BodyId]: { kind: 'preset', presetId: 'brass' }
          }
        })
      ).toContain('materialUnit density');
    } finally {
      window.localStorage.removeItem('openzcad-mass-density:v1');
    }
  });

  it('settles a sheet the worker cannot build a row for, and builds it once the worker respawns, with no edit (#2463)', async () => {
    let down = true;
    const sheet: DrawingSheet = {
      ...fronts(NARROW),
      source: { fingerprint: 'v1:any' }
    };
    const requestBodies = vi.fn((row: ProjectDocument) =>
      down
        ? Promise.reject(workerOutage('Geometry worker unavailable.', true))
        : Promise.resolve({ bodies: sizedBodies(row) })
    );
    const view = render(
      sizedWorkspace(sized.document, sheet, { requestBodies, workerSpawns: 0 })
    );
    await screen.findByText('Model changed');
    // Three tries, then the row is the worker's: settled, and said, so the
    // Update is not left waiting for ever; never the row's own failure.
    await screen.findByText(
      'The geometry worker could not build the configuration “Narrow” (Geometry worker unavailable). Try again once it is back.'
    );
    expect(requestBodies).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/cannot be built/)).toBeNull();
    // The worker respawns; nothing in the model changes.
    down = false;
    view.rerender(
      sizedWorkspace(sized.document, sheet, { requestBodies, workerSpawns: 1 })
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled()
    );
    expect(
      screen.queryByText(/The geometry worker could not build/)
    ).toBeNull();
  });

  /**
   * #2840: the assembly shows the plate's part as Narrow builds it. Where
   * the sheet speaks of the assembly (an exploded view, a parts list, a
   * balloon), a view draws the part's own body from Narrow's build, and its
   * dimensions measure that build. Where which body stands for the part in
   * Narrow is not certain, or something on it is not read from Narrow yet,
   * the sheet names it and holds the export, as the guard does.
   */
  describe('a view drawing a part in another configuration than the assembly (#2840)', () => {
    const lugId = 'body_lug' as BodyId;
    const FOURTH = 'row_fourth';
    const component = (
      id: string,
      name: string,
      body: BodyId,
      configurationId?: string
    ) => ({
      id,
      name,
      bodyId: body,
      grounded: true,
      placement: IDENTITY_PLACEMENT,
      ...(configurationId ? { configurationId } : {})
    });
    const withParts = (
      document: ProjectDocument,
      ...components: ReturnType<typeof component>[]
    ): ProjectDocument => ({
      ...document,
      assembly: { components, joints: [], positions: [], studies: [] }
    });
    const assembled = withParts(
      sized.document,
      component('c_plate', 'Plate part', bodyId, NARROW)
    );
    const partsList: DrawingAnnotation = {
      annotationId: 'dann_list' as DrawingAnnotationId,
      kind: 'bom-table',
      placementMm: { x: 30, y: 260 },
      columns: ['item', 'quantity', 'part']
    };
    const listed = (sheet: DrawingSheet): DrawingSheet => ({
      ...sheet,
      annotations: [...(sheet.annotations ?? []), partsList]
    });
    /** A Front of `bodies` on the model's row, with a parts list only. */
    const front = (bodies: BodyId[] = [bodyId]): DrawingSheet => {
      const base = fronts(null);
      return {
        ...base,
        views: [{ ...base.views[0]!, bodyIds: bodies }],
        annotations: [partsList]
      };
    };
    /**
     * `sheet` saved as drawn of `document` with `bodies` drawn from their
     * parts' rows: the fence an Update saves (`partSheetFingerprint`).
     */
    const partFenced = (
      sheet: DrawingSheet,
      document: ProjectDocument,
      bodies: readonly (readonly [BodyId, string])[]
    ): DrawingSheet => {
      const rowFenced = fenced(sheet, document);
      return {
        ...rowFenced,
        source: {
          fingerprint: partSheetFingerprint(
            rowFenced.source.fingerprint,
            bodies,
            (rowId) => rowFenceKey(document, rowId)
          )
        }
      };
    };
    /** The span of the export's visible outlines across the paper, mm. */
    const visibleSpan = (svg: string): number => {
      const group =
        svg.match(/<g class="visible"[^>]*>([\s\S]*?)<\/g>/)?.[1] ?? '';
      const xs = [...group.matchAll(/(-?[\d.]+),-?[\d.]+/g)].map((match) =>
        Number(match[1])
      );
      return Math.round(Math.max(...xs) - Math.min(...xs));
    };
    /**
     * A 10 mm lug beside the plate, from x = 45: Narrow builds it, the other
     * rows suppress it.
     */
    const lug = (): BodyRepresentation => {
      const body = plate(10);
      const shift = (points: readonly number[]) =>
        points.map((value, index) => (index % 3 === 0 ? value + 45 : value));
      return {
        ...body,
        bodyId: lugId,
        name: 'Indicator lug',
        mesh: {
          ...body.mesh,
          vertices: Float32Array.from(shift([...body.mesh.vertices]))
        },
        bbox: {
          min: { ...body.bbox.min, x: 45 },
          max: { ...body.bbox.max, x: 55 }
        },
        topology: {
          faces: body.topology!.faces.map((face) => ({
            ...face,
            hash: face.hash + 200
          })),
          edges: body.topology!.edges.map((edge) => ({
            ...edge,
            hash: edge.hash + 200,
            points: shift(edge.points)
          }))
        }
      };
    };
    /** The plate, and the lug where the row's width is Narrow's. */
    const withLug: Build = (document) => {
      const width = getParameterScope(document).scope.width!;
      return {
        [bodyId]: plate(width),
        ...(width === 40 ? { [lugId]: lug() } : {})
      };
    };
    /** The rows a test's workspace asked to have built, by row id. */
    const counting = (build: Build) => {
      const rows: string[] = [];
      const requestDrawRow = drawRowFrom(async (row) => {
        rows.push(row.configurations!.activeRowId);
        return { bodies: build(row) };
      });
      return { rows, requestDrawRow };
    };
    const named =
      'Front: Plate part shows Narrow in the assembly; this view draws Wide.';
    const mismatch = `${named} The view’s Configuration can be set by hand.`;
    const unread =
      'Front draws Plate part as Narrow builds it, as the assembly shows it, but a note on the paper, a hole callout or an exploded cosmetic thread on it cannot be read from that configuration for certain, so the sheet does not export.';
    /** A note on the paper, in no view, with a leader to the plate. */
    const paperNote: DrawingAnnotation = {
      annotationId: 'dann_paper' as DrawingAnnotationId,
      kind: 'note',
      text: 'PAPER',
      leader: { bodyId, hash: 200 },
      placementMm: { x: 300, y: 40 }
    };
    const keptHeld =
      'This sheet is out of date and draws a part pinned to a configuration. Update it, then export.';

    const held = async (reason: string) => {
      for (const name of ['Export SVG', 'Export DXF']) {
        const button = screen.getByRole('button', { name });
        await waitFor(() => expect(button).toHaveAttribute('title', reason));
        expect(button).toBeDisabled();
      }
      expect(
        screen
          .getAllByRole('status')
          .some((entry) => entry.textContent?.includes(reason))
      ).toBe(true);
    };

    it('draws each pinned part from its own row while another is active: the plate at Narrow’s width and the lug only Narrow builds (issue repro)', async () => {
      const document = withParts(
        { ...sized.document, bodyOrder: [bodyId, lugId] },
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_lug', 'Indicator lug part', lugId, NARROW)
      );
      const sheet = partFenced(front([bodyId, lugId]), document, [
        [bodyId, NARROW],
        [lugId, NARROW]
      ]);
      const { rows, requestDrawRow } = counting(withLug);
      render(
        sizedWorkspace(document, sheet, { build: withLug, requestDrawRow })
      );
      await drawn(1);
      expect(screen.queryByText('Model changed')).toBeNull();
      expect(screen.queryByText(/in the assembly/)).toBeNull();
      // The plate is 40 wide and the lug stands at 45–55: 55 across, where
      // Wide's plate alone would be 70.
      const svg = await exported('SVG');
      expect(visibleSpan(svg)).toBe(55);
      expect(svgTexts(svg)).toEqual(
        expect.arrayContaining(['Plate part', 'Indicator lug part'])
      );
      // One build of Narrow for both parts.
      expect(rows).toEqual([NARROW]);
    });

    it('builds each pinned row once per sheet, however many views and parts draw from it', async () => {
      // Three parts pinned to three rows other than the active one, drawn
      // by two views each.
      const document = withParts(
        {
          ...addConfigurationRow(sized.document, {
            rowId: FOURTH,
            name: 'Fourth'
          }),
          bodyOrder: [bodyId, lugId, 'body_pin' as BodyId]
        },
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_lug', 'Lug part', lugId, THIRD),
        component('c_pin', 'Pin part', 'body_pin' as BodyId, FOURTH)
      );
      const pin = (): BodyRepresentation => ({
        ...plate(5),
        bodyId: 'body_pin' as BodyId,
        name: 'Pin'
      });
      const build: Build = (row) => ({
        [bodyId]: plate(getParameterScope(row).scope.width!),
        [lugId]: lug(),
        ['body_pin']: pin()
      });
      const ids = [bodyId, lugId, 'body_pin' as BodyId];
      const base = front(ids);
      const sheet = partFenced(
        {
          ...base,
          // All three are built in Wide too.
          source: {
            fingerprint: drawingSourceFingerprint(build(document), ids)!
          },
          views: [
            base.views[0]!,
            {
              ...base.views[0]!,
              viewId: 'dvw_second' as DrawingViewId,
              centerMm: { x: 300, y: 150 }
            }
          ]
        },
        document,
        [
          [bodyId, NARROW],
          [lugId, THIRD],
          ['body_pin' as BodyId, FOURTH]
        ]
      );
      const { rows, requestDrawRow } = counting(build);
      render(sizedWorkspace(document, sheet, { build, requestDrawRow }));
      await drawn(2);
      await exported('SVG');
      expect([...rows].sort()).toEqual([FOURTH, NARROW, THIRD].sort());
    });

    it('changes nothing on a sheet with no parts list or balloon, and builds no other row', async () => {
      const { rows, requestDrawRow } = counting(sizedBodies);
      render(sizedWorkspace(assembled, fronts(null), { requestDrawRow }));
      const canvas = await drawn(1);
      await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
      const svg = await exported('SVG');
      expect(svgTexts(svg)).toContain('70');
      expect(screen.queryByText(/in the assembly/)).toBeNull();
      expect(rows).toEqual([]);
    });

    it('draws an unpinned part, and one pinned to a row the table no longer holds, as the model has it', async () => {
      for (const pinned of [undefined, 'row_gone']) {
        const { rows, requestDrawRow } = counting(sizedBodies);
        const view = render(
          sizedWorkspace(
            withParts(
              sized.document,
              component('c_plate', 'Plate part', bodyId, pinned)
            ),
            front(),
            { requestDrawRow }
          )
        );
        await drawn(1);
        const svg = await exported('SVG');
        expect(visibleSpan(svg)).toBe(70);
        expect(screen.queryByText(/in the assembly/)).toBeNull();
        expect(rows).toEqual([]);
        view.unmount();
      }
    });

    it('goes stale when a part is pinned to another row, and takes a fence saved before parts were fenced once, at an Update', async () => {
      const sheet = partFenced(front(), assembled, [[bodyId, NARROW]]);
      const view = render(sizedWorkspace(assembled, sheet));
      await drawn(1);
      expect(visibleSpan(await exported('SVG'))).toBe(40);
      expect(screen.queryByText('Model changed')).toBeNull();
      // Pinned to Third: what the view draws of the part changes.
      view.rerender(
        sizedWorkspace(
          withParts(
            sized.document,
            component('c_plate', 'Plate part', bodyId, THIRD)
          ),
          sheet
        )
      );
      await screen.findByText('Model changed');
      view.unmount();
      // A sheet saved before its parts were fenced is out of date once, and
      // an Update saves the fence with them.
      const older = fenced(front(), assembled);
      expect(sheetFenceParts(older.source.fingerprint).parts).toBe('');
      const onCommand = vi.fn<Props['onCommand']>(() => true);
      render(sizedWorkspace(assembled, older, { onCommand }));
      await screen.findByText('Model changed');
      const update = screen.getByRole('button', { name: 'Update' });
      await waitFor(() => expect(update).toBeEnabled());
      await userEvent.click(update);
      const updated = updatedSheet(older, onCommand);
      expect(updated.source.fingerprint).toBe(
        partFenced(front(), assembled, [[bodyId, NARROW]]).source.fingerprint
      );
      expect(sheetFenceParts(updated.source.fingerprint).parts).not.toBe('');
    });

    it('draws nothing of a part whose row is still being built, or failed, and holds the export', async () => {
      const sheet = partFenced(front(), assembled, [[bodyId, NARROW]]);
      // Narrow never lands.
      const first = render(
        sizedWorkspace(assembled, sheet, {
          // Until the workspace closes, as a cancelled request ends.
          requestDrawRow: (_document, _rowId, _ask, signal) =>
            new Promise<DrawRowResult>((_resolve, reject) =>
              signal.addEventListener('abort', () =>
                reject(
                  Object.assign(new Error('Closed.'), { name: 'AbortError' })
                )
              )
            )
        })
      );
      const canvas = await screen.findByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await waitFor(() =>
        expect(canvas.querySelectorAll('.drawing-view')).toHaveLength(1)
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(
        canvas.querySelector('.drawing-view.is-placeholder')
      ).not.toBeNull();
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
      first.unmount();
      // The cancelled build lets go of its row before Draw opens again.
      await act(async () => {});
      // Narrow fails: the view is not built, and the export says why.
      render(
        sizedWorkspace(assembled, sheet, {
          requestDrawRow: async () => ({
            kind: 'failed',
            stage: 'solve',
            reason: 'Profile is Over-constrained.',
            sketchId: 'sketch_profile',
            status: 'Over-constrained',
            transient: false
          })
        })
      );
      const failed = await screen.findByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await waitFor(() =>
        expect(
          failed.querySelector('.drawing-view.is-not-built')
        ).not.toBeNull()
      );
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
      expect(screen.queryByText(/in the assembly/)).toBeNull();
    });

    it('leaves a view unchecked while its pinned part’s row is drawn, never checking the active row’s part, then checks the part’s own (#2889)', async () => {
      const sheet = partFenced(front(), assembled, [[bodyId, NARROW]]);
      let release!: () => void;
      const built = new Promise<void>((resolve) => {
        release = resolve;
      });
      render(
        sizedWorkspace(assembled, sheet, {
          requestDrawRow: drawRowFrom(async (row) => {
            await built;
            return { bodies: sizedBodies(row) };
          })
        })
      );
      // Narrow is still being built: the view will draw the plate at 40,
      // so Wide's 70 mm plate is never what the check reads.
      const unread = await screen.findByRole('list', {
        name: 'Views not checked'
      });
      expect(unread).toHaveTextContent(
        'Front: a part it draws in its own configuration is still being built.'
      );
      expect(
        screen.queryByRole('list', { name: 'Missing dimensions' })
      ).toBeNull();
      expect(screen.queryByText(/x = 70/)).toBeNull();
      expect(screen.queryByText(/Every size and position/)).toBeNull();
      await act(async () => {
        release();
        await built;
      });
      await drawn(1);
      // Drawn: the plate is checked as Narrow builds it.
      const missing = await screen.findByRole('list', {
        name: 'Missing dimensions'
      });
      expect(missing).toHaveTextContent('x = 40');
      expect(missing).not.toHaveTextContent('x = 70');
      expect(
        screen.queryByRole('list', { name: 'Views not checked' })
      ).toBeNull();
    });

    it('neither breaks nor checks a saved dimension on a pinned part while its view is drawn (#2889 review)', async () => {
      const sheet = partFenced(listed(fronts(null)), assembled, [
        [bodyId, NARROW]
      ]);
      let release!: () => void;
      const built = new Promise<void>((resolve) => {
        release = resolve;
      });
      render(
        sizedWorkspace(assembled, sheet, {
          requestDrawRow: drawRowFrom(async (row) => {
            await built;
            return { bodies: sizedBodies(row) };
          })
        })
      );
      const unread = await screen.findByRole('list', {
        name: 'Views not checked'
      });
      expect(unread).toHaveTextContent(
        'a part it draws in its own configuration is still being built.'
      );
      // The dimension is whole, and the check says nothing of it until the
      // view is drawn.
      expect(
        document.querySelector('.drawing-sheet-item.is-broken')
      ).toBeNull();
      expect(screen.queryByText(/Not checked ·/)).toBeNull();
      expect(screen.queryByText(/does not measure anything/)).toBeNull();
      expect(screen.queryByText(/x = 70/)).toBeNull();
      await act(async () => {
        release();
        await built;
      });
      const canvas = await drawn(1);
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      await waitFor(() =>
        expect(
          screen.queryByRole('list', { name: 'Views not checked' })
        ).toBeNull()
      );
      expect(
        document.querySelector('.drawing-sheet-item.is-broken')
      ).toBeNull();
      expect(screen.queryByText(/Not checked ·/)).toBeNull();
      expect(screen.queryByText(/x = 70/)).toBeNull();
    });

    it('leaves a view unchecked whose pinned part’s row failed, never checking the active row’s part (#2889)', async () => {
      const sheet = partFenced(front(), assembled, [[bodyId, NARROW]]);
      render(
        sizedWorkspace(assembled, sheet, {
          requestDrawRow: async () => ({
            kind: 'failed',
            stage: 'solve',
            reason: 'Profile is Over-constrained.',
            sketchId: 'sketch_profile',
            status: 'Over-constrained',
            transient: false
          })
        })
      );
      const canvas = await screen.findByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await waitFor(() =>
        expect(
          canvas.querySelector('.drawing-view.is-not-built')
        ).not.toBeNull()
      );
      const unread = await screen.findByRole('list', {
        name: 'Views not checked'
      });
      expect(unread).toHaveTextContent(
        'Front: a part it draws in its own configuration could not be drawn ('
      );
      expect(screen.queryByText(/x = 70/)).toBeNull();
      expect(screen.queryByText(/Every size and position/)).toBeNull();
    });

    it('draws a part as the model has it, named and held, where its row does not show its body', async () => {
      // Third suppresses the plate: which body stands for the part there is
      // not known, so it is drawn as Wide has it and the guard names it.
      const build: Build = (row) =>
        row.configurations!.activeRowId === THIRD ? {} : sizedBodies(row);
      const document = withParts(
        sized.document,
        component('c_plate', 'Plate part', bodyId, THIRD)
      );
      const sheet = partFenced(front(), document, [[bodyId, THIRD]]);
      render(sizedWorkspace(document, sheet, { build }));
      await drawn(1);
      await held(
        'Front: Plate part shows Third in the assembly; this view draws Wide. The view’s Configuration can be set by hand.'
      );
    });

    /**
     * #2856: what App hands Draw for a sheet that lists parts: the pinned
     * parts' rows as Assemble builds them, here `rowId` built by `build`.
     */
    const partRows = (
      document: ProjectDocument,
      rowId: string,
      build: Build,
      { standIn = false }: { standIn?: boolean } = {}
    ): SheetBomRows => {
      const row = activateConfiguration(document, { rowId });
      const contentKey = geometryContentKey(document);
      const rows = assemblyComponentRows(document, {
        builds: new Map([
          [
            rowId,
            {
              document: {
                ...row,
                derived: {
                  ...row.derived,
                  bodyRepresentations: build(row)
                }
              },
              contentKey,
              standIn,
              waiting: false,
              retry: '',
              epoch: 0,
              workerDowns: 0
            }
          ]
        ]),
        contentKey
      });
      return { parts: rows.bom, checking: rows.checking };
    };
    const offerNarrow = () =>
      screen.queryAllByRole('button', { name: 'Draw this view in Narrow' });

    it('offers no row whose build does not show a body the view draws: the plate Narrow replaces (#2856, issue example)', async () => {
      // As `withLug`, but Narrow replaces the plate with a finishing
      // feature's body: the view's plate is drawn as Wide has it, named and
      // held, and the lug from Narrow.
      const finished = 'body_finished' as BodyId;
      const build: Build = (row) =>
        getParameterScope(row).scope.width === 40
          ? { [finished]: plate(40), [lugId]: lug() }
          : withLug(row);
      const document = withParts(
        { ...sized.document, bodyOrder: [bodyId, lugId] },
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_lug', 'Indicator lug part', lugId, NARROW)
      );
      const sheet = partFenced(front([bodyId, lugId]), document, [
        [bodyId, NARROW],
        [lugId, NARROW]
      ]);
      const rows = partRows(document, NARROW, build);
      // Narrow is built and settled: the lug's row reading carries it.
      expect(rows.parts.get('c_lug')?.settledContentKey).toBeDefined();
      render(sizedWorkspace(document, sheet, { build, assemblyRows: rows }));
      await drawn(1);
      await held(mismatch);
      expect(offerNarrow()).toEqual([]);
      // Nor on the view's own panel.
      await userEvent.click(
        within(await drawn(1)).getByRole('button', { name: 'Front view' })
      );
      expect(
        screen
          .getAllByRole('note')
          .some((note) => note.textContent === mismatch)
      ).toBe(true);
      expect(offerNarrow()).toEqual([]);
    });

    it('offers the row a pinned part shows once it is known to build every body the view draws, and taking it clears the notice and exports (#2856)', async () => {
      // The view draws Third; the plate shows Narrow. Narrow builds it.
      const base = front();
      const sheet = fenced(
        {
          ...base,
          views: [{ ...base.views[0]!, configurationId: THIRD }]
        },
        assembled
      );
      const third =
        'Front: Plate part shows Narrow in the assembly; this view draws Third. The view’s Configuration can be set by hand.';
      const onCommand = vi.fn<Props['onCommand']>(() => true);
      // Unknown: no parts-list build of Narrow, or only a stand-in of it.
      const view = render(sizedWorkspace(assembled, sheet, { onCommand }));
      const canvas = await drawn(1);
      await held(third);
      expect(offerNarrow()).toEqual([]);
      const standIn = partRows(assembled, NARROW, sizedBodies, {
        standIn: true
      });
      expect(standIn.parts.get('c_plate')?.settledContentKey).toBeUndefined();
      view.rerender(
        sizedWorkspace(assembled, sheet, { onCommand, assemblyRows: standIn })
      );
      await held(third);
      expect(offerNarrow()).toEqual([]);
      // Built from another state of the model (before an edit): unknown.
      const edited = setConfigurationCell(assembled, {
        rowId: NARROW,
        column: sized.column,
        value: '45'
      });
      view.rerender(
        sizedWorkspace(assembled, sheet, {
          onCommand,
          assemblyRows: partRows(edited, NARROW, sizedBodies)
        })
      );
      await held(third);
      expect(offerNarrow()).toEqual([]);
      // Settled: offered in the banner and on the view's panel.
      const options = {
        onCommand,
        assemblyRows: partRows(assembled, NARROW, sizedBodies)
      };
      view.rerender(sizedWorkspace(assembled, sheet, options));
      await held(third);
      await waitFor(() => expect(offerNarrow()).toHaveLength(1));
      await userEvent.click(
        within(canvas).getByRole('button', { name: 'Front · Third view' })
      );
      expect(offerNarrow()).toHaveLength(2);
      await userEvent.click(offerNarrow()[0]!);
      // Saved once Narrow has built: the view's row, and the sheet's fence.
      await waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
      const [edit, rebind] = onCommand.mock.calls
        .at(-1)![0]
        .commands!.map((entry) => entry.payload) as [
        { viewId: DrawingViewId; configurationId: string },
        { source: DrawingSheet['source'] }
      ];
      expect(edit).toMatchObject({
        viewId: sheet.views[0]!.viewId,
        configurationId: NARROW
      });
      const moved: DrawingSheet = {
        ...sheet,
        source: rebind.source,
        views: [{ ...sheet.views[0]!, configurationId: NARROW }]
      };
      view.rerender(sizedWorkspace(assembled, moved, options));
      await waitFor(() =>
        expect(screen.queryByText(/in the assembly/)).toBeNull()
      );
      expect(offerNarrow()).toEqual([]);
      expect(screen.queryByText('Model changed')).toBeNull();
      // Drawn and exported at Narrow's width.
      expect(visibleSpan(await exported('SVG'))).toBe(40);
    });

    it('draws a part again from its row once a build that waited without it lands with it, never exporting what was drawn meanwhile (review)', async () => {
      // Narrow's first build waits on a font and has no plate yet: the
      // plate is drawn as Wide has it, named and held.
      let fontLanded = false;
      const requestDrawRow = drawRowFrom(
        async (row) => ({
          bodies:
            row.configurations!.activeRowId === NARROW && !fontLanded
              ? {}
              : sizedBodies(row)
        }),
        { waiting: (rowId) => rowId === NARROW && !fontLanded }
      );
      const sheet = partFenced(front(), assembled, [[bodyId, NARROW]]);
      const shown = (resources: string) =>
        sizedWorkspace(assembled, sheet, { requestDrawRow, resources });
      const view = render(shown('0'));
      await drawn(1);
      await waitFor(() =>
        expect(
          screen
            .getAllByRole('status')
            .some((entry) => entry.textContent?.includes(named))
        ).toBe(true)
      );
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
      // The font lands and Narrow builds the plate: drawn again from it.
      fontLanded = true;
      view.rerender(shown('1'));
      await drawn(1);
      expect(visibleSpan(await exported('SVG'))).toBe(40);
      expect(screen.queryByText(/in the assembly/)).toBeNull();
    });

    it('never reads a projection drawn without a part’s row as drawn from it while that row is built again (review)', async () => {
      // Third suppresses the plate: drawn as Wide has it, named and held.
      const build: Build = (row) =>
        row.configurations!.activeRowId === THIRD ? {} : sizedBodies(row);
      const document = withParts(
        sized.document,
        component('c_plate', 'Plate part', bodyId, THIRD)
      );
      const sheet = partFenced(front(), document, [[bodyId, THIRD]]);
      const reason =
        'Front: Plate part shows Third in the assembly; this view draws Wide. The view’s Configuration can be set by hand.';
      const first = render(sizedWorkspace(document, sheet, { build }));
      await drawn(1);
      await held(reason);
      first.unmount();
      await act(async () => {});
      // Third's answer is let go while the projection is kept; Draw opens
      // again and asks for Third, which has not answered yet.
      resetDrawRows();
      render(
        sizedWorkspace(document, sheet, {
          build,
          requestDrawRow: (_document, _rowId, _ask, signal) =>
            new Promise<DrawRowResult>((_resolve, reject) =>
              signal.addEventListener('abort', () =>
                reject(
                  Object.assign(new Error('Closed.'), { name: 'AbortError' })
                )
              )
            )
        })
      );
      await drawn(1);
      await held(reason);
    });

    it('never vouches for a kept projection with a later answer of its row that stands in (re-check)', async () => {
      const sheet = partFenced(front(), assembled, [[bodyId, NARROW]]);
      // Drawn from Narrow's finished build, and exportable.
      const first = render(sizedWorkspace(assembled, sheet));
      await drawn(1);
      expect(visibleSpan(await exported('SVG'))).toBe(40);
      first.unmount();
      await act(async () => {});
      // Narrow's answer is let go while the projection is kept; its next
      // build waits on a font and has no plate yet.
      resetDrawRows();
      const waiting = vi.fn(
        drawRowFrom(
          async (row) => ({
            bodies:
              row.configurations!.activeRowId === NARROW ? {} : sizedBodies(row)
          }),
          { waiting: (rowId) => rowId === NARROW }
        )
      );
      const second = render(
        sizedWorkspace(assembled, sheet, { requestDrawRow: waiting })
      );
      await waitFor(() => expect(waiting).toHaveBeenCalled());
      // #2840 PR 2: drawn again from that answer, which has no plate: the
      // plate is drawn as Wide has it, named and held; never the kept
      // drawing of Narrow's plate beside the newer answer.
      await waitFor(() =>
        expect(
          screen
            .getAllByRole('status')
            .some((entry) => entry.textContent?.includes(named))
        ).toBe(true)
      );
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
      // Nor is that drawing of a build still waiting on a font called up to
      // date: it is drawn again once the font lands.
      expect(screen.queryByText('Drawing up to date')).toBeNull();
      // A phone hides the chip that says nothing is wrong, not this one.
      expect(screen.getByText('Drawing the views…')).not.toHaveClass(
        'is-current'
      );
      second.unmount();
      await act(async () => {});
      // Its next build has a feature that failed: not built.
      resetDrawRows();
      render(
        sizedWorkspace(assembled, sheet, {
          requestBodies: (row) =>
            Promise.resolve({
              bodies: sizedBodies(row),
              ...(row.configurations!.activeRowId === NARROW
                ? {
                    failedBodies: new Map([[bodyId, { featureName: 'Bore 3' }]])
                  }
                : {})
            })
        })
      );
      const failed = await screen.findByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await waitFor(() =>
        expect(
          failed.querySelector('.drawing-view.is-not-built')
        ).not.toBeNull()
      );
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
    });

    it('draws a part whose row’s feature failed as not built, never from that build (review)', async () => {
      const sheet = partFenced(front(), assembled, [[bodyId, NARROW]]);
      render(
        sizedWorkspace(assembled, sheet, {
          requestBodies: (row) =>
            Promise.resolve({
              bodies: sizedBodies(row),
              ...(row.configurations!.activeRowId === NARROW
                ? {
                    failedBodies: new Map([[bodyId, { featureName: 'Bore 3' }]])
                  }
                : {})
            })
        })
      );
      const canvas = await screen.findByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await waitFor(() =>
        expect(
          canvas.querySelector('.drawing-view.is-not-built')
        ).not.toBeNull()
      );
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
    });

    it('names a part two parts share at different rows, and holds the export', async () => {
      const document = withParts(
        sized.document,
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_plate2', 'Spare plate', bodyId)
      );
      render(sizedWorkspace(document, fenced(front(), document)));
      const canvas = await drawn(1);
      await held(mismatch);
      // Drawn as the model has it.
      expect(canvas.querySelector('.drawing-view.is-not-built')).toBeNull();
    });

    it('draws a dimensioned part from its row, measured there, and exports it (PR 2)', async () => {
      const sheet = partFenced(listed(fronts(null)), assembled, [
        [bodyId, NARROW]
      ]);
      render(sizedWorkspace(assembled, sheet));
      const canvas = await drawn(1);
      // The dimension across the plate measures Narrow's 40, as drawn.
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      const svg = await exported('SVG');
      expect(visibleSpan(svg)).toBe(40);
      expect(svgTexts(svg)).toContain('40');
      expect(svgTexts(svg)).not.toContain('70');
      expect(screen.queryByText(/in the assembly/)).toBeNull();
    });

    it('holds a part a note on the paper names, and says so on the view’s own panel', async () => {
      const sheet = listed(fronts(null));
      render(
        sizedWorkspace(
          assembled,
          partFenced(
            { ...sheet, annotations: [...sheet.annotations!, paperNote] },
            assembled,
            [[bodyId, NARROW]]
          )
        )
      );
      const canvas = await drawn(1);
      await userEvent.click(
        within(canvas).getByRole('button', { name: 'Front view' })
      );
      const note = await screen.findByRole('note', {
        name: (_name, element) =>
          element.classList.contains('drawing-row-mismatch')
      });
      expect(note).toHaveTextContent(unread);
      expect(within(note).queryByRole('button')).toBeNull();
      await held(unread);
    });

    /**
     * The plate and the lug, both pinned to Narrow while Wide is active:
     * the lug only Narrow builds, so whatever reads it from Wide finds
     * nothing and is lost.
     */
    const lugged = withParts(
      { ...sized.document, bodyOrder: [bodyId, lugId] },
      component('c_plate', 'Plate part', bodyId, NARROW),
      component('c_lug', 'Indicator lug part', lugId, NARROW)
    );
    const luggedSheet = (annotations: DrawingAnnotation[]): DrawingSheet => {
      const sheet = front([bodyId, lugId]);
      return partFenced(
        { ...sheet, annotations: [...sheet.annotations!, ...annotations] },
        lugged,
        [
          [bodyId, NARROW],
          [lugId, NARROW]
        ]
      );
    };
    const frontId = front().views[0]!.viewId;

    it('measures a dimension, leads a note and points a balloon at the part as its row builds it, and exports them (PR 2)', async () => {
      const sheet = luggedSheet([
        // Across the lug's bottom front edge, 45–55: 10.
        {
          annotationId: 'dann_lug' as DrawingAnnotationId,
          kind: 'linear',
          viewId: frontId,
          direction: 'horizontal',
          from: { edge: { bodyId: lugId, hash: 400 }, anchor: 'first' },
          to: { edge: { bodyId: lugId, hash: 400 }, anchor: 'second' },
          placementMm: { x: 0, y: -20 }
        },
        {
          annotationId: 'dann_note' as DrawingAnnotationId,
          kind: 'note',
          viewId: frontId,
          text: 'LUG',
          leader: { bodyId: lugId, hash: 409 },
          placementMm: { x: 40, y: 40 }
        },
        {
          annotationId: 'dann_balloon' as DrawingAnnotationId,
          kind: 'balloon',
          viewId: frontId,
          leader: { bodyId: lugId, hash: 404 },
          componentId: 'c_lug',
          placementMm: { x: 40, y: -40 }
        }
      ]);
      render(sizedWorkspace(lugged, sheet, { build: withLug }));
      const canvas = await drawn(1);
      await waitFor(() => expect(dimension(canvas, 10)).toBeTruthy());
      // Lost in Wide, which builds no lug: exported, so each was read in
      // Narrow, where the view draws the lug.
      const svg = await exported('SVG');
      expect(svgTexts(svg)).toEqual(expect.arrayContaining(['10', 'LUG']));
      expect(visibleSpan(svg)).toBeGreaterThanOrEqual(55);
      expect(screen.queryByText(/in the assembly/)).toBeNull();
    });

    it('measures a dimension on a part its row does not show as the model has it, named and held', async () => {
      const build: Build = (row) =>
        row.configurations!.activeRowId === THIRD ? {} : sizedBodies(row);
      const document = withParts(
        sized.document,
        component('c_plate', 'Plate part', bodyId, THIRD)
      );
      const sheet = partFenced(listed(fronts(null)), document, [
        [bodyId, THIRD]
      ]);
      render(sizedWorkspace(document, sheet, { build }));
      const canvas = await drawn(1);
      await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
      await held(
        'Front: Plate part shows Third in the assembly; this view draws Wide. The view’s Configuration can be set by hand.'
      );
    });

    it('holds a balloon on a body two parts pinned to different rows share', async () => {
      const document = withParts(
        sized.document,
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_plate2', 'Spare plate', bodyId)
      );
      const sheet = front();
      render(
        sizedWorkspace(
          document,
          fenced(
            {
              ...sheet,
              annotations: [
                ...sheet.annotations!,
                {
                  annotationId: 'dann_balloon' as DrawingAnnotationId,
                  kind: 'balloon',
                  viewId: frontId,
                  leader: { bodyId, hash: 205 },
                  componentId: 'c_plate',
                  placementMm: { x: 40, y: -40 }
                }
              ]
            },
            document
          )
        )
      );
      await drawn(1);
      await held(mismatch);
    });

    it('never measures a part from a newer build of its row than the one its outlines were drawn from (PR 2)', async () => {
      const sheet = partFenced(listed(fronts(null)), assembled, [
        [bodyId, NARROW]
      ]);
      const first = render(sizedWorkspace(assembled, sheet));
      const before = await drawn(1);
      await waitFor(() => expect(dimension(before, 40)).toBeTruthy());
      first.unmount();
      await act(async () => {});
      // Narrow's answer is let go while the drawing is kept; its next
      // build (a stand-in for a row that changed under it) is 30 wide.
      resetDrawRows();
      const thinner: Build = (row) =>
        row.configurations!.activeRowId === NARROW
          ? { [bodyId]: plate(30) }
          : sizedBodies(row);
      render(sizedWorkspace(assembled, sheet, { build: thinner }));
      const canvas = await drawn(1);
      // Outlines and dimension both read the newer build: 30 and 30, never
      // 40 drawn beside a 30 measured.
      await waitFor(() => expect(dimension(canvas, 30)).toBeTruthy());
      expect(dimension(canvas, 40)).toBeNull();
      expect(visibleSpan(await exported('SVG'))).toBe(30);
    });

    it('draws an exploded view’s pinned part from its own row and exports it', async () => {
      const plain = front();
      const exploded: DrawingSheet = {
        ...plain,
        // An exploded view carries notes and balloons only.
        annotations: [],
        views: [{ ...plain.views[0]!, exploded: true }]
      };
      // Drawn and Updated as exploded, so the sheet is current.
      const onCommand = vi.fn<Props['onCommand']>(() => true);
      const first = render(sizedWorkspace(assembled, exploded, { onCommand }));
      const update = await screen.findByRole('button', { name: 'Update' });
      await waitFor(() => expect(update).toBeEnabled());
      await userEvent.click(update);
      const sheet = updatedSheet(exploded, onCommand);
      first.unmount();
      render(sizedWorkspace(assembled, sheet));
      await drawn(1);
      expect(screen.queryByText(/in the assembly/)).toBeNull();
      expect(visibleSpan(await exported('SVG'))).toBe(40);
    });

    it('holds an exploded view whose other part draws a cosmetic thread beside a pinned part (review)', async () => {
      // A block beside the plate, at x = 45, with a through M6 tapped bore
      // threaded cosmetically, in no configuration of its own.
      let model = addPrimitiveFeature(sized.document, {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 28, depth: 7 }
      });
      const tap = holeBody(model, {
        name: 'Tap',
        targetBodyId: model.bodyOrder.at(-1)!,
        faceHash: 101,
        style: 'simple',
        diameter: 5,
        depthMode: 'through',
        position: { u: 0, v: 0 },
        standard: { system: 'iso', size: 'M6', kind: 'tap-drill' },
        tapped: { cosmetic: true }
      });
      model = tap.document;
      const blockId = tap.bodyId;
      const tapId = listFeaturesInOrder(model).at(-1)!.featureId;
      const tapped = withParts(
        { ...model, bodyOrder: [bodyId, blockId] },
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_block', 'Block part', blockId)
      );
      const block = (): BodyRepresentation => {
        const body = lug();
        const rim = (z: number, face: number, hash: number) => ({
          topologyId: `e_rim${hash}`,
          hash,
          points: [47.5, 14, z, 50, 16.5, z, 52.5, 14, z, 50, 11.5, z],
          adjacentFaceHashes: [350, face],
          curve: {
            type: 'CIRCLE',
            circle: {
              center: { x: 50, y: 14, z },
              axis: { x: 0, y: 0, z: 1 },
              radius: 2.5
            }
          }
        });
        return {
          ...body,
          bodyId: blockId,
          name: 'Block',
          topology: {
            faces: [
              ...body.topology!.faces,
              {
                topologyId: 'f_bore',
                hash: 350,
                triangleStart: 0,
                triangleCount: 0,
                reference: {
                  kind: 'face',
                  producingFeatureId: tapId,
                  lineageName: 'hole.face.bore'
                } as never,
                geometry: {
                  surfaceType: 'cylinder',
                  area: Math.PI * 5 * 7,
                  center: { x: 50, y: 14, z: 3.5 },
                  axisStart: { x: 50, y: 14, z: 0 },
                  axisEnd: { x: 50, y: 14, z: 7 },
                  radius: 2.5
                }
              }
            ],
            edges: [...body.topology!.edges, rim(0, 300, 360), rim(7, 301, 361)]
          }
        };
      };
      const build: Build = (row) => ({
        [bodyId]: plate(getParameterScope(row).scope.width!),
        [blockId]: block()
      });
      const plain = front([bodyId, blockId]);
      const exploded: DrawingSheet = {
        ...plain,
        annotations: [],
        views: [{ ...plain.views[0]!, exploded: true }]
      };
      const onCommand = vi.fn<Props['onCommand']>(() => true);
      const first = render(
        sizedWorkspace(tapped, exploded, { onCommand, build })
      );
      const update = await screen.findByRole('button', { name: 'Update' });
      await waitFor(() => expect(update).toBeEnabled());
      await userEvent.click(update);
      const sheet = updatedSheet(exploded, onCommand);
      first.unmount();
      render(sizedWorkspace(tapped, sheet, { build }));
      await drawn(1);
      // The block's thread is drawn where the block was modelled, not where
      // the view places it: the plate is named and the export held.
      await held(unread);
      expect(saved).toEqual([]);
    });

    /** Each row's cut of the plate: the whole plate, at that row's width. */
    const plateCut = (row: ProjectDocument) => {
      const whole = plate(getParameterScope(row).scope.width!);
      return {
        [bodyId]: {
          ...projectionBodyInput(whole)!,
          cutFaces: [1],
          crossed: true as const,
          edgeTopology: whole.topology!.edges
        }
      };
    };
    /**
     * A Front and a top section of it, on a sheet with a parts list, with
     * a dimension across the cut plate's top front edge.
     */
    const sectioned = (): DrawingSheet => {
      const base = front();
      const source = base.views[0]!;
      const section: DrawingView = {
        viewId: 'dvw_section' as DrawingViewId,
        orientation: 'top',
        bodyIds: [bodyId],
        centerMm: { x: source.centerMm.x, y: source.centerMm.y + 90 },
        hiddenLines: false,
        section: { sourceViewId: source.viewId, label: 'A', depth: -3.5 }
      };
      return partFenced(
        {
          ...base,
          views: [source, section],
          annotations: [
            ...base.annotations!,
            {
              ...across(section.viewId, 'dann_cut'),
              from: { edge: { bodyId, hash: 204 }, anchor: 'first' },
              to: { edge: { bodyId, hash: 204 }, anchor: 'second' }
            }
          ]
        },
        assembled,
        [[bodyId, NARROW]]
      );
    };

    it('cuts a pinned part in a section from its own row, and exports it, current or kept (PR 3)', async () => {
      const requestSection = vi.fn((row: ProjectDocument) =>
        Promise.resolve(plateCut(row))
      );
      const sheet = sectioned();
      const view = render(sizedWorkspace(assembled, sheet, { requestSection }));
      const canvas = await drawn(2);
      // Cut at Narrow's 40, from Narrow's build: never Wide's 70.
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      expect(dimension(canvas, 70)).toBeNull();
      expect(screen.queryByText(/in the assembly/)).toBeNull();
      const svg = await exported('SVG');
      expect(svgTexts(svg)).toContain('40');
      expect(svgTexts(svg)).not.toContain('70');
      // Cut in Narrow's one build.
      expect(
        requestSection.mock.calls.some(
          ([row]) => row.configurations!.activeRowId === NARROW
        )
      ).toBe(true);
      saved.length = 0;
      // Wide is resized: the sheet shows the drawing it kept, its section
      // cut from Narrow's build, and exports it as drawn.
      view.rerender(
        sizedWorkspace({ ...resized(), assembly: assembled.assembly }, sheet, {
          requestSection
        })
      );
      await screen.findByText('Model changed');
      expect(screen.queryByText(keptHeld)).toBeNull();
      const kept = await exported('SVG');
      expect(svgTexts(kept)).toContain('40');
      expect(svgTexts(kept)).not.toContain('70');
      expect(svgTexts(kept)).not.toContain('90');
    });

    it('draws a pinned part its row cannot cut as today, named and held (PR 3)', async () => {
      const requestSection = vi.fn((row: ProjectDocument) =>
        row.configurations!.activeRowId === NARROW
          ? Promise.reject(new Error('The kernel could not cut it.'))
          : Promise.resolve(plateCut(row))
      );
      render(sizedWorkspace(assembled, sectioned(), { requestSection }));
      const canvas = await drawn(2);
      // Cut as the active row has it, as before: named, and held.
      await waitFor(() => expect(dimension(canvas, 70)).toBeTruthy());
      await waitFor(() =>
        expect(
          screen
            .getAllByRole('status')
            .some((entry) => entry.textContent?.includes('in the assembly'))
        ).toBe(true)
      );
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
      expect(saved).toEqual([]);
    });

    /** As the worker refuses a cut whose plane crosses none of its bodies. */
    const missedCut = () =>
      Promise.reject(
        Object.assign(
          new Error('The section line does not cut any body in this view.'),
          { missed: true }
        )
      );
    /** Whether the section view says it cannot be drawn. */
    const refusedSection = () =>
      waitFor(() =>
        expect(
          screen.getAllByText(/Section A-A cannot be drawn/).length
        ).toBeGreaterThan(0)
      );

    it('draws a pinned part’s own complete cut where the plane misses every body of the active row (#2900)', async () => {
      const requestSection = vi.fn((row: ProjectDocument) =>
        row.configurations!.activeRowId === NARROW
          ? Promise.resolve(plateCut(row))
          : missedCut()
      );
      render(sizedWorkspace(assembled, sectioned(), { requestSection }));
      const canvas = await drawn(2);
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      expect(dimension(canvas, 70)).toBeNull();
      expect(screen.queryAllByText(/Section A-A cannot be drawn/)).toEqual([]);
      expect(svgTexts(await exported('SVG'))).toContain('40');
      // The active row was asked, and missed.
      expect(
        requestSection.mock.calls.some(
          ([row]) => row.configurations!.activeRowId !== NARROW
        )
      ).toBe(true);
    });

    it('asks a missed section again once a pinned part’s row that waited without the part lands with it (#2900 review)', async () => {
      // Narrow's first build waits on a font and has no plate yet: the
      // plate is left to Wide's cut, which misses it, so the view refuses.
      let fontLanded = false;
      const requestSection = vi.fn((row: ProjectDocument) =>
        row.configurations!.activeRowId === NARROW
          ? Promise.resolve(plateCut(row))
          : missedCut()
      );
      const sheet = sectioned();
      const shown = (resources: string) =>
        sizedWorkspace(assembled, sheet, {
          requestSection,
          requestBodies: (row: ProjectDocument) =>
            Promise.resolve({
              bodies:
                row.configurations!.activeRowId === NARROW && !fontLanded
                  ? {}
                  : sizedBodies(row)
            }),
          rowOptions: { waiting: (rowId) => rowId === NARROW && !fontLanded },
          resources
        });
      const view = render(shown('0'));
      await refusedSection();
      // The font lands and Narrow builds and cuts the plate: drawn from it.
      fontLanded = true;
      view.rerender(shown('1'));
      const canvas = await drawn(2);
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      expect(screen.queryAllByText(/Section A-A cannot be drawn/)).toEqual([]);
    });

    it('still refuses a section whose active row’s cut failed rather than missed, beside a pinned part’s complete cut (#2900)', async () => {
      const requestSection = vi.fn((row: ProjectDocument) =>
        row.configurations!.activeRowId === NARROW
          ? Promise.resolve(plateCut(row))
          : Promise.reject(new Error('The kernel could not cut it.'))
      );
      render(sizedWorkspace(assembled, sectioned(), { requestSection }));
      await refusedSection();
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
    });

    it('still refuses a section that cuts nothing, in the active row or the part’s own (#2900)', async () => {
      const requestSection = vi.fn(() => missedCut());
      render(sizedWorkspace(assembled, sectioned(), { requestSection }));
      await refusedSection();
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
    });

    /** `body` as a section's cut of it: whole, its top face cut. */
    const cutOf = (body: BodyRepresentation) => ({
      ...projectionBodyInput(body)!,
      cutFaces: [1],
      crossed: true as const,
      edgeTopology: body.topology!.edges
    });
    /** `sheet` as Updated in a workspace on `document` built by `build`. */
    const updated = async (
      document: ProjectDocument,
      sheet: DrawingSheet,
      options: Parameters<typeof workspace>[1]
    ): Promise<DrawingSheet> => {
      const onCommand = vi.fn<Props['onCommand']>(() => true);
      const first = render(
        sizedWorkspace(document, sheet, { ...options, onCommand })
      );
      const update = await screen.findByRole('button', { name: 'Update' });
      await waitFor(() => expect(update).toBeEnabled());
      await userEvent.click(update);
      first.unmount();
      await act(async () => {});
      return updatedSheet(sheet, onCommand);
    };
    /** A top section, at z = 3.5, of `source`, drawing `bodies`. */
    const topSection = (
      source: DrawingView,
      viewId: string,
      bodies: BodyId[]
    ): DrawingView => ({
      viewId: viewId as DrawingViewId,
      orientation: 'top',
      bodyIds: bodies,
      centerMm: { x: source.centerMm.x, y: source.centerMm.y + 90 },
      hiddenLines: false,
      section: { sourceViewId: source.viewId, label: 'A', depth: -3.5 }
    });
    /** A dimension across the plate's top front edge in `viewId`. */
    const acrossTop = (
      viewId: DrawingViewId,
      id: string
    ): DrawingLinearDimension => ({
      ...across(viewId, id),
      from: { edge: { bodyId, hash: 204 }, anchor: 'first' },
      to: { edge: { bodyId, hash: 204 }, anchor: 'second' }
    });

    it('cuts a pinned part from its row beside a part the active row cuts whole, as one section (PR 3 review)', async () => {
      // The lug is in no configuration, and lies wholly behind the plane:
      // the kernel refuses a cut none of whose bodies the plane crosses.
      const spaced = withParts(
        { ...sized.document, bodyOrder: [bodyId, lugId] },
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_lug', 'Indicator lug part', lugId)
      );
      const build: Build = (row) => ({
        [bodyId]: plate(getParameterScope(row).scope.width!),
        [lugId]: lug()
      });
      const requestSection = vi.fn(
        (row: ProjectDocument, ids: readonly BodyId[]) =>
          ids.includes(bodyId)
            ? Promise.resolve(
                Object.fromEntries(
                  ids.map((id) => [id, cutOf(build(row)[id]!)])
                )
              )
            : Promise.reject(
                new Error(
                  'The section line does not cut any body in this view.'
                )
              )
      );
      const base = front([bodyId, lugId]);
      const source = base.views[0]!;
      const section = topSection(source, 'dvw_section', [bodyId, lugId]);
      const sheet = await updated(
        spaced,
        {
          ...base,
          views: [source, section],
          annotations: [
            ...base.annotations!,
            acrossTop(section.viewId, 'dann_cut')
          ]
        },
        { build, requestSection }
      );
      render(sizedWorkspace(spaced, sheet, { build, requestSection }));
      const canvas = await drawn(2);
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      expect(screen.queryByText(/in the assembly/)).toBeNull();
      expect(svgTexts(await exported('SVG'))).toContain('40');
    });

    it('still refuses a missed section where a body is left to the active row beside a pinned part’s complete cut (#2900)', async () => {
      // The lug is in no configuration: whether it lies behind the plane
      // (drawn) or in front of it (not) is not known of a miss.
      const spaced = withParts(
        { ...sized.document, bodyOrder: [bodyId, lugId] },
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_lug', 'Indicator lug part', lugId)
      );
      const build: Build = (row) => ({
        [bodyId]: plate(getParameterScope(row).scope.width!),
        [lugId]: lug()
      });
      const requestSection = vi.fn(
        (row: ProjectDocument, ids: readonly BodyId[]) =>
          row.configurations!.activeRowId === NARROW
            ? Promise.resolve(
                Object.fromEntries(
                  ids.map((id) => [id, cutOf(build(row)[id]!)])
                )
              )
            : missedCut()
      );
      const base = front([bodyId, lugId]);
      const source = base.views[0]!;
      const section = topSection(source, 'dvw_section', [bodyId, lugId]);
      const sheet = await updated(
        spaced,
        { ...base, views: [source, section] },
        { build, requestSection }
      );
      render(sizedWorkspace(spaced, sheet, { build, requestSection }));
      await refusedSection();
    });

    it('never lets a part its row does not build spoil that row’s own section on the same plane (PR 3 review)', async () => {
      // The plate and the lug are pinned to Narrow, which builds no lug; a
      // Front on Narrow and its section cut the plate there.
      const both = withParts(
        { ...sized.document, bodyOrder: [bodyId, lugId] },
        component('c_plate', 'Plate part', bodyId, NARROW),
        component('c_lug', 'Indicator lug part', lugId, NARROW)
      );
      const build: Build = (row) => {
        const width = getParameterScope(row).scope.width!;
        return {
          [bodyId]: plate(width),
          ...(width === 40 ? {} : { [lugId]: lug() })
        };
      };
      // As the kernel: a body the row does not build refuses the cut.
      const requestSection = vi.fn(
        (row: ProjectDocument, ids: readonly BodyId[]) => {
          const built = build(row);
          return ids.every((id) => built[id])
            ? Promise.resolve(
                Object.fromEntries(ids.map((id) => [id, cutOf(built[id]!)]))
              )
            : Promise.reject(
                new Error('Body body_lug has no exact geometry to draw.')
              );
        }
      );
      const base = front([bodyId, lugId]);
      const pinnedFront: DrawingView = {
        ...base.views[0]!,
        viewId: 'dvw_narrow' as DrawingViewId,
        bodyIds: [bodyId],
        configurationId: NARROW
      };
      const plainFront: DrawingView = {
        ...base.views[0]!,
        centerMm: { x: 300, y: 150 }
      };
      const own = topSection(pinnedFront, 'dvw_own_cut', [bodyId]);
      const parts = topSection(plainFront, 'dvw_parts_cut', [bodyId, lugId]);
      const sheet = await updated(
        both,
        {
          ...base,
          views: [pinnedFront, own, plainFront, parts],
          annotations: [...base.annotations!, acrossTop(own.viewId, 'dann_own')]
        },
        { build, requestSection }
      );
      render(sizedWorkspace(both, sheet, { build, requestSection }));
      const canvas = await drawn(4);
      // Narrow's own section is cut, at 40.
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      const button = screen.getByRole('button', { name: 'Export SVG' });
      expect(button.getAttribute('title') ?? '').not.toContain(
        'cannot be drawn'
      );
    });

    it('cuts a view’s own row’s section ahead of a part’s cut there, so the part’s never takes its allowance (PR 3 re-check)', async () => {
      // Narrow's build has room for one cut: a part's cut asked first
      // would leave Narrow's own section uncut.
      const cutsIn = new WeakMap<ProjectDocument, number>();
      const requestSection = vi.fn(
        (row: ProjectDocument, ids: readonly BodyId[]) => {
          if (row.configurations!.activeRowId === NARROW) {
            const made = cutsIn.get(row) ?? 0;
            cutsIn.set(row, made + 1);
            if (made > 0)
              return Promise.reject(
                new Error('The drawing is too large to draw.')
              );
          }
          const built = sizedBodies(row);
          return Promise.resolve(
            Object.fromEntries(ids.map((id) => [id, cutOf(built[id]!)]))
          );
        }
      );
      const base = front();
      const plainFront = base.views[0]!;
      const narrowFront: DrawingView = {
        ...plainFront,
        viewId: 'dvw_narrow' as DrawingViewId,
        centerMm: { x: 300, y: 150 },
        configurationId: NARROW
      };
      const parts = topSection(plainFront, 'dvw_parts_cut', [bodyId]);
      const own = topSection(narrowFront, 'dvw_own_cut', [bodyId]);
      const sheet = await updated(
        assembled,
        {
          ...base,
          views: [plainFront, parts, narrowFront, own],
          annotations: [...base.annotations!, acrossTop(own.viewId, 'dann_own')]
        },
        { requestSection }
      );
      render(sizedWorkspace(assembled, sheet, { requestSection }));
      const canvas = await drawn(4);
      // Narrow's own section is cut, at 40.
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      expect(
        screen
          .getByRole('button', { name: 'Export SVG' })
          .getAttribute('title') ?? ''
      ).not.toContain('cannot be drawn');
    });

    it('keeps a kept projection’s reading of a part when its build is the one kept, on screen and in export (PR 3 re-check)', async () => {
      const sheet = partFenced(listed(fronts(null)), assembled, [
        [bodyId, NARROW]
      ]);
      const view = render(sizedWorkspace(assembled, sheet));
      const before = await drawn(1);
      await waitFor(() => expect(dimension(before, 40)).toBeTruthy());
      // Hidden lines toggled and drawn again from the same build: kept too.
      const toggled: DrawingSheet = {
        ...sheet,
        views: sheet.views.map((entry) => ({
          ...entry,
          hiddenLines: !entry.hiddenLines
        }))
      };
      view.rerender(sizedWorkspace(assembled, toggled));
      await waitFor(() => expect(dimension(before, 40)).toBeTruthy());
      for (let i = 0; i < 5; i += 1) await act(async () => {});
      // Out of date, hidden lines back: the first projection, read as it
      // drew the plate, from Narrow's build: 40 on screen and exported.
      view.rerender(
        sizedWorkspace({ ...resized(), assembly: assembled.assembly }, sheet)
      );
      await screen.findByText('Model changed');
      const canvas = await drawn(1);
      await waitFor(() => expect(dimension(canvas, 40)).toBeTruthy());
      expect(dimension(canvas, 70)).toBeNull();
      expect(visibleSpan(await exported('SVG'))).toBe(40);
    });

    it('holds a kept projection drawn from an earlier build of its row than the one kept with it (PR 3 review)', async () => {
      const sheet = partFenced(listed(fronts(null)), assembled, [
        [bodyId, NARROW]
      ]);
      const first = render(sizedWorkspace(assembled, sheet));
      const before = await drawn(1);
      await waitFor(() => expect(dimension(before, 40)).toBeTruthy());
      first.unmount();
      await act(async () => {});
      // Narrow's answer is let go; its next build is 30 wide, drawn with
      // hidden lines the other way, and kept too.
      resetDrawRows();
      const thinner: Build = (row) =>
        row.configurations!.activeRowId === NARROW
          ? { [bodyId]: plate(30) }
          : sizedBodies(row);
      const toggled: DrawingSheet = {
        ...sheet,
        views: sheet.views.map((view) => ({
          ...view,
          hiddenLines: !view.hiddenLines
        }))
      };
      const second = render(
        sizedWorkspace(assembled, toggled, { build: thinner })
      );
      const canvas = await drawn(1);
      await waitFor(() => expect(dimension(canvas, 30)).toBeTruthy());
      second.unmount();
      await act(async () => {});
      // Out of date, hidden lines back: the kept projection of the 40 wide
      // build, kept beside the 30 wide build's plate, is never exported.
      render(
        sizedWorkspace({ ...resized(), assembly: assembled.assembly }, sheet, {
          build: thinner
        })
      );
      await screen.findByText('Model changed');
      await held(keptHeld);
      expect(saved).toEqual([]);
    });

    it('holds a kept drawing whose sheet listed no parts when it was kept, once one is added (PR 3 review)', async () => {
      const plain = front();
      const exploded: DrawingSheet = {
        ...plain,
        annotations: [],
        views: [{ ...plain.views[0]!, exploded: true }]
      };
      const sheet = await updated(assembled, exploded, {});
      const view = render(sizedWorkspace(assembled, sheet));
      await drawn(1);
      expect(visibleSpan(await exported('SVG'))).toBe(40);
      saved.length = 0;
      // Out of date, and a parts list is added: the drawing kept read its
      // parts list before the sheet listed parts.
      view.rerender(
        sizedWorkspace(
          { ...resized(), assembly: assembled.assembly },
          listed(sheet)
        )
      );
      await screen.findByText('Model changed');
      await held(keptHeld);
      expect(saved).toEqual([]);
    });

    it('exports the drawing kept of a part drawn from its row once that row is made active, as drawn (PR 3)', async () => {
      const sheet = partFenced(front(), assembled, [[bodyId, NARROW]]);
      const view = render(sizedWorkspace(assembled, sheet));
      await drawn(1);
      expect(visibleSpan(await exported('SVG'))).toBe(40);
      saved.length = 0;
      // Narrow made active: the sheet is out of date, and shows the drawing
      // it keeps, which drew the pinned part from Narrow's build and kept
      // that build's plate: exported as drawn, never held for it.
      const narrowActive = activateConfiguration(assembled, { rowId: NARROW });
      view.rerender(sizedWorkspace(narrowActive, sheet));
      await screen.findByText('Model changed');
      expect(screen.queryByText(keptHeld)).toBeNull();
      expect(visibleSpan(await exported('SVG'))).toBe(40);
    });

    it('says a failure that withholds the Update ahead of the hold on a kept drawing (re-check)', async () => {
      // A note on the paper names the plate: the drawing kept of it is
      // held (PR 3 releases one with nothing uncertain on the part).
      const plain = front();
      const sheet = partFenced(
        { ...plain, annotations: [...plain.annotations!, paperNote] },
        assembled,
        [[bodyId, NARROW]]
      );
      const onCommand = vi.fn<Props['onCommand']>(() => true);
      const view = render(sizedWorkspace(assembled, sheet, { onCommand }));
      await drawn(1);
      await held(unread);
      saved.length = 0;
      // The model changes and a feature fails: the sheet shows the drawing
      // it kept, whose Update the failure withholds. Updating cannot clear
      // the hold, so the failure is what is said: fix it first.
      view.rerender(
        sizedWorkspace({ ...resized(), assembly: assembled.assembly }, sheet, {
          onCommand,
          failedFeatures: ['Revolve 1']
        })
      );
      await held(
        '“Revolve 1” failed to rebuild, so this sheet would not show the design. Fix or suppress the failed feature in History, then Update the sheet to export it.'
      );
      expect(screen.queryByText(keptHeld)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
      expect(onCommand).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    });

    it('holds the export of a drawing kept before a parts list was added (re-check)', async () => {
      // Drawn and kept while the sheet listed nothing: drawn as Wide has
      // the plate then.
      const plain = fenced({ ...front(), annotations: [] }, assembled);
      const view = render(sizedWorkspace(assembled, plain));
      await drawn(1);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Export SVG' })).toBeEnabled()
      );
      // A parts list is added: the part is now drawn from Narrow, so the
      // sheet is out of date, and the Wide drawing it keeps is held.
      view.rerender(sizedWorkspace(assembled, listed(plain)));
      await screen.findByText('Model changed');
      await held(keptHeld);
      expect(saved).toEqual([]);
    });
  });
});

/**
 * #2463 (PR 3): a view pinned to a row draws, measures and weighs that
 * row's one answer from the worker (`drawConfigurationRow`): one request
 * per row, nothing of it asked for apart, and nothing the worker could not
 * answer kept as anyone's answer or asked for again by a render.
 */
describe('DrawingWorkspace: pinned rows read one answer per row', () => {
  beforeEach(() => {
    resetRetainedProjections();
    saved.length = 0;
  });
  afterEach(cleanup);

  /** The row answer every pinned view of these tests reads. */
  const answer = (options: DrawRowOptions = {}) =>
    drawRowFrom((row) => Promise.resolve({ bodies: rowBodies(row) }), options);

  it('draws, measures and weighs a pinned view from one request, and meshes nothing of its row apart', async () => {
    const tessellated: ProjectDocument[] = [];
    const requestDrawRow = vi.fn(
      answer({
        solve: (applied) => ({ ...applied, name: 'Narrow as solved' })
      })
    );
    render(
      workspace(
        { ...configured(WIDE), drawings: { sheets: [twoFronts()] } },
        {
          requestDrawRow,
          requestTessellation: (document, ids) => {
            tessellated.push(document);
            return tessellateWith(rowBodies)(document, ids);
          }
        }
      )
    );
    const canvas = await drawn();
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    // The active row's view is meshed as ever; Narrow's is not meshed at
    // all: its outlines, dimensions and mass are its one answer's.
    expect(
      tessellated.filter(
        (document) => document.configurations!.activeRowId === NARROW
      )
    ).toHaveLength(0);
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front · Narrow view' })
    );
    const readout = await screen.findByRole('group', {
      name: 'Mass properties · Narrow'
    });
    await within(readout).findByText('volume');
    expect(readout).toHaveTextContent('volume7840 mm³');
    expect(readout).toHaveTextContent('center of mass20, 14, 3.5 mm');
    expect(requestDrawRow).toHaveBeenCalledTimes(1);
    expect(requestDrawRow.mock.calls[0]![1]).toBe(NARROW);
    expect(requestDrawRow.mock.calls[0]![2]).toEqual({
      bodyIds: [bodyId],
      sections: []
    });
  });

  it('draws a failed row as nothing, labelled Not built, and weighs nothing', async () => {
    render(
      workspace(
        { ...configured(WIDE), drawings: { sheets: [twoFronts()] } },
        {
          requestDrawRow: async () => ({
            kind: 'failed',
            stage: 'solve',
            reason: 'Profile is Over-constrained.',
            sketchId: 'sketch_profile',
            status: 'Over-constrained',
            transient: false
          })
        }
      )
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    const reason =
      "Failed — Narrow: sketch Profile can't be solved — over-constrained.";
    await within(canvas).findByText('Front · Narrow — Not built');
    expect(
      within(canvas)
        .getByText(`Front · Narrow — ${reason}`)
        .tagName.toLowerCase()
    ).toBe('title');
    expect(canvas.querySelectorAll('.drawing-view.is-not-built')).toHaveLength(
      1
    );
    expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled();
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front · Narrow view' })
    );
    const readout = await screen.findByRole('group', {
      name: 'Mass properties · Narrow'
    });
    expect(await within(readout).findByRole('alert')).toHaveTextContent(
      `${reason} No mass properties.`
    );
    expect(within(readout).queryByText('volume')).toBeNull();
  });

  it('asks a bounded number of times, and renders a bounded number of times, while the worker is down (#2463)', async () => {
    let renders = 0;
    const requestDrawRow = vi.fn<NonNullable<Props['requestDrawRow']>>(() =>
      Promise.reject(workerOutage('Geometry worker restarted.', true))
    );
    const document = {
      ...configured(WIDE),
      drawings: { sheets: [twoFronts()] }
    };
    render(
      <Profiler id="draw" onRender={() => (renders += 1)}>
        {workspace(document, { requestDrawRow })}
      </Profiler>
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await within(canvas).findByText(
      'Front · Narrow — Geometry worker restarted.'
    );
    expect(within(canvas).queryByText(/Not built/)).toBeNull();
    const settledRenders = renders;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    // Nothing more is asked, and nothing more is rendered, until the worker
    // respawns, a font lands, or the model changes.
    expect(requestDrawRow).toHaveBeenCalledTimes(3);
    expect(renders).toBe(settledRenders);
    expect(renders).toBeLessThan(40);
  });

  it('draws a row once the worker respawns, though nothing was edited (#2463)', async () => {
    let down = true;
    const built = answer();
    const requestDrawRow = vi.fn<NonNullable<Props['requestDrawRow']>>(
      (...args) =>
        down
          ? Promise.reject(workerOutage('Geometry worker restarted.', true))
          : built(...args)
    );
    const document = {
      ...configured(WIDE),
      drawings: { sheets: [twoFronts()] }
    };
    const view = render(
      workspace(document, { requestDrawRow, workerSpawns: 0 })
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await within(canvas).findByText(
      'Front · Narrow — Geometry worker restarted.'
    );
    // The worker comes back on its own: a respawn, and no edit.
    down = false;
    view.rerender(workspace(document, { requestDrawRow, workerSpawns: 1 }));
    await within(await drawn()).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    expect(requestDrawRow).toHaveBeenCalledTimes(4);
  });

  it('weighs a row once the worker is back: never a final "No mass properties" for the moment (#2463)', async () => {
    let down = true;
    const built = answer();
    const requestDrawRow = vi.fn<NonNullable<Props['requestDrawRow']>>(
      (...args) =>
        down
          ? Promise.reject(workerOutage('Geometry worker restarted.', true))
          : built(...args)
    );
    const document = {
      ...configured(WIDE),
      drawings: { sheets: [twoFronts()] }
    };
    const view = render(
      workspace(document, { requestDrawRow, workerSpawns: 0 })
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await within(canvas).findByText(
      'Front · Narrow — Geometry worker restarted.'
    );
    await userEvent.click(
      within(canvas).getByRole('button', { name: 'Front · Narrow view' })
    );
    const readout = await screen.findByRole('group', {
      name: 'Mass properties · Narrow'
    });
    await within(readout).findByText("Couldn't measure — worker unavailable.");
    expect(readout).not.toHaveTextContent('No mass properties');
    down = false;
    view.rerender(workspace(document, { requestDrawRow, workerSpawns: 1 }));
    await within(readout).findByText('volume');
    expect(readout).toHaveTextContent('volume7840 mm³');
  });

  it('draws a row view again after its answer was let go off screen, with no view left waiting (#2463)', async () => {
    resetRetainedProjections({ inactiveRowBodiesBytes: 0 });
    const front = twoFronts().views[0]!;
    const sheetOf = (name: string, row: string, dimension: string) => {
      const view: DrawingView = {
        ...front,
        viewId: `dview_${row}` as DrawingViewId,
        configurationId: row
      };
      return fenced({
        ...twoFronts(),
        sheetId: `dsht_${row}` as DrawingSheetId,
        name,
        source: { fingerprint: 'v1:any' },
        views: [view],
        annotations: [across(view.viewId, dimension)]
      });
    };
    render(
      workspace(
        {
          ...configured(BARE),
          drawings: {
            sheets: [
              sheetOf('Sheet 1', NARROW, 'dann_n'),
              sheetOf('Sheet 2', WIDE, 'dann_w')
            ]
          }
        },
        { requestDrawRow: answer() }
      )
    );
    await within(await drawn(1)).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    await within(await drawn(1, 'Sheet 2')).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    // Back on Sheet 1: its outlines were kept, its row's answer was not.
    // The view is drawn and measured from the answer asked for again, and
    // nothing waits for two builds to agree.
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 1' }));
    const canvas = await drawn(1);
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeEnabled()
    );
  });

  it('draws a row again, off screen too, once the font its build waited on lands', async () => {
    // Narrow's text cut waits on a font: until it lands Narrow builds 40
    // wide, then 45. Its sheet is left for another before the font lands.
    let fontLanded = false;
    const widthOf = (row: ProjectDocument) =>
      row.configurations!.activeRowId === NARROW ? (fontLanded ? 45 : 40) : 70;
    const build = (row: ProjectDocument): Record<string, BodyRepresentation> =>
      row.configurations!.activeRowId === BARE
        ? {}
        : { [bodyId]: plate(widthOf(row)) };
    const requestDrawRow = vi.fn(
      drawRowFrom((row) => Promise.resolve({ bodies: build(row) }), {
        waiting: (rowId) => rowId === NARROW && !fontLanded
      })
    );
    const front = twoFronts().views[0]!;
    const sheetOf = (name: string, row: string, dimension: string) => {
      const view: DrawingView = {
        ...front,
        viewId: `dview_${row}` as DrawingViewId,
        configurationId: row
      };
      return fenced({
        ...twoFronts(),
        sheetId: `dsht_${row}` as DrawingSheetId,
        name,
        source: { fingerprint: 'v1:any' },
        views: [view],
        annotations: [across(view.viewId, dimension)]
      });
    };
    const document = {
      ...configured(BARE),
      drawings: {
        sheets: [
          sheetOf('Sheet 1', NARROW, 'dann_n'),
          sheetOf('Sheet 2', WIDE, 'dann_w')
        ]
      }
    };
    const shown = (resources: string) =>
      workspace(document, { build, requestDrawRow, resources });
    const view = render(shown('0'));
    await within(await drawn(1)).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    await within(await drawn(1, 'Sheet 2')).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    // The font lands while Sheet 1 is off screen.
    fontLanded = true;
    view.rerender(shown('1'));
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 1' }));
    const canvas = await drawn(1);
    // Its outlines are drawn again from the new answer, not kept from the
    // one that waited, and its dimension measures that same answer.
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 45'
    });
    const svg = svgTexts(await exported('SVG'));
    expect(svg).toContain('45');
    expect(svg).not.toContain('40');
    // Narrow was asked for twice: before and after the font.
    expect(
      requestDrawRow.mock.calls.filter(([, rowId]) => rowId === NARROW)
    ).toHaveLength(2);
  });

  it('cuts an active row’s section again after the worker restarts under it, never refusing it for good (#2463)', async () => {
    const base = twoFronts();
    const front: DrawingView = base.views[0]!;
    const section: DrawingView = {
      viewId: 'dvw_section' as DrawingViewId,
      orientation: 'right',
      bodyIds: [bodyId],
      centerMm: { x: front.centerMm.x + 140, y: front.centerMm.y },
      hiddenLines: false,
      section: { sourceViewId: front.viewId, label: 'A', depth: -35 }
    };
    const whole = plate(70);
    const clip = (values: ArrayLike<number>) =>
      Array.from(values, (value, index) =>
        index % 3 === 0 ? Math.min(value, 35) : value
      );
    const half = {
      ...projectionBodyInput({
        ...whole,
        mesh: {
          ...whole.mesh,
          vertices: Float32Array.from(clip(whole.mesh.vertices))
        }
      })!,
      cutFaces: [4],
      edgeTopology: whole.topology!.edges.map((edge) => ({
        ...edge,
        points: clip(edge.points)
      }))
    };
    let calls = 0;
    const requestSection = vi.fn(() => {
      calls += 1;
      return calls === 1
        ? Promise.reject(workerOutage('Geometry worker restarted.', true))
        : Promise.resolve({ [bodyId]: half });
    });
    const depth: DrawingLinearDimension = {
      ...across(section.viewId, 'dann_cut'),
      from: { edge: { bodyId, hash: 201 }, anchor: 'first' },
      to: { edge: { bodyId, hash: 201 }, anchor: 'second' }
    };
    const sheet = fenced(
      {
        ...base,
        views: [front, section],
        annotations: [depth]
      },
      configured(WIDE)
    );
    render(
      workspace(
        { ...configured(WIDE), drawings: { sheets: [sheet] } },
        { requestSection }
      )
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 28'
    });
    expect(requestSection.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
  it('asks again for a row whose answer waited on a font that landed while it was being built (#2463)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waited = answer({ waiting: () => true });
    const built = answer();
    let calls = 0;
    const requestDrawRow = vi.fn<NonNullable<Props['requestDrawRow']>>(
      async (...args) => {
        calls += 1;
        if (calls === 1) {
          await gate;
          return waited(...args);
        }
        return built(...args);
      }
    );
    const document = {
      ...configured(WIDE),
      drawings: { sheets: [twoFronts()] }
    };
    const view = render(
      workspace(document, { requestDrawRow, resources: '0' })
    );
    await waitFor(() => expect(requestDrawRow).toHaveBeenCalledTimes(1));
    // The font lands while the row is being built without it.
    view.rerender(workspace(document, { requestDrawRow, resources: '1' }));
    await act(async () => {
      release();
      await gate;
    });
    // Its answer waited on the font that has since landed: asked again at
    // once, never left loading.
    const canvas = await drawn();
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    expect(requestDrawRow).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeEnabled()
    );
  });

  it('never exports a view drawn from an answer that waited on a font, nor calls the sheet up to date (#2463)', async () => {
    render(
      workspace(
        { ...configured(WIDE), drawings: { sheets: [twoFronts()] } },
        { requestDrawRow: answer({ waiting: () => true }), resources: '0' }
      )
    );
    const canvas = await drawn();
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    const reason =
      'A configuration on this sheet waits for a font or imported file. Export once it has built.';
    for (const format of ['PDF', 'SVG', 'DXF'])
      await waitFor(() => {
        const button = screen.getByRole('button', {
          name: `Export ${format}`
        });
        expect(button).toBeDisabled();
        expect(button.title).toBe(reason);
      });
    expect(screen.queryByText('Drawing up to date')).toBeNull();
  });

  it('leaves only the view whose body its row does not build undrawn, and draws the others (#2463)', async () => {
    // Narrow hides Other: of two views on Narrow, the one drawing Other is
    // not built, and the one drawing the plate is drawn and measured.
    const other = 'body_other' as BodyId;
    const build = (row: ProjectDocument): Record<string, BodyRepresentation> =>
      row.configurations!.activeRowId === NARROW
        ? { [bodyId]: plate(40) }
        : {
            [bodyId]: plate(70),
            [other]: { ...plate(30), bodyId: other, name: 'Other' }
          };
    const [first, second] = twoFronts().views;
    const plateView: DrawingView = { ...first!, configurationId: NARROW };
    const otherView: DrawingView = {
      ...second!,
      configurationId: NARROW,
      bodyIds: [other]
    };
    const model = { ...configured(WIDE), bodyOrder: [bodyId, other] };
    const sheet = fenced(
      {
        ...twoFronts(),
        source: { fingerprint: 'v1:any' },
        views: [plateView, otherView],
        annotations: [across(plateView.viewId, 'dann_plate')]
      },
      model
    );
    render(workspace({ ...model, drawings: { sheets: [sheet] } }, { build }));
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    await within(canvas).findByText('Front · Narrow — Not built');
    expect(canvas.querySelectorAll('.drawing-view.is-not-built')).toHaveLength(
      1
    );
    expect(
      within(canvas)
        .getByText('Front · Narrow — Not built')
        .closest('.drawing-view')!
        .querySelector('title')
    ).toHaveTextContent(/is not built in this configuration\.$/);
  });

  it('counts all an answer keeps (meshes, cuts and its document) against the budget, not just its bodies (#2463)', async () => {
    // A budget the plate alone fits, but not the plate with its mesh and
    // its document: Narrow's answer is let go once its sheet is off screen.
    resetRetainedProjections({
      inactiveRowBodiesBytes: rowBodiesBytes({ [bodyId]: plate(40) }) + 64
    });
    const front = twoFronts().views[0]!;
    const sheetOf = (name: string, row: string, dimension: string) => {
      const view: DrawingView = {
        ...front,
        viewId: `dview_${row}` as DrawingViewId,
        configurationId: row
      };
      return fenced({
        ...twoFronts(),
        sheetId: `dsht_${row}` as DrawingSheetId,
        name,
        source: { fingerprint: 'v1:any' },
        views: [view],
        annotations: [across(view.viewId, dimension)]
      });
    };
    render(
      workspace(
        {
          ...configured(BARE),
          drawings: {
            sheets: [
              sheetOf('Sheet 1', NARROW, 'dann_n'),
              sheetOf('Sheet 2', WIDE, 'dann_w')
            ]
          }
        },
        { requestDrawRow: answer() }
      )
    );
    await within(await drawn(1)).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    await within(await drawn(1, 'Sheet 2')).findByRole('button', {
      name: 'Horizontal dimension 70'
    });
    await waitFor(() => {
      const held = Object.keys(retainedRowBodyIds(project.projectId).cached);
      expect(held).toHaveLength(1);
      expect(held[0]).toContain(WIDE);
    });
  });

  it('draws a view its row’s waiting build lacked a body for once the font lands (#2554)', async () => {
    // Narrow's first build waits on a font and has no plate yet: its view
    // is not built. The font lands, and the next build has the plate.
    let landed = false;
    const requestDrawRow = vi.fn(
      drawRowFrom(
        (row) =>
          Promise.resolve({
            bodies:
              landed || row.configurations!.activeRowId !== NARROW
                ? rowBodies(row)
                : {}
          }),
        { waiting: () => !landed }
      )
    );
    const document = {
      ...configured(WIDE),
      drawings: { sheets: [twoFronts()] }
    };
    const view = render(
      workspace(document, { requestDrawRow, resources: '0' })
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await within(canvas).findByText('Front · Narrow — Not built');
    landed = true;
    view.rerender(workspace(document, { requestDrawRow, resources: '1' }));
    await within(await drawn()).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    expect(canvas.querySelectorAll('.drawing-view.is-not-built')).toHaveLength(
      0
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeEnabled()
    );
  });

  it('asks again for a row whose build waited once the worker respawns, and exports it (#2554)', async () => {
    // An import's download failed for the moment: Narrow's build waited on
    // it. No font lands and nothing is edited; the worker respawns.
    let waiting = true;
    const requestDrawRow = vi.fn(answer({ waiting: () => waiting }));
    const document = {
      ...configured(WIDE),
      drawings: { sheets: [twoFronts()] }
    };
    const view = render(
      workspace(document, { requestDrawRow, resources: '0', workerSpawns: 0 })
    );
    await within(await drawn()).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled()
    );
    waiting = false;
    view.rerender(
      workspace(document, { requestDrawRow, resources: '0', workerSpawns: 1 })
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export SVG' })).toBeEnabled()
    );
    expect(requestDrawRow).toHaveBeenCalledTimes(2);
  });

  it('refuses only the section that draws a body its row does not build, never another cut by the same plane (#2554)', async () => {
    const other = 'body_other' as BodyId;
    const base = twoFronts();
    const front: DrawingView = { ...base.views[0]!, configurationId: NARROW };
    const sectionOf = (id: string, bodies: BodyId[], x: number) =>
      ({
        viewId: id as DrawingViewId,
        orientation: 'right',
        bodyIds: bodies,
        centerMm: { x, y: front.centerMm.y },
        hiddenLines: false,
        configurationId: NARROW,
        section: { sourceViewId: front.viewId, label: 'A', depth: -20 }
      }) as DrawingView;
    // Two sections of Narrow on one plane: one of the plate, one of a body
    // Narrow does not build.
    const plateCut = sectionOf('dvw_plate', [bodyId], front.centerMm.x + 110);
    const otherCut = sectionOf('dvw_other', [other], front.centerMm.x + 200);
    // The Narrow plate's x <= 20 half, cut at x = 20.
    const whole = plate(40);
    const clip = (values: ArrayLike<number>) =>
      Array.from(values, (value, index) =>
        index % 3 === 0 ? Math.min(value, 20) : value
      );
    const half = {
      ...projectionBodyInput({
        ...whole,
        mesh: {
          ...whole.mesh,
          vertices: Float32Array.from(clip(whole.mesh.vertices))
        }
      })!,
      cutFaces: [4],
      crossed: true as const,
      edgeTopology: whole.topology!.edges.map((edge) => ({
        ...edge,
        points: clip(edge.points)
      }))
    };
    const missing = `Body ${other} has no exact geometry to draw.`;
    // As the worker answers: the plate cut, the body Narrow does not build
    // left out of the cut and named.
    const built = answer({
      section: (_row, ids) =>
        Promise.resolve(ids.includes(bodyId) ? { [bodyId]: half } : {})
    });
    const requestDrawRow = vi.fn<NonNullable<Props['requestDrawRow']>>(
      async (...args) => {
        const result = await built(...args);
        if (result.kind === 'failed') return result;
        const [, , ask] = args;
        for (const section of ask.sections)
          if (section.bodyIds.includes(other)) {
            const made = result.sections[section.key]!;
            result.sections[section.key] = {
              ...made,
              missing: { [other]: missing }
            };
          }
        return result;
      }
    );
    const depth: DrawingLinearDimension = {
      ...across(plateCut.viewId, 'dann_cut'),
      from: { edge: { bodyId, hash: 201 }, anchor: 'first' },
      to: { edge: { bodyId, hash: 201 }, anchor: 'second' }
    };
    const model = { ...configured(WIDE), bodyOrder: [bodyId, other] };
    const sheet = fenced(
      {
        ...base,
        source: { fingerprint: 'v1:any' },
        views: [front, plateCut, otherCut],
        annotations: [across(front.viewId, 'dann_front'), depth]
      },
      model
    );
    // The active row (Wide) builds both: the sheet places every view.
    const build = (row: ProjectDocument): Record<string, BodyRepresentation> =>
      row.configurations!.activeRowId === NARROW
        ? { [bodyId]: plate(40) }
        : {
            [bodyId]: plate(70),
            [other]: { ...plate(30), bodyId: other, name: 'Other' }
          };
    render(
      workspace(
        { ...model, drawings: { sheets: [sheet] } },
        { requestDrawRow, build }
      )
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    // The plate's section is cut and measured; so is the Front beside it.
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 28'
    });
    await within(canvas).findByRole('button', {
      name: 'Horizontal dimension 40'
    });
    // Only the section drawing the body Narrow does not build is refused.
    await within(canvas).findByText(new RegExp(`— ${missing}$`));
    expect(
      [...canvas.querySelectorAll('.drawing-view-label')].filter((label) =>
        label.textContent?.includes('no exact geometry')
      )
    ).toHaveLength(1);
    // Both sections were asked of Narrow's one build, as one cut.
    const asked = requestDrawRow.mock.calls.at(-1)![2].sections;
    expect(asked).toHaveLength(1);
    expect(asked[0]!.bodyIds).toEqual([bodyId, other].sort());
  });
});
