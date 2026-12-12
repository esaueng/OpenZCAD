import { describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  booleanBodies,
  createConfigurations,
  createProjectDocument,
  deriveAssemblyBom,
  documentForConfiguration,
  listFeaturesInOrder,
  listParameters,
  setConfigurationCell,
  setParameter,
  transformBody,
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
import {
  exportHiddenBodyIds,
  rowDrawnHiddenBodyIds
} from '../modelExportScope';
import { assemblyRenderBodies, assemblyViewParts } from './assemblyView';
import { assemblyComponentRows, NO_COMPONENT_ROWS } from './componentRowDraw';
import { pendingComponentRows, rowDrawnViewerBodies } from './componentRows';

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
  const bodies = rowDrawnViewerBodies(
    Object.values(document.derived.bodyRepresentations),
    hidden,
    new Set(),
    parts
  );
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
      workerDowns: 0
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
      workerDowns: 0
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
      workerDowns: 0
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
      workerDowns: 0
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
            document: current.document,
            // #2856: settled, so Draw may read which bodies it shows.
            settledContentKey: 'k'
          }
        ]
      ])
    );
    // A stand-in, or a build waiting on a font, is listed but not settled.
    for (const unsettled of [
      { ...current, standIn: true },
      { ...current, standIn: true, waiting: true }
    ]) {
      const part = assemblyComponentRows(
        document,
        geometry({ builds: new Map([['large', unsettled]]) })
      ).bom.get('c_plate');
      expect(part).toMatchObject({ bodyId: plate, document: current.document });
      expect(part).not.toHaveProperty('settledContentKey');
    }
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

  // #3196: the row built, but the feature that makes the plate failed there.
  it('names the feature that failed in a part’s own row, whether or not the active row builds it (#3196)', () => {
    const { document, plate, stop } = fixture();
    const plateFeature = listFeaturesInOrder(document).find(
      (feature) => feature.name === 'Plate'
    )!;
    const rowDocument = built(documentForConfiguration(document, 'large'), {
      [stop]: 4
    });
    const row: ConfigurationRowBuild = {
      document: {
        ...rowDocument,
        derived: {
          ...rowDocument.derived,
          featureWarnings: [
            {
              featureId: plateFeature.featureId,
              featureName: 'Plate',
              message: 'Feature "Plate": box failed',
              kind: 'build-failed'
            }
          ]
        }
      },
      contentKey: 'k',
      standIn: true,
      waiting: false,
      retry: '',
      epoch: 0,
      workerDowns: 0
    };
    const rows = geometry({ builds: new Map([['large', row]]) });
    const expected = new Map([
      [
        'c_plate',
        {
          rowId: 'large',
          rowName: 'Large',
          featureId: plateFeature.featureId,
          featureName: 'Plate'
        }
      ]
    ]);
    // The active row builds the plate: it is still left out, and named.
    const parts = assemblyComponentRows(document, rows);
    expect(parts.rowFailed).toEqual(expected);
    expect(parts.unavailable.size).toBe(0);
    expect(parts.checking.size).toBe(0);
    expect(drawn(document, rows).widths).toEqual({ [stop]: 4 });
    // The active row fails it too: the row's own failure still names it.
    const bothFail = built(document, { [stop]: 4 });
    expect(assemblyComponentRows(bothFail, rows).rowFailed).toEqual(expected);
    // A row that builds the plate names no failure.
    const clean: ConfigurationRowBuild = {
      ...row,
      document: built(documentForConfiguration(document, 'large'), {
        [plate]: 45,
        [stop]: 4
      }),
      standIn: false
    };
    expect(
      assemblyComponentRows(
        document,
        geometry({ builds: new Map([['large', clean]]) })
      ).rowFailed.size
    ).toBe(0);
  });
});

/**
 * #2808: a base and its rigid copy, joined with the copy as the first
 * operand, so both parts stand for the joined body in the active Joined
 * row. Split suppresses the join; Again keeps it. Each body carries a tag
 * saying which build drew it.
 */
function joinedFixture() {
  let document = createProjectDocument('Joined', toUserId('user_row_shared'));
  document = addPrimitiveFeature(document, {
    name: 'Base',
    bodyName: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 10, height: 10, depth: 10 }
  });
  const base = document.bodyOrder[0] as BodyId;
  const copied = transformBody(document, {
    name: 'Copy',
    targetBodyId: base,
    translation: { x: 5, y: 0, z: 0 },
    copy: true,
    bodyName: 'Base copy'
  });
  const copy = copied.bodyId;
  const joined = booleanBodies(copied.document, {
    name: 'Join',
    operation: 'union',
    targetBodyIds: [copy, base]
  });
  document = joined.document;
  const join = listFeaturesInOrder(document).find(
    (feature) => feature.bodyId === joined.bodyId
  )!.featureId;
  const column = { kind: 'suppression' as const, featureId: join };
  document = createConfigurations(document, {
    rowId: 'joined',
    name: 'Joined'
  });
  document = addConfigurationColumn(document, { column });
  document = addConfigurationRow(document, { rowId: 'split', name: 'Split' });
  document = setConfigurationCell(document, {
    rowId: 'split',
    column,
    value: true
  });
  document = addConfigurationRow(document, { rowId: 'again', name: 'Again' });
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'c_base', name: 'Base', bodyId: base, grounded: true },
      { componentId: 'c_copy', name: 'Base 2', bodyId: copy, grounded: true }
    ]
  });
  return { document, base, copy, joinedId: joined.bodyId };
}

/** `document` as a build left it: each body's tag, or consumed. */
function tagged(
  document: ProjectDocument,
  bodies: Record<string, string>
): ProjectDocument {
  return {
    ...document,
    derived: {
      ...document.derived,
      bodyRepresentations: Object.fromEntries(
        Object.entries(bodies).map(([bodyId, tag]) => [
          bodyId,
          {
            bodyId,
            name: bodyId,
            consumed: tag === 'consumed',
            tag
          } as unknown as BodyRepresentation
        ])
      )
    }
  };
}

function rowBuild(document: ProjectDocument): ConfigurationRowBuild {
  return {
    document,
    contentKey: 'k',
    standIn: false,
    waiting: false,
    retry: '',
    epoch: 0,
    workerDowns: 0
  };
}

/**
 * What the viewport draws for each part, as App and the viewer fold it:
 * the shown bodies (`rowDrawnViewerBodies`), placed per part under the ids
 * `assemblyViewParts` gives them, with copies for parts sharing a body.
 */
function drawnParts(
  document: ProjectDocument,
  rows: ReturnType<typeof assemblyComponentRows>
): Record<string, string | undefined> {
  const hidden = rowDrawnHiddenBodyIds(new Set(), new Set(), rows.draw);
  const shown = rowDrawnViewerBodies(
    Object.values(document.derived.bodyRepresentations).filter(
      (body) => !body.consumed
    ),
    hidden,
    new Set(),
    rows
  );
  const view = assemblyViewParts(
    document,
    (bodyId) => {
      const body = document.derived.bodyRepresentations[bodyId];
      return !!body && !body.consumed;
    },
    rows.own
  );
  const rendered = assemblyRenderBodies(shown, view.copiesByBody);
  // Nothing is drawn that no part places.
  for (const body of rendered)
    expect(view.componentByBody.has(body.bodyId)).toBe(true);
  return Object.fromEntries(
    document.assembly!.components.map((component) => {
      const id = view.renderBodyByComponent.get(component.id);
      const body = rendered.find((entry) => entry.bodyId === id);
      return [component.id, (body as unknown as { tag?: string })?.tag];
    })
  );
}

describe('a pinned part sharing its live body with another part (#2808)', () => {
  function pinned(rowIds: Record<string, string>) {
    const fixture = joinedFixture();
    let document = fixture.document;
    for (const [componentId, rowId] of Object.entries(rowIds))
      document = updateAssemblyComponent(document, {
        componentId,
        configurationId: rowId
      });
    const { base, copy, joinedId } = fixture;
    const active = tagged(document, {
      [base]: 'consumed',
      [copy]: 'consumed',
      [joinedId]: 'joined@active'
    });
    const split = tagged(documentForConfiguration(document, 'split'), {
      [base]: 'base@split',
      [copy]: 'copy@split'
    });
    const again = tagged(documentForConfiguration(document, 'again'), {
      [base]: 'consumed',
      [copy]: 'consumed',
      [joinedId]: 'joined@again'
    });
    return { ...fixture, active, split, again };
  }

  it('draws only the pinned part from its row; the other keeps the joined body', () => {
    const { active, split, joinedId } = pinned({ c_base: 'split' });
    const rows = assemblyComponentRows(
      active,
      geometry({ builds: new Map([['split', rowBuild(split)]]) })
    );
    expect(drawnParts(active, rows)).toEqual({
      c_base: 'base@split',
      c_copy: 'joined@active'
    });
    // The joined body is the model's, not swapped or drawn from a row.
    expect(rows.swaps.has(joinedId)).toBe(false);
    expect(rows.draw.fromRow.has(joinedId)).toBe(false);
    expect([...rows.own.keys()]).toEqual(['c_base']);
  });

  it('keeps the joined body for the other part when the row shows nothing for the pinned one', () => {
    const { active, split, base, copy, joinedId } = pinned({
      c_base: 'split'
    });
    // Split's build shows nothing the base part follows to: it draws
    // nothing at all.
    const hiding = tagged(split, { [base]: 'consumed', [copy]: 'consumed' });
    for (const rows of [
      assemblyComponentRows(
        active,
        geometry({ builds: new Map([['split', rowBuild(hiding)]]) })
      ),
      // Still being built: left out, never the joined body's geometry.
      assemblyComponentRows(active, geometry({})),
      pendingComponentRows(active)
    ]) {
      expect(drawnParts(active, rows)).toEqual({
        c_base: undefined,
        c_copy: 'joined@active'
      });
      expect(rows.draw.removed.has(joinedId)).toBe(false);
    }
  });

  it('draws each part from its own row when both are pinned to rows that split them', () => {
    const { active, split, again } = pinned({
      c_base: 'split',
      c_copy: 'again'
    });
    const rows = assemblyComponentRows(
      active,
      geometry({
        builds: new Map([
          ['split', rowBuild(split)],
          ['again', rowBuild(again)]
        ])
      })
    );
    expect(drawnParts(active, rows)).toEqual({
      c_base: 'base@split',
      c_copy: 'joined@again'
    });
  });

  it('leaves the joined body out when both parts are pinned to rows that show nothing for them', () => {
    const { active, split, again, base, copy, joinedId } = pinned({
      c_base: 'split',
      c_copy: 'again'
    });
    const nothing = (row: ProjectDocument) =>
      tagged(row, {
        [base]: 'consumed',
        [copy]: 'consumed',
        [joinedId]: 'consumed'
      });
    const rows = assemblyComponentRows(
      active,
      geometry({
        builds: new Map([
          ['split', rowBuild(nothing(split))],
          ['again', rowBuild(nothing(again))]
        ])
      })
    );
    // Drawn alike (nothing), so not shared: the body is removed as before,
    // and an export has no part to refuse.
    expect(rows.draw.shared.size).toBe(0);
    expect(rows.draw.removed.has(joinedId)).toBe(true);
    expect(drawnParts(active, rows)).toEqual({
      c_base: undefined,
      c_copy: undefined
    });
  });

  it('keeps the shared body in an export’s scope while the pinned part shows its row', () => {
    const { active, split, joinedId } = pinned({ c_base: 'split' });
    const rows = assemblyComponentRows(
      active,
      geometry({ builds: new Map([['split', rowBuild(split)]]) })
    );
    // The model hides the joined body; the pinned part is still on screen.
    const modelHidden = new Set<string>([joinedId]);
    expect(
      exportHiddenBodyIds(modelHidden, new Set(), rows.draw).has(joinedId)
    ).toBe(false);
    // A hide in this browser still hides it.
    expect(
      exportHiddenBodyIds(modelHidden, modelHidden, rows.draw).has(joinedId)
    ).toBe(true);
    // The viewport itself still hides it for the part that follows the
    // model, and draws the pinned part.
    expect(
      rowDrawnHiddenBodyIds(modelHidden, new Set(), rows.draw).has(joinedId)
    ).toBe(true);
  });

  it('still swaps the shared body when every part sharing it shows the same row body', () => {
    const { active, again, joinedId } = pinned({
      c_base: 'again',
      c_copy: 'again'
    });
    const rows = assemblyComponentRows(
      active,
      geometry({ builds: new Map([['again', rowBuild(again)]]) })
    );
    expect(rows.own.size).toBe(0);
    expect(rows.swaps.has(joinedId)).toBe(true);
    expect(drawnParts(active, rows)).toEqual({
      c_base: 'joined@again',
      c_copy: 'joined@again'
    });
  });

  it('lists the pinned part from its row and the other as the joined body', () => {
    const { active, split, base } = pinned({ c_base: 'split' });
    const rows = assemblyComponentRows(
      active,
      geometry({ builds: new Map([['split', rowBuild(split)]]) })
    );
    expect(rows.bom.get('c_base')).toMatchObject({
      rowId: 'split',
      bodyId: base
    });
    const bom = deriveAssemblyBom(active, undefined, rows.bom);
    expect(
      bom.rows.map((row) => [
        row.name,
        row.quantity,
        row.instances.map((i) => i.componentId)
      ])
    ).toEqual([
      ['Base (Split)', 1, ['c_base']],
      // The join keeps its first operand's name.
      ['Base copy', 1, ['c_copy']]
    ]);
  });
});
