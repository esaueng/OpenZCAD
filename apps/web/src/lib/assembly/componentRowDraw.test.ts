import { describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  documentForConfiguration,
  listParameters,
  setConfigurationCell,
  setParameter,
  updateAssemblyComponent
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import type {
  ConfigurationRowBuild,
  ConfigurationRowGeometry
} from '../configurationRowGeometry';
import { rowDrawnHiddenBodyIds } from '../modelExportScope';
import { assemblyComponentRows, NO_COMPONENT_ROWS } from './componentRowDraw';

/**
 * A plate (20 wide in the active Small, 45 in Large) and a stop, both
 * assembly parts; the plate part is pinned to Large. Bodies stand in as
 * the build left them: each with its width, so what is drawn says which
 * row it came from.
 */
function fixture() {
  let document = createProjectDocument('Rows', toUserId('user_row_draw'));
  document = setParameter(document, { name: 'width', expression: '20' });
  for (const name of ['Plate', 'Stop'])
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions: { width: name === 'Plate' ? 'width' : 4, height: 4, depth: 4 }
    });
  const [plate, stop] = document.bodyOrder as [BodyId, BodyId];
  const width = listParameters(document)[0]!.parameterId;
  document = createConfigurations(document, { rowId: 'small', name: 'Small' });
  document = addConfigurationColumn(document, {
    column: { kind: 'parameter', parameterId: width }
  });
  document = addConfigurationRow(document, { rowId: 'large', name: 'Large' });
  document = setConfigurationCell(document, {
    rowId: 'large',
    column: { kind: 'parameter', parameterId: width },
    value: '45'
  });
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'c_plate', name: 'Plate', bodyId: plate, grounded: true },
      { componentId: 'c_stop', name: 'Stop', bodyId: stop, grounded: true }
    ]
  });
  document = updateAssemblyComponent(document, {
    componentId: 'c_plate',
    configurationId: 'large'
  });
  return { document: built(document, { [plate]: 20, [stop]: 4 }), plate, stop };
}

function built(
  document: ProjectDocument,
  widths: Record<string, number>
): ProjectDocument {
  return {
    ...document,
    derived: {
      ...document.derived,
      bodyRepresentations: Object.fromEntries(
        Object.entries(widths).map(([bodyId, width]) => [
          bodyId,
          {
            bodyId,
            name: bodyId,
            consumed: false,
            width
          } as unknown as BodyRepresentation
        ])
      )
    }
  };
}

function geometry(
  rows: Partial<
    Pick<ConfigurationRowGeometry, 'builds' | 'errors' | 'failures'>
  >
): ConfigurationRowGeometry {
  return {
    builds: rows.builds ?? new Map(),
    errors: rows.errors ?? new Map(),
    ...(rows.failures ? { failures: rows.failures } : {}),
    contentKey: 'k'
  };
}

/** What the viewport draws, as App folds it: each shown body's width. */
function drawn(document: ProjectDocument, rows: ConfigurationRowGeometry) {
  const parts = assemblyComponentRows(document, rows);
  const hidden = rowDrawnHiddenBodyIds(new Set(), new Set(), parts.draw);
  const bodies = Object.values(document.derived.bodyRepresentations)
    .filter((body) => !hidden.has(body.bodyId))
    .map((body) => parts.swaps.get(body.bodyId) ?? body);
  return {
    widths: Object.fromEntries(
      bodies.map((body) => [
        body.bodyId,
        (body as unknown as { width: number }).width
      ])
    ),
    unavailable: parts.unavailable
  };
}

describe('Assemble’s view of a part pinned to another row (#2463)', () => {
  it('draws the part from its row once that row builds', () => {
    const { document, plate, stop } = fixture();
    const row: ConfigurationRowBuild = {
      document: built(documentForConfiguration(document, 'large'), {
        [plate]: 45,
        [stop]: 4
      }),
      contentKey: 'k',
      standIn: false,
      waiting: false,
      retry: '',
      epoch: 0,
      recoveries: 0
    };
    expect(
      drawn(document, geometry({ builds: new Map([['large', row]]) }))
    ).toEqual({ widths: { [plate]: 45, [stop]: 4 }, unavailable: new Map() });
  });

  it('never draws the active row’s geometry for a part whose row failed', () => {
    const { document, plate, stop } = fixture();
    const result = drawn(
      document,
      geometry({
        errors: new Map([['large', 'Boss is Constraints conflict.']]),
        failures: new Map([
          [
            'large',
            {
              stage: 'solve' as const,
              reason: 'Boss is Constraints conflict.',
              sketchId: 'sk_gone',
              status: 'Constraints conflict'
            }
          ]
        ])
      })
    );
    // The plate is not drawn at all: neither at 20 (the active row's) nor
    // at any other size. The stop is untouched.
    expect(result.widths).toEqual({ [stop]: 4 });
    expect(result.widths[plate]).toBeUndefined();
    expect(result.unavailable).toEqual(
      new Map([
        [
          'c_plate',
          {
            rowId: 'large',
            rowName: 'Large',
            failure: {
              stage: 'solve',
              reason: 'Boss is Constraints conflict.',
              sketchId: 'sk_gone',
              status: 'Constraints conflict'
            }
          }
        ]
      ])
    );
  });

  it('names a row that failed without a stage by its error', () => {
    const { document, stop } = fixture();
    const result = drawn(
      document,
      geometry({ errors: new Map([['large', 'Geometry worker unavailable.']]) })
    );
    expect(result.widths).toEqual({ [stop]: 4 });
    expect(result.unavailable.get('c_plate')?.failure).toEqual({
      stage: 'build',
      reason: 'Geometry worker unavailable.'
    });
  });

  it('draws nothing of its own while no row has landed', () => {
    const { document } = fixture();
    expect(assemblyComponentRows(document, geometry({}))).toBe(
      NO_COMPONENT_ROWS
    );
  });
});
