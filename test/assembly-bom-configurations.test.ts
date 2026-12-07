import { describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  activateConfiguration,
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  assemblyBomToCsv,
  assemblyRowDrawnParts,
  createConfigurations,
  createProjectDocument,
  deriveAssemblyBom,
  documentForConfiguration,
  listFeaturesInOrder,
  setConfigurationCell,
  transformBody,
  updateAssemblyComponent,
  type AssemblyBomRowPart
} from '@openzcad/document-core';
import {
  isFeatureSuppressed,
  toUserId,
  type FeatureId,
  type BodyId,
  type BodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * #2390: the AS03 bill of materials lists a part pinned to another
 * configuration row as that row shows it, as Assemble draws it, never as
 * the active row builds it. The rows each part reads come from
 * `assemblyRowDrawnParts`, the decision the viewport draws from.
 */
const owner = toUserId('user_bom_rows');

/** Every unsuppressed feature's body stands, as a build would leave it. */
function built(document: ProjectDocument): ProjectDocument {
  const names = new Map<string, string>();
  for (const node of Object.values(document.nodes))
    if (node.kind === 'body') names.set(node.bodyId, node.name);
  const representations: Record<string, BodyRepresentation> = {};
  for (const node of Object.values(document.nodes))
    if (node.kind === 'feature' && node.bodyId && !isFeatureSuppressed(node))
      representations[node.bodyId] = {
        bodyId: node.bodyId,
        name: names.get(node.bodyId) ?? node.bodyId,
        consumed: false
      } as unknown as BodyRepresentation;
  return {
    ...document,
    derived: { ...document.derived, bodyRepresentations: representations }
  };
}

/**
 * A base, its rigid copy, and an indicator lug that Narrow builds and Wide
 * suppresses; `active` is the model's row. Every body is a part.
 */
function fixture(active: 'narrow' | 'wide') {
  let document = createProjectDocument('Bracket', owner);
  for (const name of ['Base', 'Indicator lug'])
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
  const [base, lug] = document.bodyOrder as [BodyId, BodyId];
  const copied = transformBody(document, {
    name: 'Copy',
    targetBodyId: base,
    translation: { x: 20, y: 0, z: 0 },
    copy: true,
    bodyName: 'Base copy'
  });
  document = copied.document;
  const copy = copied.bodyId;
  const lugFeature = listFeaturesInOrder(document).find(
    (feature) => feature.bodyId === lug
  )!.featureId;
  const column = { kind: 'suppression' as const, featureId: lugFeature };
  document = createConfigurations(document, {
    rowId: 'narrow',
    name: 'Narrow'
  });
  document = addConfigurationColumn(document, { column });
  document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
  document = setConfigurationCell(document, {
    rowId: 'wide',
    column,
    value: true
  });
  if (active === 'wide')
    document = activateConfiguration(document, { rowId: 'wide' });
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'c_base', name: 'Base', bodyId: base, grounded: true },
      { componentId: 'c_copy', name: 'Base 2', bodyId: copy, grounded: false },
      { componentId: 'c_lug', name: 'Lug', bodyId: lug, grounded: true }
    ]
  });
  return { document, base, copy, lug };
}

function pin(
  document: ProjectDocument,
  componentId: string,
  rowId: string
): ProjectDocument {
  return updateAssemblyComponent(document, {
    componentId,
    configurationId: rowId
  });
}

/**
 * Each pinned part as its row's build shows it, as Assemble's view reads
 * it (`assemblyComponentRows`); `unbuilt` rows have no build yet.
 */
function rowParts(
  document: ProjectDocument,
  unbuilt: readonly string[] = []
): Map<string, AssemblyBomRowPart> {
  const builds = new Map<string, ProjectDocument>();
  const rowDocument = (rowId: string) => {
    if (unbuilt.includes(rowId)) return undefined;
    if (!builds.has(rowId))
      builds.set(rowId, built(documentForConfiguration(document, rowId)));
    return builds.get(rowId);
  };
  return new Map(
    assemblyRowDrawnParts(document, rowDocument).map((part) => {
      const rowBuild =
        part.rowBodyId !== null ? (rowDocument(part.rowId) ?? null) : null;
      return [
        part.componentId,
        {
          rowId: part.rowId,
          rowName: part.rowName,
          bodyId: rowBuild ? part.rowBodyId : null,
          document: rowBuild
        }
      ];
    })
  );
}

function csv(document: ProjectDocument, unbuilt?: readonly string[]) {
  return assemblyBomToCsv(
    deriveAssemblyBom(document, undefined, rowParts(document, unbuilt))
  );
}

describe('AS03 BOM of parts pinned to another configuration (#2390)', () => {
  it('lists a part its own row builds as ready, by name, though the active row suppresses it', () => {
    const { document: wide, base, lug } = fixture('wide');
    const document = built(pin(wide, 'c_lug', 'narrow'));
    const bom = deriveAssemblyBom(document, undefined, rowParts(document));
    expect(bom.rows.map((row) => [row.name, row.quantity, row.status])).toEqual(
      [
        ['Base', 2, 'ready'],
        ['Indicator lug (Narrow)', 1, 'ready']
      ]
    );
    expect(bom.totalQuantity).toBe(3);
    expect(csv(document)).toBe(
      [
        'item,quantity,part,instances,source_body,status',
        `1,2,Base,Base; Base 2,${base},ready`,
        `2,1,Indicator lug (Narrow),Lug,${lug},ready`
      ].join('\n')
    );
  });

  it('lists a part Missing when its own row suppresses it, though the active row builds it', () => {
    const { document: narrow, base, lug } = fixture('narrow');
    const document = built(pin(narrow, 'c_lug', 'wide'));
    expect(csv(document)).toBe(
      [
        'item,quantity,part,instances,source_body,status',
        `1,2,Base,Base; Base 2,${base},ready`,
        `2,1,Indicator lug (Wide),Lug,${lug},missing`
      ].join('\n')
    );
  });

  it('never lists the active row’s answer for a part whose row is not built', () => {
    const { document: narrow, lug } = fixture('narrow');
    const document = built(pin(narrow, 'c_lug', 'wide'));
    const bom = deriveAssemblyBom(
      document,
      undefined,
      rowParts(document, ['wide'])
    );
    expect(bom.rows.at(-1)).toMatchObject({
      name: 'Indicator lug (Wide)',
      status: 'missing',
      bodyId: lug,
      quantity: 1
    });
  });

  it('follows the model for a part pinned to the active row', () => {
    const { document: wide, base, lug } = fixture('wide');
    const document = built(pin(wide, 'c_lug', 'wide'));
    expect(rowParts(document).size).toBe(0);
    expect(csv(document)).toBe(
      [
        'item,quantity,part,instances,source_body,status',
        `1,2,Base,Base; Base 2,${base},ready`,
        `2,1,Indicator lug,Lug,${lug},missing`
      ].join('\n')
    );
  });

  it('counts copies of one row together and never with another row’s', () => {
    const { document: wide, base, copy } = fixture('wide');
    // One copy pinned: two rows' parts, each counted once.
    const split = built(pin(wide, 'c_copy', 'narrow'));
    expect(
      deriveAssemblyBom(split, undefined, rowParts(split)).rows.map((row) => [
        row.name,
        row.quantity,
        row.bodyId
      ])
    ).toEqual([
      ['Base', 1, base],
      ['Base copy (Narrow)', 1, copy],
      ['Indicator lug', 1, expect.any(String)]
    ]);
    // Both pinned to Narrow: one part of that row, counted twice.
    const both = built(pin(split, 'c_base', 'narrow'));
    const rows = deriveAssemblyBom(both, undefined, rowParts(both)).rows;
    expect(rows.map((row) => [row.name, row.quantity, row.status])).toEqual([
      ['Base (Narrow)', 2, 'ready'],
      ['Indicator lug', 1, 'missing']
    ]);
    expect(rows[0]!.instances.map((instance) => instance.componentId)).toEqual([
      'c_base',
      'c_copy'
    ]);
  });

  it('counts a standard part by its designation whichever row shows it', () => {
    const manager = new CommandManager(createProjectDocument('Rig', owner));
    for (const index of [0, 1])
      manager.execute(
        commandFactories.standardPartBody({
          name: `Screw ${index + 1}`,
          partKind: 'screw',
          system: 'iso',
          size: 'M6',
          length: 20,
          origin: { x: 20 * index, y: 0, z: 0 },
          axis: { x: 0, y: 0, z: -1 }
        })
      );
    const [first, second] = manager.document.bodyOrder as [BodyId, BodyId];
    let document = createConfigurations(manager.document, {
      rowId: 'a',
      name: 'A'
    });
    document = addConfigurationRow(document, { rowId: 'b', name: 'B' });
    document = addAssemblyComponents(document, {
      components: [
        { componentId: 's1', name: 'Screw 1', bodyId: first, grounded: true },
        { componentId: 's2', name: 'Screw 2', bodyId: second, grounded: true }
      ]
    });
    document = built(pin(document, 's2', 'b'));
    const bom = deriveAssemblyBom(document, undefined, rowParts(document));
    expect(bom.rows.map((row) => [row.name, row.quantity, row.status])).toEqual(
      [['ISO 4762 M6×1 × 20 socket head cap screw', 2, 'ready']]
    );
  });

  it('never counts a pinned part in a hole that its row has no standard-part build for', () => {
    const manager = new CommandManager(createProjectDocument('Rig', owner));
    manager.execute(
      commandFactories.standardPartBody({
        name: 'Screws',
        partKind: 'screw',
        system: 'iso',
        size: 'M6',
        length: 20,
        origin: { x: 0, y: 0, z: 0 },
        axis: { x: 0, y: 0, z: -1 }
      })
    );
    const [screws] = manager.document.bodyOrder as [BodyId];
    // Inserted in a hole: how many bores and at what length only a build
    // of this part says, and a row's build carries none (#2807).
    const inHole = structuredClone(manager.document);
    const feature = listFeaturesInOrder(inHole).find(
      (node) => node.bodyId === screws
    )!;
    if (feature.data.featureKind !== 'standard-part') throw new Error('kind');
    feature.data.hole = { featureId: 'feat_hole' as FeatureId };
    let document = createConfigurations(inHole, { rowId: 'a', name: 'A' });
    document = addConfigurationRow(document, { rowId: 'b', name: 'B' });
    document = addAssemblyComponents(document, {
      components: [
        { componentId: 's', name: 'Screws', bodyId: screws, grounded: true }
      ]
    });
    // Following the model, it is listed as before.
    expect(
      deriveAssemblyBom(built(document)).rows.map((row) => row.status)
    ).toEqual(['ready']);
    document = built(pin(document, 's', 'b'));
    const bom = deriveAssemblyBom(document, undefined, rowParts(document));
    expect(bom.rows.map((row) => [row.name, row.quantity, row.status])).toEqual(
      [['Screws (B)', 1, 'missing']]
    );
  });
});
