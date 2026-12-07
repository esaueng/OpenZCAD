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
import type { ConfigurationRowHealth } from '../configurationRowHealth';
import {
  reportedComponentRows,
  reportedConfigurationRows,
  reportedInterferenceRows,
  reportedRowHealth,
  type ConfigurationRowsReport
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
function drawn(
  document: ProjectDocument,
  rows: ConfigurationRowGeometry,
  health?: ReadonlyMap<string, ConfigurationRowHealth>
) {
  const parts = assemblyComponentRows(document, rows, health);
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
    unavailable: parts.unavailable,
    checking: parts.checking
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
    ).toEqual({
      widths: { [plate]: 45, [stop]: 4 },
      unavailable: new Map(),
      checking: new Set()
    });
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

  it('never names a row the worker could not take as failed: it is still being built', () => {
    const { document, plate, stop } = fixture();
    const result = drawn(
      document,
      geometry({ errors: new Map([['large', 'Geometry worker crashed.']]) })
    );
    expect(result.widths).toEqual({ [stop]: 4 });
    expect(result.widths[plate]).toBeUndefined();
    expect(result.unavailable.size).toBe(0);
    expect(result.checking).toEqual(new Set(['c_plate']));
  });

  it('leaves a pinned part out, as still being built, until its row lands', () => {
    // Before: the active row's plate (20 wide) was drawn in its place.
    const { document, plate, stop } = fixture();
    const result = drawn(document, geometry({}));
    expect(result.widths).toEqual({ [stop]: 4 });
    expect(result.widths[plate]).toBeUndefined();
    expect(result.checking).toEqual(new Set(['c_plate']));
    expect(result.unavailable.size).toBe(0);
    const ok = new Map<string, ConfigurationRowHealth>([
      ['large', { kind: 'ok' }]
    ]);
    // The check saying the row builds does not draw it: only its build can.
    expect(drawn(document, geometry({}), ok).widths).toEqual({ [stop]: 4 });
  });

  it('names a part Not built at once when the check already found its row failing', () => {
    const { document, plate, stop } = fixture();
    const failure = {
      stage: 'solve' as const,
      reason: 'Boss is Over-constrained.',
      sketchId: 'sk_boss',
      status: 'Over-constrained'
    };
    // Assemble's own build of the row has not landed yet.
    const result = drawn(
      document,
      geometry({}),
      new Map<string, ConfigurationRowHealth>([
        ['large', { kind: 'failed', failure }]
      ])
    );
    expect(result.widths).toEqual({ [stop]: 4 });
    expect(result.widths[plate]).toBeUndefined();
    expect(result.checking.size).toBe(0);
    expect(result.unavailable).toEqual(
      new Map([['c_plate', { rowId: 'large', rowName: 'Large', failure }]])
    );
  });

  it('leaves every pinned part out before the rows’ own chunk reports', () => {
    const { document, plate, stop } = fixture();
    const rows = reportedComponentRows(null, document);
    const hidden = rowDrawnHiddenBodyIds(new Set(), new Set(), rows.draw);
    expect(hidden.has(plate)).toBe(true);
    expect(hidden.has(stop)).toBe(false);
    expect(rows.swaps.get(plate)).toBeNull();
    expect(rows.checking).toEqual(new Set(['c_plate']));
    // An interference result beside it is not final yet.
    expect(reportedInterferenceRows(null, document, rows)).toEqual({
      notFinal: 'loading'
    });
    // Outside Assemble nothing is read.
    expect(reportedComponentRows(null, null)).toBe(NO_COMPONENT_ROWS);
  });

  it('takes the rows, their errors and each row’s health only from a report of the model itself', () => {
    const { document, plate } = fixture();
    const failure = { stage: 'build' as const, reason: 'no' };
    const report: ConfigurationRowsReport = {
      document,
      geometry: geometry({
        errors: new Map([['large', 'no']]),
        failures: new Map([['large', failure]])
      }),
      health: new Map([['large', { kind: 'failed', failure }]]),
      assemble: true,
      componentRows: assemblyComponentRows(
        document,
        geometry({ failures: new Map([['large', failure]]) })
      ),
      interference: { notFinal: 'unbuilt' }
    };
    expect(reportedConfigurationRows(report, document)).toBe(report.geometry);
    expect(reportedRowHealth(report, document)).toBe(report.health);
    expect(reportedComponentRows(report, document)).toBe(report.componentRows);
    expect(
      reportedInterferenceRows(report, document, report.componentRows)
    ).toEqual({ notFinal: 'unbuilt' });
    // The model was edited and the host has not reported again: nothing of
    // the report is current, and no part is drawn from the active row.
    const edited = { ...document, version: document.version + 1 };
    const stale = reportedConfigurationRows(report, edited);
    expect(stale.errors.size).toBe(0);
    expect(stale.contentKey).toBe('');
    expect(reportedRowHealth(report, edited).size).toBe(0);
    expect(reportedComponentRows(report, edited).swaps.get(plate)).toBeNull();
    // A report made outside Assemble draws nothing for it.
    expect(
      reportedComponentRows(
        { ...report, assemble: false, componentRows: NO_COMPONENT_ROWS },
        document
      ).checking
    ).toEqual(new Set(['c_plate']));
  });

  it('never draws a build kept from before an edit (P2)', () => {
    const { document, plate, stop } = fixture();
    const kept: ConfigurationRowBuild = {
      document: built(documentForConfiguration(document, 'large'), {
        [plate]: 45,
        [stop]: 4
      }),
      contentKey: 'before-the-edit',
      standIn: false,
      waiting: false,
      retry: '',
      epoch: 0,
      recoveries: 0
    };
    const result = drawn(
      document,
      geometry({ builds: new Map([['large', kept]]) })
    );
    expect(result.widths).toEqual({ [stop]: 4 });
    expect(result.checking).toEqual(new Set(['c_plate']));
  });

  it('names a part Not built when the check finds its row failing, over a build of it (P2)', () => {
    // Assemble built Large; the user left, an edit broke Large, and the
    // check says so. Back in Assemble, the build it holds is not drawn.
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
    const failure = { stage: 'build' as const, reason: 'Boss is gone.' };
    const result = drawn(
      document,
      geometry({ builds: new Map([['large', row]]) }),
      new Map<string, ConfigurationRowHealth>([
        ['large', { kind: 'failed', failure }]
      ])
    );
    expect(result.widths).toEqual({ [stop]: 4 });
    expect(result.unavailable.get('c_plate')?.failure).toEqual(failure);
  });

  it('says why parts wait when the configuration rows did not load', () => {
    const { document } = fixture();
    const rows = reportedComponentRows(null, document, 'Not loaded.');
    expect(rows.checking).toEqual(new Set(['c_plate']));
    expect(rows.stalled).toBe('Not loaded.');
  });

  it('gives the bill of materials a pinned part’s body only from its row’s current build (#2390)', () => {
    const { document, plate, stop } = fixture();
    const build = (contentKey: string): ConfigurationRowBuild => ({
      document: built(documentForConfiguration(document, 'large'), {
        [plate]: 45,
        [stop]: 4
      }),
      contentKey,
      standIn: false,
      waiting: false,
      retry: '',
      epoch: 0,
      recoveries: 0
    });
    const current = build('k');
    expect(
      assemblyComponentRows(
        document,
        geometry({ builds: new Map([['large', current]]) })
      ).bom
    ).toEqual(
      new Map([
        [
          'c_plate',
          {
            rowId: 'large',
            rowName: 'Large',
            bodyId: plate,
            document: current.document
          }
        ]
      ])
    );
    const none = new Map([
      [
        'c_plate',
        { rowId: 'large', rowName: 'Large', bodyId: null, document: null }
      ]
    ]);
    // A build from before an edit, a row found failing over its build, no
    // build yet, and no report yet: never a body, never the active row's.
    expect(
      assemblyComponentRows(
        document,
        geometry({ builds: new Map([['large', build('before-the-edit')]]) })
      ).bom
    ).toEqual(none);
    expect(
      assemblyComponentRows(
        document,
        geometry({ builds: new Map([['large', current]]) }),
        new Map<string, ConfigurationRowHealth>([
          [
            'large',
            {
              kind: 'failed',
              failure: { stage: 'build', reason: 'Boss is gone.' }
            }
          ]
        ])
      ).bom
    ).toEqual(none);
    expect(assemblyComponentRows(document, geometry({})).bom).toEqual(none);
    expect(reportedComponentRows(null, document).bom).toEqual(none);
  });

  it('changes nothing for an assembly with no part pinned to another row', () => {
    const { document } = fixture();
    const unpinned = updateAssemblyComponent(document, {
      componentId: 'c_plate',
      configurationId: null
    });
    expect(assemblyComponentRows(unpinned, geometry({}))).toBe(
      NO_COMPONENT_ROWS
    );
  });
});
