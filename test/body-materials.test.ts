import { describe, expect, it, vi } from 'vitest';
import {
  createBodyFeatureIds,
  addAssemblyComponents,
  assemblyBomToCsv,
  assertStorableDocument,
  bodyMaterialReader,
  createProjectDocument,
  deriveAssemblyBom,
  diffSaveStates,
  findFeature,
  frozenShareDocument,
  frozenShareDocumentProblem,
  listFeaturesInOrder,
  listNodesByKind,
  normalizeDocument,
  setBodyMaterial,
  tweakableShareDocument,
  tweakableShareDocumentProblem,
  writtenBodyMaterial
} from '@openzcad/document-core';
import {
  CommandManager,
  commandFactories,
  isGeometryFreeCommandKind,
  replayCommands
} from '@openzcad/command-system';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  MAX_BODY_MATERIALS,
  bodyMaterialPayloadProblem,
  bodyMaterialsError,
  toBodyId,
  isDocumentHistory,
  toUserId,
  type BodyId,
  type FeatureNode,
  type MassDensitySelection,
  type ProjectDocument
} from '@openzcad/shared';
import {
  ExactRebuildCache,
  geometryContentKey
} from '../apps/web/src/worker/exactRebuildCache';

/**
 * F02 body materials (schema v176): what each body is made of is document
 * content, follows the part through the features that remake it, and never
 * rebuilds anything.
 */

const STEEL: MassDensitySelection = { kind: 'preset', presetId: 'steel' };
const BRASS: MassDensitySelection = { kind: 'preset', presetId: 'brass' };
const CUSTOM: MassDensitySelection = { kind: 'custom', densityKgPerM3: 1200 };
const NONE: MassDensitySelection = { kind: 'unit' };

const blank = () =>
  createProjectDocument('Materials', toUserId('user_materials'));

class Part {
  readonly manager = new CommandManager(blank());
  get document(): ProjectDocument {
    return this.manager.document;
  }
  private made(): BodyId {
    return this.document.bodyOrder.at(-1)!;
  }
  box(name = 'Box'): BodyId {
    this.manager.execute(
      commandFactories.addPrimitive({
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      })
    );
    return this.made();
  }
  fillet(targetBodyId: BodyId, name = 'Round'): BodyId {
    this.manager.execute(
      commandFactories.filletEdges({
        name,
        targetBodyId,
        edgeHashes: [123],
        size: 1
      })
    );
    return this.made();
  }
  combine(
    targetBodyIds: BodyId[],
    operation: 'union' | 'subtract' | 'intersect' = 'union',
    keepOriginals?: 'all'
  ): BodyId {
    this.manager.execute(
      commandFactories.booleanBodies({
        name: 'Combine',
        operation,
        targetBodyIds,
        ...(keepOriginals ? { keepOriginals } : {})
      })
    );
    return this.made();
  }
  copy(targetBodyId: BodyId): BodyId {
    this.manager.execute(
      commandFactories.transformBody({
        name: 'Copy',
        targetBodyId,
        translation: { x: 20, y: 0, z: 0 },
        copy: true
      })
    );
    return this.made();
  }
  set(bodyId: BodyId, material: MassDensitySelection): void {
    this.manager.execute(
      commandFactories.setBodyMaterial({ bodyIds: [bodyId], material })
    );
  }
  of(bodyId: BodyId): MassDensitySelection | null {
    return bodyMaterialReader(this.document)(bodyId);
  }
  feature(bodyId: BodyId): FeatureNode {
    return listNodesByKind(this.document, 'feature').find(
      (node) => node.bodyId === bodyId
    )!;
  }
  mark(bodyId: BodyId, key: string): void {
    this.manager.execute(
      commandFactories.setNodeMetadata({
        nodeId: this.feature(bodyId).id,
        metadata: { [key]: true }
      })
    );
  }
}

describe('body materials on the document', () => {
  it('are absent until one is set, and a document without them is unchanged', () => {
    const part = new Part();
    const box = part.box();
    expect('bodyMaterials' in part.document).toBe(false);
    expect(part.of(box)).toBeNull();
    // Clearing what was never set is no edit at all.
    expect(
      setBodyMaterial(part.document, { bodyIds: [box], material: NONE })
    ).toBe(part.document);
    const saved = JSON.parse(JSON.stringify(part.document)) as ProjectDocument;
    const older = { ...saved, schemaVersion: 175 as never };
    expect(assertStorableDocument(older)).toEqual({
      ...normalizeDocument(older)
    });
    expect('bodyMaterials' in normalizeDocument(older)).toBe(false);
    expect(normalizeDocument(older).nodes).toEqual(saved.nodes);
  });

  it('change nothing the model is built from', () => {
    const part = new Part();
    const box = part.box();
    const before = part.document;
    const after = setBodyMaterial(before, { bodyIds: [box], material: STEEL });
    expect(after.bodyMaterials).toEqual({ [box]: STEEL });
    const { bodyMaterials: _set, version, ...rest } = after;
    const { version: was, ...original } = before;
    expect(version).toBe(was + 1);
    expect(rest).toEqual(original);
    expect(
      setBodyMaterial(after, { bodyIds: [box], material: { ...STEEL } })
    ).toBe(after);
  });

  it('refuse a body, preset or density that is not one', () => {
    const part = new Part();
    const box = part.box();
    for (const material of [
      { kind: 'preset', presetId: 'unobtainium' },
      { kind: 'custom', densityKgPerM3: -1 },
      { kind: 'custom', densityKgPerM3: 1200, extra: 1 },
      {},
      null
    ])
      expect(() =>
        setBodyMaterial(part.document, {
          bodyIds: [box],
          material: material as MassDensitySelection
        })
      ).toThrow(/material/);
    expect(() =>
      setBodyMaterial(part.document, {
        bodyIds: ['body_gone' as BodyId],
        material: STEEL
      })
    ).toThrow(/not in this project/);
    expect(() =>
      setBodyMaterial(part.document, { bodyIds: [], material: STEEL })
    ).toThrow(/names no body/);
    expect(bodyMaterialsError({ [box]: CUSTOM })).toBeNull();
    expect(
      bodyMaterialsError(JSON.parse('{"__proto__":{"kind":"unit"}}'))
    ).not.toBeNull();
  });

  it('are stored whole, and refused below schema v176 wherever they are held', () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(176);
    const part = new Part();
    const box = part.box();
    part.set(box, CUSTOM);
    const document = JSON.parse(
      JSON.stringify(part.document)
    ) as ProjectDocument;
    expect(assertStorableDocument(document).bodyMaterials).toEqual({
      [box]: CUSTOM
    });
    for (const bad of [[], 'steel', null, { [box]: { kind: 'lead' } }])
      expect(() =>
        assertStorableDocument({ ...document, bodyMaterials: bad })
      ).toThrow(/bodyMaterials/);
    const v175 = (value: ProjectDocument) => () =>
      normalizeDocument({ ...value, schemaVersion: 175 as never });
    const refused = /Body materials require project schema v176/;
    expect(v175(document)).toThrow(refused);
    const { bodyMaterials: _set, ...cleared } = document;
    // Held by undo history and the log alone, then by the log alone.
    expect(v175(cleared)).toThrow(refused);
    const { editHistory: _history, ...logged } = cleared;
    expect(v175(logged)).toThrow(refused);
    const log = structuredClone(logged.commandLog);
    (log.at(-1)!.payload as { material: unknown }).material = { kind: 'lead' };
    expect(() => normalizeDocument({ ...logged, commandLog: log })).toThrow(
      /bodyMaterial\.set command is malformed/
    );
  });

  it('are one undoable, replayable, geometry-free step', () => {
    const part = new Part();
    const box = part.box();
    const built = part.document.commandLog;
    part.set(box, STEEL);
    const { manager } = part;
    expect(manager.document.commandLog).toHaveLength(built.length + 1);
    expect(manager.undoLabel).toMatch(/Steel/);
    expect(isGeometryFreeCommandKind('bodyMaterial.set')).toBe(true);
    expect(manager.undoIsGeometryFree).toBe(true);
    const replayed = replayCommands(blank(), manager.document.commandLog);
    expect(replayed.bodyMaterials).toEqual({ [box]: STEEL });
    manager.undo();
    expect(manager.document.bodyMaterials).toBeUndefined();
    expect(manager.redoIsGeometryFree).toBe(true);
    manager.redo();
    expect(part.of(box)).toEqual(STEEL);
    // A stored undo step that restores something else is refused.
    const history = structuredClone(manager.document.editHistory!);
    expect(isDocumentHistory(history, manager.document.projectId)).toBe(true);
    const change = history.entries
      .at(-1)!
      .changes.find((entry) => entry.field === 'bodyMaterials')!;
    (change as { after: unknown }).after = { [box]: 'steel' };
    expect(isDocumentHistory(history, manager.document.projectId)).toBe(false);
  });

  it('never rebuild geometry: the build is read from the cache', async () => {
    const part = new Part();
    const box = part.box();
    const key = geometryContentKey(part.document);
    const cache = new ExactRebuildCache<ProjectDocument['derived']>({
      maxEntries: 4,
      maxBytes: 1_000_000,
      maxInFlight: 2,
      sizeOf: () => 1
    });
    const load = vi.fn(() =>
      Promise.resolve(structuredClone(part.document.derived))
    );
    await cache.get(key, load);
    part.set(box, STEEL);
    expect(geometryContentKey(part.document)).toBe(key);
    await cache.get(geometryContentKey(part.document), load);
    part.set(box, NONE);
    await cache.get(geometryContentKey(part.document), load);
    part.manager.undo();
    await cache.get(geometryContentKey(part.document), load);
    expect(load).toHaveBeenCalledTimes(1);
    // The key does move for an edit that changes the model.
    part.box('Second');
    expect(geometryContentKey(part.document)).not.toBe(key);
  });
});

describe('a material follows its part', () => {
  it('through the steps that remake it, undo, redo and suppression', () => {
    const part = new Part();
    const box = part.box();
    part.set(box, STEEL);
    const rounded = part.fillet(box);
    part.manager.execute(
      commandFactories.patternBody({
        name: 'Row',
        targetBodyId: rounded,
        patternKind: 'linear',
        axis: 'x',
        count: 3,
        spacing: 20
      })
    );
    const row = part.document.bodyOrder.at(-1)!;
    expect(part.of(rounded)).toEqual(STEEL);
    expect(part.of(row)).toEqual(STEEL);
    part.manager.undo();
    part.manager.undo();
    expect(part.of(box)).toEqual(STEEL);
    part.manager.redo();
    part.manager.redo();
    expect(part.of(row)).toEqual(STEEL);
    part.mark(rounded, FEATURE_SUPPRESSED_METADATA_KEY);
    expect([box, rounded, row].map((id) => part.of(id))).toEqual([
      STEEL,
      STEEL,
      STEEL
    ]);
  });

  it('back to its first body when it is chosen on a later one', () => {
    const part = new Part();
    const box = part.box();
    const rounded = part.fillet(box);
    const again = part.fillet(rounded, 'Round 2');
    part.set(again, BRASS);
    // One entry for the part, on the body no such step can take away.
    expect(part.document.bodyMaterials).toEqual({ [box]: BRASS });
    part.mark(again, FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY);
    expect(part.of(rounded)).toEqual(BRASS);
    part.manager.undo();
    part.manager.execute(
      commandFactories.deleteFeature({
        featureId: part.feature(again).featureId
      })
    );
    expect(part.of(rounded)).toEqual(BRASS);
    part.set(rounded, NONE);
    expect('bodyMaterials' in part.document).toBe(false);
  });

  it('over a reorder of the steps that remake it', () => {
    const part = new Part();
    const box = part.box();
    const other = part.box('Other');
    const rounded = part.fillet(box);
    part.set(rounded, STEEL);
    part.set(other, BRASS);
    part.manager.execute(
      commandFactories.moveFeature({
        featureId: part.feature(other).featureId,
        toIndex: 0
      })
    );
    expect(listFeaturesInOrder(part.document)[0]!.name).toBe('Other');
    expect(part.of(rounded)).toEqual(STEEL);
    expect(part.of(other)).toEqual(BRASS);
  });

  it('into a union from its first body, whose own operands keep theirs', () => {
    const part = new Part();
    const a = part.box('A');
    const b = part.box('B');
    part.set(a, STEEL);
    part.set(b, BRASS);
    const joined = part.combine([a, b]);
    expect(part.of(joined)).toEqual(STEEL);
    const rounded = part.fillet(joined);
    part.set(rounded, CUSTOM);
    expect(part.of(joined)).toEqual(CUSTOM);
    // Rolled back, both are what they were.
    expect(part.of(a)).toEqual(STEEL);
    expect(part.of(b)).toEqual(BRASS);
    // Cleared, it is made of nothing chosen, not of its first body again.
    part.set(rounded, NONE);
    expect(part.of(rounded)).toEqual(NONE);
    expect(part.of(a)).toEqual(STEEL);
  });

  it('takes nothing from a later operand, and a subtract keeps its target', () => {
    const part = new Part();
    const a = part.box('A');
    const b = part.box('B');
    part.set(b, BRASS);
    const joined = part.combine([a, b]);
    expect(part.of(joined)).toBeNull();
    part.manager.undo();
    const cut = part.combine([a, b], 'subtract');
    expect(part.of(cut)).toBeNull();
    part.set(cut, STEEL);
    // The same part as its target, and never the tool's.
    expect(part.of(a)).toEqual(STEEL);
    expect(part.of(b)).toEqual(BRASS);
  });

  it('into every piece of a split, each then free to have its own', () => {
    const part = new Part();
    const box = part.box();
    part.set(box, STEEL);
    part.manager.execute(
      commandFactories.splitBody({
        name: 'Split',
        targetBodyId: box,
        plane: { origin: { x: 5, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
      })
    );
    const pieces = part.document.bodyOrder.filter((id) => id !== box);
    expect(pieces).toHaveLength(2);
    expect(pieces.map((id) => part.of(id))).toEqual([STEEL, STEEL]);
    part.set(pieces[0]!, BRASS);
    expect(part.of(pieces[0]!)).toEqual(BRASS);
    expect(part.of(pieces[1]!)).toEqual(STEEL);
    expect(part.of(box)).toEqual(STEEL);
  });

  it('into a copy, which keeps it when the original changes', () => {
    const part = new Part();
    const box = part.box();
    const early = part.copy(box);
    expect(part.of(early)).toBeNull();
    part.set(box, STEEL);
    // A body beside it that had none still has none.
    expect(part.of(early) ?? NONE).toEqual(NONE);
    const late = part.copy(box);
    expect(part.of(late)).toEqual(STEEL);
    const rounded = part.fillet(box);
    part.set(rounded, BRASS);
    expect(part.of(late)).toEqual(STEEL);
    expect(part.of(early) ?? NONE).toEqual(NONE);
    part.set(late, CUSTOM);
    expect(part.of(rounded)).toEqual(BRASS);
  });

  it('beside a kept original without changing it', () => {
    const part = new Part();
    const a = part.box('A');
    const b = part.box('B');
    part.set(a, STEEL);
    const joined = part.combine([a, b], 'union', 'all');
    expect(part.of(joined)).toEqual(STEEL);
    part.set(a, BRASS);
    expect(part.of(joined)).toEqual(STEEL);
    part.set(joined, CUSTOM);
    expect(part.of(a)).toEqual(BRASS);
  });

  it('for several bodies in one step', () => {
    const part = new Part();
    const box = part.box();
    const copy = part.copy(box);
    part.manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [box, copy],
        material: STEEL
      })
    );
    expect([box, copy].map((id) => part.of(id))).toEqual([STEEL, STEEL]);
    part.manager.undo();
    expect(part.document.bodyMaterials).toBeUndefined();
  });
});

describe('a configuration row with a material', () => {
  function configured() {
    const part = new Part();
    const box = part.box();
    part.set(box, BRASS);
    const run = (
      command: Parameters<typeof part.manager.execute>[0]
    ): unknown => part.manager.execute(command);
    run(commandFactories.createConfigurations({ rowId: 'a', name: 'A' }));
    run(
      commandFactories.addConfigurationColumn({
        column: { kind: 'material' },
        material: STEEL
      })
    );
    run(commandFactories.addConfigurationRow({ rowId: 'b', name: 'B' }));
    run(
      commandFactories.setConfigurationCell({
        rowId: 'b',
        column: { kind: 'material' },
        value: CUSTOM
      })
    );
    return { part, box };
  }

  it('wins while the column is there, over an untouched own material', () => {
    const { part, box } = configured();
    expect(part.of(box)).toEqual(STEEL);
    expect(bodyMaterialReader(part.document, 'b')(box)).toEqual(CUSTOM);
    part.manager.execute(
      commandFactories.activateConfiguration({ rowId: 'b' })
    );
    expect(part.of(box)).toEqual(CUSTOM);
    expect(part.document.bodyMaterials).toEqual({ [box]: BRASS });
    part.manager.execute(
      commandFactories.deleteConfigurationColumn({
        column: { kind: 'material' }
      })
    );
    expect(part.of(box)).toEqual(BRASS);
  });

  it('gives a body written from a row that row’s material, and only that body', () => {
    const { part, box } = configured();
    const rounded = part.fillet(box);
    const row = { rowId: 'b', bodyId: rounded };
    expect(writtenBodyMaterial(part.document, rounded, row)).toEqual(CUSTOM);
    expect(writtenBodyMaterial(part.document, rounded, null)).toEqual(STEEL);
  });
});

describe('what a change may store', () => {
  /** One body under a chosen id, as a replayed command can name it. */
  function bodyNamed(bodyId: string): ProjectDocument {
    const manager = new CommandManager(blank());
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 },
        ids: { ...createBodyFeatureIds(), bodyId: toBodyId(bodyId) }
      })
    );
    return manager.document;
  }

  it('is held to the limits of the stored section', () => {
    for (const length of [128, 129]) {
      const bodyId = 'b'.repeat(length) as BodyId;
      const storable = bodyMaterialsError({ [bodyId]: STEEL }) === null;
      expect(storable).toBe(length === 128);
      const input = { bodyIds: [bodyId], material: STEEL };
      expect(bodyMaterialPayloadProblem(input) === null).toBe(storable);
      const set = () => setBodyMaterial(bodyNamed(bodyId), input);
      if (storable) expect(() => assertStorableDocument(set())).not.toThrow();
      else expect(set).toThrow(/names no body/);
    }
    for (const count of [MAX_BODY_MATERIALS, MAX_BODY_MATERIALS + 1]) {
      const bodyIds = Array.from(
        { length: count },
        (_, i) => `b${i}` as BodyId
      );
      const stored = Object.fromEntries(bodyIds.map((id) => [id, STEEL]));
      const storable = bodyMaterialsError(stored) === null;
      expect(storable).toBe(count === MAX_BODY_MATERIALS);
      expect(
        bodyMaterialPayloadProblem({ bodyIds, material: STEEL }) === null
      ).toBe(storable);
    }
  });

  it('is refused where the entry would go on a body the section cannot name', () => {
    const manager = new CommandManager(bodyNamed('b'.repeat(129)));
    const first = manager.document.bodyOrder[0]!;
    manager.execute(
      commandFactories.filletEdges({
        name: 'Round',
        targetBodyId: first,
        edgeHashes: [123],
        size: 1
      })
    );
    const rounded = manager.document.bodyOrder.at(-1)!;
    expect(() =>
      setBodyMaterial(manager.document, { bodyIds: [rounded], material: STEEL })
    ).toThrow(/names no body/);
  });
});

describe('the bill of materials', () => {
  /** An assembly of a box and its copy, each 1000 mm³. */
  function assembled() {
    const part = new Part();
    const box = part.box('Plate');
    const copy = part.copy(box);
    const document = () => {
      const next = addAssemblyComponents(part.document, {
        components: [box, copy].map((bodyId, index) => ({
          componentId: `c${index}`,
          name: `P${index + 1}`,
          bodyId,
          grounded: index === 0
        }))
      });
      for (const bodyId of [box, copy])
        next.derived.bodyRepresentations[bodyId] = {
          bodyId,
          name: 'Plate Body',
          volume: 1000,
          consumed: false
        } as never;
      return next;
    };
    return { part, box, copy, document };
  }

  it('is as it was while no part has a material', () => {
    const { document } = assembled();
    const csv = assemblyBomToCsv(deriveAssemblyBom(document()));
    expect(csv.split('\n')[0]).toBe(
      'item,quantity,part,instances,source_body,status'
    );
    expect(csv.split('\n')).toHaveLength(2);
  });

  it('weighs each part by its own material and lists unlike ones apart', () => {
    const { part, box, copy, document } = assembled();
    part.manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [box, copy],
        material: STEEL
      })
    );
    // Two of 1000 mm³ at 7850 kg/m³.
    expect(assemblyBomToCsv(deriveAssemblyBom(document())).split('\n')).toEqual(
      [
        'item,quantity,part,instances,source_body,status,material,total_mass_kg',
        `1,2,Plate Body,P1; P2,${box},ready,Steel,0.0157`
      ]
    );
    part.set(copy, CUSTOM);
    // Two unlike parts of one name say which each is.
    part.manager.execute(
      commandFactories.renameNode({
        nodeId: listNodesByKind(part.document, 'body').find(
          (node) => node.bodyId === copy
        )!.id,
        name: 'Plate Body'
      })
    );
    const { rows } = deriveAssemblyBom(document());
    expect(rows.map((row) => row.quantity)).toEqual([1, 1]);
    expect(rows.map((row) => row.name)).toEqual([
      'Plate Body (Steel)',
      'Plate Body (1200 kg/m³)'
    ]);
    expect(rows[1]!.totalMassKg).toBeCloseTo(0.0012, 12);
  });

  it('gives no mass for a body without an exact volume', () => {
    const { part, box, document } = assembled();
    part.set(box, STEEL);
    const next = document();
    Object.assign(next.derived.bodyRepresentations[box]!, {
      analysis: 'pending'
    });
    const [row] = deriveAssemblyBom(next).rows;
    expect(row!.totalMassKg).toBeNull();
    expect(assemblyBomToCsv(deriveAssemblyBom(next))).toMatch(/,Steel,\n/);
  });

  it('lists one material on one line however its fields are ordered', () => {
    const { part, box, copy, document } = assembled();
    part.set(box, STEEL);
    part.set(copy, STEEL);
    const next = document();
    next.bodyMaterials = {
      [box]: { kind: 'preset', presetId: 'steel' },
      [copy]: { presetId: 'steel', kind: 'preset' }
    };
    const { rows } = deriveAssemblyBom(next);
    expect(rows.map((row) => row.quantity)).toEqual([2]);
    expect(rows[0]!.name).not.toContain('Steel');
    // Setting what is already set stays no change at all.
    expect(setBodyMaterial(next, { bodyIds: [copy], material: STEEL })).toBe(
      next
    );
  });

  it('takes a pinned part’s material from its row, not from its kept build', () => {
    const { part, box, document } = assembled();
    part.set(box, STEEL);
    const live = document();
    // The row's build was made before the material was set.
    const built = structuredClone(live);
    delete built.bodyMaterials;
    const [row] = deriveAssemblyBom(
      live,
      undefined,
      new Map([
        ['c0', { rowId: 'r', rowName: 'Row', bodyId: box, document: built }]
      ])
    ).rows;
    expect(row!.material).toEqual(STEEL);
    expect(row!.totalMassKg).toBeCloseTo(0.00785, 12);
  });
});

describe('materials outside the project', () => {
  it('are named once in a save-state comparison', () => {
    const part = new Part();
    const box = part.box();
    const rounded = part.fillet(box);
    const before = part.document;
    part.set(rounded, STEEL);
    const diff = diffSaveStates(before, part.document);
    expect(diff.identical).toBe(false);
    expect(diff.bodies.changed).toEqual([
      expect.objectContaining({
        id: box,
        changes: ['material changed from unit density to Steel · 7850 kg/m³']
      })
    ]);
  });

  it('go with both kinds of link without history', () => {
    const part = new Part();
    const box = part.box();
    part.set(box, STEEL);
    const recipe = tweakableShareDocument(part.document);
    expect(recipe.bodyMaterials).toEqual({ [box]: STEEL });
    expect(tweakableShareDocumentProblem(recipe)).toBeNull();
    const frozen = frozenShareDocument(part.document, [
      {
        name: 'Box',
        stepText: 'ISO-10303-21;',
        color: null,
        opacity: null,
        material: STEEL
      },
      { name: 'Bare', stepText: 'ISO-10303-21;', color: null, opacity: null }
    ]);
    expect(Object.values(frozen.bodyMaterials ?? {})).toEqual([STEEL]);
    expect(frozenShareDocumentProblem(frozen)).toBeNull();
    expect(assertStorableDocument(frozen).bodyMaterials).toEqual(
      frozen.bodyMaterials
    );
    expect(
      frozenShareDocumentProblem({
        ...frozen,
        bodyMaterials: { [box]: STEEL }
      })
    ).toMatch(/does not hold/);
    expect(findFeature(frozen, frozen.featureOrder[0]!)).toBeDefined();
  });
});
