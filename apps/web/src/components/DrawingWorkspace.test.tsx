import type { LiveStall } from '../lib/liveStall';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands,
  type AnyCommand
} from '@openzcad/command-system';
import {
  addConfigurationRow,
  addPrimitiveFeature,
  buildConfigurationRowWith,
  createConfigurations,
  createProjectDocument
} from '@openzcad/document-core';
import {
  createDrawingSheetId,
  drawingPaperPerModelUnit,
  formatDrawingScale,
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingLinearDimension,
  type DrawingEdgeRef,
  type DrawingSectionStep,
  type DrawingSheet,
  type DrawingTolerance,
  type DrawingViewId,
  type DrawingFeatureControlFrame,
  type UnitSystem,
  type ProjectDocument
} from '@openzcad/shared';
import type { DrawRowResult } from '@openzcad/kernel-adapter/exact';
import {
  DrawingWorkspace,
  keptDrawingWhen,
  resetRetainedProjections
} from './DrawingWorkspace';
import { AppShell } from './AppShell';
import CompactModeTray from './compact/CompactModeTray';
import { CompactTrayHostContext } from './compact/compactSlots';
import { ANNOTATION_TOOLS } from '../lib/drawing/toolKeys';
import {
  DRAWING_NO_SHEET_REASON,
  type DrawingToolBridge
} from '../lib/drawing/toolActions';
import { ANNOTATION_TOOL_LABELS } from '../lib/drawing/annotationPicking';
import { DrawingProjectionClient } from '../lib/drawing/projectionClient';
import { viewPageBox, viewPlacementIssue } from '../lib/drawing/sheetPage';
import { WHEEL_DEVICE_STORAGE_KEY } from '../lib/wheelDeviceMemory';
import {
  ACTIVE_SHEET_STORAGE_KEY,
  loadActiveSheet
} from '../lib/drawing/activeSheetMemory';
import {
  rowFencedFingerprint,
  viewConfigurationRows
} from '../lib/drawing/viewConfigurations';
import {
  createStarterSheet,
  drawingSourceFingerprint,
  estimateViewExtent,
  projectionBodyInput,
  type SectionBodyInput
} from '../lib/drawing/sheetSources';
import {
  projectView,
  type ProjectionBodyInput
} from '../lib/drawing/projectView';
import type * as SheetSources from '../lib/drawing/sheetSources';
import type * as DesktopBridge from '../lib/desktopBridge';
import { COMPACT_PANEL_ORDER } from './compact/panelSheet';

// A drawing export is saved here, not downloaded.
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

// Pass-through, counted: fingerprinting is the costly step a drag must skip.
vi.mock('../lib/drawing/sheetSources', async (importOriginal) => {
  const actual = await importOriginal<typeof SheetSources>();
  return {
    ...actual,
    drawingSourceFingerprint: vi.fn(actual.drawingSourceFingerprint)
  };
});

const bodyId = 'body_cube' as BodyId;

/**
 * A 10 mm cube at the origin with outward-wound faces and its 12 edges;
 * `exact` publishes each face's plane, as the kernel does.
 */
function cube(size = 10, exact = false): BodyRepresentation {
  const s = size;
  const corners = [
    [0, 0, 0],
    [s, 0, 0],
    [s, s, 0],
    [0, s, 0],
    [0, 0, s],
    [s, 0, s],
    [s, s, s],
    [0, s, s]
  ];
  const quads = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [1, 2, 6, 5],
    [0, 4, 7, 3]
  ];
  const indices = quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
  const edgePairs = [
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
    name: 'Cube',
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from(corners.flat()),
      indices: Uint32Array.from(indices)
    },
    faceCount: 6,
    color: '#888888',
    exportableStep: true,
    consumed: false,
    volume: s ** 3,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: s, y: s, z: s } },
    topology: {
      faces: quads.map((_, index) => ({
        topologyId: `f${index}`,
        hash: 100 + index,
        triangleStart: index * 2,
        triangleCount: 2,
        ...(exact ? { geometry: CUBE_PLANES(s)[index]! } : {})
      })),
      edges: edgePairs.map(([a, b], index) => ({
        topologyId: `e${index}`,
        hash: 200 + index + s,
        points: [...corners[a!]!, ...corners[b!]!]
      }))
    }
  };
}

/**
 * The geometry worker's canonical tessellation, stood in for by each body's
 * display mesh: these synthetic cubes have no exact geometry to mesh.
 */
function displayTessellation(
  bodies: Record<string, BodyRepresentation>
): (
  document: ProjectDocument,
  bodyIds: BodyId[]
) => Promise<Record<string, ProjectionBodyInput>> {
  return (_document, bodyIds) =>
    Promise.resolve(
      Object.fromEntries(
        bodyIds.flatMap((id) => {
          const input = bodies[id] ? projectionBodyInput(bodies[id]) : null;
          return input ? [[id, input]] : [];
        })
      )
    );
}

/** v73: the cube with its edges published as straight lines. */
function straightCube(): BodyRepresentation {
  const body = cube();
  body.topology!.edges = body.topology!.edges.map((edge) => ({
    ...edge,
    curve: { type: 'LINE' }
  }));
  return body;
}

/** The cube's faces, in `quads` order, as exact planes. */
function CUBE_PLANES(s: number) {
  const plane = (x: number, y: number, z: number, planeOffset: number) => ({
    surfaceType: 'plane',
    area: s * s,
    center: { x: 0, y: 0, z: 0 },
    normal: { x, y, z },
    planeOffset
  });
  return [
    plane(0, 0, -1, 0),
    plane(0, 0, 1, s),
    plane(0, -1, 0, 0),
    plane(0, 1, 0, s),
    plane(1, 0, 0, s),
    plane(-1, 0, 0, 0)
  ];
}

function setup(
  options: {
    sheet?: DrawingSheet;
    additionalSheets?: DrawingSheet[];
    size?: number;
    exactFaces?: boolean;
    /** v73: the cube's edges published as straight lines. */
    straightEdges?: boolean;
    editDisabledReason?: string | null;
    geometryPending?: boolean;
    /** #3000: what the pending model will not finish by itself. */
    geometryStall?: LiveStall | null;
    previewAnnotations?: Parameters<
      typeof DrawingWorkspace
    >[0]['previewAnnotations'];
    onToolBridge?: Parameters<typeof DrawingWorkspace>[0]['onToolBridge'];
    /** Inside the compact workspace, whose tray holds Draw's actions. */
    compact?: boolean;
    projectName?: string;
  } = {}
) {
  const base = createProjectDocument(
    options.projectName ?? 'Bracket',
    toUserId('test')
  );
  const document: ProjectDocument = {
    ...base,
    bodyOrder: [bodyId],
    ...(options.sheet
      ? {
          drawings: {
            sheets: [options.sheet, ...(options.additionalSheets ?? [])]
          }
        }
      : {})
  };
  const body = options.straightEdges
    ? straightCube()
    : cube(options.size, options.exactFaces);
  const bodies = { [bodyId]: body };
  const onCommand = vi.fn((_command: AnyCommand) => true);
  const onStatus = vi.fn();
  const onAnnounceUndoable = vi.fn();
  const workspaceFor = (model: {
    geometryPending?: boolean;
    geometryStall?: LiveStall | null;
  }) => (
    <DrawingWorkspace
      document={document}
      bodies={bodies}
      geometryPending={model.geometryPending ?? false}
      geometryStall={model.geometryStall ?? null}
      previewAnnotations={options.previewAnnotations}
      defaultBodyIds={[bodyId]}
      requestTessellation={displayTessellation(bodies)}
      editDisabledReason={options.editDisabledReason ?? null}
      onCommand={onCommand}
      onStatus={onStatus}
      onAnnounceUndoable={onAnnounceUndoable}
      onToolBridge={options.onToolBridge}
    />
  );
  const workspace = workspaceFor(options);
  const { rerender } = render(
    options.compact ? (
      <CompactTrayHostContext.Provider value={{ host: null, setHost() {} }}>
        {workspace}
      </CompactTrayHostContext.Provider>
    ) : (
      workspace
    )
  );
  /** The same workspace, given the model's state anew (not compact). */
  const updateModel = (model: Parameters<typeof workspaceFor>[0]) =>
    rerender(workspaceFor(model));
  return { onCommand, onStatus, onAnnounceUndoable, updateModel };
}

function starter(fingerprint: string): DrawingSheet {
  return createStarterSheet({
    name: 'Sheet 1',
    bodyIds: [bodyId],
    bodies: { [bodyId]: cube() },
    units: 'mm',
    paper: { size: 'A3', orientation: 'landscape' },
    projectionAngle: 'first',
    fingerprint
  });
}

/**
 * F06 (#2463): a host's row build, through the one row build: each row
 * builds `bodies`, except that `failSolve` fails its sketch solve.
 */
function rowBuildOf(
  bodies: Record<string, BodyRepresentation>,
  failSolve: ReadonlySet<string> = new Set()
) {
  return async (
    document: ProjectDocument,
    rowId: string,
    ask: { bodyIds: BodyId[] }
  ): Promise<DrawRowResult> => {
    const landed = await buildConfigurationRowWith(document, rowId, {
      solve: async (_source, row) => {
        if (failSolve.has(rowId))
          throw Object.assign(new Error('Pegs is Constraints conflict.'), {
            sketchId: 'sketch_pegs',
            status: 'Constraints conflict'
          });
        return row;
      },
      build: async () => ({ built: null, clean: true, waiting: false })
    });
    if (landed.kind === 'failed')
      return {
        kind: 'failed',
        stage: landed.stage,
        reason: landed.reason,
        sketchId: 'sketch_pegs',
        status: 'Constraints conflict',
        transient: false
      };
    const tessellations = await displayTessellation(bodies)(
      landed.row,
      ask.bodyIds
    );
    return {
      kind: 'built',
      row: landed.row,
      waiting: false,
      geometry: {
        bodyRepresentations: Object.fromEntries(
          ask.bodyIds.flatMap((id) => (bodies[id] ? [[id, bodies[id]]] : []))
        ),
        warnings: [],
        featureWarnings: [],
        updatedAt: '2026-12-01T00:00:00.000Z',
        analysis: 'pending'
      },
      tessellations,
      sections: {},
      mass: {}
    } as unknown as DrawRowResult;
  };
}

describe('DrawingWorkspace', () => {
  it('refuses an entire PDF set when an inactive sheet runs off the paper', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = starter(fingerprint);
    const later = {
      ...starter(fingerprint),
      sheetId: createDrawingSheetId(),
      name: 'Out of bounds'
    };
    later.views[0]!.scale = { numerator: 50, denominator: 1 };
    const { onStatus } = setup({ sheet, additionalSheets: [later] });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export PDF' })).toBeEnabled()
    );
    savePdf.mockClear();
    fireEvent.click(
      screen.getByRole('button', { name: 'Export all sheets PDF' })
    );
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(
        expect.stringMatching(/Out of bounds:.*runs off the paper/)
      )
    );
    expect(savePdf).not.toHaveBeenCalled();
    expect(
      screen.getByRole('tab', { name: 'Sheet 1', selected: true })
    ).toBeInTheDocument();
  });

  it('waits for a pending model through every sheet, and stops once it never finishes (#3000)', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = starter(fingerprint);
    const later = {
      ...starter(fingerprint),
      sheetId: createDrawingSheetId(),
      name: 'Sheet 2'
    };
    const { onStatus, updateModel } = setup({
      sheet,
      additionalSheets: [later],
      geometryPending: true
    });
    savePdf.mockClear();
    fireEvent.click(
      screen.getByRole('button', { name: 'Export all sheets PDF' })
    );
    // Pending, as after a reload: the batch waits for the restore.
    expect(
      await screen.findByText('Preparing sheet 1 of 2: Sheet 1')
    ).toBeInTheDocument();
    updateModel({ geometryPending: true, geometryStall: null });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('Preparing sheet 1 of 2: Sheet 1')).toBeVisible();
    expect(onStatus).not.toHaveBeenCalled();
    // Never finishing: the batch stops at once, naming why.
    const reason =
      'The model could not be rebuilt: Kernel chunk missing. Edit the model or reload the page to try again.';
    // Out of restarts: no document will be built.
    updateModel({ geometryPending: true, geometryStall: { reason } });
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(`Sheet 1: ${reason}`)
    );
    expect(screen.queryByText(/Preparing sheet/)).toBeNull();
    expect(savePdf).not.toHaveBeenCalled();
    // The sheet's own export says it too, in place of waiting.
    expect(screen.getByRole('button', { name: 'Export PDF' })).toHaveAttribute(
      'title',
      reason
    );
  });

  it('exports every sheet once a pending model finishes, a stall read only while pending (#3000)', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = starter(fingerprint);
    const later = {
      ...starter(fingerprint),
      sheetId: createDrawingSheetId(),
      name: 'Sheet 2'
    };
    const { onStatus, updateModel } = setup({
      sheet,
      additionalSheets: [later],
      geometryPending: true
    });
    savePdf.mockClear();
    fireEvent.click(
      screen.getByRole('button', { name: 'Export all sheets PDF' })
    );
    await screen.findByText('Preparing sheet 1 of 2: Sheet 1');
    // A stall said of a model no longer pending is not read.
    updateModel({
      geometryPending: false,
      geometryStall: { reason: 'Stale stall.' }
    });
    await waitFor(() => expect(savePdf).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(onStatus).toHaveBeenCalledWith(
        expect.stringMatching(/^Exported 2 sheets to /)
      )
    );
  });

  it('offers a new sheet on the stage only outside the phone', () => {
    // On the phone the tray's New sheet is the one way to start: the
    // stage's own button asked for the same thing twice (N12).
    setup({ compact: true });
    const empty = screen.getByRole('region', { name: 'Drawings' });
    expect(
      within(empty).getByRole('heading', { name: 'Drawings' })
    ).toBeInTheDocument();
    expect(
      within(empty).queryByRole('button', { name: 'New drawing sheet' })
    ).toBeNull();
    cleanup();
    setup();
    expect(
      screen.getByRole('button', { name: 'New drawing sheet' })
    ).toBeInTheDocument();
  });

  it('waits for ready geometry before offering a new sheet', async () => {
    const { onCommand } = setup({ geometryPending: true });
    const create = screen.getByRole('button', { name: 'New drawing sheet' });
    expect(create).toBeDisabled();
    expect(create).toHaveAttribute(
      'title',
      'Waiting for the model to finish updating.'
    );
    await userEvent.click(create);
    expect(onCommand).not.toHaveBeenCalled();
  });
  it('treats a draft display as geometry still pending', async () => {
    // A released edit's draft mesh and box are refined a moment later: a
    // stored fingerprint and a laid-out view never read them.
    const refined = cube();
    // Its mesh-tightened box is a valid bound, a little looser than refined.
    const draft: BodyRepresentation = {
      ...refined,
      bbox: { ...refined.bbox, max: { ...refined.bbox.max, z: 10.05 } },
      displayQuality: 'draft'
    };
    expect(drawingSourceFingerprint({ [bodyId]: draft }, [bodyId])).toBeNull();
    expect(
      estimateViewExtent({ [bodyId]: draft }, [bodyId], 'front')
    ).toBeNull();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: refined }, [
      bodyId
    ])!;
    const document: ProjectDocument = {
      ...createProjectDocument('Bracket', toUserId('test')),
      bodyOrder: [bodyId],
      drawings: { sheets: [starter(fingerprint)] }
    };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const workspace = (body: BodyRepresentation) => (
      <DrawingWorkspace
        document={document}
        bodies={{ [bodyId]: body }}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation({ [bodyId]: refined })}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={vi.fn()}
      />
    );
    const { rerender } = render(workspace(draft));
    // Pending, not stale: no Update offers to rebind the sheet to the draft.
    expect(screen.queryByRole('button', { name: /Update/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeDisabled();
    rerender(workspace(refined));
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
        .disabled
    ).toBe(false);
    expect(onCommand).not.toHaveBeenCalled();
  });
  it('offers an explicit body succession Update instead of a dead-end missing-body warning', async () => {
    const base = addPrimitiveFeature(
      createProjectDocument('Plate', toUserId('test')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      }
    );
    const source = base.bodyOrder[0]!;
    const document = commandFactories
      .filletEdges({
        name: 'Fillet',
        targetBodyId: source,
        edgeHashes: [1],
        size: 1
      })
      .apply(base);
    const target = document.bodyOrder.at(-1)!;
    const bodies = {
      [source]: { ...cube(), bodyId: source, consumed: true },
      [target]: { ...cube(), bodyId: target }
    };
    const sheet = createStarterSheet({
      name: 'Sheet 1',
      bodyIds: [source],
      bodies,
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: 'v1:old'
    });
    document.drawings = { sheets: [sheet] };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    render(
      <DrawingWorkspace
        document={document}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[target]}
        requestTessellation={displayTessellation(bodies)}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={vi.fn()}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'A body on this sheet was replaced'
    );
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeDisabled();
    expect(onCommand).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    const command = onCommand.mock.calls[0]![0];
    expect(command.kind).toBe('drawing.sheet.update');
    expect(command.payload).toMatchObject({
      sheetId: sheet.sheetId,
      bodyReplacements: [{ from: source, to: target }],
      source: { fingerprint: drawingSourceFingerprint(bodies, [target]) }
    });
  });
  it('starts a sheet with the four standard views, fenced to the model', async () => {
    const { onCommand } = setup();
    await userEvent.click(
      screen.getByRole('button', { name: /New drawing sheet/ })
    );
    expect(onCommand).toHaveBeenCalledTimes(1);
    const command = onCommand.mock.calls[0]![0];
    expect(command.kind).toBe('drawing.sheet.add');
    const { sheet } = command.payload as { sheet: DrawingSheet };
    expect(sheet.views.map((view) => view.orientation)).toEqual([
      'front',
      'top',
      'left',
      'iso'
    ]);
    expect(sheet.source.fingerprint).toBe(
      drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])
    );
  });

  it('refuses a new sheet when every body is hidden, not draws the hidden ones', async () => {
    const base = createProjectDocument('Bracket', toUserId('test'));
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const onStatus = vi.fn();
    render(
      <DrawingWorkspace
        document={{ ...base, bodyOrder: [bodyId] }}
        bodies={{ [bodyId]: cube() }}
        geometryPending={false}
        defaultBodyIds={[]}
        requestTessellation={displayTessellation({ [bodyId]: cube() })}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={onStatus}
      />
    );
    await userEvent.click(
      screen.getByRole('button', { name: /New drawing sheet/ })
    );
    expect(onCommand).not.toHaveBeenCalled();
    expect(onStatus).toHaveBeenCalledWith(
      'Show at least one body to make a drawing of it.',
      { tone: 'warning' }
    );
  });

  it('refuses to start a sheet where the project is read-only', () => {
    setup({ editDisabledReason: 'This shared project is read-only' });
    expect(
      screen.getByRole<HTMLButtonElement>('button', {
        name: /New drawing sheet/
      }).disabled
    ).toBe(true);
  });

  it('draws a current sheet and allows export', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    setup({ sheet: starter(fingerprint) });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    expect(
      canvas.querySelectorAll('.drawing-strokes.is-visible polyline').length
    ).toBeGreaterThan(0);
    expect(screen.queryByRole('status')).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
        .disabled
    ).toBe(false);
  });

  it('retries the views after the projection worker fails', async () => {
    const original = DrawingProjectionClient.prototype.project;
    const project = vi
      .spyOn(DrawingProjectionClient.prototype, 'project')
      .mockImplementationOnce(() =>
        Promise.reject(new Error('The drawing projection worker stopped.'))
      )
      .mockImplementation(function (this: DrawingProjectionClient, ...args) {
        return original.apply(this, args);
      });
    try {
      const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
        bodyId
      ])!;
      setup({ sheet: starter(fingerprint) });
      const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
      await waitFor(() =>
        expect(
          canvas.querySelectorAll('.drawing-view.is-placeholder')
        ).toHaveLength(0)
      );
      expect(project).toHaveBeenCalledTimes(2);
      expect(canvas.textContent).not.toMatch(/worker stopped/);
    } finally {
      project.mockRestore();
    }
  });

  it('draws each view as soon as it is projected, before the rest of the sheet', async () => {
    const project = vi
      .spyOn(DrawingProjectionClient.prototype, 'project')
      .mockImplementationOnce((inputs, views, onView) => {
        // The first view lands; the others are still being projected.
        const first = views[0]!;
        onView?.(first.key, {
          ok: true,
          projection: projectView({
            orientation: first.orientation,
            hiddenLines: first.hiddenLines,
            bodies: first.bodyIds.map((id) => inputs[id]!)
          })
        });
        return new Promise(() => {});
      });
    try {
      const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
        bodyId
      ])!;
      setup({ sheet: starter(fingerprint) });
      const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
      await waitFor(() =>
        expect(
          canvas.querySelectorAll('.drawing-view.is-placeholder')
        ).toHaveLength(3)
      );
      expect(
        canvas.querySelectorAll('.drawing-strokes.is-visible polyline').length
      ).toBeGreaterThan(0);
    } finally {
      project.mockRestore();
    }
  });

  it('keeps the projections when Draw closes and reopens on the same project', async () => {
    const project = vi.spyOn(DrawingProjectionClient.prototype, 'project');
    try {
      const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
        bodyId
      ])!;
      const sheet = starter(fingerprint);
      const base = createProjectDocument('Bracket', toUserId('test'));
      const document: ProjectDocument = {
        ...base,
        bodyOrder: [bodyId],
        drawings: { sheets: [sheet] }
      };
      const requestTessellation = vi.fn(
        displayTessellation({ [bodyId]: cube() })
      );
      const workspace = (shown: ProjectDocument) => (
        <DrawingWorkspace
          document={shown}
          bodies={{ [bodyId]: cube() }}
          geometryPending={false}
          defaultBodyIds={[bodyId]}
          requestTessellation={requestTessellation}
          editDisabledReason={null}
          onCommand={vi.fn(() => true)}
          onStatus={vi.fn()}
        />
      );
      const settled = () =>
        waitFor(() =>
          expect(
            screen
              .getByRole('application', { name: 'Sheet Sheet 1' })
              .querySelectorAll('.drawing-view.is-placeholder')
          ).toHaveLength(0)
        );
      const first = render(workspace(document));
      await settled();
      expect(project).toHaveBeenCalledTimes(1);
      // Off to Build and back: every view is drawn at once, with no
      // tessellation or projection.
      first.unmount();
      const second = render(workspace(document));
      expect(
        screen
          .getByRole('application', { name: 'Sheet Sheet 1' })
          .querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0);
      expect(project).toHaveBeenCalledTimes(1);
      expect(requestTessellation).toHaveBeenCalledTimes(1);
      second.unmount();
      // Another project keeps nothing of this one's.
      const other = createProjectDocument('Other', toUserId('test'));
      render(
        workspace({
          ...other,
          bodyOrder: [bodyId],
          drawings: { sheets: [sheet] }
        })
      );
      await settled();
      expect(project).toHaveBeenCalledTimes(2);
    } finally {
      project.mockRestore();
    }
  });

  it('reopens a project on the sheet last shown on this device (#2104)', async () => {
    window.localStorage.removeItem(ACTIVE_SHEET_STORAGE_KEY);
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheets = [
      starter(fingerprint),
      { ...starter(fingerprint), name: 'Sheet 2' },
      { ...starter(fingerprint), name: 'Sheet 3' }
    ];
    const project = (name: string, shown: DrawingSheet[]): ProjectDocument => ({
      ...createProjectDocument(name, toUserId('test')),
      bodyOrder: [bodyId],
      drawings: { sheets: shown }
    });
    const bracket = project('Bracket', sheets);
    const workspace = (shown: ProjectDocument) => (
      <DrawingWorkspace
        document={shown}
        bodies={{ [bodyId]: cube() }}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation({ [bodyId]: cube() })}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    const shownSheet = () =>
      within(screen.getByRole('tablist', { name: 'Drawing sheets' })).getByRole(
        'tab',
        { selected: true }
      );
    // Opening another project drops this visit's memory of the first, as a
    // reload does: only what this device remembers can bring Sheet 3 back.
    const reopen = (shown: ProjectDocument) => {
      render(workspace(project('Other', [starter(fingerprint)]))).unmount();
      return render(workspace(shown));
    };
    const first = render(workspace(bracket));
    expect(shownSheet()).toHaveAccessibleName('Sheet 1');
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 3' }));
    expect(shownSheet()).toHaveAccessibleName('Sheet 3');
    first.unmount();
    // Again and again: every reopening keeps it.
    for (let reload = 0; reload < 3; reload += 1) {
      const again = reopen(bracket);
      expect(shownSheet()).toHaveAccessibleName('Sheet 3');
      // The sheet shown is the one drawn and exported.
      expect(
        screen.getByRole('application', { name: 'Sheet Sheet 3' })
      ).toBeInTheDocument();
      again.unmount();
    }
    // Deleted since: a remaining sheet opens instead.
    const trimmed = reopen({
      ...bracket,
      drawings: { sheets: sheets.slice(0, 2) }
    });
    expect(shownSheet()).toHaveAccessibleName('Sheet 1');
    expect(
      screen.getByRole('application', { name: 'Sheet Sheet 1' })
    ).toBeInTheDocument();
    trimmed.unmount();
  });

  it('opens another project in the same workspace on its own remembered sheet (#2104)', async () => {
    window.localStorage.removeItem(ACTIVE_SHEET_STORAGE_KEY);
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const project = (name: string): ProjectDocument => ({
      ...createProjectDocument(name, toUserId('test')),
      bodyOrder: [bodyId],
      drawings: {
        sheets: [
          starter(fingerprint),
          { ...starter(fingerprint), name: 'Sheet 2' },
          { ...starter(fingerprint), name: 'Sheet 3' }
        ]
      }
    });
    const workspace = (shown: ProjectDocument, geometryPending = false) => (
      <DrawingWorkspace
        document={shown}
        bodies={geometryPending ? {} : { [bodyId]: cube() }}
        geometryPending={geometryPending}
        defaultBodyIds={geometryPending ? [] : [bodyId]}
        requestTessellation={displayTessellation({ [bodyId]: cube() })}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    const shownSheet = () =>
      within(screen.getByRole('tablist', { name: 'Drawing sheets' })).getByRole(
        'tab',
        { selected: true }
      );
    const bracket = project('Bracket');
    const plate = project('Plate');
    const first = render(workspace(plate));
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    first.unmount();
    const { rerender, unmount } = render(workspace(bracket));
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 3' }));
    rerender(workspace(plate));
    expect(shownSheet()).toHaveAccessibleName('Sheet 2');
    rerender(workspace(bracket));
    expect(shownSheet()).toHaveAccessibleName('Sheet 3');
    // Saved to an account: the same drawing under a new id keeps its sheet,
    // and the new id remembers it.
    const adopted = {
      ...bracket,
      projectId: createProjectDocument('Adopted', toUserId('test')).projectId
    };
    rerender(workspace(adopted));
    expect(shownSheet()).toHaveAccessibleName('Sheet 3');
    expect(loadActiveSheet(adopted.projectId)).toBe(
      bracket.drawings!.sheets[2]!.sheetId
    );
    unmount();
    // A reload starts before the model has rebuilt: the remembered sheet is
    // shown at once, a sheet chosen then is remembered, and the rebuild
    // finishing keeps it.
    render(workspace(plate, true)).unmount();
    const pending = render(workspace(bracket, true));
    expect(shownSheet()).toHaveAccessibleName('Sheet 3');
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 2' }));
    pending.unmount();
    render(workspace(plate, true)).unmount();
    const reloaded = render(workspace(bracket, true));
    expect(shownSheet()).toHaveAccessibleName('Sheet 2');
    reloaded.rerender(workspace(bracket));
    expect(shownSheet()).toHaveAccessibleName('Sheet 2');
    expect(loadActiveSheet(bracket.projectId)).toBe(
      bracket.drawings!.sheets[1]!.sheetId
    );
    // Back to Build and in again, still rebuilding: a sheet chosen then is
    // the one this visit returns to as well.
    reloaded.rerender(workspace(bracket, true));
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 1' }));
    reloaded.unmount();
    const returned = render(workspace(bracket, true));
    expect(shownSheet()).toHaveAccessibleName('Sheet 1');
    returned.rerender(workspace(bracket));
    expect(shownSheet()).toHaveAccessibleName('Sheet 1');
    // A copy shares the sheet ids, yet opens on the sheet it was left on.
    const copy = {
      ...bracket,
      projectId: createProjectDocument('Copy', toUserId('test')).projectId
    };
    returned.rerender(workspace(copy));
    await userEvent.click(screen.getByRole('tab', { name: 'Sheet 3' }));
    returned.rerender(workspace(bracket));
    expect(shownSheet()).toHaveAccessibleName('Sheet 1');
    returned.rerender(workspace(copy));
    expect(shownSheet()).toHaveAccessibleName('Sheet 3');
  });

  it('asks again for views whose projection was cut off when Draw closed', async () => {
    const original = DrawingProjectionClient.prototype.project;
    const project = vi
      .spyOn(DrawingProjectionClient.prototype, 'project')
      // The first workspace closes while its views are still projecting.
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementation(function (this: DrawingProjectionClient, ...args) {
        return original.apply(this, args);
      });
    try {
      const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
        bodyId
      ])!;
      const base = createProjectDocument('Bracket', toUserId('test'));
      const document: ProjectDocument = {
        ...base,
        bodyOrder: [bodyId],
        drawings: { sheets: [starter(fingerprint)] }
      };
      const workspace = () => (
        <DrawingWorkspace
          document={document}
          bodies={{ [bodyId]: cube() }}
          geometryPending={false}
          defaultBodyIds={[bodyId]}
          requestTessellation={displayTessellation({ [bodyId]: cube() })}
          editDisabledReason={null}
          onCommand={vi.fn(() => true)}
          onStatus={vi.fn()}
        />
      );
      const first = render(workspace());
      await waitFor(() => expect(project).toHaveBeenCalledTimes(1));
      first.unmount();
      render(workspace());
      await waitFor(() =>
        expect(
          screen
            .getByRole('application', { name: 'Sheet Sheet 1' })
            .querySelectorAll('.drawing-view.is-placeholder')
        ).toHaveLength(0)
      );
      expect(project).toHaveBeenCalledTimes(2);
    } finally {
      project.mockRestore();
    }
  });

  it("adds a projected view on its projection angle's side of the base", async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = {
      ...starter(fingerprint),
      projectionAngle: 'third' as const
    };
    const front = sheet.views[0]!;
    const { onCommand } = setup({ sheet });
    await userEvent.selectOptions(screen.getByLabelText('New view'), 'bottom');
    await userEvent.click(screen.getByRole('button', { name: /Add view/ }));
    const { view } = onCommand.mock.calls[0]![0].payload as {
      view: DrawingSheet['views'][number];
    };
    expect(view.parentViewId).toBe(front.viewId);
    expect(view.centerMm.x).toBeCloseTo(front.centerMm.x, 9);
    // Third angle: the bottom view sits below the front, clear of it.
    expect(view.centerMm.y).toBeLessThan(front.centerMm.y - 15);
  });

  it('keeps the keys it handles from the workspace shortcuts', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const { onCommand } = setup({ sheet: starter(fingerprint) });
    const reached = vi.fn();
    window.addEventListener('keydown', reached);
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Front view' }));
      screen.getByRole('application', { name: 'Sheet Sheet 1' }).focus();
      await userEvent.keyboard('{ArrowRight}{Delete}');
      expect(onCommand.mock.calls.map(([command]) => command.kind)).toEqual([
        'drawing.view.update',
        'drawing.view.delete'
      ]);
      expect(reached).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', reached);
    }
  });

  it('names what a view or sheet delete removed, with Undo (I2)', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const { onCommand, onAnnounceUndoable } = setup({
      sheet: starter(fingerprint)
    });
    await userEvent.click(screen.getByRole('button', { name: 'Front view' }));
    await userEvent.click(screen.getByRole('button', { name: /Delete view/ }));
    expect(onCommand.mock.calls.at(-1)?.[0].kind).toBe('drawing.view.delete');
    expect(onAnnounceUndoable).toHaveBeenLastCalledWith('Deleted Front view.');

    await userEvent.click(
      screen.getByRole('button', { name: 'Sheet actions' })
    );
    await userEvent.click(
      screen.getByRole('menuitem', { name: /Delete sheet/ })
    );
    expect(onCommand.mock.calls.at(-1)?.[0].kind).toBe('drawing.sheet.delete');
    expect(onAnnounceUndoable).toHaveBeenLastCalledWith(
      'Deleted Sheet 1 and its 4 views.'
    );
  });

  it('waits, rather than drawing or exporting, while the model rebuilds', () => {
    // The completed geometry still matches the sheet, but the document has
    // moved on: it is not the model to draw or export.
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    setup({ sheet: starter(fingerprint), geometryPending: true });
    expect(screen.getByRole('status').textContent).toMatch(
      /Waiting for the model/
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    expect(
      canvas.querySelectorAll('.drawing-view.is-placeholder')
    ).toHaveLength(4);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
        .disabled
    ).toBe(true);
  });

  it('keeps the last drawing, faded and unexportable, while the model rebuilds', async () => {
    const bodies = { [bodyId]: cube() };
    const fingerprint = drawingSourceFingerprint(bodies, [bodyId])!;
    const document: ProjectDocument = {
      ...createProjectDocument('Bracket', toUserId('test')),
      bodyOrder: [bodyId],
      drawings: { sheets: [starter(fingerprint)] }
    };
    const workspace = (pending: boolean) => (
      <DrawingWorkspace
        document={document}
        bodies={bodies}
        geometryPending={pending}
        rebuildProgress={pending ? { name: 'Gear', index: 5, total: 10 } : null}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation(bodies)}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    const { rerender } = render(workspace(false));
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    rerender(workspace(true));
    // The last drawing stays on the paper instead of empty outlines…
    expect(canvas.classList.contains('is-ghost')).toBe(true);
    expect(
      canvas.querySelectorAll('.drawing-strokes.is-visible polyline').length
    ).toBeGreaterThan(0);
    expect(canvas.querySelectorAll('.drawing-view-outline')).toHaveLength(0);
    // …but it is not the model the document holds: nothing reads ready.
    expect(
      canvas.querySelectorAll('.drawing-view.is-placeholder')
    ).toHaveLength(4);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Rebuilding Gear (5 of 10). Showing the last drawing'
    );
    expect(
      screen.getByRole('progressbar', { name: 'Model rebuild' })
    ).toHaveAttribute('aria-valuenow', '5');
    expect(screen.getByRole('button', { name: 'Export PDF' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Horizontal' })).toBeDisabled();
  });

  it('picks tools by key and backs out with Escape, but never from a field', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    setup({ sheet: starter(fingerprint) });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    const horizontal = screen.getByRole('button', { name: 'Horizontal' });
    const reached = vi.fn();
    window.addEventListener('keydown', reached);
    try {
      await userEvent.keyboard('h');
      expect(horizontal).toHaveAttribute('aria-pressed', 'true');
      // Taken before the workspace's modeling shortcuts see it.
      expect(reached).not.toHaveBeenCalled();
      await userEvent.keyboard('{Escape}');
      expect(horizontal).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Select' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await userEvent.click(screen.getByRole('button', { name: 'Front view' }));
      expect(screen.getByLabelText('Center X (mm)')).toBeInTheDocument();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByLabelText('Center X (mm)')).toBeNull();
      await userEvent.type(screen.getByLabelText('Name'), 'h');
      expect(horizontal).toHaveAttribute('aria-pressed', 'false');
    } finally {
      window.removeEventListener('keydown', reached);
    }
  });

  it('hands the command bar each tool’s status and the handler its key runs (U12)', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const bridges: (DrawingToolBridge | null)[] = [];
    const latest = () => bridges.at(-1)!;
    const { onStatus } = setup({
      sheet: starter(fingerprint),
      onToolBridge: (bridge) => bridges.push(bridge)
    });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    await waitFor(() =>
      expect(latest().status['drawing-horizontal']).toEqual({
        disabledReason: null,
        active: false
      })
    );
    expect(Object.keys(latest().status)).toHaveLength(25);
    const horizontal = screen.getByRole('button', { name: 'Horizontal' });
    act(() => latest().run('drawing-horizontal'));
    expect(horizontal).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() =>
      expect(latest().status['drawing-horizontal']?.active).toBe(true)
    );
    // Run again, it ends the tool, as a second press of H does.
    act(() => latest().run('drawing-horizontal'));
    expect(horizontal).toHaveAttribute('aria-pressed', 'false');
    // The key and the row agree on the view tools too.
    await userEvent.keyboard('s');
    const section = screen.getByRole('button', { name: 'Section view' });
    expect(section).toHaveAttribute('aria-pressed', 'true');
    act(() => latest().run('drawing-section-view'));
    expect(section).toHaveAttribute('aria-pressed', 'false');
    // A tool that cannot start says why, in its status and when run.
    const image = latest().status['drawing-image'];
    expect(image?.disabledReason).toMatch(/Add a picture/);
    act(() => latest().run('drawing-image'));
    expect(onStatus).toHaveBeenLastCalledWith(image?.disabledReason, {
      tone: 'warning'
    });
    expect(screen.getByRole('button', { name: 'Image' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    cleanup();
    expect(bridges.at(-1)).toBeNull();
  });

  it('refuses every tool, with the reason, while there is no sheet (U12)', async () => {
    const bridges: (DrawingToolBridge | null)[] = [];
    const { onStatus } = setup({
      onToolBridge: (bridge) => bridges.push(bridge)
    });
    await waitFor(() => expect(bridges.at(-1)).toBeTruthy());
    const bridge = bridges.at(-1)!;
    for (const status of Object.values(bridge.status)) {
      expect(status).toEqual({
        disabledReason: DRAWING_NO_SHEET_REASON,
        active: false
      });
    }
    act(() => bridge.run('drawing-note'));
    expect(onStatus).toHaveBeenLastCalledWith(DRAWING_NO_SHEET_REASON, {
      tone: 'warning'
    });
  });

  it('sets the sheet’s drawing properties as one format, leaving defaults out (v70)', async () => {
    const sheet = {
      ...starter(drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!),
      format: { decimalSeparator: 'comma' as const }
    };
    const { onCommand } = setup({ sheet });
    const panel = screen.getByRole('complementary', {
      name: 'Drawing properties'
    });
    await userEvent.selectOptions(
      within(panel).getByRole('combobox', { name: 'Dimension units' }),
      'inch'
    );
    let command = onCommand.mock.calls.at(-1)![0];
    expect(command.kind).toBe('drawing.sheet.update');
    // v156: every format change works out its own tolerance pin.
    expect(command.payload).toEqual({
      sheetId: sheet.sheetId,
      format: { decimalSeparator: 'comma', units: 'inch' },
      derivePinToleranceUnits: true
    });
    await userEvent.selectOptions(
      within(panel).getByRole('combobox', { name: 'Angles' }),
      'dms'
    );
    command = onCommand.mock.calls.at(-1)![0];
    expect(command.payload).toMatchObject({
      format: { decimalSeparator: 'comma', angleFormat: 'dms' }
    });
    // Back to the default separator: nothing left, so the format clears.
    await userEvent.selectOptions(
      within(panel).getByRole('combobox', { name: 'Decimal separator' }),
      ''
    );
    command = onCommand.mock.calls.at(-1)![0];
    expect(command.payload).toEqual({
      sheetId: sheet.sheetId,
      format: null,
      derivePinToleranceUnits: true
    });
    // A print weight in bounds is kept; one out of bounds reverts.
    await userEvent.click(screen.getByText('Line weights (mm)'));
    const visible = within(panel).getByRole('spinbutton', {
      name: 'Visible edges'
    });
    const calls = onCommand.mock.calls.length;
    await userEvent.type(visible, '5{Enter}');
    expect(onCommand.mock.calls.length).toBe(calls);
    expect((visible as HTMLInputElement).value).toBe('');
    await userEvent.type(visible, '0.5{Enter}');
    command = onCommand.mock.calls.at(-1)![0];
    expect(command.payload).toMatchObject({
      format: { decimalSeparator: 'comma', lineWidthsMm: { visible: 0.5 } }
    });
  });

  it('shows the paper dark on request and remembers it on this device', async () => {
    window.localStorage.removeItem('openzcad.drawing.darkPaper');
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    setup({ sheet: starter(fingerprint) });
    const workspace = screen.getByRole('region', { name: 'Drawings' });
    expect(workspace.classList.contains('is-dark-paper')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Dark paper' }));
    expect(workspace.classList.contains('is-dark-paper')).toBe(true);
    expect(window.localStorage.getItem('openzcad.drawing.darkPaper')).toBe('1');
    await userEvent.click(screen.getByRole('button', { name: 'Dark paper' }));
    expect(workspace.classList.contains('is-dark-paper')).toBe(false);
    expect(window.localStorage.getItem('openzcad.drawing.darkPaper')).toBe('0');
  });

  it('shows a stale sheet it never drew as outlines, refuses export and rebinds on Update', async () => {
    const before = drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!;
    const { onCommand } = setup({ sheet: starter(before), size: 12 });
    const banner = screen.getByRole('status');
    expect(banner.textContent).toMatch(/The model changed\. Update to redraw/);
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    expect(
      canvas.querySelectorAll('.drawing-view.is-placeholder')
    ).toHaveLength(4);
    expect(
      canvas.querySelectorAll('.drawing-strokes.is-visible polyline')
    ).toHaveLength(0);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
        .disabled
    ).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: /Update/ }));
    const command = onCommand.mock.calls[0]![0];
    expect(command.kind).toBe('drawing.sheet.update');
    expect(command.payload).toMatchObject({
      source: {
        fingerprint: drawingSourceFingerprint({ [bodyId]: cube(12) }, [bodyId])
      }
    });
  });

  it('lists a deleted body in its view so it can be removed', async () => {
    const sheet = starter('v1:0000000000000000');
    sheet.views[0]!.bodyIds = [bodyId, 'body_gone' as BodyId];
    const { onCommand } = setup({ sheet });
    await userEvent.click(screen.getByRole('button', { name: 'Front view' }));
    const gone = screen.getByRole('checkbox', {
      name: 'Deleted body (no longer in the model)'
    });
    expect((gone as HTMLInputElement).checked).toBe(true);
    await userEvent.click(gone);
    const command = onCommand.mock.calls[0]![0];
    expect(command.kind).toBe('drawing.view.update');
    expect(command.payload).toMatchObject({ bodyIds: [bodyId] });
  });

  it('waits rather than calling a body missing while the model rebuilds', async () => {
    // Reload or undo: the document names a body the last completed geometry
    // does not have yet.
    const sheet = starter('v1:0000000000000000');
    sheet.views[0]!.bodyIds = [bodyId, 'body_back' as BodyId];
    setup({ sheet, geometryPending: true });
    expect(screen.getByRole('status').textContent).toMatch(
      /Waiting for the model/
    );
    await userEvent.click(screen.getByRole('button', { name: 'Front view' }));
    const pending = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Body (updating…)'
    });
    expect(pending.disabled).toBe(true);
  });

  it('lists every view, so one off the page can still be picked', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = starter(fingerprint);
    // An older document, or a smaller sheet: the isometric left off the page.
    sheet.views[3]!.centerMm = { x: 900, y: 150 };
    setup({ sheet });
    const list = screen.getByRole('listbox', { name: 'Views on this sheet' });
    const off = within(list).getByRole('option', {
      name: 'Isometric (off the page)'
    });
    await userEvent.click(off);
    expect(
      screen.getByRole<HTMLInputElement>('spinbutton', {
        name: 'Center X (mm)'
      }).value
    ).toBe('900.0');
  });

  it('drops a drag whose view is deleted before the pointer is released', () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = starter(fingerprint);
    const base = createProjectDocument('Bracket', toUserId('test'));
    const document = (sheets: DrawingSheet[]): ProjectDocument => ({
      ...base,
      bodyOrder: [bodyId],
      drawings: { sheets }
    });
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const rect = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 840, 594));
    const props = {
      bodies: { [bodyId]: cube() },
      geometryPending: false,
      defaultBodyIds: [bodyId],
      requestTessellation: displayTessellation({ [bodyId]: cube() }),
      editDisabledReason: null,
      onCommand,
      onStatus: vi.fn()
    };
    const { rerender } = render(
      <DrawingWorkspace document={document([sheet])} {...props} />
    );
    const iso = screen.getByRole('button', { name: 'Isometric view' });
    fireEvent.pointerDown(iso, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(iso, { clientX: 140, clientY: 100 });
    // Delete (or an undo, or a collaborator) removes the view mid-drag.
    const without = {
      ...sheet,
      views: sheet.views.filter((view) => view.orientation !== 'iso')
    };
    rerender(<DrawingWorkspace document={document([without])} {...props} />);
    expect(
      screen.getByRole('application', { name: 'Sheet Sheet 1' })
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Isometric view' })).toBeNull();
    fireEvent.pointerUp(screen.getByRole('button', { name: 'Front view' }));
    expect(onCommand).not.toHaveBeenCalled();
    rect.mockRestore();
  });

  it('fingerprints the model once, not on every pointer move of a drag', () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const rect = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 840, 594));
    try {
      setup({ sheet: starter(fingerprint) });
      const counted = vi.mocked(drawingSourceFingerprint);
      counted.mockClear();
      const iso = screen.getByRole('button', { name: 'Isometric view' });
      fireEvent.pointerDown(iso, { button: 0, clientX: 100, clientY: 100 });
      for (let step = 1; step <= 5; step += 1)
        fireEvent.pointerMove(iso, { clientX: 100 + step * 10, clientY: 100 });
      expect(counted).not.toHaveBeenCalled();
    } finally {
      rect.mockRestore();
    }
  });

  it('frees the projection of a view intent no sheet draws any more', async () => {
    const project = vi.spyOn(DrawingProjectionClient.prototype, 'project');
    try {
      const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
        bodyId
      ])!;
      const sheet = starter(fingerprint);
      const base = createProjectDocument('Bracket', toUserId('test'));
      const document = (shown: DrawingSheet): ProjectDocument => ({
        ...base,
        bodyOrder: [bodyId],
        drawings: { sheets: [shown] }
      });
      const props = {
        bodies: { [bodyId]: cube() },
        geometryPending: false,
        defaultBodyIds: [bodyId],
        requestTessellation: displayTessellation({ [bodyId]: cube() }),
        editDisabledReason: null,
        onCommand: vi.fn(() => true),
        onStatus: vi.fn()
      };
      const settled = () =>
        waitFor(() =>
          expect(
            screen
              .getByRole('application', { name: 'Sheet Sheet 1' })
              .querySelectorAll('.drawing-view.is-placeholder')
          ).toHaveLength(0)
        );
      const { rerender } = render(
        <DrawingWorkspace document={document(sheet)} {...props} />
      );
      await settled();
      const toggled = {
        ...sheet,
        views: sheet.views.map((view, index) =>
          index === 3 ? { ...view, hiddenLines: !view.hiddenLines } : view
        )
      };
      rerender(<DrawingWorkspace document={document(toggled)} {...props} />);
      await settled();
      // Back to the first setting: its projection was freed with the
      // intent, so it is asked for again rather than kept for ever.
      rerender(<DrawingWorkspace document={document(sheet)} {...props} />);
      await settled();
      await waitFor(() => expect(project).toHaveBeenCalledTimes(3));
    } finally {
      project.mockRestore();
    }
  });

  it('projects from the canonical tessellation, meshed once per model, never the display mesh', async () => {
    const project = vi.spyOn(DrawingProjectionClient.prototype, 'project');
    try {
      const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
        bodyId
      ])!;
      const sheet = starter(fingerprint);
      const base = createProjectDocument('Bracket', toUserId('test'));
      const document = (shown: DrawingSheet): ProjectDocument => ({
        ...base,
        bodyOrder: [bodyId],
        drawings: { sheets: [shown] }
      });
      // Told apart by size: the display mesh is the 10 mm cube, the
      // canonical tessellation a 12 mm one.
      const canonical = displayTessellation({ [bodyId]: cube(12) });
      const requestTessellation = vi.fn(canonical);
      const props = {
        bodies: { [bodyId]: cube() },
        geometryPending: false,
        defaultBodyIds: [bodyId],
        requestTessellation,
        editDisabledReason: null,
        onCommand: vi.fn(() => true),
        onStatus: vi.fn()
      };
      const settled = () =>
        waitFor(() =>
          expect(
            screen
              .getByRole('application', { name: 'Sheet Sheet 1' })
              .querySelectorAll('.drawing-view.is-placeholder')
          ).toHaveLength(0)
        );
      const { rerender } = render(
        <DrawingWorkspace document={document(sheet)} {...props} />
      );
      await settled();
      expect(requestTessellation).toHaveBeenCalledTimes(1);
      expect(requestTessellation.mock.calls[0]![1]).toEqual([bodyId]);
      const [inputs] = project.mock.calls[0]!;
      expect(Math.max(...inputs[bodyId]!.vertices)).toBe(12);
      // A hidden-line toggle projects again from the same tessellation.
      rerender(
        <DrawingWorkspace
          document={document({
            ...sheet,
            views: sheet.views.map((view, index) =>
              index === 0 ? { ...view, hiddenLines: !view.hiddenLines } : view
            )
          })}
          {...props}
        />
      );
      await settled();
      await waitFor(() => expect(project).toHaveBeenCalledTimes(2));
      expect(requestTessellation).toHaveBeenCalledTimes(1);
    } finally {
      project.mockRestore();
    }
  });

  it('shows the refusal when the model cannot be meshed for drawing', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const base = createProjectDocument('Bracket', toUserId('test'));
    const requestTessellation = vi.fn(() =>
      Promise.reject(new Error('Body body_cube has no exact geometry to draw.'))
    );
    render(
      <DrawingWorkspace
        document={{
          ...base,
          bodyOrder: [bodyId],
          drawings: { sheets: [starter(fingerprint)] }
        }}
        bodies={{ [bodyId]: cube() }}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={requestTessellation}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    // Two retries, then the views say why rather than asking for ever.
    await waitFor(() =>
      expect(
        screen.getAllByText(/has no exact geometry to draw/).length
      ).toBeGreaterThan(0)
    );
    expect(requestTessellation).toHaveBeenCalledTimes(3);
  });

  it('fails only the views of a configuration row that cannot be built', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    let base = createConfigurations(
      createProjectDocument('Bracket', toUserId('test')),
      { rowId: 'row_small', name: 'Small' }
    );
    base = addConfigurationRow(base, { rowId: 'row_large', name: 'Large' });
    const sheet = starter(fingerprint);
    // The first view draws Large, which a sketch leaves unsolvable.
    const [first, ...rest] = sheet.views;
    const views = [{ ...first!, configurationId: 'row_large' }, ...rest];
    const rowSheet: DrawingSheet = {
      ...sheet,
      // Saved as drawn: fenced to what Large builds.
      source: {
        fingerprint: rowFencedFingerprint(
          fingerprint,
          { views },
          { ...base, bodyOrder: [bodyId] }
        )
      },
      views
    };
    const bodies = { [bodyId]: cube() };
    const mesh = displayTessellation(bodies);
    const requestTessellation = vi.fn(mesh);
    render(
      <DrawingWorkspace
        document={{
          ...base,
          bodyOrder: [bodyId],
          drawings: { sheets: [rowSheet] }
        }}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={requestTessellation}
        requestDrawRow={rowBuildOf(bodies, new Set(['row_large']))}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    // F06 (#2463): the one row build fails Large's sketch solve. Its views
    // say so at once, labelled "Not built" with the reason in the
    // configuration table's words as their tooltip: building it again
    // cannot change it.
    await waitFor(() =>
      expect(
        within(canvas).getAllByText(
          /Failed — Large: sketch Pegs can't be solved — constraints conflict\./
        ).length
      ).toBeGreaterThan(0)
    );
    expect(within(canvas).getAllByText(/— Not built$/).length).toBeGreaterThan(
      0
    );
    // The active row's views are drawn all the same; only Large's (the
    // view and those projected from it) wait.
    const largeViews = viewConfigurationRows(rowSheet, base).size;
    expect(largeViews).toBeGreaterThan(0);
    expect(largeViews).toBeLessThan(rowSheet.views.length);
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(largeViews)
    );
    expect(
      canvas.querySelectorAll('.drawing-strokes.is-visible polyline').length
    ).toBeGreaterThan(0);
    // Nothing of a failed row is meshed: no geometry stands in for it.
    const largeCalls = requestTessellation.mock.calls.filter(
      ([document]) => document.configurations?.activeRowId === 'row_large'
    );
    expect(largeCalls).toHaveLength(0);
  });

  it('names the configuration of two Front views pinned to different rows (#2112)', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    let base = createConfigurations(
      createProjectDocument('Bracket', toUserId('test')),
      { rowId: 'row_narrow', name: 'Narrow' }
    );
    base = addConfigurationRow(base, { rowId: 'row_wide', name: 'Wide' });
    const sheet = starter(fingerprint);
    const [first, ...rest] = sheet.views;
    expect(first!.orientation).toBe('front');
    // A second, independent Front view: one pinned to each row.
    const views = [
      { ...first!, configurationId: 'row_narrow' },
      ...rest,
      {
        ...first!,
        viewId: 'dvw_front_wide' as DrawingViewId,
        centerMm: { x: first!.centerMm.x + 120, y: first!.centerMm.y },
        configurationId: 'row_wide'
      }
    ];
    const document = { ...base, bodyOrder: [bodyId] };
    const rowSheet: DrawingSheet = {
      ...sheet,
      source: {
        fingerprint: rowFencedFingerprint(fingerprint, { views }, document)
      },
      views
    };
    const bodies = { [bodyId]: cube() };
    render(
      <DrawingWorkspace
        document={{ ...document, drawings: { sheets: [rowSheet] } }}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={vi.fn(displayTessellation(bodies))}
        requestDrawRow={rowBuildOf(bodies)}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    // The view list tells the two Front views apart without selecting one.
    const list = screen.getByRole('listbox', { name: 'Views on this sheet' });
    expect(
      within(list).getByRole('option', { name: 'Front · Narrow' })
    ).toBeTruthy();
    expect(
      within(list).getByRole('option', { name: 'Front · Wide' })
    ).toBeTruthy();
    expect(within(list).queryByRole('option', { name: 'Front' })).toBeNull();
    // So does each view's name on the sheet.
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    for (const row of ['Narrow', 'Wide'])
      await waitFor(() =>
        expect(
          within(canvas).getAllByText(new RegExp(`^Front · ${row}\\b`)).length
        ).toBe(1)
      );
  });

  it('fails only the active row’s views when the active row cannot be meshed', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    let base = createConfigurations(
      createProjectDocument('Bracket', toUserId('test')),
      { rowId: 'row_small', name: 'Small' }
    );
    base = addConfigurationRow(base, { rowId: 'row_large', name: 'Large' });
    const sheet = starter(fingerprint);
    // The first view draws Large; the rest draw the active Small, which
    // cannot be meshed.
    const [first, ...rest] = sheet.views;
    const views = [{ ...first!, configurationId: 'row_large' }, ...rest];
    const rowSheet: DrawingSheet = {
      ...sheet,
      // Saved as drawn: fenced to what Large builds.
      source: {
        fingerprint: rowFencedFingerprint(
          fingerprint,
          { views },
          { ...base, bodyOrder: [bodyId] }
        )
      },
      views
    };
    const bodies = { [bodyId]: cube() };
    const mesh = displayTessellation(bodies);
    const requestTessellation = vi.fn(
      (document: ProjectDocument, ids: BodyId[]) =>
        document.configurations?.activeRowId === 'row_large'
          ? mesh(document, ids)
          : Promise.reject(new Error('The active model failed to mesh.'))
    );
    render(
      <DrawingWorkspace
        document={{
          ...base,
          bodyOrder: [bodyId],
          drawings: { sheets: [rowSheet] }
        }}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={requestTessellation}
        requestDrawRow={rowBuildOf(bodies)}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        within(canvas).getAllByText(/failed to mesh/).length
      ).toBeGreaterThan(0)
    );
    // Large's view still draws; only the active row's views wait.
    const largeViews = viewConfigurationRows(rowSheet, base).size;
    expect(largeViews).toBeGreaterThan(0);
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(rowSheet.views.length - largeViews)
    );
    expect(
      canvas.querySelectorAll('.drawing-strokes.is-visible polyline').length
    ).toBeGreaterThan(0);
  });

  it('abandons a tessellation still in the geometry worker when the workspace closes', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const base = createProjectDocument('Bracket', toUserId('test'));
    const signals: AbortSignal[] = [];
    // Never answers: the model is still meshing when Draw closes.
    const requestTessellation = vi.fn(
      (_document: ProjectDocument, _bodyIds: BodyId[], signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<Record<string, ProjectionBodyInput>>(() => {});
      }
    );
    const { unmount } = render(
      <DrawingWorkspace
        document={{
          ...base,
          bodyOrder: [bodyId],
          drawings: { sheets: [starter(fingerprint)] }
        }}
        bodies={{ [bodyId]: cube() }}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={requestTessellation}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    await waitFor(() => expect(requestTessellation).toHaveBeenCalled());
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    unmount();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("keeps each sheet's projections when switching between sheets of different bodies", async () => {
    const otherId = 'body_other' as BodyId;
    const other = { ...cube(4), bodyId: otherId, name: 'Small cube' };
    const bodies = { [bodyId]: cube(), [otherId]: other };
    const first = starter(drawingSourceFingerprint(bodies, [bodyId])!);
    const second = createStarterSheet({
      name: 'Sheet 2',
      bodyIds: [otherId],
      bodies,
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: drawingSourceFingerprint(bodies, [otherId])!
    });
    const project = vi.spyOn(DrawingProjectionClient.prototype, 'project');
    try {
      const base = createProjectDocument('Bracket', toUserId('test'));
      const workspace = (
        <DrawingWorkspace
          document={{
            ...base,
            bodyOrder: [bodyId, otherId],
            drawings: { sheets: [first, second] }
          }}
          bodies={bodies}
          geometryPending={false}
          defaultBodyIds={[bodyId]}
          requestTessellation={displayTessellation(bodies)}
          editDisabledReason={null}
          onCommand={vi.fn(() => true)}
          onStatus={vi.fn()}
        />
      );
      const firstMount = render(workspace);
      const settled = (name: string) =>
        waitFor(() =>
          expect(
            screen
              .getByRole('application', { name: `Sheet ${name}` })
              .querySelectorAll('.drawing-view.is-placeholder')
          ).toHaveLength(0)
        );
      const tabs = screen.getByRole('tablist', { name: 'Drawing sheets' });
      await settled('Sheet 1');
      await userEvent.click(within(tabs).getByRole('tab', { name: 'Sheet 2' }));
      await settled('Sheet 2');
      expect(screen.getByLabelText('Sheet bodies')).toHaveTextContent(
        'Small cube'
      );
      expect(screen.getByText(/keeps its own bodies/)).toBeVisible();
      firstMount.unmount();
      render(workspace);
      await settled('Sheet 2');
      const reopenedTabs = screen.getByRole('tablist', {
        name: 'Drawing sheets'
      });
      await userEvent.click(
        within(reopenedTabs).getByRole('tab', { name: 'Sheet 1' })
      );
      await settled('Sheet 1');
      // One request per sheet: going back to the first reuses its views.
      expect(project).toHaveBeenCalledTimes(2);
    } finally {
      project.mockRestore();
    }
  });

  it.each([false, true])(
    'opens the isolated body sheet without requesting the reference mesh (cold: %s)',
    async (cold) => {
      const otherId = 'body_finished' as BodyId;
      const bodies = {
        [bodyId]: { ...cube(), name: 'STL reference' },
        [otherId]: { ...cube(4), bodyId: otherId, name: 'Finished part' }
      };
      const first = starter(drawingSourceFingerprint(bodies, [bodyId])!);
      const second = createStarterSheet({
        name: 'Finished drawing',
        bodyIds: [otherId],
        bodies,
        units: 'mm',
        paper: { size: 'A3', orientation: 'landscape' },
        projectionAngle: 'first',
        fingerprint: drawingSourceFingerprint(bodies, [otherId])!
      });
      const requestTessellation = vi.fn(displayTessellation(bodies));
      const document = {
        ...createProjectDocument('Isolated part', toUserId('test')),
        bodyOrder: [bodyId, otherId],
        drawings: { sheets: [first, second] }
      };
      const workspace = (pending: boolean) => (
        <DrawingWorkspace
          document={document}
          bodies={pending ? {} : bodies}
          geometryPending={pending}
          defaultBodyIds={pending ? [] : [otherId]}
          requestTessellation={requestTessellation}
          editDisabledReason={null}
          onCommand={vi.fn(() => true)}
          onStatus={vi.fn()}
        />
      );
      const rendered = render(workspace(cold));
      if (cold) {
        expect(requestTessellation).not.toHaveBeenCalled();
        rendered.rerender(workspace(false));
      }
      await waitFor(() => expect(requestTessellation).toHaveBeenCalledTimes(1));
      expect(requestTessellation.mock.calls[0]![1]).toEqual([otherId]);
      expect(
        screen.getByRole('tab', { name: 'Finished drawing' })
      ).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByLabelText('Sheet bodies')).toHaveTextContent(
        'Finished part'
      );
      expect(first.views.every((view) => view.bodyIds[0] === bodyId)).toBe(
        true
      );
    }
  );

  it('offers the large-model scales, so a fitted 1:500 can be picked again', () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    setup({ sheet: starter(fingerprint) });
    const scale = screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'Scale'
    });
    const options = Array.from(scale.options, (option) => option.value);
    expect(options).toEqual(
      expect.arrayContaining(['1:200', '1:500', '1:1000'])
    );
    // The ISO enlargements and common intermediates, largest first.
    expect(options).toEqual(
      expect.arrayContaining(['50:1', '20:1', '4:1', '1:4', '1:25', '1:250'])
    );
    expect(options.slice(0, 3)).toEqual(['50:1', '20:1', '10:1']);
  });

  it('auto scales a hand-shrunk sheet back up in one undoable command', async () => {
    const fitted = starter(
      drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!
    );
    const sheet: DrawingSheet = {
      ...fitted,
      scale: { numerator: 1, denominator: 2 }
    };
    const { onCommand, onStatus } = setup({ sheet });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    await userEvent.click(screen.getByRole('button', { name: 'Auto scale' }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    const command = onCommand.mock.calls[0]![0];
    expect(command.label).toBe('Auto scale');
    const before: ProjectDocument = {
      ...createProjectDocument('Bracket', toUserId('test')),
      bodyOrder: [bodyId],
      drawings: { sheets: [sheet] }
    };
    command.validate(before);
    const after = command.apply(before);
    expect(after.drawings!.sheets[0]!.scale).toEqual(fitted.scale);
    expect(onStatus).toHaveBeenLastCalledWith(
      `Scaled the views to ${formatDrawingScale(fitted.scale)}, the largest scale that fits the sheet.`
    );
  });

  it('frees the projections of the last sheet when it is deleted', async () => {
    const project = vi.spyOn(DrawingProjectionClient.prototype, 'project');
    try {
      const sheet = starter(
        drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!
      );
      const base = createProjectDocument('Bracket', toUserId('test'));
      const document = (sheets: DrawingSheet[]): ProjectDocument => ({
        ...base,
        bodyOrder: [bodyId],
        ...(sheets.length > 0 ? { drawings: { sheets } } : {})
      });
      const props = {
        bodies: { [bodyId]: cube() },
        geometryPending: false,
        defaultBodyIds: [bodyId],
        requestTessellation: displayTessellation({ [bodyId]: cube() }),
        editDisabledReason: null,
        onCommand: vi.fn(() => true),
        onStatus: vi.fn()
      };
      const settled = () =>
        waitFor(() =>
          expect(
            screen
              .getByRole('application', { name: 'Sheet Sheet 1' })
              .querySelectorAll('.drawing-view.is-placeholder')
          ).toHaveLength(0)
        );
      const { rerender } = render(
        <DrawingWorkspace document={document([sheet])} {...props} />
      );
      await settled();
      rerender(<DrawingWorkspace document={document([])} {...props} />);
      // Undo brings the sheet back: its projections were freed with it, so
      // they are asked for again rather than kept for as long as Draw is open.
      rerender(<DrawingWorkspace document={document([sheet])} {...props} />);
      await settled();
      await waitFor(() => expect(project).toHaveBeenCalledTimes(2));
    } finally {
      project.mockRestore();
    }
  });

  it("asks for a view's bodies in key order, whatever order the view stores", async () => {
    const otherId = 'body_a_first' as BodyId;
    const bodies = {
      [bodyId]: cube(),
      [otherId]: { ...cube(4), bodyId: otherId, name: 'Small cube' }
    };
    const sheet = starter(drawingSourceFingerprint(bodies, [bodyId, otherId])!);
    // Removed and re-added: the stored order differs from the sorted key.
    sheet.views = sheet.views.map((view) => ({
      ...view,
      bodyIds: [bodyId, otherId]
    }));
    const project = vi.spyOn(DrawingProjectionClient.prototype, 'project');
    try {
      const base = createProjectDocument('Bracket', toUserId('test'));
      render(
        <DrawingWorkspace
          document={{
            ...base,
            bodyOrder: [bodyId, otherId],
            drawings: { sheets: [sheet] }
          }}
          bodies={bodies}
          geometryPending={false}
          defaultBodyIds={[bodyId]}
          requestTessellation={displayTessellation(bodies)}
          editDisabledReason={null}
          onCommand={vi.fn(() => true)}
          onStatus={vi.fn()}
        />
      );
      await waitFor(() => expect(project).toHaveBeenCalled());
      const [, views] = project.mock.calls[0]!;
      for (const view of views) expect(view.bodyIds).toEqual([otherId, bodyId]);
    } finally {
      project.mockRestore();
    }
  });

  it('fingerprints each body set once across sheets and drawing edits', () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheets = Array.from({ length: 5 }, (_, index) => ({
      ...starter(fingerprint),
      name: `Sheet ${index + 1}`
    }));
    const base = createProjectDocument('Bracket', toUserId('test'));
    const document = (entries: DrawingSheet[]): ProjectDocument => ({
      ...base,
      bodyOrder: [bodyId],
      drawings: { sheets: entries }
    });
    const props = {
      bodies: { [bodyId]: cube() },
      geometryPending: false,
      defaultBodyIds: [bodyId],
      requestTessellation: displayTessellation({ [bodyId]: cube() }),
      editDisabledReason: null,
      onCommand: vi.fn(() => true),
      onStatus: vi.fn()
    };
    const counted = vi.mocked(drawingSourceFingerprint);
    counted.mockClear();
    const { rerender } = render(
      <DrawingWorkspace document={document(sheets)} {...props} />
    );
    // Five sheets of one body: one fingerprint.
    expect(counted).toHaveBeenCalledTimes(1);
    // A drawing edit (a rename) replaces every sheet object: still none new.
    rerender(
      <DrawingWorkspace
        document={document(
          sheets.map((entry, index) =>
            index === 0 ? { ...entry, name: 'Renamed' } : { ...entry }
          )
        )}
        {...props}
      />
    );
    expect(counted).toHaveBeenCalledTimes(1);
    // New bodies (a model edit) fingerprint again.
    rerender(
      <DrawingWorkspace
        document={document(sheets)}
        {...props}
        bodies={{ [bodyId]: cube() }}
      />
    );
    expect(counted).toHaveBeenCalledTimes(2);
  });

  it('names a body the sheet draws that is gone', () => {
    const sheet = starter('v1:0000000000000000');
    sheet.views[0]!.bodyIds = ['body_gone' as BodyId];
    setup({ sheet });
    expect(screen.getByRole('status').textContent).toMatch(
      /a deleted body no longer exists\. Remove it from its views/
    );
  });

  describe('D02 annotations', () => {
    /** The cube's bottom front edge, (0,0,0)–(10,0,0): 10 mm across. */
    function dimensioned(hash = 210): DrawingSheet {
      const sheet = starter(
        drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!
      );
      const front = sheet.views.find((view) => view.orientation === 'front')!;
      const annotation: DrawingAnnotation = {
        annotationId: 'dann_w' as DrawingAnnotationId,
        kind: 'linear',
        viewId: front.viewId,
        direction: 'horizontal',
        from: { edge: { bodyId, hash }, anchor: 'first' },
        to: { edge: { bodyId, hash }, anchor: 'second' },
        placementMm: { x: 0, y: -15 }
      };
      return { ...sheet, annotations: [annotation] };
    }

    it('keeps the earlier drawing usable after a model change until Update', async () => {
      const doc: ProjectDocument = {
        ...createProjectDocument('Bracket', toUserId('test')),
        bodyOrder: [bodyId],
        drawings: { sheets: [dimensioned()] }
      };
      const onCommand = vi.fn((_command: AnyCommand) => true);
      const workspace = (size: number, shown = doc) => {
        const bodies = { [bodyId]: cube(size) };
        return (
          <DrawingWorkspace
            document={shown}
            bodies={bodies}
            geometryPending={false}
            defaultBodyIds={[bodyId]}
            requestTessellation={displayTessellation(bodies)}
            editDisabledReason={null}
            onCommand={onCommand}
            onStatus={vi.fn()}
          />
        );
      };
      const first = render(workspace(10));
      const drawn = screen.getByRole('application', { name: 'Sheet Sheet 1' });
      await within(drawn).findByRole('button', {
        name: 'Horizontal dimension 10'
      });
      await waitFor(() =>
        expect(
          drawn.querySelectorAll('.drawing-view.is-placeholder')
        ).toHaveLength(0)
      );
      // Leave Draw, change the model in Build, come back.
      first.unmount();
      const { rerender } = render(workspace(12));
      const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
      // The sheet is drawn as it was, not faded or reduced to outlines…
      expect(canvas.classList.contains('is-ghost')).toBe(false);
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0);
      expect(
        canvas.querySelectorAll('.drawing-strokes.is-visible polyline').length
      ).toBeGreaterThan(0);
      // …its dimensions still read the model it was drawn from (the new
      // cube has no edge with that hash at all)…
      expect(
        within(canvas).getByRole('button', { name: 'Horizontal dimension 10' })
      ).toBeTruthy();
      // …and it exports and annotates as before.
      expect(
        screen.getByRole('button', { name: 'Export PDF' })
      ).not.toBeDisabled();
      expect(
        screen.getByRole('button', { name: 'Horizontal' })
      ).not.toBeDisabled();
      // One quiet pill offers the Update; nothing forces it.
      expect(screen.getByRole('status')).toHaveTextContent('Model changed');
      // Update has the accent to itself: Export PDF was a second one.
      expect(screen.getByRole('button', { name: 'Export PDF' })).toHaveClass(
        'secondary'
      );
      expect(document.querySelector('.drawing-banner')).toBeNull();
      expect(onCommand).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: /Update/ }));
      const command = onCommand.mock.calls[0]![0];
      expect(command.kind).toBe('drawing.sheet.update');
      expect(command.payload).toMatchObject({
        source: {
          fingerprint: drawingSourceFingerprint({ [bodyId]: cube(12) }, [
            bodyId
          ])
        }
      });
      // The Update lands and the sheet redraws from the new model…
      const updated: ProjectDocument = {
        ...doc,
        drawings: {
          sheets: [
            {
              ...doc.drawings!.sheets[0]!,
              source: {
                fingerprint: drawingSourceFingerprint({ [bodyId]: cube(12) }, [
                  bodyId
                ])!
              }
            }
          ]
        }
      };
      rerender(workspace(12, updated));
      await waitFor(() =>
        expect(document.querySelector('.drawing-sync.is-outdated')).toBeNull()
      );
      expect(screen.getByRole('button', { name: 'Export PDF' })).toHaveClass(
        'primary'
      );
      await waitFor(() =>
        expect(
          canvas.querySelectorAll('.drawing-view.is-placeholder')
        ).toHaveLength(0)
      );
      // …and undoing it brings the earlier drawing back, not outlines.
      rerender(workspace(12));
      expect(
        document.querySelector('.drawing-sync.is-outdated')
      ).toHaveTextContent('Model changed');
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0);
      expect(
        within(canvas).getByRole('button', { name: 'Horizontal dimension 10' })
      ).toBeTruthy();
    });

    it('draws a dimension with its value read from the model', async () => {
      setup({ sheet: dimensioned() });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      expect(
        await within(canvas).findByRole('button', {
          name: 'Horizontal dimension 10'
        })
      ).toBeTruthy();
      expect(
        canvas.querySelectorAll(
          '.drawing-strokes.is-dimension polygon.is-filled'
        )
      ).toHaveLength(2);
      expect(
        within(
          screen.getByRole('listbox', { name: 'Annotations on this sheet' })
        ).getByRole('option', { name: 'Horizontal dimension 10' })
      ).toBeTruthy();
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
          .disabled
      ).toBe(false);
    });

    it('tolerances a dimension and gives it a prefix and suffix (v68)', async () => {
      const sheet = dimensioned();
      sheet.annotations = [
        {
          ...(sheet.annotations![0] as DrawingLinearDimension),
          tolerance: { kind: 'deviation', upper: 0.1, lower: -0.05 },
          suffix: 'TYP'
        }
      ];
      const { onCommand } = setup({ sheet });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      const drawn = await within(canvas).findByRole('button', {
        name: 'Horizontal dimension 10 +0.10/-0.05 TYP'
      });
      // The pair is drawn stacked, each line its own smaller text.
      expect(
        [...canvas.querySelectorAll('text')].map((text) => text.textContent)
      ).toEqual(expect.arrayContaining(['10', '+0.10', '-0.05', 'TYP']));
      await userEvent.click(drawn);
      expect(
        screen.getByRole<HTMLSelectElement>('combobox', { name: 'Tolerance' })
          .value
      ).toBe('deviation');
      // Switching to symmetric keeps the larger deviation as its amount.
      await userEvent.selectOptions(
        screen.getByRole('combobox', { name: 'Tolerance' }),
        'symmetric'
      );
      let command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.update');
      expect(command.payload).toMatchObject({
        annotation: { tolerance: { kind: 'symmetric', value: 0.1 } }
      });
      // An upper deviation below the lower one is refused and reverts.
      const calls = onCommand.mock.calls.length;
      const upper = screen.getByRole<HTMLInputElement>('spinbutton', {
        name: 'Tolerance upper'
      });
      await userEvent.clear(upper);
      await userEvent.type(upper, '-1{Enter}');
      expect(onCommand.mock.calls.length).toBe(calls);
      expect(upper.value).toBe('0.1');
      await userEvent.clear(upper);
      await userEvent.type(upper, '0.2{Enter}');
      command = onCommand.mock.calls.at(-1)![0];
      expect(command.payload).toMatchObject({
        annotation: {
          tolerance: { kind: 'deviation', upper: 0.2, lower: -0.05 }
        }
      });
      // A blank suffix clears it; a prefix is trimmed.
      const suffix = screen.getByRole('textbox', { name: 'Suffix' });
      await userEvent.clear(suffix);
      await userEvent.tab();
      command = onCommand.mock.calls.at(-1)![0];
      expect(
        (command.payload as { annotation: DrawingAnnotation }).annotation
      ).not.toHaveProperty('suffix');
      const prefix = screen.getByRole('textbox', { name: 'Prefix' });
      await userEvent.type(prefix, ' 2× {Enter}');
      command = onCommand.mock.calls.at(-1)![0];
      expect(command.payload).toMatchObject({ annotation: { prefix: '2×' } });
      // A reference dimension takes none: marking one drops it.
      await userEvent.click(
        screen.getByRole('checkbox', { name: /Reference dimension/ })
      );
      command = onCommand.mock.calls.at(-1)![0];
      expect(command.payload).toMatchObject({
        annotation: { reference: true }
      });
      expect(
        (command.payload as { annotation: DrawingAnnotation }).annotation
      ).not.toHaveProperty('tolerance');
    });

    it('keeps tolerances’ meaning across a change of the sheet’s units (v156, #2162, #2238)', async () => {
      const sheet = dimensioned();
      const linear = sheet.annotations![0] as DrawingLinearDimension;
      // As every pre-v156 sheet stores them: in the printed units, unstated.
      sheet.annotations = [
        {
          ...linear,
          tolerance: { kind: 'deviation', upper: 0.1, lower: -0.05 }
        },
        {
          annotationId: 'dann_f' as DrawingAnnotationId,
          kind: 'feature-control-frame',
          viewId: linear.viewId,
          attachedTo: linear.annotationId,
          characteristic: 'flatness',
          amount: 0.1,
          placementMm: { x: 0, y: 0 }
        }
      ];
      const { onCommand } = setup({ sheet });
      const panel = screen.getByRole('complementary', {
        name: 'Drawing properties'
      });
      await userEvent.selectOptions(
        within(panel).getByRole('combobox', { name: 'Dimension units' }),
        'inch'
      );
      const command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.sheet.update');
      expect(command.payload).toEqual({
        sheetId: sheet.sheetId,
        format: { units: 'inch' },
        pinToleranceUnits: 'mm'
      });
    });

    it('shows a millimetre tolerance in inches and keeps an exact edit in millimetres (v156)', async () => {
      const sheet: DrawingSheet = {
        ...dimensioned(),
        format: { units: 'inch' }
      };
      const linear = sheet.annotations![0] as DrawingLinearDimension;
      sheet.annotations = [
        {
          ...linear,
          tolerance: {
            kind: 'deviation',
            upper: 0.1,
            lower: -0.05,
            units: 'mm'
          }
        },
        {
          annotationId: 'dann_f' as DrawingAnnotationId,
          kind: 'feature-control-frame',
          viewId: linear.viewId,
          attachedTo: linear.annotationId,
          characteristic: 'flatness',
          amount: 0.1,
          units: 'mm',
          placementMm: { x: 0, y: 0 }
        }
      ];
      const { onCommand } = setup({ sheet });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      // 10 mm +0.1/−0.05 mm, printed in inches.
      const drawn = await within(canvas).findByRole('button', {
        name: 'Horizontal dimension 0.394 +0.0039/-0.0020'
      });
      await within(canvas).findByRole('button', {
        name: 'Feature control frame Flatness | 0.0039'
      });
      await userEvent.click(drawn);
      const upper = screen.getByRole<HTMLInputElement>('spinbutton', {
        name: 'Tolerance upper'
      });
      expect(upper.value).toBe('0.003937');
      expect(
        screen.getByRole<HTMLInputElement>('spinbutton', {
          name: 'Tolerance lower'
        }).value
      ).toBe('-0.001969');
      await userEvent.clear(upper);
      await userEvent.type(upper, '0.005{Enter}');
      const command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.update');
      expect(
        (command.payload as { annotation: DrawingLinearDimension }).annotation
          .tolerance
      ).toEqual({
        // 0.005 in is exactly 0.127 mm, so neither bound is rounded.
        kind: 'deviation',
        upper: 0.127,
        lower: -0.05,
        units: 'mm'
      });
    });

    it('shows a tiny millimetre tolerance nonzero in inches, and keeps it through an edit (v156)', async () => {
      const sheet: DrawingSheet = {
        ...dimensioned(),
        format: { units: 'inch' }
      };
      const linear = sheet.annotations![0] as DrawingLinearDimension;
      sheet.annotations = [
        {
          ...linear,
          tolerance: {
            kind: 'deviation',
            upper: 0.00001,
            lower: -0.00001,
            units: 'mm'
          }
        },
        {
          annotationId: 'dann_f' as DrawingAnnotationId,
          kind: 'feature-control-frame',
          viewId: linear.viewId,
          attachedTo: linear.annotationId,
          characteristic: 'flatness',
          amount: 0.00001,
          units: 'mm',
          placementMm: { x: 0, y: 0 }
        }
      ];
      const { onCommand } = setup({ sheet });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      // 0.00001 mm is 0.00000039 in, never 0.
      const drawn = await within(canvas).findByRole('button', {
        name: 'Horizontal dimension 0.394 +0.00000039/-0.00000039'
      });
      const frame = await within(canvas).findByRole('button', {
        name: 'Feature control frame Flatness | 0.00000039'
      });
      await userEvent.click(drawn);
      const upper = screen.getByRole<HTMLInputElement>('spinbutton', {
        name: 'Tolerance upper'
      });
      expect(upper.value).toBe('0.00000039');
      expect(
        screen.getByRole<HTMLInputElement>('spinbutton', {
          name: 'Tolerance lower'
        }).value
      ).toBe('-0.00000039');
      // The lower bound takes more decimals in inches than a tolerance
      // stores, so the typed bound joins it in millimetres instead.
      await userEvent.clear(upper);
      await userEvent.type(upper, '0.00001{Enter}');
      const command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.update');
      expect(
        (command.payload as { annotation: DrawingLinearDimension }).annotation
          .tolerance
      ).toEqual({
        kind: 'deviation',
        upper: 0.000254,
        lower: -0.00001,
        units: 'mm'
      });
      await userEvent.click(frame);
      expect(
        screen.getByRole<HTMLInputElement>('spinbutton', {
          name: 'Frame tolerance'
        }).value
      ).toBe('0.00000039');
    });

    /** v156: `dimensioned()` on a `units` sheet with `tolerance`, selected. */
    async function tolerancedOn(
      units: UnitSystem,
      tolerance: DrawingTolerance
    ) {
      const sheet: DrawingSheet = { ...dimensioned(), format: { units } };
      const linear = sheet.annotations![0] as DrawingLinearDimension;
      sheet.annotations = [{ ...linear, tolerance }];
      const { onCommand } = setup({ sheet });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await userEvent.click(
        await within(canvas).findByRole('button', {
          name: /^Horizontal dimension/
        })
      );
      const field = (name: 'upper' | 'lower') =>
        screen.getByRole<HTMLInputElement>('spinbutton', {
          name: `Tolerance ${name}`
        });
      const type = async (name: 'upper' | 'lower', text: string) => {
        await userEvent.clear(field(name));
        await userEvent.type(field(name), `${text}{Enter}`);
      };
      const updates = () =>
        onCommand.mock.calls
          .map(([command]) => command)
          .filter((command) => command.kind === 'drawing.annotation.update');
      return { field, type, updates };
    }

    it('keeps a typed bound in the pair’s units when they state it exactly (re-check P2)', async () => {
      // 0.0000003 m has seven decimals in metres but is 0.0003 mm.
      const { type, updates } = await tolerancedOn('m', {
        kind: 'deviation',
        upper: 0.0002,
        lower: 0,
        units: 'mm'
      });
      await type('upper', '0.0000003');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        (updates().at(-1)!.payload as { annotation: DrawingLinearDimension })
          .annotation.tolerance
      ).toEqual({ kind: 'deviation', upper: 0.0003, lower: 0, units: 'mm' });
    });

    it('refuses a typed bound finer than the floor with a message, never silently (re-check P2)', async () => {
      // 0.000000004 m is 0.000004 mm, exact in the pair's millimetres but
      // finer than 0.0001 mm.
      const { field, type, updates } = await tolerancedOn('m', {
        kind: 'deviation',
        upper: 0.000002,
        lower: 0,
        units: 'mm'
      });
      expect(field('upper').value).toBe('0.000000002');
      await type('upper', '0.000000004');
      expect(updates()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'A tolerance is at least 0.0001 mm.'
      );
      // The field shows the stored bound again, beside the message.
      expect(Number(field('upper').value)).toBe(0.000000002);
    });

    it('refuses a typed bound neither units store exactly, never rounding it (re-check P2)', async () => {
      // 0.00000004 m is 0.0000015748 in: neither inches nor metres store it.
      const { type, updates } = await tolerancedOn('m', {
        kind: 'deviation',
        upper: 0.000003,
        lower: -0.000001,
        units: 'inch'
      });
      await type('upper', '0.00000004');
      expect(updates()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent(
        '0.00000004 m would round: a tolerance stores at most 6 decimals.'
      );
    });

    it('refuses a lower deviation above the upper with a message on the field, then takes a correction (#2287)', async () => {
      const { field, type, updates } = await tolerancedOn('mm', {
        kind: 'deviation',
        upper: 0.013,
        lower: 0,
        units: 'mm'
      });
      await type('lower', '0.02');
      expect(updates()).toHaveLength(0);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(
        'The lower deviation must be below the upper, +0.013 mm.'
      );
      // The field shows the stored bound again, described by the message.
      expect(Number(field('lower').value)).toBe(0);
      expect(field('lower')).toHaveAccessibleDescription(
        'The lower deviation must be below the upper, +0.013 mm.'
      );
      await type('lower', '-0.004');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(field('lower')).not.toHaveAttribute('aria-describedby');
      expect(
        (updates().at(-1)!.payload as { annotation: DrawingLinearDimension })
          .annotation.tolerance
      ).toEqual({
        kind: 'deviation',
        upper: 0.013,
        lower: -0.004,
        units: 'mm'
      });
    });

    it('refuses an upper limit at or below the lower with a message (#2287)', async () => {
      const { type, updates } = await tolerancedOn('inch', {
        kind: 'limits',
        upper: 0.002,
        lower: -0.001,
        units: 'inch'
      });
      await type('upper', '-0.001');
      expect(updates()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The upper deviation must be above the lower, -0.001 in.'
      );
    });

    it('names a refused bound as stored when the pair is in other units (#2287 review)', async () => {
      // 7 mm shows as 0.275591 in, but 0.275590945 in is 7.00001 mm.
      const { field, type, updates } = await tolerancedOn('inch', {
        kind: 'deviation',
        upper: 7,
        lower: 0,
        units: 'mm'
      });
      expect(field('upper').value).toBe('0.275591');
      await type('lower', '0.275590945');
      expect(updates()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The lower deviation must be below the upper, +0.275591 in (+7 mm).'
      );
    });

    it('refuses a zero ± amount with a message (#2287)', async () => {
      const { updates } = await tolerancedOn('mm', {
        kind: 'symmetric',
        value: 0.05,
        units: 'mm'
      });
      const amount = screen.getByRole<HTMLInputElement>('spinbutton', {
        name: 'Tolerance amount'
      });
      await userEvent.clear(amount);
      await userEvent.type(amount, '0{Enter}');
      expect(updates()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The ± amount must be greater than zero.'
      );
      expect(Number(amount.value)).toBe(0.05);
    });

    it('restates the pair in the sheet’s units when both bounds are exact there (re-check P2)', async () => {
      // 0.0008 mm is 0.0000315 in, so the pair moves to millimetres, where
      // its lower bound, 0.00001 in, would be 0.000254 mm, exact, while
      // 0.000013 in would be 0.0003302 mm.
      const exact = await tolerancedOn('mm', {
        kind: 'deviation',
        upper: 0.00003,
        lower: -0.00001,
        units: 'inch'
      });
      await exact.type('upper', '0.0008');
      expect(
        (
          exact.updates().at(-1)!.payload as {
            annotation: DrawingLinearDimension;
          }
        ).annotation.tolerance
      ).toEqual({
        kind: 'deviation',
        upper: 0.0008,
        lower: -0.000254,
        units: 'mm'
      });
    });

    it('refuses a typed bound when the other bound is not exact in the sheet’s units (re-check P2)', async () => {
      const { type, updates } = await tolerancedOn('mm', {
        kind: 'deviation',
        upper: 0.00003,
        lower: -0.000013,
        units: 'inch'
      });
      await type('upper', '0.0008');
      expect(updates()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent(
        '0.0008 mm would round in inches, the units this tolerance is in, and its other bound would round in millimeters.'
      );
    });

    it('stores a frame amount without rounding it, or says why not (re-check P2)', async () => {
      const sheet: DrawingSheet = {
        ...dimensioned(),
        format: { units: 'inch' }
      };
      const linear = sheet.annotations![0] as DrawingLinearDimension;
      sheet.annotations = [
        linear,
        {
          annotationId: 'dann_f' as DrawingAnnotationId,
          kind: 'feature-control-frame',
          viewId: linear.viewId,
          attachedTo: linear.annotationId,
          characteristic: 'flatness',
          amount: 0.1,
          units: 'mm',
          placementMm: { x: 0, y: 0 }
        }
      ];
      const { onCommand } = setup({ sheet });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await userEvent.click(
        await within(canvas).findByRole('button', {
          name: /^Feature control frame/
        })
      );
      const amount = () =>
        screen.getByRole<HTMLInputElement>('spinbutton', {
          name: 'Frame tolerance'
        });
      const type = async (text: string) => {
        await userEvent.clear(amount());
        await userEvent.type(amount(), `${text}{Enter}`);
      };
      const frames = () =>
        onCommand.mock.calls
          .map(([command]) => command)
          .filter((command) => command.kind === 'drawing.annotation.update')
          .map(
            (command) =>
              (command.payload as { annotation: DrawingFeatureControlFrame })
                .annotation
          );
      // 0.0000001 in is neither stored in inches nor exact in millimetres.
      await type('0.0000001');
      expect(frames()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent(
        '0.0000001 in would round: a tolerance stores at most 6 decimals.'
      );
      // 0.000002 in is 0.0000508 mm, finer than the floor.
      await type('0.000002');
      expect(frames()).toHaveLength(0);
      expect(screen.getByRole('alert')).toHaveTextContent(
        'A tolerance is at least 0.0001 mm.'
      );
      // 0.002 in is exactly 0.0508 mm, kept in the frame's millimetres.
      await type('0.002');
      expect(frames().at(-1)).toMatchObject({ amount: 0.0508, units: 'mm' });
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('states a frame’s characteristic, tolerance and datums (D07 v98)', async () => {
      const sheet = dimensioned();
      const linear = sheet.annotations![0] as DrawingLinearDimension;
      const edge = linear.from as { edge: DrawingEdgeRef };
      sheet.annotations = [
        linear,
        {
          annotationId: 'dann_a' as DrawingAnnotationId,
          kind: 'datum-feature',
          viewId: linear.viewId,
          leader: edge.edge,
          letter: 'A',
          placementMm: { x: 0, y: -30 }
        },
        {
          annotationId: 'dann_f' as DrawingAnnotationId,
          kind: 'feature-control-frame',
          viewId: linear.viewId,
          attachedTo: linear.annotationId,
          characteristic: 'flatness',
          amount: 0.1,
          placementMm: { x: 0, y: 0 }
        }
      ];
      const { onCommand } = setup({ sheet });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await within(canvas).findByRole('button', {
        name: 'Datum feature A'
      });
      const frame = await within(canvas).findByRole('button', {
        name: 'Feature control frame Flatness | 0.1'
      });
      expect(
        [...canvas.querySelectorAll('text')].map((text) => text.textContent)
      ).toEqual(expect.arrayContaining(['0.1', 'A']));
      await userEvent.click(frame);
      // Flatness is a form tolerance: no Ø zone, no modifier, no datums.
      expect(
        screen.getByRole('checkbox', { name: 'Cylindrical zone (Ø)' })
      ).toBeDisabled();
      expect(
        screen.getByRole('combobox', { name: 'Material condition' })
      ).toBeDisabled();
      expect(
        screen.getByText(/A form tolerance controls the feature alone/)
      ).toBeInTheDocument();
      // Perpendicularity needs a datum: the declared A is named.
      await userEvent.selectOptions(
        screen.getByRole('combobox', { name: 'Characteristic' }),
        'perpendicularity'
      );
      let command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.update');
      expect(command.payload).toMatchObject({
        annotation: {
          characteristic: 'perpendicularity',
          datums: [{ letter: 'A' }]
        }
      });
      // A tolerance that is not positive is refused and reverts.
      const calls = onCommand.mock.calls.length;
      const amount = screen.getByRole<HTMLInputElement>('spinbutton', {
        name: 'Frame tolerance'
      });
      await userEvent.clear(amount);
      await userEvent.type(amount, '-1{Enter}');
      expect(onCommand.mock.calls.length).toBe(calls);
      expect(amount.value).toBe('0.1');
      await userEvent.clear(amount);
      await userEvent.type(amount, '0.05{Enter}');
      command = onCommand.mock.calls.at(-1)![0];
      expect(command.payload).toMatchObject({ annotation: { amount: 0.05 } });
    });

    it('prints a general-tolerance block and switches its scheme (D07 v105)', async () => {
      const sheet = dimensioned();
      sheet.annotations = [
        ...sheet.annotations!,
        {
          annotationId: 'dann_g' as DrawingAnnotationId,
          kind: 'general-tolerance',
          scheme: 'iso-2768',
          linearClass: 'm',
          placementMm: { x: 20, y: 120 }
        }
      ];
      const { onCommand } = setup({ sheet });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      const block = await within(canvas).findByRole('button', {
        name: 'General tolerances ISO 2768-m'
      });
      expect(
        [...canvas.querySelectorAll('text')].map((text) => text.textContent)
      ).toEqual(
        expect.arrayContaining(['ISO 2768-m (mm)', 'over 0.5 to 3', '±0.1'])
      );
      await userEvent.click(block);
      await userEvent.selectOptions(
        screen.getByRole('combobox', { name: 'Linear and angular class' }),
        'f'
      );
      let command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.update');
      expect(command.payload).toMatchObject({
        annotation: { scheme: 'iso-2768', linearClass: 'f' }
      });
      await userEvent.selectOptions(
        screen.getByRole('combobox', { name: 'Scheme' }),
        'decimal'
      );
      command = onCommand.mock.calls.at(-1)![0];
      expect(command.payload).toEqual({
        sheetId: sheet.sheetId,
        annotation: {
          annotationId: 'dann_g',
          kind: 'general-tolerance',
          placementMm: { x: 20, y: 120 },
          scheme: 'decimal',
          places: [
            { decimals: 1, amount: 0.1 },
            { decimals: 2, amount: 0.05 }
          ],
          angle: 0.5
        }
      });
    });

    it('drops a thread class when a diameter is toleranced instead (D07 v105)', async () => {
      const sheet = dimensioned();
      const linear = sheet.annotations![0] as DrawingLinearDimension;
      sheet.annotations = [
        {
          annotationId: 'dann_d' as DrawingAnnotationId,
          kind: 'diameter',
          viewId: linear.viewId,
          edge: { bodyId, hash: 210 },
          threadClass: '6H',
          placementMm: { x: 0, y: -15 }
        }
      ];
      const { onCommand } = setup({ sheet });
      await userEvent.click(
        await screen.findByRole('option', {
          name: 'Diameter dimension (broken)'
        })
      );
      await userEvent.selectOptions(
        screen.getByRole('combobox', { name: 'Tolerance' }),
        'symmetric'
      );
      const command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.update');
      const annotation = (command.payload as { annotation: DrawingAnnotation })
        .annotation;
      expect(annotation).toMatchObject({
        tolerance: { kind: 'symmetric', value: 0.1 }
      });
      expect(annotation).not.toHaveProperty('threadClass');
    });

    it('starts each dimension’s Count on its own, past an entry refused on the last', async () => {
      const sheet = dimensioned();
      const { viewId } = sheet.annotations![0] as DrawingLinearDimension;
      const diameter = (id: string, count?: number): DrawingAnnotation => ({
        annotationId: id as DrawingAnnotationId,
        kind: 'diameter',
        viewId,
        edge: { bodyId, hash: 210 },
        ...(count ? { count } : {}),
        placementMm: { x: 0, y: -15 }
      });
      sheet.annotations = [
        diameter('dann_a'),
        diameter('dann_b', 4),
        diameter('dann_c')
      ];
      const { onCommand } = setup({ sheet });
      const options = await screen.findAllByRole('option', {
        name: /^(4× )?Diameter dimension/
      });
      const count = () =>
        screen.getByRole('spinbutton', {
          name: 'How many like features this states'
        });
      await userEvent.click(options[0]!);
      await userEvent.clear(count());
      await userEvent.type(count(), '2.5');
      await userEvent.click(options[1]!);
      expect(count()).toHaveValue('4');
      expect(count()).not.toHaveAttribute('aria-invalid');
      onCommand.mockClear();
      await userEvent.click(count());
      await userEvent.tab();
      expect(onCommand).not.toHaveBeenCalled();
      // One with the count the first began at is another dimension too.
      await userEvent.click(options[0]!);
      await userEvent.clear(count());
      await userEvent.type(count(), '2.5');
      await userEvent.click(options[2]!);
      expect(count()).toHaveValue('1');
      expect(screen.queryByText('Enter a whole number.')).toBeNull();
    });

    it('keeps a broken dimension in place, refuses export and offers a re-pick', async () => {
      const { onCommand } = setup({ sheet: dimensioned(999) });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await waitFor(() =>
        expect(canvas.textContent).toContain('Broken dimension')
      );
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
          .disabled
      ).toBe(true);
      expect(document.body.textContent).toMatch(
        /An annotation has lost what it measures/
      );
      await userEvent.click(
        screen.getByRole('option', { name: 'Horizontal dimension (broken)' })
      );
      expect(screen.getByRole('alert').textContent).toMatch(/no longer exists/);
      await userEvent.click(screen.getByRole('button', { name: /Re-pick/ }));
      expect(screen.getByText(/Horizontal dimension: pick/)).toBeTruthy();
      await userEvent.click(screen.getByRole('button', { name: /^Delete$/ }));
      const command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.delete');
      expect(command.payload).toMatchObject({ annotationId: 'dann_w' });
    });

    it('shows no value and offers no tool until a stale sheet is updated', () => {
      setup({ sheet: dimensioned(), size: 12 });
      expect(
        screen.getByRole('option', { name: 'Horizontal dimension' })
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /^Horizontal dimension/ })
      ).toBeNull();
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Horizontal' })
          .disabled
      ).toBe(true);
    });

    it('deletes only broken annotations on this sheet, with one undo, redo and replay', async () => {
      const sheet = dimensioned(999);
      const broken = sheet.annotations![0]!;
      const healthy: DrawingAnnotation = {
        ...dimensioned().annotations![0]!,
        viewId: sheet.views[0]!.viewId,
        annotationId: 'dann_healthy' as DrawingAnnotationId
      };
      const note: DrawingAnnotation = {
        kind: 'note',
        annotationId: 'dann_note' as DrawingAnnotationId,
        placementMm: { x: 20, y: 20 },
        text: 'Keep this note'
      };
      sheet.annotations = [
        broken,
        healthy,
        note,
        {
          ...note,
          annotationId: 'dann_leader' as DrawingAnnotationId,
          viewId: sheet.views[0]!.viewId,
          leader: { bodyId, hash: 999 }
        }
      ];
      const other = dimensioned(999);
      other.name = 'Sheet 2';
      other.annotations![0]!.annotationId = 'dann_other' as DrawingAnnotationId;
      const initial: ProjectDocument = {
        ...createProjectDocument('Bracket', toUserId('test')),
        bodyOrder: [bodyId],
        drawings: { sheets: [sheet, other] }
      };
      const manager = new CommandManager(initial);
      const bodies = { [bodyId]: cube() };
      const onCommand = vi.fn((command: AnyCommand) => {
        manager.execute(command);
        return true;
      });
      const workspace = () => (
        <DrawingWorkspace
          document={manager.document}
          bodies={bodies}
          geometryPending={false}
          defaultBodyIds={[bodyId]}
          requestTessellation={displayTessellation(bodies)}
          editDisabledReason={null}
          onCommand={onCommand}
          onStatus={vi.fn()}
        />
      );
      const { rerender } = render(workspace());
      const cleanup = screen.getByRole('button', { name: 'Delete all broken' });
      await waitFor(() => expect(cleanup).toBeEnabled());
      await userEvent.click(
        screen.getByRole('option', { name: 'Horizontal dimension 10' })
      );
      await userEvent.click(cleanup);
      expect(onCommand).toHaveBeenCalledTimes(1);
      expect(manager.document.drawings!.sheets[0]!.annotations).toEqual([
        healthy,
        note
      ]);
      expect(manager.document.drawings!.sheets[1]).toEqual(other);
      expect(manager.undoIsDrawingOnly).toBe(true);
      const deleted = manager.document;
      expect(replayCommands(initial, deleted.commandLog).drawings).toEqual(
        deleted.drawings
      );
      rerender(workspace());
      expect(
        screen.queryByRole('button', { name: 'Delete all broken' })
      ).toBeNull();
      expect(screen.getByRole('button', { name: 'Export PDF' })).toBeEnabled();
      expect(
        screen.getByRole('option', { name: 'Horizontal dimension 10' })
      ).toHaveAttribute('aria-selected', 'true');
      manager.undo();
      rerender(workspace());
      expect(manager.document.drawings).toEqual(initial.drawings);
      expect(
        screen.getByRole('button', { name: 'Delete all broken' })
      ).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Export PDF' })).toBeDisabled();
      manager.redo();
      rerender(workspace());
      expect(manager.document.drawings).toEqual(deleted.drawings);
      expect(screen.getByRole('button', { name: 'Export PDF' })).toBeEnabled();
    });

    it('removes the last broken annotation without leaving an empty list', async () => {
      const sheet = dimensioned(999);
      const { onCommand } = setup({ sheet });
      const cleanup = screen.getByRole('button', { name: 'Delete all broken' });
      await waitFor(() => expect(cleanup).toBeEnabled());
      await userEvent.click(cleanup);
      const doc = {
        ...createProjectDocument('Bracket', toUserId('test')),
        drawings: { sheets: [sheet] }
      };
      const next = onCommand.mock.calls[0]![0].apply(doc);
      expect(next.drawings!.sheets[0]!.annotations).toBeUndefined();
    });

    it('disables cleanup for read-only drawings', async () => {
      const { onCommand } = setup({
        sheet: dimensioned(999),
        editDisabledReason: 'This shared project is read-only'
      });
      const cleanup = screen.getByRole('button', { name: 'Delete all broken' });
      expect(cleanup).toBeDisabled();
      await userEvent.click(cleanup);
      expect(onCommand).not.toHaveBeenCalled();
    });

    it('waits for projections before deleting unresolved section references or leaders', async () => {
      const project = vi
        .spyOn(DrawingProjectionClient.prototype, 'project')
        .mockImplementation(() => new Promise(() => {}));
      try {
        const { onCommand } = setup({ sheet: dimensioned(999) });
        const cleanup = screen.getByRole('button', {
          name: 'Delete all broken'
        });
        expect(cleanup).toBeDisabled();
        await userEvent.click(cleanup);
        expect(onCommand).not.toHaveBeenCalled();
      } finally {
        project.mockRestore();
      }
    });

    it('does not delete saved annotations based on a proposal preview', async () => {
      const sheet = dimensioned();
      const preview = dimensioned(999).annotations!.map((annotation) => ({
        ...annotation,
        viewId: sheet.views[0]!.viewId
      }));
      const { onCommand } = setup({
        sheet,
        previewAnnotations: { sheetId: sheet.sheetId, annotations: preview }
      });
      const cleanup = screen.getByRole('button', { name: 'Delete all broken' });
      expect(cleanup).toBeDisabled();
      await userEvent.click(cleanup);
      expect(onCommand).not.toHaveBeenCalled();
    });

    it("ends a tool when another sheet takes the active one's place", async () => {
      const first = dimensioned();
      const second = { ...dimensioned(), name: 'Sheet 2' };
      const base = createProjectDocument('Bracket', toUserId('test'));
      const props = {
        bodies: { [bodyId]: cube() },
        requestTessellation: displayTessellation({ [bodyId]: cube() }),
        geometryPending: false,
        defaultBodyIds: [bodyId],
        editDisabledReason: null,
        onCommand: vi.fn((_command: AnyCommand) => true),
        onStatus: vi.fn()
      };
      const documentWith = (sheet: DrawingSheet): ProjectDocument => ({
        ...base,
        bodyOrder: [bodyId],
        drawings: { sheets: [sheet] }
      });
      const { rerender } = render(
        <DrawingWorkspace document={documentWith(first)} {...props} />
      );
      await userEvent.click(screen.getByRole('button', { name: 'Vertical' }));
      expect(document.querySelector('.drawing-pick-surface')).not.toBeNull();
      // An undo or a collaborator replaces the sheet with another, ready one.
      rerender(<DrawingWorkspace document={documentWith(second)} {...props} />);
      await waitFor(() =>
        expect(document.querySelector('.drawing-pick-surface')).toBeNull()
      );
      expect(screen.queryByText(/Vertical dimension: pick/)).toBeNull();
    });

    it('offers paper notes, but no dimensions, on a ready sheet with no views', () => {
      const sheet = {
        ...starter(drawingSourceFingerprint({}, [])!),
        views: []
      };
      setup({ sheet });
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Note' }).disabled
      ).toBe(false);
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Horizontal' })
          .disabled
      ).toBe(true);
    });

    it('ends a tool when its view stops drawing what was picked', async () => {
      const sheet = dimensioned(999);
      const viewId = sheet.annotations![0]!.viewId!;
      const base = createProjectDocument('Bracket', toUserId('test'));
      const props = {
        bodies: { [bodyId]: cube() },
        requestTessellation: displayTessellation({ [bodyId]: cube() }),
        geometryPending: false,
        defaultBodyIds: [bodyId],
        editDisabledReason: null,
        onCommand: vi.fn((_command: AnyCommand) => true),
        onStatus: vi.fn()
      };
      const documentWith = (entry: DrawingSheet): ProjectDocument => ({
        ...base,
        bodyOrder: [bodyId],
        drawings: { sheets: [entry] }
      });
      const { rerender } = render(
        <DrawingWorkspace document={documentWith(sheet)} {...props} />
      );
      await userEvent.click(
        screen.getByRole('option', { name: 'Horizontal dimension (broken)' })
      );
      await userEvent.click(screen.getByRole('button', { name: /Re-pick/ }));
      expect(document.querySelector('.drawing-pick-surface')).not.toBeNull();
      // The same view, same sheet, still ready, with its hidden lines toggled.
      const toggled: DrawingSheet = {
        ...sheet,
        views: sheet.views.map((view) =>
          view.viewId === viewId
            ? { ...view, hiddenLines: !view.hiddenLines }
            : view
        )
      };
      rerender(
        <DrawingWorkspace document={documentWith(toggled)} {...props} />
      );
      await waitFor(() =>
        expect(document.querySelector('.drawing-pick-surface')).toBeNull()
      );
    });

    it('ends a tool when the view it picks in is deleted', async () => {
      const sheet = dimensioned(999);
      const viewId = sheet.annotations![0]!.viewId!;
      const base = createProjectDocument('Bracket', toUserId('test'));
      const props = {
        bodies: { [bodyId]: cube() },
        requestTessellation: displayTessellation({ [bodyId]: cube() }),
        geometryPending: false,
        defaultBodyIds: [bodyId],
        editDisabledReason: null,
        onCommand: vi.fn((_command: AnyCommand) => true),
        onStatus: vi.fn()
      };
      const documentWith = (entry: DrawingSheet): ProjectDocument => ({
        ...base,
        bodyOrder: [bodyId],
        drawings: { sheets: [entry] }
      });
      const { rerender } = render(
        <DrawingWorkspace document={documentWith(sheet)} {...props} />
      );
      // Re-picking the broken dimension pins the tool to its view.
      await userEvent.click(
        screen.getByRole('option', { name: 'Horizontal dimension (broken)' })
      );
      await userEvent.click(screen.getByRole('button', { name: /Re-pick/ }));
      expect(document.querySelector('.drawing-pick-surface')).not.toBeNull();
      // Another view keeps the sheet ready; this one, and its dimension, go.
      const without: DrawingSheet = {
        ...sheet,
        views: sheet.views
          .filter((view) => view.viewId !== viewId)
          .map(({ parentViewId: _base, ...view }) => view),
        annotations: undefined
      };
      rerender(
        <DrawingWorkspace document={documentWith(without)} {...props} />
      );
      await waitFor(() =>
        expect(document.querySelector('.drawing-pick-surface')).toBeNull()
      );
    });

    it('moves and deletes the selected annotation from the keyboard, and Escape ends a tool', async () => {
      const { onCommand } = setup({ sheet: dimensioned() });
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      fireEvent.pointerDown(
        await within(canvas).findByRole('button', {
          name: 'Horizontal dimension 10'
        }),
        { button: 0 }
      );
      fireEvent.keyDown(canvas, { key: 'ArrowUp' });
      let command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.update');
      expect(command.label).toBe('Move annotation');
      expect(
        (command.payload as { annotation: DrawingAnnotation }).annotation
          .placementMm
      ).toEqual({ x: 0, y: -14 });
      fireEvent.keyDown(canvas, { key: 'Delete' });
      command = onCommand.mock.calls.at(-1)![0];
      expect(command.kind).toBe('drawing.annotation.delete');

      await userEvent.click(screen.getByRole('button', { name: 'Vertical' }));
      expect(screen.getByRole('status').textContent).toMatch(
        /Vertical dimension: pick a straight edge/
      );
      expect(canvas.querySelector('[data-tool="vertical"]')).not.toBeNull();
      fireEvent.keyDown(canvas, { key: 'Escape' });
      expect(screen.queryByRole('status')).toBeNull();
      expect(canvas.querySelector('.drawing-pick-surface')).toBeNull();
    });
  });
});

describe('DrawingWorkspace QA fixes', () => {
  const fingerprint = () =>
    drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!;
  const withSheets = (sheets: DrawingSheet[]): ProjectDocument => ({
    ...createProjectDocument('Bracket', toUserId('test')),
    bodyOrder: [bodyId],
    drawings: { sheets }
  });
  const viewBox = () =>
    screen
      .getByRole('application', { name: 'Sheet Sheet 1' })
      .getAttribute('viewBox')!
      .split(' ')
      .map(Number) as [number, number, number, number];

  it('flags a view partly off the paper, refuses export, and fits the views back', async () => {
    // QA F006: the old flag tested only the centre, so a view half off the
    // paper exported half a view without a word.
    const sheet = starter(fingerprint());
    const iso = sheet.views.find((view) => view.orientation === 'iso')!;
    // A3 landscape is 420 mm wide: the centre stays on it, the view does not.
    iso.centerMm = { x: 416, y: iso.centerMm.y };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const shared = {
      bodies: { [bodyId]: cube() },
      geometryPending: false,
      defaultBodyIds: [bodyId],
      requestTessellation: displayTessellation({ [bodyId]: cube() }),
      editDisabledReason: null,
      onCommand,
      onStatus: vi.fn()
    };
    const before = withSheets([sheet]);
    const { rerender } = render(
      <DrawingWorkspace document={before} {...shared} />
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    const list = screen.getByRole('listbox', { name: 'Views on this sheet' });
    expect(
      within(list).getByRole('option', {
        name: 'Isometric (partly off the page)'
      })
    ).toBeTruthy();
    const pdf = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Export PDF'
    });
    expect(pdf.disabled).toBe(true);
    expect(pdf.title).toBe(
      'The Isometric view runs off the paper. Fit views to sheet, or move it onto the page, to export.'
    );
    const banner = screen.getByRole('status');
    expect(banner.querySelector('span')!.textContent).toBe(pdf.title);
    // The status beside the sheet agrees: it no longer says "up to date".
    expect(screen.getByText('Views off the paper')).toBeTruthy();

    // The banner that names the way out offers it (J13).
    await userEvent.click(
      within(banner).getByRole('button', { name: 'Fit views' })
    );
    // One command, so one undo puts the layout back.
    expect(onCommand).toHaveBeenCalledTimes(1);
    const command = onCommand.mock.calls[0]![0];
    expect(command.label).toBe('Fit views to sheet');
    expect(
      command.commands?.every((entry) => entry.kind.startsWith('drawing.'))
    ).toBe(true);
    command.validate(before);
    const after = command.apply(before);
    rerender(<DrawingWorkspace document={after} {...shared} />);
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
          .disabled
      ).toBe(false)
    );
    expect(
      within(
        screen.getByRole('listbox', { name: 'Views on this sheet' })
      ).getByRole('option', { name: 'Isometric' })
    ).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('fits a view too large at its own scale by returning it to the sheet’s', async () => {
    // Isometric at 20:1 fits no paper at any sheet scale, so Fit views, the
    // way out the banner offers, only said to pick a larger paper.
    const sheet = starter(fingerprint());
    const iso = sheet.views.find((view) => view.orientation === 'iso')!;
    iso.scale = { numerator: 20, denominator: 1 };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const onStatus = vi.fn();
    const before = withSheets([sheet]);
    const shared = {
      bodies: { [bodyId]: cube() },
      geometryPending: false,
      defaultBodyIds: [bodyId],
      requestTessellation: displayTessellation({ [bodyId]: cube() }),
      editDisabledReason: null,
      onCommand,
      onStatus
    };
    render(<DrawingWorkspace document={before} {...shared} />);
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    // A smaller paper names the view; its scale is the person's to give up.
    await userEvent.selectOptions(screen.getByLabelText('Paper'), 'A4');
    expect(onStatus).toHaveBeenLastCalledWith(
      'Changed the paper to A4 landscape. The Isometric view is too large for it at its own scale; Fit views returns it to the sheet’s.'
    );
    onCommand.mockClear();

    await userEvent.click(
      within(screen.getByRole('status')).getByRole('button', {
        name: 'Fit views'
      })
    );
    // One command, so one undo gives the view its scale back.
    expect(onCommand).toHaveBeenCalledTimes(1);
    const command = onCommand.mock.calls[0]![0];
    command.validate(before);
    const fitted = command.apply(before).drawings!.sheets[0]!;
    expect(
      fitted.views.find((view) => view.viewId === iso.viewId)!.scale
    ).toBeUndefined();
    expect(onStatus).toHaveBeenLastCalledWith(
      expect.stringMatching(
        /^The Isometric view is back at the sheet’s scale, \d+:\d+, to fit the paper\.$/
      )
    );
  });

  it('warns, without blocking export, when a detail prints over a neighbour (#2105)', async () => {
    // An enlarged detail across Isometric is on the paper, so nothing said
    // so and every export printed the two outlines through each other.
    const sheet = starter(fingerprint());
    const iso = sheet.views.find((view) => view.orientation === 'iso')!;
    const top = sheet.views.find((view) => view.orientation === 'top')!;
    const { parentViewId: _parent, ...source } = top;
    sheet.views.push({
      ...source,
      viewId: 'dvw_detail_a' as DrawingViewId,
      centerMm: { ...iso.centerMm },
      detail: {
        sourceViewId: top.viewId,
        label: 'A',
        center: { u: 0, v: 0 },
        radius: 2,
        scale: { numerator: 4, denominator: 1 }
      }
    });
    render(
      <DrawingWorkspace
        document={withSheets([sheet])}
        bodies={{ [bodyId]: cube() }}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation({ [bodyId]: cube() })}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    expect(
      await screen.findByText(
        'The Isometric and Detail A views overlap. Move them apart, or change a scale, before printing.'
      )
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
        .disabled
    ).toBe(false);
  });

  // Sizes whose edges fall between tenths of a millimetre on the paper too:
  // rounded to the nearest, the view went back over the edge it had stopped
  // at, and the sheet was not exported.
  it.each([
    [10, '900'],
    [10.03, '900'],
    [10.09, '-900']
  ])(
    'stops a %s mm view at the edge of the sheet, with the views it carries (J13), moved to %s',
    async (size, to) => {
      // Centre X 900 became 420, half the view off the paper, and the status
      // said only "Moved drawing view.".
      const sheet = starter(fingerprint());
      const front = sheet.views.find((view) => view.orientation === 'front')!;
      const { onCommand, onStatus } = setup({ sheet, size });
      const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
      await userEvent.click(
        within(canvas).getByRole('button', { name: 'Front view' })
      );
      const x = screen.getByLabelText('Center X (mm)');
      await userEvent.clear(x);
      await userEvent.type(x, `${to}{Enter}`);
      const { centerMm } = onCommand.mock.calls[0]![0].payload as {
        centerMm: { x: number; y: number };
      };
      expect(centerMm.y).toBeCloseTo(front.centerMm.y, 1);
      // A3 landscape: 420 mm across.
      const before = withSheets([sheet]);
      const after = onCommand.mock.calls[0]![0].apply(before);
      const boxes = after.drawings!.sheets[0]!.views.map((view) =>
        viewPageBox(
          view,
          estimateViewExtent(
            { [bodyId]: cube(size) },
            [bodyId],
            view.orientation
          )!,
          sheet,
          'mm'
        )
      );
      for (const box of boxes)
        expect(['off-page', 'partly-off-page']).not.toContain(
          viewPlacementIssue(box, sheet)
        );
      // Stopped at it, not well short of it.
      const gap =
        to === '900'
          ? 420 - Math.max(...boxes.map((box) => box.x + box.width))
          : Math.min(...boxes.map((box) => box.x));
      expect(gap).toBeLessThan(0.11);
      expect(Math.sign(centerMm.x - front.centerMm.x)).toBe(
        Math.sign(Number(to))
      );
      expect(onStatus).toHaveBeenLastCalledWith(
        `Moved to ${centerMm.x} mm, the edge of the sheet.`
      );
    }
  );

  it('hands focus on where a delete or a new sheet takes its button (J3)', async () => {
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const shared = {
      bodies: { [bodyId]: cube() },
      geometryPending: false,
      defaultBodyIds: [bodyId],
      requestTessellation: displayTessellation({ [bodyId]: cube() }),
      editDisabledReason: null,
      onCommand,
      onStatus: vi.fn()
    };
    const base = withSheets([]);
    const { rerender } = render(
      <DrawingWorkspace document={base} {...shared} />
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'New drawing sheet' })
    );
    const made = onCommand.mock.calls[0]![0].apply(base);
    rerender(<DrawingWorkspace document={made} {...shared} />);
    expect(document.activeElement).toBe(
      screen.getByRole('tab', { name: made.drawings!.sheets[0]!.name })
    );

    // Deleting a view: the next of the views left.
    const views = screen.getByRole('listbox', { name: 'Views on this sheet' });
    await userEvent.click(
      within(views).getByRole('option', { name: 'Isometric' })
    );
    onCommand.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Delete view' }));
    const deleted = onCommand.mock.calls[0]![0].apply(made);
    rerender(<DrawingWorkspace document={deleted} {...shared} />);
    expect(document.activeElement).toBe(
      within(
        screen.getByRole('listbox', { name: 'Views on this sheet' })
      ).getAllByRole('option')[0]
    );
  });

  it('refits the views to a new paper in the same undo step (I64)', async () => {
    // A3 to A4 left the starter's side and isometric views off the page,
    // and export refused until "Fit views to sheet".
    const sheet = starter(fingerprint());
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const shared = {
      bodies: { [bodyId]: cube() },
      geometryPending: false,
      defaultBodyIds: [bodyId],
      requestTessellation: displayTessellation({ [bodyId]: cube() }),
      editDisabledReason: null,
      onCommand,
      onStatus: vi.fn()
    };
    const before = withSheets([sheet]);
    const { rerender } = render(
      <DrawingWorkspace document={before} {...shared} />
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    await userEvent.selectOptions(screen.getByLabelText('Paper'), 'A4');
    expect(onCommand).toHaveBeenCalledTimes(1);
    const command = onCommand.mock.calls[0]![0];
    expect(command.label).toBe('Paper A4 landscape');
    const kinds = command.commands?.map((entry) => entry.kind) ?? [];
    expect(kinds[0]).toBe('drawing.sheet.update');
    expect(kinds.slice(1)).toEqual(
      sheet.views.map(() => 'drawing.view.update')
    );
    expect(shared.onStatus).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Changed the paper to A4 landscape and fitted/)
    );
    command.validate(before);
    const after = command.apply(before);
    expect(after.drawings!.sheets[0]!.paper).toEqual({
      size: 'A4',
      orientation: 'landscape'
    });
    rerender(<DrawingWorkspace document={after} {...shared} />);
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
          .disabled
      ).toBe(false)
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers the orientation the sheet lacks and adds a free view clear of the others (I65)', async () => {
    const sheet = starter(fingerprint());
    const { onCommand } = setup({ sheet });
    const select = screen.getByLabelText<HTMLSelectElement>('New view');
    // The starter shows Front, Top, Left and Isometric: Right is next, not
    // a second Front.
    expect(sheet.views.map((view) => view.orientation).sort()).toEqual([
      'front',
      'iso',
      'left',
      'top'
    ]);
    expect(select.value).toBe('right');
    // A second isometric has no base to line up with: it lands in free
    // space, not in the middle of the sheet over the starter's views.
    await userEvent.selectOptions(select, 'iso');
    await userEvent.click(screen.getByRole('button', { name: /Add view/ }));
    const { view } = onCommand.mock.calls[0]![0].payload as {
      view: DrawingSheet['views'][number];
    };
    expect(view.parentViewId).toBeUndefined();
    const k = drawingPaperPerModelUnit(sheet.scale, 'mm');
    const boxOf = (entry: DrawingSheet['views'][number]) => {
      const extent = estimateViewExtent(
        { [bodyId]: cube() },
        [bodyId],
        entry.orientation
      )!;
      const width = (extent.maxU - extent.minU) * k;
      const height = (extent.maxV - extent.minV) * k;
      return {
        x0: entry.centerMm.x - width / 2,
        x1: entry.centerMm.x + width / 2,
        y0: entry.centerMm.y - height / 2,
        y1: entry.centerMm.y + height / 2
      };
    };
    const added = boxOf(view);
    for (const existing of sheet.views.map(boxOf))
      expect(
        added.x1 <= existing.x0 ||
          added.x0 >= existing.x1 ||
          added.y1 <= existing.y0 ||
          added.y0 >= existing.y1
      ).toBe(true);
  });

  it('titles an example’s sheet with the name the top bar shows', () => {
    // The seeded name carries "Demo ·", which the sheet and its files kept.
    setup({
      sheet: starter(fingerprint()),
      projectName: 'Demo · Mounting Bracket'
    });
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveAttribute(
      'placeholder',
      'Mounting Bracket'
    );
    expect(document.body.textContent).toContain('Mounting Bracket');
    expect(document.body.textContent).not.toContain('Demo ·');
  });

  it('warns, without refusing, about sheet text the PDF font prints as "?"', () => {
    // QA F008: U+2300 prints as Ø; a star has no stand-in and becomes "?".
    setup({ sheet: starter(fingerprint()) });
    const title = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(title, { target: { value: '⌀12 bore' } });
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.change(title, { target: { value: '⌀12 bore ★' } });
    const warning = screen.getByRole('status');
    expect(warning.textContent).toContain('★ will print as "?"');
    expect(warning.textContent).not.toContain('⌀');
  });

  describe('sheet zoom', () => {
    // A3 landscape (420 × 297 mm) fitted to an 840 × 594 px canvas: 2 px/mm.
    const mockCanvas = () =>
      vi
        .spyOn(Element.prototype, 'getBoundingClientRect')
        .mockReturnValue(new DOMRect(0, 0, 840, 594));

    it('zooms with the buttons, shows the level and fits the sheet again', async () => {
      setup({ sheet: starter(fingerprint()) });
      const zoom = screen.getByRole('toolbar', { name: 'Sheet zoom' });
      const button = (name: string) =>
        within(zoom).getByRole<HTMLButtonElement>('button', { name });
      expect(zoom.textContent).toContain('100%');
      expect(viewBox()).toEqual([0, 0, 420, 297]);
      await userEvent.click(button('Zoom in'));
      expect(zoom.textContent).toContain('125%');
      // About the sheet's centre: 420 / 1.25 = 336 mm wide.
      expect(viewBox()).toEqual([42, 29.7, 336, 237.6]);
      await userEvent.click(button('Zoom out'));
      expect(zoom.textContent).toContain('100%');
      await userEvent.click(button('Zoom in'));
      await userEvent.click(button('Fit sheet'));
      expect(viewBox()).toEqual([0, 0, 420, 297]);
      expect(button('Fit sheet').disabled).toBe(true);
    });

    it('keeps its zoom and the picked view through another mode', async () => {
      const sheet = starter(fingerprint());
      const model = withSheets([sheet]);
      const onViewPickedChange = vi.fn();
      const open = () =>
        render(
          <DrawingWorkspace
            document={model}
            bodies={{ [bodyId]: cube() }}
            geometryPending={false}
            defaultBodyIds={[bodyId]}
            requestTessellation={displayTessellation({ [bodyId]: cube() })}
            editDisabledReason={null}
            onCommand={vi.fn(() => true)}
            onStatus={vi.fn()}
            onViewPickedChange={onViewPickedChange}
          />
        );
      const first = open();
      await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      await userEvent.click(screen.getByRole('button', { name: 'Top view' }));
      expect(onViewPickedChange).toHaveBeenLastCalledWith(true);
      // Draw unmounts in every other mode.
      first.unmount();
      expect(onViewPickedChange).toHaveBeenLastCalledWith(false);
      open();
      expect(
        screen.getByRole('toolbar', { name: 'Sheet zoom' }).textContent
      ).toContain('125%');
      expect(
        screen
          .getByRole('button', { name: 'Top view' })
          .getAttribute('aria-pressed')
      ).toBe('true');
      expect(onViewPickedChange).toHaveBeenLastCalledWith(true);
    });

    it('zooms about the pointer on a plain wheel, as Build does, and pans on a swipe (I66)', () => {
      const rect = mockCanvas();
      try {
        setup({ sheet: starter(fingerprint()) });
        const canvas = screen.getByRole('application', {
          name: 'Sheet Sheet 1'
        });
        // happy-dom's WheelEvent has no modifier keys, horizontal delta or
        // pointer position (it extends UIEvent), so they are set on the
        // event as a browser would deliver them. Returns whether the default
        // went ahead.
        const wheel = (
          init: {
            deltaY: number;
            deltaX?: number;
            deltaMode?: number;
            ctrlKey?: boolean;
          },
          at = { x: 0, y: 0 }
        ) => {
          const event = new WheelEvent('wheel', {
            deltaY: init.deltaY,
            bubbles: true,
            cancelable: true
          });
          for (const [key, value] of Object.entries({
            deltaX: init.deltaX ?? 0,
            deltaMode: init.deltaMode ?? 0,
            ctrlKey: init.ctrlKey ?? false,
            metaKey: false,
            shiftKey: false,
            clientX: at.x,
            clientY: at.y
          }))
            Object.defineProperty(event, key, { value });
          let result = true;
          act(() => {
            result = canvas.dispatchEvent(event);
          });
          return result;
        };
        // A plain wheel notch on a fitted sheet zooms, where it once did
        // nothing. The pointer at (210, 150) px is over paper (105, 75) mm
        // (SVG y down); zooming in keeps that point under it.
        expect(wheel({ deltaY: -300 }, { x: 210, y: 150 })).toBe(false);
        const [x0, y0, width, height] = viewBox();
        const zoom = 420 / width;
        expect(zoom).toBeGreaterThan(1.5);
        expect(height).toBeCloseTo(297 / zoom, 2);
        const pxPerMm = 2 * zoom;
        expect(x0 + width / 2 + (210 - 420) / pxPerMm).toBeCloseTo(105, 1);
        expect(y0 + height / 2 + (150 - 297) / pxPerMm).toBeCloseTo(75, 1);
        // Ctrl+wheel (and a pinch) still zooms: out, here.
        expect(wheel({ deltaY: 100, ctrlKey: true }, { x: 210, y: 150 })).toBe(
          false
        );
        const zoomed = viewBox();
        expect(420 / zoomed[2]).toBeLessThan(zoom);
        // A two-axis swipe is a trackpad's: it pans the zoomed sheet, at
        // the same zoom.
        expect(wheel({ deltaY: 40, deltaX: 30 })).toBe(false);
        const panned = viewBox();
        expect(panned[2]).toBeCloseTo(zoomed[2], 6);
        expect(panned[0]).toBeCloseTo(
          zoomed[0] + 30 / (2 * (420 / zoomed[2])),
          2
        );
        expect(panned[1]).toBeCloseTo(
          zoomed[1] + 40 / (2 * (420 / zoomed[2])),
          2
        );
      } finally {
        rect.mockRestore();
        // The swipe taught the classifier a trackpad; forget it.
        window.localStorage.removeItem(WHEEL_DEVICE_STORAGE_KEY);
      }
    });

    it('pans by dragging empty paper and keeps view drags in paper millimetres', async () => {
      const rect = mockCanvas();
      try {
        const { onCommand } = setup({ sheet: starter(fingerprint()) });
        const canvas = screen.getByRole('application', {
          name: 'Sheet Sheet 1'
        });
        const zoomIn = screen.getByRole('button', { name: 'Zoom in' });
        await userEvent.click(zoomIn);
        await userEvent.click(zoomIn);
        // 1.25² zoom: 2 × 1.5625 = 3.125 px per paper millimetre.
        const [x0, y0] = viewBox();
        fireEvent.pointerDown(canvas, {
          button: 0,
          pointerId: 7,
          clientX: 400,
          clientY: 300
        });
        fireEvent.pointerMove(canvas, {
          pointerId: 7,
          clientX: 431.25,
          clientY: 300
        });
        fireEvent.pointerUp(canvas, { pointerId: 7 });
        expect(viewBox()[0]).toBeCloseTo(x0 - 10, 3);
        expect(viewBox()[1]).toBeCloseTo(y0, 3);
        expect(onCommand).not.toHaveBeenCalled();

        // Dragging a view 62.5 px at this zoom moves it 20 mm, not 31.25.
        const iso = screen.getByRole('button', { name: 'Isometric view' });
        const origin = starter(fingerprint()).views.find(
          (view) => view.orientation === 'iso'
        )!.centerMm;
        fireEvent.pointerDown(iso, { button: 0, clientX: 100, clientY: 100 });
        fireEvent.pointerMove(iso, { clientX: 162.5, clientY: 100 });
        fireEvent.pointerUp(iso);
        const command = onCommand.mock.calls.at(-1)![0];
        expect(command.kind).toBe('drawing.view.update');
        expect(
          (command.payload as { centerMm: { x: number } }).centerMm.x
        ).toBeCloseTo(Math.round((origin.x + 20) * 10) / 10, 5);
      } finally {
        rect.mockRestore();
      }
    });
  });
});

describe('DrawingWorkspace section views (D03)', () => {
  /** The cube's x ≤ 5 half, as the geometry worker cuts it for a −X view. */
  function halfCube(): SectionBodyInput {
    const half = cube();
    const vertices = Float32Array.from(half.mesh.vertices, (value, index) =>
      index % 3 === 0 ? Math.min(value, 5) : value
    );
    const input = projectionBodyInput({
      ...half,
      mesh: { ...half.mesh, vertices }
    })!;
    return {
      ...input,
      // The +X quad, now at x = 5, is the cut face.
      cutFaces: [4],
      edgeTopology: half.topology!.edges.map((edge) => ({
        ...edge,
        points: edge.points.map((value, index) =>
          index % 3 === 0 ? Math.min(value, 5) : value
        )
      }))
    };
  }

  function withSection(fingerprint: string): DrawingSheet {
    const sheet = starter(fingerprint);
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    return {
      ...sheet,
      views: [
        front,
        {
          viewId: 'dvw_section' as DrawingSheet['views'][number]['viewId'],
          orientation: 'right',
          bodyIds: [bodyId],
          // First angle: the right view sits left of the front.
          centerMm: { x: front.centerMm.x - 60, y: front.centerMm.y },
          hiddenLines: false,
          section: { sourceViewId: front.viewId, label: 'A', depth: -5 }
        }
      ]
    };
  }

  function renderSheet(
    sheet: DrawingSheet,
    requestSection: NonNullable<
      Parameters<typeof DrawingWorkspace>[0]['requestSection']
    >
  ) {
    const base = createProjectDocument('Bracket', toUserId('test'));
    const bodies = { [bodyId]: cube() };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const onStatus = vi.fn();
    render(
      <DrawingWorkspace
        document={{
          ...base,
          bodyOrder: [bodyId],
          drawings: { sheets: [sheet] }
        }}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation(bodies)}
        requestSection={requestSection}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={onStatus}
      />
    );
    return { onCommand, onStatus };
  }

  it('draws a section hatched, with its cutting-plane line and caption', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const requestSection = vi.fn(
      (_document: ProjectDocument, _bodyIds: BodyId[], _plane: unknown) =>
        Promise.resolve({ [bodyId]: halfCube() })
    );
    renderSheet(withSection(fingerprint), requestSection);
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-strokes.is-hatch polyline').length
      ).toBeGreaterThan(0)
    );
    expect(requestSection).toHaveBeenCalledTimes(1);
    expect(requestSection.mock.calls[0]![2]).toEqual({
      normal: { x: -1, y: 0, z: 0 },
      depth: -5
    });
    expect(
      canvas.querySelectorAll('.drawing-strokes.is-chain polyline')
    ).toHaveLength(1);
    expect(
      canvas.querySelectorAll('.drawing-strokes.is-cutting polyline')
    ).toHaveLength(2);
    expect(within(canvas).getByText('SECTION A-A')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Section A-A' })).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
        .disabled
    ).toBe(false);
  });

  it('places Auto-dimension on the section where only it measures an axis (D06 slice F)', async () => {
    resetRetainedProjections();
    // Front and section A-A only: the front measures X and Z, so the
    // section's cut edges are the only ones that can state Y.
    const exact = { [bodyId]: cube(10, true) };
    const fingerprint = drawingSourceFingerprint(exact, [bodyId])!;
    const base = createProjectDocument('Bracket', toUserId('test'));
    const onCommand = vi.fn((_command: AnyCommand) => true);
    render(
      <DrawingWorkspace
        document={{
          ...base,
          bodyOrder: [bodyId],
          drawings: { sheets: [withSection(fingerprint)] }
        }}
        bodies={exact}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation(exact)}
        requestSection={() => Promise.resolve({ [bodyId]: halfCube() })}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={vi.fn()}
      />
    );
    const missing = await screen.findByRole('list', {
      name: 'Missing dimensions'
    });
    expect(
      within(missing)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toContain(
      'Y: nothing locates the face at y = 10 from the face at y = 0, which only section A-A shows.'
    );
    const auto = screen.getByRole('button', { name: 'Auto-dimension' });
    await waitFor(() => expect(auto).toBeEnabled());
    await userEvent.click(auto);
    const preview = screen.getByRole('group', {
      name: 'Auto-dimension preview'
    });
    expect(
      within(preview).getByText('Adds 3 dimensions, shown on the sheet.')
    ).toBeTruthy();
    // Every one visible, so it neither measures hidden lines nor asks for
    // another section.
    expect(
      screen.queryByRole('group', { name: 'Auto-dimension notes' })
    ).toBeNull();
    expect(screen.queryByText(/hidden lines/)).toBeNull();
    await userEvent.click(
      within(preview).getByRole('button', { name: 'Apply' })
    );
    const added = onCommand.mock.calls[0]![0].commands!.map(
      (entry) =>
        (entry as { payload: { annotation: DrawingAnnotation } }).payload
          .annotation
    );
    const onSection = added.filter((a) => a.viewId === 'dvw_section');
    expect(onSection.length).toBeGreaterThan(0);
    expect(
      onSection.some((a) => a.kind === 'linear' && a.direction === 'horizontal')
    ).toBe(true);
  });

  it('refuses a step onto another visibly, and adds none past the end of the line (#2227, #2229)', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const plain = withSection(fingerprint);
    const sheet: DrawingSheet = {
      ...plain,
      views: plain.views.map((view) =>
        view.section
          ? {
              ...view,
              section: {
                ...view.section,
                // The cube runs 0 to 10 along the line: the last step is
                // at its end.
                steps: [
                  { at: 3, depth: -7 },
                  { at: 10, depth: -8 }
                ]
              }
            }
          : view
      )
    };
    const { onCommand } = renderSheet(sheet, () =>
      Promise.resolve({ [bodyId]: halfCube() })
    );
    await userEvent.click(
      within(
        screen.getByRole('listbox', { name: 'Views on this sheet' })
      ).getByRole('option', { name: 'Section A-A' })
    );
    const panel = screen.getByRole('complementary', {
      name: 'Drawing properties'
    });
    const add = within(panel).getByRole<HTMLButtonElement>('button', {
      name: 'Add step'
    });
    await waitFor(() =>
      expect(within(panel).getByText(/No room for another step/)).toBeTruthy()
    );
    expect(add.disabled).toBe(true);
    onCommand.mockClear();
    const second =
      within(panel).getByLabelText<HTMLInputElement>('Step 2 at (mm)');
    await userEvent.clear(second);
    await userEvent.type(second, '3{Enter}');
    expect(onCommand).not.toHaveBeenCalled();
    expect(within(panel).getByRole('alert').textContent).toBe(
      'Each step needs its own position along the line: step 1 is already at 3 mm.'
    );
    expect(Number(second.value)).toBe(10);
  });

  it('refuses a step past the end of the line, and names a saved one there (#2479)', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const plain = withSection(fingerprint);
    const sheet: DrawingSheet = {
      ...plain,
      views: plain.views.map((view) =>
        view.section
          ? {
              ...view,
              section: {
                ...view.section,
                // The cube runs 0 to 10 along the line: a file saved with
                // the last step past its end still opens.
                steps: [
                  { at: 3, depth: -7 },
                  { at: 12, depth: -8 }
                ]
              }
            }
          : view
      )
    };
    const { onCommand } = renderSheet(sheet, () =>
      Promise.resolve({ [bodyId]: halfCube() })
    );
    await userEvent.click(
      within(
        screen.getByRole('listbox', { name: 'Views on this sheet' })
      ).getByRole('option', { name: 'Section A-A' })
    );
    const panel = screen.getByRole('complementary', {
      name: 'Drawing properties'
    });
    const warning =
      'Step 2 is off the cutting line (0 mm to 10 mm): move it onto the line or remove it.';
    await waitFor(() => expect(within(panel).getByText(warning)).toBeTruthy());
    onCommand.mockClear();
    // Typed past the end, step 1 is refused and stays where it was.
    const first =
      within(panel).getByLabelText<HTMLInputElement>('Step 1 at (mm)');
    await userEvent.clear(first);
    await userEvent.type(first, '11{Enter}');
    expect(onCommand).not.toHaveBeenCalled();
    expect(within(panel).getByRole('alert').textContent).toBe(
      'Each step goes on the cutting line, which runs from 0 mm to 10 mm.'
    );
    expect(Number(first.value)).toBe(3);
    // Moved back onto the line, step 2 commits.
    const second =
      within(panel).getByLabelText<HTMLInputElement>('Step 2 at (mm)');
    await userEvent.clear(second);
    await userEvent.type(second, '8{Enter}');
    const command = onCommand.mock.calls.at(-1)![0];
    expect(command.kind).toBe('drawing.view.update');
    expect(
      (command.payload as { sectionSteps: DrawingSectionStep[] }).sectionSteps
    ).toEqual([
      { at: 3, depth: -7 },
      { at: 8, depth: -8 }
    ]);
  });

  it('names a drawn section once, by its printed caption (#2479, J58)', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const plain = withSection(fingerprint);
    const front = plain.views.find((view) => !view.section)!;
    // A vertical section through the Front view, placed to its right: its
    // caption prints over it, where the editor's own name used to repeat it.
    const sheet: DrawingSheet = {
      ...plain,
      views: plain.views.map((view) =>
        view.section
          ? {
              ...view,
              centerMm: { x: front.centerMm.x + 60, y: front.centerMm.y }
            }
          : view
      )
    };
    renderSheet(sheet, () => Promise.resolve({ [bodyId]: halfCube() }));
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-strokes.is-hatch polyline').length
      ).toBeGreaterThan(0)
    );
    expect(within(canvas).getAllByText('SECTION A-A')).toHaveLength(1);
    const names = [...canvas.querySelectorAll('.drawing-view-label')].map(
      (label) => label.textContent
    );
    // The other views print no name, so the editor still gives them theirs.
    expect(names).toContain('Front');
    expect(names).not.toContain('Section A-A');
    // Its name still finds it.
    expect(
      within(canvas).getByRole('button', { name: 'Section A-A view' })
    ).toBeTruthy();
  });

  it('commits a value typed for one section to it when the canvas selects another first (review of #2462)', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const plain = withSection(fingerprint);
    const a = plain.views.find((view) => view.section)!;
    const sheet: DrawingSheet = {
      ...plain,
      views: [
        ...plain.views.map((view) =>
          view.section
            ? { ...view, section: { ...view.section, depth: -3.96 } }
            : view
        ),
        {
          ...a,
          viewId: 'dvw_section_b' as DrawingSheet['views'][number]['viewId'],
          centerMm: { x: a.centerMm.x - 60, y: a.centerMm.y },
          section: { ...a.section!, label: 'B', depth: -8 }
        }
      ]
    };
    const base = createProjectDocument('Bracket', toUserId('test'));
    const document: ProjectDocument = {
      ...base,
      bodyOrder: [bodyId],
      drawings: { sheets: [sheet] }
    };
    const bodies = { [bodyId]: cube() };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    render(
      <DrawingWorkspace
        document={document}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation(bodies)}
        requestSection={() => Promise.resolve({ [bodyId]: halfCube() })}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={vi.fn()}
      />
    );
    await userEvent.click(
      within(
        screen.getByRole('listbox', { name: 'Views on this sheet' })
      ).getByRole('option', { name: 'Section A-A' })
    );
    const panel = screen.getByRole('complementary', {
      name: 'Drawing properties'
    });
    const cutOfA =
      within(panel).getByLabelText<HTMLInputElement>('Cut at X (mm)');
    expect(cutOfA.value).toBe('3.96');
    await userEvent.clear(cutOfA);
    await userEvent.type(cutOfA, '6');
    onCommand.mockClear();
    // The canvas selects B on pointer-down, before the field's blur.
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    fireEvent.pointerDown(
      within(canvas).getByRole('button', { name: 'Section B-B view' }),
      { button: 0, clientX: 100, clientY: 100 }
    );
    fireEvent.blur(cutOfA);
    await waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    const after = onCommand.mock.calls[0]![0].apply(document);
    const depths = Object.fromEntries(
      after.drawings!.sheets[0]!.views.flatMap((view) =>
        view.section ? [[view.viewId, view.section.depth]] : []
      )
    );
    expect(depths).toEqual({ [a.viewId]: -6, dvw_section_b: -8 });
    // B's field shows B's own cut, not the value typed for A.
    expect(
      within(panel).getByLabelText<HTMLInputElement>('Cut at X (mm)').value
    ).toBe('8');
  });

  it('drops a value typed for a section when an undo takes the section away (review of #2462)', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = withSection(fingerprint);
    const base = createProjectDocument('Bracket', toUserId('test'));
    const document: ProjectDocument = {
      ...base,
      bodyOrder: [bodyId],
      drawings: { sheets: [sheet] }
    };
    // The section's creation undone: the sheet as it was before it.
    const undone: ProjectDocument = {
      ...document,
      drawings: {
        sheets: [
          { ...sheet, views: sheet.views.filter((view) => !view.section) }
        ]
      }
    };
    const bodies = { [bodyId]: cube() };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const onStatus = vi.fn();
    const workspace = (current: ProjectDocument) => (
      <DrawingWorkspace
        document={current}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation(bodies)}
        requestSection={() => Promise.resolve({ [bodyId]: halfCube() })}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={onStatus}
      />
    );
    const { rerender } = render(workspace(document));
    await userEvent.click(
      within(
        screen.getByRole('listbox', { name: 'Views on this sheet' })
      ).getByRole('option', { name: 'Section A-A' })
    );
    const panel = screen.getByRole('complementary', {
      name: 'Drawing properties'
    });
    const cut = within(panel).getByLabelText<HTMLInputElement>('Cut at X (mm)');
    await userEvent.clear(cut);
    await userEvent.type(cut, '6');
    onCommand.mockClear();
    onStatus.mockClear();
    // Undo from the desktop Edit menu, the value still typed.
    rerender(workspace(undone));
    await act(async () => {});
    expect(
      within(panel).queryByLabelText('Cut at X (mm)')
    ).not.toBeInTheDocument();
    expect(onCommand).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalledWith(
      expect.stringMatching(/not found/)
    );
  });

  it('drops a value typed for a step when a redo deletes that step, leaving the next step as it was (review of #2462)', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const plain = withSection(fingerprint);
    const withSteps = (steps: { at: number; depth: number }[]) => ({
      ...plain,
      views: plain.views.map((view) =>
        view.section ? { ...view, section: { ...view.section, steps } } : view
      )
    });
    const base = createProjectDocument('Bracket', toUserId('test'));
    const document: ProjectDocument = {
      ...base,
      bodyOrder: [bodyId],
      drawings: {
        sheets: [
          withSteps([
            { at: 10, depth: -7 },
            { at: 20, depth: -5 }
          ])
        ]
      }
    };
    // The step at X = 10's deletion redone: the X = 20 step, as a copy.
    const redone: ProjectDocument = {
      ...document,
      drawings: { sheets: [withSteps([{ at: 20, depth: -5 }])] }
    };
    const bodies = { [bodyId]: cube() };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const workspace = (current: ProjectDocument) => (
      <DrawingWorkspace
        document={current}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation(bodies)}
        requestSection={() => Promise.resolve({ [bodyId]: halfCube() })}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={vi.fn()}
      />
    );
    const { rerender } = render(workspace(document));
    await userEvent.click(
      within(
        screen.getByRole('listbox', { name: 'Views on this sheet' })
      ).getByRole('option', { name: 'Section A-A' })
    );
    const panel = screen.getByRole('complementary', {
      name: 'Drawing properties'
    });
    const typed = within(panel).getByLabelText<HTMLInputElement>(
      'Step 1 cut at X (mm)'
    );
    expect(typed.value).toBe('7');
    await userEvent.clear(typed);
    await userEvent.type(typed, '8');
    onCommand.mockClear();
    // Redo from the desktop Edit menu, the value still typed; then the
    // field blurs.
    rerender(workspace(redone));
    await act(async () => {});
    fireEvent.blur(typed);
    const next = within(panel).getByLabelText<HTMLInputElement>(
      'Step 1 cut at X (mm)'
    );
    fireEvent.blur(next);
    await act(async () => {});
    expect(onCommand).not.toHaveBeenCalled();
    // The X = 20 step shows its own cut, not the value typed for X = 10.
    expect(next).not.toBe(typed);
    expect(next.value).toBe('5');
    expect(
      within(panel).getByLabelText<HTMLInputElement>('Step 1 at (mm)').value
    ).toBe('20');
    // A value typed for it afterwards commits to it.
    await userEvent.clear(next);
    await userEvent.type(next, '6{Enter}');
    await waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    const after = onCommand.mock.calls[0]![0].apply(redone);
    expect(
      after.drawings!.sheets[0]!.views.find((view) => view.section)!.section!
        .steps
    ).toEqual([{ at: 20, depth: -6 }]);
  });

  it('shows a refused section on its view and refuses export, without retrying', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const requestSection = vi.fn(() =>
      Promise.reject(
        new Error('The section line does not cut any body in this view.')
      )
    );
    renderSheet(withSection(fingerprint), requestSection);
    await waitFor(() =>
      expect(
        screen.getAllByText(/Section A-A cannot be drawn/).length
      ).toBeGreaterThan(0)
    );
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
        .disabled
    ).toBe(true);
    expect(requestSection).toHaveBeenCalledTimes(1);
  });

  it('describes the cut from its drawing: refused, never “exact” (#2107)', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    renderSheet(withSection(fingerprint), () =>
      Promise.reject(
        new Error('The section line does not cut any body in this view.')
      )
    );
    fireEvent.click(screen.getByRole('option', { name: /^Section A-A/ }));
    expect(
      await screen.findByText(
        'Section not drawn: The section line does not cut any body in this view.'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/Exact cut\./)).toBeNull();
    expect(screen.queryByText(/Cut faces are hatched/)).toBeNull();
  });

  it('calls a drawn exact cut exact, and hatched (#2107 control)', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    renderSheet(withSection(fingerprint), () =>
      Promise.resolve({ [bodyId]: halfCube() })
    );
    fireEvent.click(screen.getByRole('option', { name: /^Section A-A/ }));
    expect(await screen.findByText(/Exact cut\./)).toBeTruthy();
    expect(screen.getByText(/Cut faces are hatched/)).toBeTruthy();
  });

  it('refuses the export when an approximate section’s note has no clear place (#2110)', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = withSection(fingerprint);
    const section = sheet.views[1]!;
    // The kernel could not cut the cube: its section is cut from the mesh.
    const cutFromMesh = () =>
      Promise.resolve({
        [bodyId]: {
          ...halfCube(),
          ...projectionBodyInput(cube())!,
          approximate: 'The kernel could not cut it exactly.'
        }
      });
    const note = 'APPROXIMATE: CUT FROM THE TESSELLATION, NOT DIMENSIONABLE';
    const pdf = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' });
    // With room by its caption, the note prints there and the sheet exports.
    resetRetainedProjections();
    renderSheet(sheet, cutFromMesh);
    await within(
      screen.getByRole('application', { name: 'Sheet Sheet 1' })
    ).findByText(note);
    await waitFor(() => expect(pdf().disabled).toBe(false));
    cleanup();
    // Sheet notes over every line it could take, in two columns across the
    // sheet, leaving no room beside them: from eight lines under the 50 mm
    // view to eight over its caption, all of them on the paper.
    const crowd: DrawingAnnotation[] = Array.from({ length: 104 }, (_, i) => ({
      kind: 'note',
      annotationId: `dann_crowd_${i}` as DrawingAnnotationId,
      placementMm: {
        x: i % 2 === 0 ? 5 : 180,
        y: section.centerMm.y - 62.5 + Math.floor(i / 2) * 2.5
      },
      text: 'M'.repeat(60)
    }));
    resetRetainedProjections();
    const { onStatus } = renderSheet(
      { ...sheet, annotations: crowd },
      cutFromMesh
    );
    const refusal =
      'The note that Section A-A is approximate has no clear place by the section: views, annotations or the title block take every one. Move the section, or what is beside it, to export.';
    await waitFor(() => expect(pdf().title).toBe(refusal));
    expect(pdf().disabled).toBe(true);
    expect(screen.getAllByText(refusal).length).toBeGreaterThan(0);
    fireEvent.click(pdf());
    expect(onStatus).not.toHaveBeenCalledWith(expect.stringMatching(/^Saved/));
  });

  it('puts no name over a section’s approximation note (#2439)', async () => {
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const cutFromMesh = () =>
      Promise.resolve({
        [bodyId]: {
          ...halfCube(),
          ...projectionBodyInput(cube())!,
          approximate: 'The kernel could not cut it exactly.'
        }
      });
    // A phone-wide sheet: 390 px across the A3 paper, where the view's 11 px
    // name was a dozen millimetres of it, over the caption and the note.
    const rect = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 390, 276));
    try {
      resetRetainedProjections();
      renderSheet(withSection(fingerprint), cutFromMesh);
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      const note = await within(canvas).findByText(
        'APPROXIMATE: CUT FROM THE TESSELLATION, NOT DIMENSIONABLE'
      );
      const group = canvas.querySelector<HTMLElement>(
        '[data-view="section-A"]'
      )!;
      const hit = group.querySelector('.drawing-view-hit')!;
      const top = Number(hit.getAttribute('y')) + 3;
      // Over the view, by its caption, as the export prints it; and nothing
      // of the editor's there with them.
      expect(Number(note.getAttribute('y'))).toBeLessThan(top);
      expect(group.querySelector('.drawing-view-label')).toBeNull();
    } finally {
      rect.mockRestore();
    }
  });

  it('creates a section from a line dragged across a view, placed by a click', async () => {
    resetRetainedProjections();
    const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
      bodyId
    ])!;
    const sheet = starter(fingerprint);
    const { onCommand } = renderSheet(sheet, () =>
      Promise.resolve({ [bodyId]: halfCube() })
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Section view' }));
    const surface = canvas.querySelector('.drawing-section-surface')!;
    expect(surface).toBeTruthy();
    // happy-dom has no screen matrix: drive the tool in paper millimetres
    // through a CTM that maps client pixels to them one to one.
    const paperHeight = 297;
    Object.defineProperty(canvas, 'getScreenCTM', {
      configurable: true,
      value: () => ({
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
        inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
      })
    });
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    const client = (x: number, y: number) => ({
      clientX: x,
      clientY: paperHeight - y,
      button: 0,
      pointerId: 1
    });
    // Down the front view's middle, top to bottom: a vertical line at x = 5,
    // starting a little off it so the snap to the middle has work to do.
    const x = front.centerMm.x + 0.8;
    fireEvent.pointerDown(surface, client(x, front.centerMm.y + 8));
    fireEvent.pointerMove(surface, client(x, front.centerMm.y - 8));
    fireEvent.pointerUp(surface, client(x, front.centerMm.y - 8));
    // Placed to the left: in first angle that is the right view.
    fireEvent.pointerMove(
      surface,
      client(front.centerMm.x - 50, front.centerMm.y)
    );
    expect(canvas.querySelector('.drawing-section-ghost')).toBeTruthy();
    fireEvent.pointerDown(
      surface,
      client(front.centerMm.x - 50, front.centerMm.y)
    );
    const added = onCommand.mock.calls
      .map(([command]) => command)
      .find((command) => command.kind === 'drawing.view.add');
    expect(added).toBeTruthy();
    const view = (added!.payload as { view: DrawingSheet['views'][number] })
      .view;
    expect(view.orientation).toBe('right');
    // The plane x = 5 seen along −X: depth −5, snapped to the middle.
    expect(view.section).toEqual({
      sourceViewId: front.viewId,
      label: 'A',
      depth: -5
    });
    expect(view.centerMm.y).toBe(front.centerMm.y);
  });

  describe('by touch (U12 slice 9)', () => {
    /** The section or detail tool armed on the cube's sheet, for a finger. */
    async function armed(toolName: 'Section view' | 'Detail view') {
      resetRetainedProjections();
      const fingerprint = drawingSourceFingerprint({ [bodyId]: cube() }, [
        bodyId
      ])!;
      const sheet = starter(fingerprint);
      const { onCommand } = renderSheet(sheet, () =>
        Promise.resolve({ [bodyId]: halfCube() })
      );
      const canvas = screen.getByRole('application', {
        name: 'Sheet Sheet 1'
      });
      await waitFor(() =>
        expect(
          canvas.querySelectorAll('.drawing-view.is-placeholder')
        ).toHaveLength(0)
      );
      fireEvent.click(screen.getByRole('button', { name: toolName }));
      const surface = canvas.querySelector('.drawing-section-surface')!;
      Object.defineProperty(canvas, 'getScreenCTM', {
        configurable: true,
        value: () => ({
          a: 1,
          b: 0,
          c: 0,
          d: 1,
          e: 0,
          f: 0,
          inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
        })
      });
      const front = sheet.views.find((view) => view.orientation === 'front')!;
      let nextPointer = 1;
      const finger = (x: number, y: number, pointerId = nextPointer++) => ({
        clientX: x,
        clientY: 297 - y,
        button: 0,
        pointerId,
        pointerType: 'touch'
      });
      const added = () =>
        onCommand.mock.calls
          .map(([command]) => command)
          .filter((command) => command.kind === 'drawing.view.add');
      /** Two fingers land, spread and lift: a pinch. */
      const pinch = (
        a: { x: number; y: number },
        b: { x: number; y: number }
      ) => {
        const first = finger(a.x, a.y);
        const second = finger(b.x, b.y);
        fireEvent.pointerDown(surface, first);
        fireEvent.pointerDown(surface, second);
        fireEvent.pointerMove(surface, {
          ...first,
          clientX: first.clientX - 20
        });
        fireEvent.pointerMove(surface, {
          ...second,
          clientX: second.clientX + 20
        });
        fireEvent.pointerUp(surface, { ...first, clientX: first.clientX - 20 });
        fireEvent.pointerUp(surface, {
          ...second,
          clientX: second.clientX + 20
        });
      };
      /** One finger dragged across the paper. */
      const drag = (
        a: { x: number; y: number },
        b: { x: number; y: number }
      ) => {
        const down = finger(a.x, a.y);
        const up = { ...finger(b.x, b.y, down.pointerId) };
        fireEvent.pointerDown(surface, down);
        fireEvent.pointerMove(surface, up);
        fireEvent.pointerUp(surface, up);
      };
      const tap = (at: { x: number; y: number }) => {
        const point = finger(at.x, at.y);
        fireEvent.pointerDown(surface, point);
        fireEvent.pointerUp(surface, point);
      };
      /** Whether the tool shows a view to place, the pointer at `at`. */
      const ghostAt = (at: { x: number; y: number }) => {
        fireEvent.pointerMove(surface, {
          clientX: at.x,
          clientY: 297 - at.y,
          pointerId: 99,
          pointerType: 'mouse'
        });
        return canvas.querySelector('.drawing-section-ghost') !== null;
      };
      return {
        surface,
        front: front.centerMm,
        added,
        pinch,
        drag,
        tap,
        ghostAt
      };
    }

    it('lets a pinch over a section line being drawn draw none, and places the section on a tap', async () => {
      const { front, added, pinch, drag, tap, ghostAt } =
        await armed('Section view');
      const place = { x: front.x - 50, y: front.y };
      // The first finger lands in the view and its release lands across it:
      // the line it would draw on its own is dropped by the second finger.
      pinch({ x: front.x, y: front.y + 8 }, { x: front.x, y: front.y - 8 });
      expect(ghostAt(place)).toBe(false);
      drag(
        { x: front.x + 0.8, y: front.y + 8 },
        { x: front.x + 0.8, y: front.y - 8 }
      );
      expect(ghostAt(place)).toBe(true);
      // Armed to place: a pinch places nothing.
      pinch(place, { x: place.x, y: place.y - 30 });
      expect(added()).toHaveLength(0);
      expect(ghostAt(place)).toBe(true);
      // A finger that drags places nothing either.
      drag(place, { x: place.x + 30, y: place.y });
      expect(added()).toHaveLength(0);
      tap(place);
      expect(added()).toHaveLength(1);
      expect(
        (added()[0]!.payload as { view: DrawingSheet['views'][number] }).view
          .section
      ).toBeTruthy();
    });

    /**
     * Zooms the sheet in twice with its buttons, on a canvas with a size (so
     * a pan would move the paper) whose pointer capture is recorded (a
     * capture on the canvas takes the rest of the drag from the tool in a
     * browser). Returns the canvas, its viewBox and the capture spy.
     */
    function zoomIn(surface: Element) {
      const button = screen.getByRole('button', { name: 'Zoom in' });
      fireEvent.click(button);
      fireEvent.click(button);
      const canvas = surface.closest('svg')!;
      Object.defineProperty(canvas, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 840,
          bottom: 594,
          width: 840,
          height: 594,
          toJSON: () => ({})
        })
      });
      const capture = vi.fn();
      Object.defineProperty(canvas, 'setPointerCapture', {
        configurable: true,
        value: capture
      });
      const viewBox = canvas.getAttribute('viewBox');
      expect(viewBox).not.toBe('0 0 420 297');
      return { canvas, viewBox, capture };
    }

    it('draws a section line by touch on a zoomed sheet rather than panning it', async () => {
      const { surface, front, added, drag, tap, ghostAt } =
        await armed('Section view');
      const { canvas, viewBox, capture } = zoomIn(surface);
      drag(
        { x: front.x + 0.8, y: front.y + 8 },
        { x: front.x + 0.8, y: front.y - 8 }
      );
      // The paper stayed put under the finger: the drag drew the line.
      expect(canvas.getAttribute('viewBox')).toBe(viewBox);
      expect(capture).not.toHaveBeenCalled();
      const place = { x: front.x - 50, y: front.y };
      expect(ghostAt(place)).toBe(true);
      tap(place);
      expect(added()).toHaveLength(1);
    });

    it('draws a section line with the mouse on a zoomed sheet rather than panning it', async () => {
      const { surface, front, ghostAt } = await armed('Section view');
      const { canvas, viewBox, capture } = zoomIn(surface);
      const at = (y: number) => ({
        clientX: front.x + 0.8,
        clientY: 297 - y,
        button: 0,
        pointerId: 41,
        pointerType: 'mouse'
      });
      fireEvent.pointerDown(surface, at(front.y + 8));
      fireEvent.pointerMove(surface, at(front.y - 8));
      fireEvent.pointerUp(surface, at(front.y - 8));
      expect(canvas.getAttribute('viewBox')).toBe(viewBox);
      expect(capture).not.toHaveBeenCalled();
      expect(ghostAt({ x: front.x - 50, y: front.y })).toBe(true);
    });

    it('draws a detail circle by touch on a zoomed sheet rather than panning it', async () => {
      const { surface, front, added, drag, tap, ghostAt } =
        await armed('Detail view');
      const { canvas, viewBox, capture } = zoomIn(surface);
      drag(front, { x: front.x + 4, y: front.y });
      expect(canvas.getAttribute('viewBox')).toBe(viewBox);
      expect(capture).not.toHaveBeenCalled();
      const place = { x: front.x + 70, y: front.y };
      expect(ghostAt(place)).toBe(true);
      tap(place);
      expect(added()).toHaveLength(1);
    });

    /** Paper off every view: the sheet's top-left corner. */
    const blank = { x: 12, y: 285 };
    /** A mouse drag from `a` to `b` on the paper. */
    const mouseDrag = (
      surface: Element,
      a: { x: number; y: number },
      b: { x: number; y: number }
    ) => {
      const at = (point: { x: number; y: number }) => ({
        clientX: point.x,
        clientY: 297 - point.y,
        button: 0,
        pointerId: 61,
        pointerType: 'mouse'
      });
      fireEvent.pointerDown(surface, at(a));
      fireEvent.pointerMove(surface, at(b));
      fireEvent.pointerUp(surface, at(b));
    };

    it('pans a zoomed sheet from a drag off every view with Section armed, by touch and mouse (review case)', async () => {
      // The tool's surface covers the paper: a drag it refuses used to be
      // lost, the canvas's own pan skipping the surface.
      const { surface, front, drag, ghostAt } = await armed('Section view');
      const { canvas, viewBox } = zoomIn(surface);
      drag(blank, { x: blank.x + 30, y: blank.y });
      const byTouch = canvas.getAttribute('viewBox');
      expect(byTouch).not.toBe(viewBox);
      mouseDrag(surface, blank, { x: blank.x + 30, y: blank.y - 20 });
      const byMouse = canvas.getAttribute('viewBox');
      expect(byMouse).not.toBe(byTouch);
      // Neither drew a line; a drag on a view still does, and pans nothing.
      const place = { x: front.x - 50, y: front.y };
      expect(ghostAt(place)).toBe(false);
      drag(
        { x: front.x + 0.8, y: front.y + 8 },
        { x: front.x + 0.8, y: front.y - 8 }
      );
      expect(canvas.getAttribute('viewBox')).toBe(byMouse);
      expect(ghostAt(place)).toBe(true);
    });

    it('pans a zoomed sheet from a drag off every view with Detail armed, by touch and mouse', async () => {
      const { surface, front, drag, ghostAt } = await armed('Detail view');
      const { canvas, viewBox } = zoomIn(surface);
      drag(blank, { x: blank.x + 30, y: blank.y });
      const byTouch = canvas.getAttribute('viewBox');
      expect(byTouch).not.toBe(viewBox);
      mouseDrag(surface, blank, { x: blank.x + 30, y: blank.y - 20 });
      const byMouse = canvas.getAttribute('viewBox');
      expect(byMouse).not.toBe(byTouch);
      const place = { x: front.x + 70, y: front.y };
      expect(ghostAt(place)).toBe(false);
      drag(front, { x: front.x + 4, y: front.y });
      expect(canvas.getAttribute('viewBox')).toBe(byMouse);
      expect(ghostAt(place)).toBe(true);
    });

    it('lets a pinch over a detail circle being drawn draw none, and places the detail on a tap', async () => {
      const { front, added, pinch, drag, tap, ghostAt } =
        await armed('Detail view');
      const place = { x: front.x + 70, y: front.y };
      pinch(front, { x: front.x + 6, y: front.y });
      expect(ghostAt(place)).toBe(false);
      drag(front, { x: front.x + 4, y: front.y });
      expect(ghostAt(place)).toBe(true);
      pinch(place, { x: place.x, y: place.y - 30 });
      expect(added()).toHaveLength(0);
      expect(ghostAt(place)).toBe(true);
      tap(place);
      expect(added()).toHaveLength(1);
      expect(
        (added()[0]!.payload as { view: DrawingSheet['views'][number] }).view
          .detail
      ).toBeTruthy();
    });
  });
});

describe('DrawingWorkspace auxiliary view by touch (U12 slice 9)', () => {
  /** The straight-edged cube turned 30° about Y: its front view slopes. */
  function tiltedCube(): BodyRepresentation {
    const body = straightCube();
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    const turn = (values: ArrayLike<number>) =>
      Array.from(values, (value, index) => {
        const base = index - (index % 3);
        const x = values[base]!;
        const z = values[base + 2]!;
        return index % 3 === 0
          ? x * c + z * s
          : index % 3 === 2
            ? -x * s + z * c
            : value;
      });
    const vertices = turn(body.mesh.vertices);
    const xs = vertices.filter((_, index) => index % 3 === 0);
    const zs = vertices.filter((_, index) => index % 3 === 2);
    return {
      ...body,
      mesh: { ...body.mesh, vertices: Float32Array.from(vertices) },
      bbox: {
        min: { x: Math.min(...xs), y: 0, z: Math.min(...zs) },
        max: { x: Math.max(...xs), y: 10, z: Math.max(...zs) }
      },
      topology: {
        ...body.topology!,
        edges: body.topology!.edges.map((edge) => ({
          ...edge,
          points: turn(edge.points)
        }))
      }
    };
  }

  it('picks the edge and places the view on a release, never under a pinch', async () => {
    resetRetainedProjections();
    const tilted = tiltedCube();
    const bodies = { [bodyId]: tilted };
    const sheet = createStarterSheet({
      name: 'Sheet 1',
      bodyIds: [bodyId],
      bodies,
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: drawingSourceFingerprint(bodies, [bodyId])!
    });
    const base = createProjectDocument('Bracket', toUserId('test'));
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const onStatus = vi.fn();
    render(
      <DrawingWorkspace
        document={{
          ...base,
          bodyOrder: [bodyId],
          drawings: { sheets: [sheet] }
        }}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation(bodies)}
        editDisabledReason={null}
        onCommand={onCommand}
        onStatus={onStatus}
      />
    );
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Auxiliary view' }));
    const surface = canvas.querySelector('.drawing-section-surface')!;
    Object.defineProperty(canvas, 'getScreenCTM', {
      configurable: true,
      value: () => ({
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
        inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
      })
    });
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    const k = drawingPaperPerModelUnit(sheet.scale, 'mm');
    const cu = (tilted.bbox.min.x + tilted.bbox.max.x) / 2;
    const cv = (tilted.bbox.min.z + tilted.bbox.max.z) / 2;
    /** A point of the front view, in its model (x, z), on the paper. */
    const onPaper = (u: number, v: number) => ({
      x: front.centerMm.x + (u - cu) * k,
      y: front.centerMm.y + (v - cv) * k
    });
    let nextPointer = 1;
    const finger = (
      at: { x: number; y: number },
      pointerId = nextPointer++
    ) => ({
      clientX: at.x,
      clientY: 297 - at.y,
      button: 0,
      pointerId,
      pointerType: 'touch'
    });
    const pinch = (at: { x: number; y: number }) => {
      const first = finger(at);
      const second = finger({ x: at.x, y: at.y - 30 });
      fireEvent.pointerDown(surface, first);
      fireEvent.pointerDown(surface, second);
      fireEvent.pointerMove(surface, { ...first, clientY: first.clientY - 20 });
      fireEvent.pointerMove(surface, {
        ...second,
        clientY: second.clientY + 20
      });
      fireEvent.pointerUp(surface, { ...first, clientY: first.clientY - 20 });
      fireEvent.pointerUp(surface, { ...second, clientY: second.clientY + 20 });
    };
    const tap = (at: { x: number; y: number }) => {
      const point = finger(at);
      fireEvent.pointerDown(surface, point);
      fireEvent.pointerUp(surface, point);
    };
    const ghostAt = (at: { x: number; y: number }) => {
      fireEvent.pointerMove(surface, {
        clientX: at.x,
        clientY: 297 - at.y,
        pointerId: 99,
        pointerType: 'mouse'
      });
      return canvas.querySelector('.drawing-section-ghost') !== null;
    };
    const added = () =>
      onCommand.mock.calls
        .map(([command]) => command)
        .filter((command) => command.kind === 'drawing.view.add');
    // The bottom front edge, (0, 0) to (10, 0) turned: it slopes down.
    const edge = onPaper(
      (10 * Math.cos(Math.PI / 6)) / 2,
      (-10 * Math.sin(Math.PI / 6)) / 2
    );
    // Beside it, square to it, above and to the right on the page.
    const place = {
      x: edge.x + 0.5 * 40,
      y: edge.y + Math.cos(Math.PI / 6) * 40
    };
    // A pinch landing on the edge picks nothing.
    pinch(edge);
    expect(ghostAt(place)).toBe(false);
    // Zoomed in, a drag off every view pans the sheet, by touch or mouse,
    // and picks nothing (review case: the tool's surface took the press,
    // and the canvas's own pan skipped it).
    const zoomIn = screen.getByRole('button', { name: 'Zoom in' });
    fireEvent.click(zoomIn);
    fireEvent.click(zoomIn);
    Object.defineProperty(canvas, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 840,
        bottom: 594,
        width: 840,
        height: 594,
        toJSON: () => ({})
      })
    });
    const zoomed = canvas.getAttribute('viewBox');
    const blank = { x: 12, y: 285 };
    const down = finger(blank);
    fireEvent.pointerDown(surface, down);
    fireEvent.pointerMove(surface, { ...down, clientX: down.clientX + 30 });
    fireEvent.pointerUp(surface, { ...down, clientX: down.clientX + 30 });
    const byTouch = canvas.getAttribute('viewBox');
    expect(byTouch).not.toBe(zoomed);
    const mouse = { ...finger(blank), pointerType: 'mouse' };
    fireEvent.pointerDown(surface, mouse);
    fireEvent.pointerMove(surface, { ...mouse, clientY: mouse.clientY + 20 });
    fireEvent.pointerUp(surface, { ...mouse, clientY: mouse.clientY + 20 });
    expect(canvas.getAttribute('viewBox')).not.toBe(byTouch);
    expect(ghostAt(place)).toBe(false);
    // A finger landing on it picks it on release.
    tap(edge);
    expect(ghostAt(place)).toBe(true);
    // A pinch where the view goes places nothing.
    pinch(place);
    expect(added()).toHaveLength(0);
    expect(ghostAt(place)).toBe(true);
    // A tap does.
    tap(place);
    expect(added()).toHaveLength(1);
    expect(
      (added()[0]!.payload as { view: DrawingSheet['views'][number] }).view
        .auxiliary
    ).toBeTruthy();
    // #2222: a mouse press beside the view, outside its box but on an
    // inclined edge within the pick tolerance, picks the edge and pans
    // nothing, so the view follows the pointer to its placement.
    fireEvent.click(screen.getByRole('button', { name: 'Auxiliary view' }));
    // 2 mm back from the bottom edge's lower end, 6 mm square off it: past
    // the view's padded box, nearer that edge than its end-on corner.
    const corner = onPaper(
      10 * Math.cos(Math.PI / 6),
      -10 * Math.sin(Math.PI / 6)
    );
    const along = [Math.cos(Math.PI / 6), -Math.sin(Math.PI / 6)];
    const beside = {
      x: corner.x - 2 * along[0]! + 6 * along[1]!,
      y: corner.y - 2 * along[1]! - 6 * along[0]!
    };
    const before = canvas.getAttribute('viewBox');
    const rearmed = canvas.querySelector('.drawing-section-surface')!;
    const press = { ...finger(beside), pointerType: 'mouse' };
    fireEvent.pointerDown(rearmed, press);
    fireEvent.pointerMove(rearmed, { ...press, clientX: press.clientX + 20 });
    fireEvent.pointerUp(rearmed, { ...press, clientX: press.clientX + 20 });
    expect(canvas.getAttribute('viewBox')).toBe(before);
    fireEvent.pointerMove(rearmed, {
      clientX: place.x,
      clientY: 297 - place.y,
      pointerId: 99,
      pointerType: 'mouse'
    });
    expect(canvas.querySelector('.drawing-section-ghost')).not.toBeNull();
  });
});

describe('DrawingWorkspace geometry annotations (D02 v73)', () => {
  it('marks where two edges cross from two picks, with no placement click', async () => {
    resetRetainedProjections();
    const sheet = starter(
      drawingSourceFingerprint({ [bodyId]: straightCube() }, [bodyId])!
    );
    const { onCommand, onStatus } = setup({ sheet, straightEdges: true });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    Object.defineProperty(canvas, 'getScreenCTM', {
      configurable: true,
      value: () => ({
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
        inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
      })
    });
    expect(
      screen.getByRole('button', { name: 'Intersection mark' })
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Center mark' })).toBeTruthy();
    await userEvent.keyboard('x');
    expect(screen.getByText(/Intersection mark: pick the first/)).toBeTruthy();
    const surface = canvas.querySelector('.drawing-pick-surface')!;
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    const k = drawingPaperPerModelUnit(sheet.scale, 'mm');
    // The cube's front view spans 10 × 10 about its centre; (u, v) from
    // its lower left corner, to the client (y down on a 297 mm page).
    const client = (u: number, v: number) => ({
      clientX: front.centerMm.x + (u - 5) * k,
      clientY: 297 - (front.centerMm.y + (v - 5) * k),
      button: 0,
      pointerId: 1
    });
    fireEvent.pointerDown(surface, client(5, 10));
    expect(onStatus).not.toHaveBeenCalledWith('Pick a straight edge.');
    expect(screen.getByText(/pick the second straight edge/)).toBeTruthy();
    fireEvent.pointerDown(surface, client(10, 5));
    const added = onCommand.mock.calls
      .map(([command]) => command)
      .find((command) => command.kind === 'drawing.annotation.add');
    expect(added).toBeTruthy();
    const annotation = (added!.payload as { annotation: DrawingAnnotation })
      .annotation;
    expect(annotation.kind).toBe('intersection-mark');
    expect(annotation.viewId).toBe(front.viewId);
  });
});

describe('DrawingWorkspace re-pick status (#2163)', () => {
  /**
   * A broken distance to a circle's far side, re-picked between the
   * straight cube's top and bottom edges, which hold no circle; the update
   * is stored, or refused by the command guard (another tab took over).
   */
  async function repickWithoutCircle(stored: boolean) {
    resetRetainedProjections();
    const sheet = starter(
      drawingSourceFingerprint({ [bodyId]: straightCube() }, [bodyId])!
    );
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    sheet.annotations = [
      {
        annotationId: 'dann_gap' as DrawingAnnotationId,
        kind: 'distance',
        viewId: front.viewId,
        from: { circle: { bodyId, hash: 999_998 } },
        to: { line: { bodyId, hash: 999_999 } },
        extent: 'max',
        placementMm: { x: 0, y: -30 }
      }
    ];
    const { onCommand, onStatus } = setup({ sheet, straightEdges: true });
    onCommand.mockImplementation(() => stored);
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    Object.defineProperty(canvas, 'getScreenCTM', {
      configurable: true,
      value: () => ({
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
        inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
      })
    });
    await userEvent.click(
      screen.getByRole('option', { name: /Distance.*\(broken\)/ })
    );
    await userEvent.click(screen.getByRole('button', { name: /Re-pick/ }));
    const surface = canvas.querySelector('.drawing-pick-surface')!;
    const k = drawingPaperPerModelUnit(sheet.scale, 'mm');
    const client = (u: number, v: number) => ({
      clientX: front.centerMm.x + (u - 5) * k,
      clientY: 297 - (front.centerMm.y + (v - 5) * k),
      button: 0,
      pointerId: 1
    });
    onStatus.mockClear();
    fireEvent.pointerDown(surface, client(5, 10));
    fireEvent.pointerDown(surface, client(5, 0));
    const repicks = onCommand.mock.calls
      .map(([command]) => command)
      .filter((command) => command.label === 'Re-pick dimension');
    expect(repicks).toHaveLength(1);
    expect(
      (repicks[0]!.payload as { annotation: DrawingAnnotation }).annotation
    ).not.toHaveProperty('extent');
    return onStatus;
  }

  it('says a stored re-pick removed the circle side', async () => {
    const onStatus = await repickWithoutCircle(true);
    expect(onStatus).toHaveBeenCalledWith(
      'Re-picked. "Measure circles to far sides" was removed: the new targets hold no circle.'
    );
  });

  it('claims nothing when the update is refused, leaving its refusal shown', async () => {
    const onStatus = await repickWithoutCircle(false);
    expect(onStatus).not.toHaveBeenCalled();
  });
});

describe('DrawingWorkspace touch placement (U12 slice 9)', () => {
  /** A horizontal dimension picked by touch, waiting for its place. */
  async function pickedHorizontal() {
    resetRetainedProjections();
    const sheet = starter(
      drawingSourceFingerprint({ [bodyId]: straightCube() }, [bodyId])!
    );
    const { onCommand } = setup({ sheet, straightEdges: true });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    Object.defineProperty(canvas, 'getScreenCTM', {
      configurable: true,
      value: () => ({
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
        inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
      })
    });
    fireEvent.click(screen.getByRole('button', { name: 'Horizontal' }));
    const surface = canvas.querySelector('.drawing-pick-surface')!;
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    const k = drawingPaperPerModelUnit(sheet.scale, 'mm');
    let nextPointer = 1;
    const finger = (u: number, v: number, pointerId = nextPointer++) => ({
      clientX: front.centerMm.x + (u - 5) * k,
      clientY: 297 - (front.centerMm.y + (v - 5) * k),
      button: 0,
      pointerId,
      pointerType: 'touch'
    });
    const tap = (point: ReturnType<typeof finger>) => {
      fireEvent.pointerDown(surface, point);
      fireEvent.pointerUp(surface, point);
    };
    // The cube's top edge, tapped: its length is the span to place.
    tap(finger(5, 10));
    const added = () =>
      onCommand.mock.calls
        .map(([command]) => command)
        .filter((command) => command.kind === 'drawing.annotation.add');
    expect(added()).toHaveLength(0);
    expect(canvas.querySelector('.drawing-pick-surface')).toBe(surface);
    return { surface, finger, tap, added };
  }

  it('lets a pinch zoom while a dimension waits for its place, then a tap places it', async () => {
    const { surface, finger, tap, added } = await pickedHorizontal();
    // A pinch: the first finger lands, a second joins, both spread and lift.
    const first = finger(5, 20);
    const second = finger(5, 30);
    fireEvent.pointerDown(surface, first);
    expect(added()).toHaveLength(0);
    fireEvent.pointerDown(surface, second);
    fireEvent.pointerMove(surface, { ...first, clientY: first.clientY + 20 });
    fireEvent.pointerMove(surface, { ...second, clientY: second.clientY - 20 });
    fireEvent.pointerUp(surface, first);
    fireEvent.pointerUp(surface, second);
    expect(added()).toHaveLength(0);
    expect(surface.isConnected).toBe(true);
    expect(surface.getAttribute('data-tool')).toBe('horizontal');
    // One finger tapped on its own places it.
    tap(finger(5, 20));
    expect(added()).toHaveLength(1);
    expect(
      (added()[0]!.payload as { annotation: DrawingAnnotation }).annotation.kind
    ).toBe('linear');
  });

  it('places nothing when a finger drags instead of tapping', async () => {
    const { surface, finger, tap, added } = await pickedHorizontal();
    const drag = finger(5, 20);
    fireEvent.pointerDown(surface, drag);
    fireEvent.pointerMove(surface, { ...drag, clientX: drag.clientX + 40 });
    fireEvent.pointerUp(surface, { ...drag, clientX: drag.clientX + 40 });
    expect(added()).toHaveLength(0);
    expect(surface.getAttribute('data-tool')).toBe('horizontal');
    tap(finger(5, 20));
    expect(added()).toHaveLength(1);
  });

  it('drops a touch held over a change of tool, placing nothing with the new one', async () => {
    const { surface, finger, tap, added } = await pickedHorizontal();
    // A finger held on the paper while a key changes the tool to Note.
    const held = finger(5, 20);
    fireEvent.pointerDown(surface, held);
    fireEvent.keyDown(document.body, { key: 'n' });
    expect(surface.getAttribute('data-tool')).toBe('note');
    fireEvent.pointerUp(surface, held);
    expect(added()).toHaveLength(0);
    expect(surface.getAttribute('data-tool')).toBe('note');
    // A tap of its own places the note.
    tap(finger(5, 20));
    expect(added()).toHaveLength(1);
    expect(
      (added()[0]!.payload as { annotation: DrawingAnnotation }).annotation.kind
    ).toBe('note');
  });
});

describe('DrawingWorkspace geometric tolerancing (D07 v98)', () => {
  it('previews a datum symbol with the letter it commits', async () => {
    resetRetainedProjections();
    const starterSheet = starter(
      drawingSourceFingerprint({ [bodyId]: straightCube() }, [bodyId])!
    );
    const front = starterSheet.views.find(
      (view) => view.orientation === 'front'
    )!;
    // Datum A is declared already (on an edge this cube need not have).
    const sheet: DrawingSheet = {
      ...starterSheet,
      annotations: [
        {
          annotationId: 'dann_a' as DrawingAnnotationId,
          kind: 'datum-feature',
          viewId: front.viewId,
          leader: { bodyId, hash: 999_999 },
          letter: 'A',
          placementMm: { x: 0, y: -40 }
        }
      ]
    };
    const { onCommand } = setup({ sheet, straightEdges: true });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    Object.defineProperty(canvas, 'getScreenCTM', {
      configurable: true,
      value: () => ({
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
        inverse: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
      })
    });
    await userEvent.keyboard('q');
    const surface = canvas.querySelector('.drawing-pick-surface')!;
    const k = drawingPaperPerModelUnit(sheet.scale, 'mm');
    const client = (u: number, v: number) => ({
      clientX: front.centerMm.x + (u - 5) * k,
      clientY: 297 - (front.centerMm.y + (v - 5) * k),
      button: 0,
      pointerId: 1
    });
    const letters = () =>
      [...canvas.querySelectorAll('text')].filter(
        (text) => text.textContent === 'B'
      ).length;
    expect(letters()).toBe(0);
    // The top edge, then the pointer above it: the preview says B.
    fireEvent.pointerDown(surface, client(5, 10));
    fireEvent.pointerMove(surface, client(5, 10 + 20 / k));
    expect(letters()).toBe(1);
    fireEvent.pointerDown(surface, client(5, 10 + 20 / k));
    const added = onCommand.mock.calls
      .map(([command]) => command)
      .find((command) => command.kind === 'drawing.annotation.add');
    expect(
      (added!.payload as { annotation: DrawingAnnotation }).annotation
    ).toMatchObject({ kind: 'datum-feature', letter: 'B' });
  });

  it('never offers to clear the primary datum a characteristic needs', async () => {
    const sheet = starter(
      drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!
    );
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    const edge = { bodyId, hash: 210 };
    sheet.annotations = [
      ...(['A', 'B'] as const).map((letter, index): DrawingAnnotation => ({
        annotationId: `dann_${letter}` as DrawingAnnotationId,
        kind: 'datum-feature',
        viewId: front.viewId,
        leader: edge,
        letter,
        placementMm: { x: 20 * index, y: -30 }
      })),
      {
        annotationId: 'dann_f' as DrawingAnnotationId,
        kind: 'feature-control-frame',
        viewId: front.viewId,
        leader: edge,
        characteristic: 'parallelism',
        amount: 0.1,
        datums: [{ letter: 'A' }, { letter: 'B' }],
        placementMm: { x: 30, y: 0 }
      }
    ];
    setup({ sheet });
    const canvas = screen.getByRole('application', {
      name: 'Sheet Sheet 1'
    });
    await userEvent.click(
      await within(canvas).findByRole('button', {
        name: 'Feature control frame Parallelism | 0.1 | A | B'
      })
    );
    const primary = screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'Primary'
    });
    expect(
      [...primary.options].find((option) => option.value === '')!.disabled
    ).toBe(true);
    // A later datum may still be cleared.
    const secondary = screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'Secondary'
    });
    expect(
      [...secondary.options].find((option) => option.value === '')!.disabled
    ).toBe(false);
  });

  it('names each datum modifier by its precedence slot (#2256)', async () => {
    const sheet = starter(
      drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!
    );
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    const edge = { bodyId, hash: 210 };
    sheet.annotations = [
      ...(['A', 'B', 'C'] as const).map((letter, index): DrawingAnnotation => ({
        annotationId: `dann_${letter}` as DrawingAnnotationId,
        kind: 'datum-feature',
        viewId: front.viewId,
        leader: edge,
        letter,
        placementMm: { x: 20 * index, y: -30 }
      })),
      {
        annotationId: 'dann_f' as DrawingAnnotationId,
        kind: 'feature-control-frame',
        viewId: front.viewId,
        leader: edge,
        characteristic: 'position',
        amount: 0.1,
        // Secondary and tertiary share a value, so only the name tells
        // them apart.
        datums: [
          { letter: 'A' },
          { letter: 'B', material: 'mmc' },
          { letter: 'C', material: 'mmc' }
        ],
        placementMm: { x: 30, y: 0 }
      }
    ];
    setup({ sheet });
    const canvas = screen.getByRole('application', {
      name: 'Sheet Sheet 1'
    });
    await userEvent.click(
      await within(canvas).findByRole('button', {
        name: /^Feature control frame Position/
      })
    );
    const datums = screen.getByRole('group', { name: 'Datums' });
    const expected = [
      ['Primary', 'A', ''],
      ['Secondary', 'B', 'mmc'],
      ['Tertiary', 'C', 'mmc']
    ] as const;
    for (const [slot, letter, material] of expected) {
      const select = within(datums).getByRole<HTMLSelectElement>('combobox', {
        name: slot
      });
      expect(select.value).toBe(letter);
      // The modifier named for this slot sits in this slot's row.
      const row = select.closest<HTMLElement>('.drawing-field-row')!;
      expect(
        within(row).getByRole<HTMLSelectElement>('combobox', {
          name: `${slot} datum modifier`
        }).value
      ).toBe(material);
    }
    expect(
      within(datums).queryByRole('combobox', { name: 'Modifier' })
    ).toBeNull();
  });
});

describe('DrawingWorkspace dimension check (D06)', () => {
  const exactCube = () => cube(10, true);
  const sheetWith = (annotations: DrawingAnnotation[]) => {
    const sheet = createStarterSheet({
      name: 'Sheet 1',
      bodyIds: [bodyId],
      bodies: { [bodyId]: exactCube() },
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: drawingSourceFingerprint({ [bodyId]: exactCube() }, [
        bodyId
      ])!
    });
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    return {
      ...sheet,
      annotations: annotations.map((annotation) => ({
        ...annotation,
        viewId: front.viewId
      })) as DrawingAnnotation[]
    };
  };
  // The cube's front bottom edge, (0,0,0)–(10,0,0).
  const width = (name: string): DrawingAnnotation => ({
    annotationId: `dann_${name}` as DrawingAnnotationId,
    kind: 'linear',
    viewId: 'unset' as never,
    direction: 'horizontal',
    from: { edge: { bodyId, hash: 210 }, anchor: 'first' },
    to: { edge: { bodyId, hash: 210 }, anchor: 'second' },
    placementMm: { x: 0, y: -20 }
  });

  it('lists what the sheet still needs once it matches the model', async () => {
    setup({ sheet: sheetWith([]), exactFaces: true });
    const missing = await screen.findByRole('list', {
      name: 'Missing dimensions'
    });
    expect(
      within(missing)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'X: nothing locates the face at x = 10 from the face at x = 0.',
      'Y: nothing locates the face at y = 10 from the face at y = 0.',
      'Z: nothing locates the face at z = 10 from the face at z = 0.'
    ]);
    expect(screen.getByText('0 of 3 stated')).toBeTruthy();
  });

  it('keys findings that read alike apart, so no stale row outlives its finding', async () => {
    // Two like bodies word their findings identically; keyed by message,
    // React kept an orphan row ("Missing · 1" over two bullets).
    const twinId = 'body_twin' as BodyId;
    const bodies = {
      [bodyId]: cube(10, true),
      [twinId]: { ...cube(10, true), bodyId: twinId, name: 'Twin' }
    };
    const sheet = createStarterSheet({
      name: 'Sheet 1',
      bodyIds: [bodyId, twinId],
      bodies,
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: drawingSourceFingerprint(bodies, [bodyId, twinId])!
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(
        <DrawingWorkspace
          document={{
            ...createProjectDocument('Bracket', toUserId('test')),
            bodyOrder: [bodyId, twinId],
            drawings: { sheets: [sheet] }
          }}
          bodies={bodies}
          geometryPending={false}
          defaultBodyIds={[bodyId, twinId]}
          requestTessellation={displayTessellation(bodies)}
          editDisabledReason={null}
          onCommand={vi.fn(() => true)}
          onStatus={vi.fn()}
        />
      );
      const missing = await screen.findByRole('list', {
        name: 'Missing dimensions'
      });
      const items = within(missing).getAllByRole('listitem');
      expect(items).toHaveLength(6);
      expect(new Set(items.map((item) => item.textContent)).size).toBe(3);
      expect(screen.getByText('Missing · 6')).toBeTruthy();
      expect(
        error.mock.calls.some((call) =>
          call.some((part) => String(part).includes('same key'))
        )
      ).toBe(false);
    } finally {
      error.mockRestore();
    }
  });

  it('clips long findings and body names on a many-body sheet until asked', async () => {
    // A large assembly listed every finding and every body name in full,
    // burying the panel under hundreds of rows.
    const ids = [bodyId, ...[1, 2, 3, 4].map((n) => `body_part${n}` as BodyId)];
    const bodies = Object.fromEntries(
      ids.map((id, index) => [
        id,
        { ...cube(10, true), bodyId: id, name: `Part ${index + 1}` }
      ])
    );
    const sheet = createStarterSheet({
      name: 'Sheet 1',
      bodyIds: ids,
      bodies,
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: drawingSourceFingerprint(bodies, ids)!
    });
    render(
      <DrawingWorkspace
        document={{
          ...createProjectDocument('Bracket', toUserId('test')),
          bodyOrder: ids,
          drawings: { sheets: [sheet] }
        }}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={ids}
        requestTessellation={displayTessellation(bodies)}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    const missing = await screen.findByRole('list', {
      name: 'Missing dimensions'
    });
    expect(screen.getByText('Missing · 15')).toBeTruthy();
    expect(within(missing).getAllByRole('listitem')).toHaveLength(5);
    await userEvent.click(
      screen.getByRole('button', { name: 'Show all 15 missing dimensions' })
    );
    expect(
      within(
        screen.getByRole('list', { name: 'Missing dimensions' })
      ).getAllByRole('listitem')
    ).toHaveLength(15);
    await userEvent.click(
      screen.getByRole('button', { name: 'Show fewer missing dimensions' })
    );
    expect(
      within(
        screen.getByRole('list', { name: 'Missing dimensions' })
      ).getAllByRole('listitem')
    ).toHaveLength(5);

    const names = screen.getByLabelText('Sheet bodies');
    expect(names).toHaveTextContent(
      'Bodies · 5: Part 1, Part 2, Part 3 and 2 more'
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Show all 5 body names' })
    );
    expect(names).toHaveTextContent(
      'Bodies · 5: Part 1, Part 2, Part 3, Part 4, Part 5'
    );
  });

  it('calls a position no dimension can name unplaceable, not missing', async () => {
    // As on a mirrored part, the edges that mark x = 10 share their hash
    // with another edge, so neither a pick nor Auto-dimension can name one:
    // the check used to list it missing, an Auto-dimension run never closed.
    const base = cube(10, true);
    const shared = (points: readonly number[]) =>
      points[0] === 10 && points[3] === 10
        ? 999
        : points[1] === points[4] && points[2] === points[5]
          ? 998
          : null;
    const body: BodyRepresentation = {
      ...base,
      topology: {
        ...base.topology!,
        edges: base.topology!.edges.map((edge) => ({
          ...edge,
          hash: shared(edge.points) ?? edge.hash
        }))
      }
    };
    const bodies = { [bodyId]: body };
    const sheet = createStarterSheet({
      name: 'Sheet 1',
      bodyIds: [bodyId],
      bodies,
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: drawingSourceFingerprint(bodies, [bodyId])!
    });
    render(
      <DrawingWorkspace
        document={{
          ...createProjectDocument('Bracket', toUserId('test')),
          bodyOrder: [bodyId],
          drawings: { sheets: [sheet] }
        }}
        bodies={bodies}
        geometryPending={false}
        defaultBodyIds={[bodyId]}
        requestTessellation={displayTessellation(bodies)}
        editDisabledReason={null}
        onCommand={vi.fn(() => true)}
        onStatus={vi.fn()}
      />
    );
    const missing = await screen.findByRole('list', {
      name: 'Missing dimensions'
    });
    expect(
      within(missing)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'Y: nothing locates the face at y = 10 from the face at y = 0.',
      'Z: nothing locates the face at z = 10 from the face at z = 0.'
    ]);
    expect(
      within(
        screen.getByRole('list', {
          name: 'Requirements no dimension can state yet'
        })
      )
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toContain(
      'X: nothing locates the face at x = 10 from the face at x = 0: every edge that marks it shares its identity with another edge, so no dimension can name it.'
    );
  });

  it('selects a repeated dimension from the check', async () => {
    setup({
      sheet: sheetWith([width('first'), width('again')]),
      exactFaces: true
    });
    const repeated = await screen.findByRole('button', {
      name: /Another dimension already states this distance/
    });
    await userEvent.click(repeated);
    expect(
      screen
        .getByRole('listbox', { name: 'Annotations on this sheet' })
        .querySelector('[aria-selected="true"]')?.textContent
    ).toBe('Horizontal dimension 10');
    expect(screen.getByText('1 of 3 stated')).toBeTruthy();
  });

  it('previews Auto-dimension on the sheet, then adds it as one command', async () => {
    const { onCommand, onStatus } = setup({
      sheet: sheetWith([]),
      exactFaces: true
    });
    const auto = await screen.findByRole('button', { name: 'Auto-dimension' });
    await waitFor(() => expect(auto).toBeEnabled());
    await userEvent.click(auto);
    const preview = screen.getByRole('group', {
      name: 'Auto-dimension preview'
    });
    expect(
      within(preview).getByText('Adds 3 dimensions, shown on the sheet.')
    ).toBeTruthy();
    // Drawn on the sheet, but nothing changes before Apply.
    const drawn = screen.getByRole('img', { name: 'Auto-dimension preview' });
    expect(
      [...drawn.querySelectorAll('text')].map((text) => text.textContent)
    ).toEqual(['10', '10', '10']);
    expect(onCommand).not.toHaveBeenCalled();

    await userEvent.click(
      within(preview).getByRole('button', { name: 'Apply' })
    );
    expect(onCommand).toHaveBeenCalledTimes(1);
    const command = onCommand.mock.calls[0]![0];
    expect(command.kind).toBe('transaction');
    expect(command.label).toBe('Auto-dimension');
    expect(command.commands?.map((entry) => entry.kind)).toEqual([
      'drawing.annotation.add',
      'drawing.annotation.add',
      'drawing.annotation.add'
    ]);
    expect(onStatus).toHaveBeenCalledWith('Added 3 dimensions.');
    expect(
      screen.queryByRole('group', { name: 'Auto-dimension preview' })
    ).toBeNull();
  });

  it('cancels the Auto-dimension preview on Escape, changing nothing', async () => {
    const { onCommand } = setup({ sheet: sheetWith([]), exactFaces: true });
    const auto = await screen.findByRole('button', { name: 'Auto-dimension' });
    await waitFor(() => expect(auto).toBeEnabled());
    await userEvent.click(auto);
    expect(
      screen.getByRole('group', { name: 'Auto-dimension preview' })
    ).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(
      screen.queryByRole('group', { name: 'Auto-dimension preview' })
    ).toBeNull();
    expect(
      screen.queryByRole('img', { name: 'Auto-dimension preview' })
    ).toBeNull();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it('drops the Auto-dimension preview when a tool starts, so one Escape ends the tool', async () => {
    setup({ sheet: sheetWith([]), exactFaces: true });
    const auto = await screen.findByRole('button', { name: 'Auto-dimension' });
    await waitFor(() => expect(auto).toBeEnabled());
    await userEvent.click(auto);
    // Focus follows the button it took away to the decision it offers.
    const preview = screen.getByRole('group', {
      name: 'Auto-dimension preview'
    });
    expect(document.activeElement).toBe(
      within(preview).getByRole('button', { name: 'Apply' })
    );
    for (const name of ['Horizontal', 'Section view', 'Detail view']) {
      const tool = screen.getByRole('button', { name });
      await userEvent.click(tool);
      expect(tool.getAttribute('aria-pressed'), name).toBe('true');
      expect(
        screen.queryByRole('group', { name: 'Auto-dimension preview' }),
        name
      ).toBeNull();
      await userEvent.keyboard('{Escape}');
      expect(tool.getAttribute('aria-pressed'), name).toBe('false');
      await userEvent.click(
        screen.getByRole('button', { name: 'Auto-dimension' })
      );
    }
    // And the preview ends a tool that was running.
    await userEvent.click(screen.getByRole('button', { name: 'Section view' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Auto-dimension' })
    );
    expect(
      screen
        .getByRole('button', { name: 'Section view' })
        .getAttribute('aria-pressed')
    ).toBe('false');
  });

  it('offers Auto-dimension only while the sheet can be edited', async () => {
    setup({
      sheet: sheetWith([]),
      exactFaces: true,
      editDisabledReason: 'Viewers cannot edit drawings.'
    });
    const auto = await screen.findByRole('button', { name: 'Auto-dimension' });
    expect(auto).toBeDisabled();
    expect(auto).toHaveAttribute('title', 'Viewers cannot edit drawings.');
  });
});

describe('DrawingWorkspace in the compact workspace (U12 slice 9)', () => {
  /**
   * The drawing workspace on the compact frame's stage, its tray in the
   * sheet's tray slot, as App draws them: the tray is the anchor, and the
   * workspace portals its own tray into it.
   */
  function compactSetup(
    options: {
      sheet?: DrawingSheet;
      sheets?: DrawingSheet[];
      /** The cube's size: another than the sheet's makes it outdated. */
      size?: number;
      /** Keep the drawings an earlier render of this project drew. */
      keepProjections?: boolean;
      /** The project, to show again (its drawings are kept by its id). */
      document?: ProjectDocument;
      /** Apply each command to the project shown, as App does. */
      live?: boolean;
    } = {}
  ) {
    if (!options.keepProjections) resetRetainedProjections();
    const sheets = options.sheets ?? (options.sheet ? [options.sheet] : []);
    const document: ProjectDocument = options.document ?? {
      ...createProjectDocument('Bracket', toUserId('test')),
      bodyOrder: [bodyId],
      ...(sheets.length > 0 ? { drawings: { sheets } } : {})
    };
    const bodies = { [bodyId]: cube(options.size) };
    const onCommand = vi.fn((_command: AnyCommand) => true);
    const onStatus = vi.fn();
    const onAnnounceUndoable = vi.fn();
    const workspaceProps = {
      bodies,
      geometryPending: false,
      defaultBodyIds: [bodyId],
      requestTessellation: displayTessellation(bodies),
      editDisabledReason: null,
      onStatus,
      onAnnounceUndoable
    };
    function LiveWorkspace() {
      const [shown, setShown] = useState(document);
      return (
        <DrawingWorkspace
          {...workspaceProps}
          document={shown}
          onCommand={(command) => {
            onCommand(command);
            setShown((current) => command.apply(current));
            return true;
          }}
        />
      );
    }
    const rendered = render(
      <AppShell
        topBar={<header className="topbar">top</header>}
        toolBar={null}
        sidebar={null}
        viewer={<div className="viewer-shell">viewer</div>}
        inspector={null}
        assistant={null}
        sidebarWidth={252}
        assistantWidth={360}
        compact={{
          projectName: 'Bracket',
          saveState: 'synced',
          workspaceMode: 'drawing',
          modeLockedReason: () => null,
          shareLink: false,
          onWorkspaceMode: vi.fn(),
          canUndo: false,
          canRedo: false,
          onUndo: vi.fn(),
          onRedo: vi.fn(),
          onHome: vi.fn(),
          onSearch: vi.fn(),
          onSettings: vi.fn(),
          onHelp: vi.fn(),
          fileCommands: [],
          selectionLabel: null,
          reducedMotion: true,
          panels: {
            open: null,
            available: COMPACT_PANEL_ORDER,
            disabledReason: null,
            content: null,
            onOpen: vi.fn(),
            warningCount: 0
          },
          selection: null,
          editRefusal: null,
          sheetKey: ''
        }}
        compactTray={<CompactModeTray mode="drawing" />}
        stage={
          options.live ? (
            <LiveWorkspace />
          ) : (
            <DrawingWorkspace
              {...workspaceProps}
              document={document}
              onCommand={onCommand}
            />
          )
        }
      />
    );
    return {
      onCommand,
      onStatus,
      onAnnounceUndoable,
      document,
      unmount: rendered.unmount
    };
  }
  const fingerprint = () =>
    drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!;
  const tray = () =>
    // The tray is lazy: a cold first load takes longer than findBy's 1 s.
    screen.findByRole('toolbar', { name: 'Draw tools' }, { timeout: 5000 });
  const sheetPanel = () =>
    document.querySelector<HTMLElement>('.compact-sheet')!;
  async function openPage(name: string) {
    fireEvent.click(within(await tray()).getByRole('button', { name }));
    return within(sheetPanel());
  }

  it('fills the stage with the sheet and moves its chrome into the tray', async () => {
    compactSetup({ sheet: starter(fingerprint()) });
    const toolbar = await tray();
    expect(
      within(toolbar)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Annotate', 'Views', 'Sheets', 'Properties', 'Export']);
    // The sheet itself, with its own zoom; none of the regular chrome.
    expect(
      screen.getByRole('application', { name: 'Sheet Sheet 1' })
    ).toBeTruthy();
    expect(screen.getByRole('toolbar', { name: 'Sheet zoom' })).toBeTruthy();
    expect(
      screen.queryByRole('toolbar', { name: 'Annotation tools' })
    ).toBeNull();
    expect(
      screen.queryByRole('complementary', { name: 'Drawing properties' })
    ).toBeNull();
    expect(document.querySelector('.drawing-stage-bar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export PDF' })).toBeNull();
    expect(document.querySelector('.drawing-tool-hint')).toBeNull();
  });

  it('puts all 22 annotation tools in five groups, and starts one as the toolbar does', async () => {
    const { onStatus } = compactSetup({ sheet: starter(fingerprint()) });
    const page = await openPage('Annotate');
    const groups = page
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent)
      .slice(0, 5);
    expect(groups).toEqual([
      'Dimensions',
      'Symbols and marks',
      'Notes and balloons',
      'Tables',
      'Tolerances'
    ]);
    for (const kind of ANNOTATION_TOOLS) {
      expect(
        page.getByRole('button', {
          name: ANNOTATION_TOOL_LABELS[kind]
        }),
        kind
      ).toBeTruthy();
    }
    // Auto-dimension, with its preview, is reachable from the same page.
    expect(page.getByText('Dimension check')).toBeTruthy();
    const horizontal = page.getByRole('button', {
      name: 'Horizontal'
    });
    await waitFor(() =>
      expect(horizontal).toHaveAttribute('aria-disabled', 'false')
    );
    fireEvent.click(horizontal);
    expect(onStatus).toHaveBeenCalledWith('Horizontal placement started.', {
      immediate: true
    });
    // The tool's row stands in for the tray: its step, Cancel and Done.
    const run = await screen.findByRole('group', {
      name: 'Horizontal placement'
    });
    expect(run.querySelector('.compact-step-chip')?.textContent).toBe(
      'Point 1'
    );
    expect(screen.queryByRole('toolbar', { name: 'Draw tools' })).toBeNull();
    // Nothing placed yet: Done would finish nothing, and Cancel leaves.
    expect(within(run).getByRole('button', { name: 'Done' })).toBeDisabled();
    fireEvent.click(within(run).getByRole('button', { name: 'Cancel' }));
    expect(onStatus).toHaveBeenLastCalledWith('Placement canceled.', {
      immediate: true
    });
    expect(await tray()).toBeTruthy();
    fireEvent.click(
      within(await tray()).getByRole('button', { name: 'Annotate' })
    );
    fireEvent.click(
      within(sheetPanel()).getByRole('button', { name: 'Radius' })
    );
    const radius = await screen.findByRole('group', {
      name: 'Radius placement'
    });
    fireEvent.click(within(radius).getByRole('button', { name: 'Cancel' }));
    expect(onStatus).toHaveBeenLastCalledWith('Placement canceled.', {
      immediate: true
    });
  });

  it('says why a tool is refused when it is tapped', async () => {
    compactSetup({ sheet: starter(fingerprint()) });
    const page = await openPage('Annotate');
    const image = page.getByRole('button', { name: 'Image' });
    expect(image).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(image);
    expect(page.getByRole('status').textContent).toMatch(/^Image: /);
    expect(screen.queryByRole('group', { name: 'Image placement' })).toBeNull();
  });

  it('offers the view tools, the views and their configuration on Views', async () => {
    const { onCommand } = compactSetup({ sheet: starter(fingerprint()) });
    const page = await openPage('Views');
    for (const name of ['Section view', 'Detail view', 'Auxiliary view']) {
      expect(page.getByRole('button', { name })).toBeTruthy();
    }
    const views = page.getByRole('listbox', { name: 'Views on this sheet' });
    fireEvent.click(within(views).getByRole('option', { name: /^Front/ }));
    const remove = page.getByRole('button', { name: 'Delete view' });
    fireEvent.click(remove);
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(page.getByRole('button', { name: 'Add view' })).toBeTruthy();
  });

  it('shows a new view’s settings after Add view with an annotation picked (review case)', async () => {
    const sheet = starter(fingerprint());
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    // The cube's bottom front edge: a 10 mm dimension that resolves.
    sheet.annotations = [
      {
        annotationId: 'dann_w' as DrawingAnnotationId,
        kind: 'linear',
        viewId: front.viewId,
        direction: 'horizontal',
        from: { edge: { bodyId, hash: 210 }, anchor: 'first' },
        to: { edge: { bodyId, hash: 210 }, anchor: 'second' },
        placementMm: { x: 0, y: -15 }
      }
    ];
    const { onCommand } = compactSetup({ sheet, live: true });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    fireEvent.pointerDown(
      await within(canvas).findByRole('button', {
        name: 'Horizontal dimension 10'
      }),
      { button: 0 }
    );
    const page = await openPage('Views');
    fireEvent.click(page.getByRole('button', { name: 'Add view' }));
    expect(onCommand.mock.calls.at(-1)![0].kind).toBe('drawing.view.add');
    // The new view is the pick: its settings show, not the dimension's,
    // which used to stay picked and take precedence over it.
    expect(
      await page.findByRole('heading', { name: 'Right view' })
    ).toBeTruthy();
    expect(
      within(sheetPanel()).queryByRole('heading', {
        name: /dimension/i
      })
    ).toBeNull();
  });

  it('lists every sheet with new, rename, duplicate, move and delete', async () => {
    const first = starter(fingerprint());
    const second = { ...starter(fingerprint()), name: 'Sheet 2' };
    second.sheetId = 'dsheet_two' as DrawingSheet['sheetId'];
    const { onCommand } = compactSetup({ sheets: [first, second] });
    const page = await openPage('Sheets');
    const list = page.getByRole('list', { name: 'Sheets' });
    expect(
      within(list)
        .getAllByRole('button', { pressed: true })
        .map((button) => button.textContent)
    ).toEqual(['Sheet 1']);
    expect(
      page.getByRole('button', { name: 'Move Sheet 1 up' })
    ).toBeDisabled();
    expect(
      page.getByRole('button', { name: 'Move Sheet 2 down' })
    ).toBeDisabled();
    fireEvent.click(page.getByRole('button', { name: 'Rename Sheet 2' }));
    const name = page.getByRole('textbox', { name: 'Sheet name' });
    fireEvent.change(name, { target: { value: 'Details' } });
    fireEvent.click(page.getByRole('button', { name: 'Save name' }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand.mock.calls[0]![0].label).toBe('Rename drawing to Details');
    fireEvent.click(page.getByRole('button', { name: 'Move Sheet 1 down' }));
    expect(onCommand.mock.calls[1]![0].label).toBe('Move sheet');
    fireEvent.click(page.getByRole('button', { name: 'Duplicate Sheet 1' }));
    expect(onCommand.mock.calls[2]![0].label).toBe('Duplicate Sheet 1');
    fireEvent.click(page.getByRole('button', { name: 'Delete Sheet 2' }));
    expect(onCommand).toHaveBeenCalledTimes(4);
    fireEvent.click(page.getByRole('button', { name: 'New drawing sheet' }));
    expect(onCommand).toHaveBeenCalledTimes(5);
  });

  it('keeps the title block, paper, projection, units and decimals on Properties', async () => {
    const { onCommand } = compactSetup({ sheet: starter(fingerprint()) });
    const page = await openPage('Properties');
    for (const label of [
      'Paper',
      'Projection',
      'Dimension units',
      'Length decimals',
      'Title',
      'Drawing no.'
    ]) {
      expect(page.getByLabelText(label), label).toBeTruthy();
    }
    const title = page.getByLabelText('Title');
    fireEvent.change(title, { target: { value: 'Clamp' } });
    fireEvent.blur(title);
    expect(onCommand).toHaveBeenCalledTimes(1);
  });

  it('exports PDF, SVG and DXF from Export', async () => {
    compactSetup({ sheet: starter(fingerprint()) });
    const page = await openPage('Export');
    for (const name of ['Export PDF', 'Export SVG', 'Export DXF']) {
      await waitFor(() =>
        expect(page.getByRole('button', { name })).toBeEnabled()
      );
    }
  });

  it('warns that an outdated sheet exports as drawn, and offers its Update on Export', async () => {
    const first = compactSetup({ sheet: starter(fingerprint()) });
    const drawn = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        drawn.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    // Leave Draw, change the model in Build, come back.
    first.unmount();
    const { onCommand } = compactSetup({
      document: first.document,
      size: 12,
      keepProjections: true
    });
    const page = await openPage('Export');
    expect(
      page.getByText(
        'The model changed. Update to redraw the views. Export uses the sheet as last drawn.'
      )
    ).toBeTruthy();
    // It exports the earlier drawing, as the regular buttons do, and says so.
    const pdf = page.getByRole('button', { name: 'Export PDF' });
    expect(pdf).toBeEnabled();
    expect(pdf).toHaveAttribute(
      'title',
      'Export this sheet as drawn, before the latest model change'
    );
    fireEvent.click(page.getByRole('button', { name: 'Update' }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand.mock.calls[0]![0].kind).toBe('drawing.sheet.update');
  });

  it('steps a page back on Escape from its own controls', async () => {
    compactSetup({ sheet: starter(fingerprint()) });
    const page = await openPage('Export');
    const pdf = await page.findByRole('button', { name: 'Export PDF' });
    expect(sheetPanel().getAttribute('data-detent')).toBe('half');
    pdf.focus();
    fireEvent.keyDown(pdf, { key: 'Escape' });
    await waitFor(() =>
      expect(sheetPanel().getAttribute('data-detent')).toBe('peek')
    );
    expect(
      within(sheetPanel()).queryByRole('button', { name: 'Export PDF' })
    ).toBeNull();
  });

  it('lets a field take Escape for its edit before the page steps back', async () => {
    compactSetup({ sheet: starter(fingerprint()) });
    const page = await openPage('Properties');
    const title = await page.findByRole('textbox', { name: 'Title' });
    const saved = (title as HTMLInputElement).value;
    title.focus();
    fireEvent.change(title, { target: { value: 'Draft title' } });
    // The first Escape puts the title back, and the page stays.
    fireEvent.keyDown(title, { key: 'Escape' });
    expect(title).toHaveValue(saved);
    expect(
      within(sheetPanel()).getByRole('heading', { name: 'Properties' })
    ).toBeTruthy();
    expect(sheetPanel().getAttribute('data-detent')).toBe('half');
    // With nothing left to put back, the next one steps back.
    fireEvent.keyDown(title, { key: 'Escape' });
    await waitFor(() =>
      expect(sheetPanel().getAttribute('data-detent')).toBe('peek')
    );
  });

  it('offers Undo in the notice after deleting a sheet, a view or the broken annotations', async () => {
    const first = starter(fingerprint());
    const front = first.views.find((view) => view.orientation === 'front')!;
    // A dimension on an edge the cube has not got: broken.
    first.annotations = [
      {
        annotationId: 'dann_lost' as DrawingAnnotationId,
        kind: 'linear',
        viewId: front.viewId,
        direction: 'horizontal',
        from: { edge: { bodyId, hash: 999_999 }, anchor: 'first' },
        to: { edge: { bodyId, hash: 999_999 }, anchor: 'second' },
        placementMm: { x: 0, y: -15 }
      }
    ];
    const second = { ...starter(fingerprint()), name: 'Sheet 2' };
    second.sheetId = 'dsheet_two' as DrawingSheet['sheetId'];
    const { onCommand, onStatus, onAnnounceUndoable } = compactSetup({
      sheets: [first, second]
    });
    let page = await openPage('Export');
    const cleanup = await page.findByRole('button', {
      name: 'Delete all broken'
    });
    await waitFor(() => expect(cleanup).toBeEnabled());
    fireEvent.click(cleanup);
    expect(onCommand.mock.calls.at(-1)![0].label).toBe(
      'Delete broken annotations'
    );
    expect(onAnnounceUndoable).toHaveBeenLastCalledWith(
      'Deleted 1 broken annotation.'
    );
    expect(onStatus).not.toHaveBeenCalledWith(
      expect.stringMatching(/broken annotation/)
    );
    fireEvent.click(page.getByRole('button', { name: 'Close sheet' }));
    page = await openPage('Views');
    fireEvent.click(
      within(
        page.getByRole('listbox', { name: 'Views on this sheet' })
      ).getAllByRole('option')[0]!
    );
    fireEvent.click(await page.findByRole('button', { name: 'Delete view' }));
    expect(onCommand.mock.calls.at(-1)![0].kind).toBe('drawing.view.delete');
    expect(onAnnounceUndoable).toHaveBeenCalledTimes(2);
    fireEvent.click(page.getByRole('button', { name: 'Close sheet' }));
    page = await openPage('Sheets');
    fireEvent.click(page.getByRole('button', { name: 'Delete Sheet 2' }));
    expect(onCommand.mock.calls.at(-1)![0].kind).toBe('drawing.sheet.delete');
    expect(onAnnounceUndoable).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Deleted Sheet 2 and its \d views\.$/)
    );
  });

  it('offers only a new sheet before the first one, at peek', async () => {
    const { onCommand } = compactSetup();
    const toolbar = await tray();
    // Not five greyed tools with nothing to pick on: New sheet alone.
    expect(
      within(toolbar)
        .getAllByRole('button')
        .map((button) => button.textContent)
    ).toEqual(['New sheet']);
    expect(sheetPanel().getAttribute('data-detent')).toBe('peek');
    fireEvent.click(within(toolbar).getByRole('button', { name: 'New sheet' }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand.mock.calls[0]![0].kind).toBe('drawing.sheet.add');
  });

  it('words the annotation list for the compact page, the tools above it', async () => {
    compactSetup({ sheet: starter(fingerprint()) });
    const page = await openPage('Annotate');
    expect(page.getByText(/^Pick a dimension tool above\. /)).toBeTruthy();
    expect(page.queryByText(/tool rail/)).toBeNull();
  });

  it('words a running tool for a finger: tap, not click', async () => {
    const { onStatus } = compactSetup({ sheet: starter(fingerprint()) });
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
    const page = await openPage('Annotate');
    const note = page.getByRole('button', { name: 'Note' });
    await waitFor(() => expect(note).toHaveAttribute('aria-disabled', 'false'));
    fireEvent.click(note);
    const run = await screen.findByRole('group', { name: 'Note placement' });
    expect(within(run).getByRole('status').textContent).toBe(
      'Note: pick an edge for its leader, or tap empty paper to place it.'
    );
    expect(onStatus).not.toHaveBeenCalledWith(
      expect.stringMatching(/\bclick/i),
      expect.anything()
    );
  });
});

describe('DrawingWorkspace export integrity', () => {
  const fingerprint = () =>
    drawingSourceFingerprint({ [bodyId]: cube() }, [bodyId])!;
  const withSheets = (sheets: DrawingSheet[]): ProjectDocument => ({
    ...createProjectDocument('Bracket', toUserId('test')),
    bodyOrder: [bodyId],
    drawings: { sheets }
  });
  const shared = () => ({
    bodies: { [bodyId]: cube() },
    geometryPending: false,
    defaultBodyIds: [bodyId],
    requestTessellation: displayTessellation({ [bodyId]: cube() }),
    editDisabledReason: null,
    onCommand: vi.fn((_command: AnyCommand) => true),
    onStatus: vi.fn()
  });
  const drawn = async () => {
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    await waitFor(() =>
      expect(
        canvas.querySelectorAll('.drawing-view.is-placeholder')
      ).toHaveLength(0)
    );
  };
  const failedCut = new Map([[bodyId, { featureName: 'Cut 3' }]]);

  it('never marks current or exports a sheet whose cut failed to rebuild (#2382)', async () => {
    resetRetainedProjections();
    const document = withSheets([starter(fingerprint())]);
    const props = shared();
    const { rerender } = render(
      <DrawingWorkspace
        document={document}
        {...props}
        failedBodies={failedCut}
      />
    );
    await drawn();
    const svg = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Export SVG'
    });
    const reason =
      '“Cut 3” failed to rebuild, so Cube is not the design and this sheet would not show it. Fix or suppress the failed feature in History, then export.';
    expect(svg.disabled).toBe(true);
    expect(svg.title).toBe(reason);
    expect(screen.queryByText('Drawing up to date')).toBeNull();
    expect(screen.getByText(reason)).toBeTruthy();

    // The control: the same sheet once the cut builds.
    rerender(<DrawingWorkspace document={document} {...props} />);
    await waitFor(() => expect(svg.disabled).toBe(false));
    expect(screen.getByText('Drawing up to date')).toHaveClass('is-current');
    // A failure on a body this sheet does not draw holds it back too, as
    // any failure in a pinned row's build does: the build is not the
    // design, and what the failed feature would have done to the bodies
    // drawn is not known (#2439).
    rerender(
      <DrawingWorkspace
        document={document}
        {...props}
        failedBodies={
          new Map([['body_other' as BodyId, { featureName: 'Cut 9' }]])
        }
      />
    );
    await waitFor(() => expect(svg.disabled).toBe(true));
    expect(svg.title).toBe(
      '“Cut 9” failed to rebuild, so this sheet would not show the design. Fix or suppress the failed feature in History, then export.'
    );
    expect(screen.queryByText('Drawing up to date')).toBeNull();
  });

  it('offers no Update that would draw a failed cut’s input (#2382)', async () => {
    resetRetainedProjections();
    // Drawn from an earlier model than this one, which failed.
    const sheet = starter('v1:earlier');
    render(
      <DrawingWorkspace
        document={withSheets([sheet])}
        {...shared()}
        failedBodies={failedCut}
      />
    );
    expect(screen.queryByRole('button', { name: /Update/ })).toBeNull();
    expect(
      screen.getByText(/then Update the sheet to export it\.$/)
    ).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export PDF' })
        .disabled
    ).toBe(true);
  });

  it('says why the Update is withheld, and that an export is the earlier drawing (#2382)', async () => {
    resetRetainedProjections();
    saved.length = 0;
    const document = withSheets([starter(fingerprint())]);
    const first = render(
      <DrawingWorkspace document={document} {...shared()} />
    );
    await drawn();
    const drawnAt = Date.now();
    // Leave Draw, change the model so that its cut fails, come back.
    first.unmount();
    const bodies = { [bodyId]: cube(12) };
    const props = {
      ...shared(),
      bodies,
      requestTessellation: displayTessellation(bodies)
    };
    const { rerender } = render(
      <DrawingWorkspace
        document={document}
        {...props}
        failedBodies={failedCut}
      />
    );
    // No Update, and no chip to say the model changed: the reason is on
    // the sheet's banner, with what an export writes meanwhile.
    expect(screen.queryByRole('button', { name: /Update/ })).toBeNull();
    const banner = screen.getByRole('status');
    expect(banner.className).toBe('drawing-banner is-blocked');
    expect(banner.textContent).toBe(
      '“Cut 3” failed to rebuild, so Cube is not the design and this sheet would not show it. Fix or suppress the failed feature in History, then Update the sheet to export it. Export uses the sheet as last drawn.'
    );
    // The earlier drawing is still on the sheet, and exports.
    const canvas = screen.getByRole('application', { name: 'Sheet Sheet 1' });
    expect(
      canvas.querySelectorAll('.drawing-view.is-placeholder')
    ).toHaveLength(0);
    const svg = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Export SVG'
    });
    expect(svg.disabled).toBe(false);
    // Of the earlier model, so not the one solid button on the bar.
    expect(screen.getByRole('button', { name: 'Export PDF' })).toHaveClass(
      'secondary'
    );
    fireEvent.click(svg);
    await waitFor(() => expect(saved).toHaveLength(1));
    // The export says which drawing it wrote, and when that was drawn.
    await waitFor(() =>
      expect(props.onStatus).toHaveBeenCalledWith(
        `Exported the earlier drawing, drawn ${keptDrawingWhen(drawnAt, Date.now())}, to Bracket-Sheet-1.svg.`
      )
    );

    // Once the cut builds the banner goes and the Update is offered, with
    // the chip that says the model changed.
    rerender(<DrawingWorkspace document={document} {...props} />);
    expect(screen.getByRole('button', { name: /Update/ })).toBeTruthy();
    expect(screen.getByRole('status').className).toBe(
      'drawing-sync is-outdated'
    );
    // An export of a current sheet is the drawing, as before.
    resetRetainedProjections();
    const current = shared();
    cleanup();
    render(<DrawingWorkspace document={document} {...current} />);
    await drawn();
    fireEvent.click(screen.getByRole('button', { name: 'Export SVG' }));
    await waitFor(() =>
      expect(current.onStatus).toHaveBeenCalledWith(
        'Exported the drawing to Bracket-Sheet-1.svg.'
      )
    );
  });

  it('says a DXF or SVG writes the view curves as straight segments, and a PDF does not (#2877)', async () => {
    resetRetainedProjections();
    saved.length = 0;
    savePdf.mockClear();
    // The cube with a circle on its top face: a curve every view but the
    // edge-on ones draws as sampled points.
    const ringed = cube();
    const circle: number[] = [];
    for (let i = 0; i <= 32; i += 1)
      circle.push(
        5 + 3 * Math.cos((2 * Math.PI * i) / 32),
        5 + 3 * Math.sin((2 * Math.PI * i) / 32),
        10
      );
    ringed.topology!.edges.push({
      topologyId: 'e_ring',
      hash: 900,
      points: circle
    });
    const bodies = { [bodyId]: ringed };
    const props = {
      ...shared(),
      bodies,
      requestTessellation: displayTessellation(bodies)
    };
    const sheet = createStarterSheet({
      name: 'Sheet 1',
      bodyIds: [bodyId],
      bodies,
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: drawingSourceFingerprint(bodies, [bodyId])!
    });
    render(<DrawingWorkspace document={withSheets([sheet])} {...props} />);
    await drawn();
    for (const [name, file] of [
      ['Export DXF', 'Bracket-Sheet-1.dxf'],
      ['Export SVG', 'Bracket-Sheet-1.svg']
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name }));
      await waitFor(() =>
        expect(props.onStatus).toHaveBeenCalledWith(
          `Exported the drawing to ${file}. Curved edges are written as straight segments.`
        )
      );
    }
    fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
    await waitFor(() =>
      expect(props.onStatus).toHaveBeenCalledWith(
        'Exported the drawing to Bracket-Sheet-1.pdf.'
      )
    );
  });

  it('says when a kept drawing was drawn: the time, and the day when not today', () => {
    const noon = new Date(2026, 10, 28, 12, 0).getTime();
    const morning = new Date(2026, 10, 28, 9, 5).getTime();
    const yesterday = new Date(2026, 10, 27, 17, 40).getTime();
    expect(keptDrawingWhen(morning, noon)).toMatch(/^at \D*0?9\D05/);
    expect(keptDrawingWhen(yesterday, noon)).toMatch(
      /^on .*27.* at \D*(17|0?5)\D40/
    );
  });

  it('refuses to export a dimension that runs off the paper, naming it (#2166)', async () => {
    resetRetainedProjections();
    const sheet = starter(fingerprint());
    const front = sheet.views.find((view) => view.orientation === 'front')!;
    const dimension = (y: number): DrawingAnnotation => ({
      annotationId: 'dann_w' as DrawingAnnotationId,
      kind: 'linear',
      viewId: front.viewId,
      direction: 'horizontal',
      // The cube's bottom front edge: a 10 mm dimension.
      from: { edge: { bodyId, hash: 210 }, anchor: 'first' },
      to: { edge: { bodyId, hash: 210 }, anchor: 'second' },
      placementMm: { x: 0, y }
    });
    const props = shared();
    const { rerender } = render(
      <DrawingWorkspace
        document={withSheets([{ ...sheet, annotations: [dimension(400)] }])}
        {...props}
      />
    );
    await drawn();
    const pdf = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Export PDF'
    });
    // The view itself is on the paper: only its dimension left it.
    const list = screen.getByRole('listbox', { name: 'Views on this sheet' });
    expect(
      within(list).queryByRole('option', { name: /off the page/ })
    ).toBeNull();
    await waitFor(() =>
      expect(pdf.title).toBe(
        'The annotation “Horizontal dimension 10” runs off the paper and would not print whole. Move it, or its view, onto the page to export.'
      )
    );
    expect(pdf.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(pdf.title);

    rerender(
      <DrawingWorkspace
        document={withSheets([{ ...sheet, annotations: [dimension(-15)] }])}
        {...props}
      />
    );
    await waitFor(() => expect(pdf.disabled).toBe(false));
  });
});
