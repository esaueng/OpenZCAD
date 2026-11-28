import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  listParameters,
  setConfigurationCell,
  setParameter,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import {
  currentConfigurationRow,
  displayedConfigurationRowIds,
  useConfigurationRowGeometry,
  type BuildRowGeometry
} from './configurationRowGeometry';
import { planarFaceTarget, selectionBodies } from './planarFaceTarget';

function plate(): ProjectDocument {
  let document = createProjectDocument('Plate', toUserId('user_rows'));
  document = setParameter(document, { name: 'width', expression: '20' });
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 'width', height: 10, depth: 4 }
  });
  document = createConfigurations(document, { rowId: 'small', name: 'Small' });
  document = addConfigurationColumn(document, {
    column: { kind: 'parameter', parameterId: widthId(document) }
  });
  document = addConfigurationRow(document, { rowId: 'large', name: 'Large' });
  return largeWidth(document, '45');
}

function widthId(document: ProjectDocument) {
  return listParameters(document).find((p) => p.name === 'width')!.parameterId;
}

function largeWidth(document: ProjectDocument, value: string) {
  return setConfigurationCell(document, {
    rowId: 'large',
    column: { kind: 'parameter', parameterId: widthId(document) },
    value
  });
}

const ready = {
  bodyRepresentations: {},
  warnings: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
  analysis: 'pending'
} as GeometryReadyState;

describe('a configuration row build an export reads', () => {
  it('is only the build of the row as the document now stands', async () => {
    let finish: (() => void) | undefined;
    let calls = 0;
    const build: BuildRowGeometry = () => {
      calls += 1;
      if (calls === 1) return Promise.resolve(ready);
      // The second build is still running.
      return new Promise((resolve) => {
        finish = () => resolve(ready);
      });
    };
    const first = plate();
    const { result, rerender } = renderHook(
      ({ document }) => useConfigurationRowGeometry(document, ['large'], build),
      { initialProps: { document: first } }
    );
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, 'large')).not.toBeNull()
    );
    expect(
      listParameters(currentConfigurationRow(result.current, 'large')!).find(
        (p) => p.name === 'width'
      )!.expression
    ).toBe('45');

    // Large changes while the model rebuilds: the old build stays drawn,
    // but nothing that must match the model may read it.
    rerender({ document: largeWidth(first, '60') });
    await waitFor(() => expect(finish).toBeDefined());
    expect(result.current.builds.get('large')).toBeDefined();
    expect(currentConfigurationRow(result.current, 'large')).toBeNull();

    await act(async () => {
      finish!();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, 'large')).not.toBeNull()
    );
    expect(
      listParameters(currentConfigurationRow(result.current, 'large')!).find(
        (p) => p.name === 'width'
      )!.expression
    ).toBe('60');
  });
});

describe('a configuration row build', () => {
  it('keeps the build’s own failure attribution', async () => {
    // Assemble's export scope reads which feature left a part unbuilt in
    // its row, so the row's warning record must come with its build.
    const document = plate();
    const featureWarnings = [
      {
        featureId: document.featureOrder[0]!,
        featureName: 'Plate',
        kind: 'build-failed' as const,
        message: 'failed'
      }
    ];
    const build: BuildRowGeometry = () =>
      Promise.resolve({ ...ready, featureWarnings });
    const { result } = renderHook(() =>
      useConfigurationRowGeometry(document, ['large'], build)
    );
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, 'large')).not.toBeNull()
    );
    expect(
      currentConfigurationRow(result.current, 'large')!.derived.featureWarnings
    ).toEqual(featureWarnings);
  });
});

/** 99 parts in 100 rows, each part pinned to its own other row. */
function ninetyNinePinned(): ProjectDocument {
  let document = plate();
  for (let i = 0; i < 98; i += 1) {
    document = addConfigurationRow(document, {
      rowId: `row_${i}`,
      name: `Row ${i}`
    });
    document = addPrimitiveFeature(document, {
      name: `Lug ${i}`,
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    });
  }
  const rows = document.configurations!.rows.filter(
    (row) => row.id !== document.configurations!.activeRowId
  );
  const bodies = document.bodyOrder;
  document = addAssemblyComponents(document, {
    components: rows.map((_row, i) => ({
      componentId: `c_${i}`,
      name: `Part ${i}`,
      bodyId: bodies[i]!,
      grounded: true
    }))
  });
  rows.forEach((row, i) => {
    document = updateAssemblyComponent(document, {
      componentId: `c_${i}`,
      configurationId: row.id
    });
  });
  return document;
}

describe('the rows the workspace builds', () => {
  it('builds no pinned row outside View and Assemble, however often a dimension changes (P2)', async () => {
    let builds = 0;
    const build: BuildRowGeometry = () => {
      builds += 1;
      return Promise.resolve(ready);
    };
    const pinned = ninetyNinePinned();
    expect(
      pinned.assembly!.components.filter((c) => c.configurationId)
    ).toHaveLength(99);
    const rowsIn = (document: ProjectDocument) =>
      displayedConfigurationRowIds(document, {
        viewRowId: null,
        assemble: false
      });
    expect(rowsIn(pinned).filter(Boolean)).toEqual([]);
    const { rerender } = renderHook(
      ({ document }) =>
        useConfigurationRowGeometry(document, rowsIn(document), build),
      { initialProps: { document: pinned } }
    );
    let document = pinned;
    for (const width of ['21', '22', '23', '24', '25']) {
      document = setParameter(document, { name: 'width', expression: width });
      rerender({ document });
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(builds).toBe(0);
    // Assemble draws each part's row, so it asks for all 99.
    expect(
      new Set(
        displayedConfigurationRowIds(pinned, {
          viewRowId: null,
          assemble: true
        }).filter(Boolean)
      ).size
    ).toBe(99);
  });

  it('builds a row whose id holds a newline as that row (P2)', async () => {
    let document = plate();
    const rowId = 'wide\nvariant';
    document = addConfigurationRow(document, { rowId, name: 'Wide' });
    const built: string[] = [];
    const build: BuildRowGeometry = (row) => {
      built.push(row.configurations!.activeRowId);
      return Promise.resolve(ready);
    };
    const { result } = renderHook(() =>
      useConfigurationRowGeometry(document, [rowId], build)
    );
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, rowId)).not.toBeNull()
    );
    expect(built).toEqual([rowId]);
  });

  it('never says an error of an earlier document state (P3)', async () => {
    const build: BuildRowGeometry = () => Promise.resolve(ready);
    const failing = largeWidth(plate(), 'nosuch * 2');
    const { result, rerender } = renderHook(
      ({ document }) => useConfigurationRowGeometry(document, ['large'], build),
      { initialProps: { document: failing } }
    );
    await waitFor(() =>
      expect(result.current.errors.get('large')).toMatch(/nosuch/)
    );
    // The row is fixed: the old error is not said for the new state.
    rerender({ document: largeWidth(failing, '50') });
    expect(result.current.errors.get('large')).toBeUndefined();
    await waitFor(() =>
      expect(currentConfigurationRow(result.current, 'large')).not.toBeNull()
    );
    expect(result.current.errors.size).toBe(0);
  });
});

describe('a planar face picked on another configuration row', () => {
  const bodyId = 'body_plate' as BodyId;
  const body = (topologyId: string) =>
    ({
      bodyId,
      name: 'Plate',
      topology: {
        faces: [
          {
            topologyId,
            hash: 7,
            triangleCount: 2,
            geometry: {
              surfaceType: 'plane',
              center: { x: 0, y: 0, z: 4 },
              normal: { x: 0, y: 0, z: 1 }
            }
          }
        ],
        edges: []
      }
    }) as unknown as ProjectDocument['derived']['bodyRepresentations'][BodyId];
  const selection = {
    kind: 'face' as const,
    bodyId,
    topologyId: 'face_row_only',
    hash: 99
  };

  it('resolves against the shown row’s bodies, not the active row’s', () => {
    // The active row builds the plate without that face.
    const active = { [bodyId]: body('face_other') };
    const shown = {
      derived: { bodyRepresentations: { [bodyId]: body('face_row_only') } }
    } as unknown as ProjectDocument;
    expect(planarFaceTarget(active, selection)).toBe(null);
    expect(
      planarFaceTarget(selectionBodies(active, false, shown), selection)
    ).toMatchObject({ bodyId, topologyId: 'face_row_only' });
    // A preview replaces the model wholesale, and no row is shown.
    expect(selectionBodies(active, true, shown)).toBe(active);
    expect(selectionBodies(active, false, null)).toBe(active);
  });
});
