import { describe, expect, it } from 'vitest';
import {
  addAssemblyComponents,
  assemblyBomToCsv,
  assertStorableDocument,
  bodyMaterialReader,
  createProjectDocument,
  deriveAssemblyBom,
  diffSaveStates,
  frozenShareDocument,
  frozenShareDocumentProblem,
  listNodesByKind,
  normalizeDocument,
  setBodyMaterial
} from '@openzcad/document-core';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  MATERIAL_DENSITY_PRESETS,
  MATERIAL_PRESET_PROPERTIES,
  MATERIAL_PROPERTY_NAMES,
  MAX_MATERIAL_SOURCE_LENGTH,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  isMaterialPropertyValue,
  massDensityKey,
  massDensitySelectionError,
  materialProperties,
  materialPropertyDisplay,
  materialPropertyRange,
  materialPropertyText,
  normalizeMassDensitySelection,
  sameMassDensitySelection,
  solverMaterial,
  toUserId,
  type MassDensitySelection,
  type MaterialProperties,
  type ProjectDocument
} from '@openzcad/shared';
import { geometryContentKey } from '../apps/web/src/worker/exactRebuildCache';

/**
 * L16 material data (schema v177): stiffness, strength and thermal values on
 * the material the document holds for each body, each with its source.
 */

const PROPERTIES: MaterialProperties = {
  youngsModulusMPa: { value: 71_700, source: 'Supplier data sheet' },
  poissonsRatio: { value: 0.33 },
  yieldStrengthMPa: { value: 503, source: 'Supplier data sheet' }
};
const ALLOY: MassDensitySelection = {
  kind: 'custom',
  densityKgPerM3: 2810,
  properties: PROPERTIES
};
const PLAIN: MassDensitySelection = { kind: 'custom', densityKgPerM3: 2810 };
const STEEL: MassDensitySelection = { kind: 'preset', presetId: 'steel' };

const blank = () =>
  createProjectDocument('Strength', toUserId('user_strength'));

function withBox() {
  const manager = new CommandManager(blank());
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    })
  );
  return { manager, box: manager.document.bodyOrder[0]! };
}

describe('the presets’ values', () => {
  it('cover every preset, each value in range and with its source', () => {
    expect(Object.keys(MATERIAL_PRESET_PROPERTIES).sort()).toEqual(
      MATERIAL_DENSITY_PRESETS.map((preset) => preset.id).sort()
    );
    for (const { properties } of Object.values(MATERIAL_PRESET_PROPERTIES))
      for (const [name, entry] of Object.entries(properties)) {
        expect(
          isMaterialPropertyValue(name as keyof MaterialProperties, entry.value)
        ).toBe(true);
        expect(entry.source!.length).toBeGreaterThan(0);
        expect(entry.source!.length).toBeLessThanOrEqual(
          MAX_MATERIAL_SOURCE_LENGTH
        );
      }
  });

  it('are enough for a solve, but for oak, which has no single value', () => {
    for (const { id } of MATERIAL_DENSITY_PRESETS) {
      const result = solverMaterial({ kind: 'preset', presetId: id });
      if (id !== 'oak') {
        expect(result.ok, id).toBe(true);
        continue;
      }
      expect(result).toMatchObject({
        ok: false,
        missing: ['youngsModulusMPa', 'poissonsRatio', 'yieldStrengthMPa']
      });
    }
    expect(solverMaterial(STEEL)).toEqual({
      ok: true,
      material: {
        youngsModulusMPa: 200_000,
        poissonsRatio: 0.29,
        yieldStrengthMPa: 250
      }
    });
  });

  it('can each be taken into a custom material as they are', () => {
    for (const { id, densityKgPerM3 } of MATERIAL_DENSITY_PRESETS) {
      const properties = materialProperties({ kind: 'preset', presetId: id });
      if (Object.keys(properties).length === 0) continue;
      expect(
        massDensitySelectionError({
          kind: 'custom',
          densityKgPerM3,
          properties
        })
      ).toBeNull();
    }
  });
});

describe('a missing value', () => {
  it('stops a solve and is named', () => {
    const without = (...names: (keyof MaterialProperties)[]) => {
      const properties = { ...PROPERTIES };
      for (const name of names) delete properties[name];
      return solverMaterial({ ...ALLOY, properties });
    };
    expect(without('yieldStrengthMPa')).toEqual({
      ok: false,
      missing: ['yieldStrengthMPa'],
      message: 'The material has no yield strength.'
    });
    expect(without('youngsModulusMPa', 'poissonsRatio')).toMatchObject({
      message: "The material has no stiffness or Poisson's ratio."
    });
    expect(solverMaterial(PLAIN)).toMatchObject({
      message:
        "The material has no stiffness, Poisson's ratio or yield strength."
    });
    for (const none of [null, { kind: 'unit' } as const])
      expect(solverMaterial(none)).toMatchObject({
        ok: false,
        message: 'The body has no material.'
      });
    // A stress study does not need the thermal values.
    expect(solverMaterial(ALLOY).ok).toBe(true);
  });
});

describe('stored values', () => {
  it('are refused unless they are exactly that', () => {
    expect(massDensitySelectionError(ALLOY)).toBeNull();
    expect(normalizeMassDensitySelection(ALLOY)).toEqual(ALLOY);
    const bad: unknown[] = [
      {},
      [],
      null,
      undefined,
      { youngsModulusMPa: 71_700 },
      { youngsModulusMPa: {} },
      { youngsModulusMPa: { value: '71700' } },
      { youngsModulusMPa: { value: 0 } },
      { youngsModulusMPa: { value: 200e9 } },
      { youngsModulusMPa: { value: Number.NaN } },
      { poissonsRatio: { value: 0.5 } },
      { poissonsRatio: { value: -0.1 } },
      { yieldStrengthMPa: { value: 250e6 } },
      { thermalExpansionPerK: { value: 11.7 } },
      { yieldStrengthMPa: { value: 250, source: '' } },
      { yieldStrengthMPa: { value: 250, source: ' padded ' } },
      { yieldStrengthMPa: { value: 250, source: undefined } },
      { yieldStrengthMPa: { value: 250, source: 'x'.repeat(201) } },
      { yieldStrengthMPa: { value: 250, unit: 'psi' } },
      { hardness: { value: 5 } },
      JSON.parse('{"__proto__": {"value": 5}}')
    ];
    for (const properties of bad)
      expect(
        massDensitySelectionError({ ...PLAIN, properties }),
        JSON.stringify(properties)
      ).toMatch(/does not know/);
    // Only a custom material holds its own.
    expect(
      massDensitySelectionError({ ...STEEL, properties: PROPERTIES })
    ).toMatch(/does not know/);
    expect(
      massDensitySelectionError({
        ...PLAIN,
        properties: { thermalExpansionPerK: { value: -1e-6 } }
      })
    ).toBeNull();
  });

  it('tell materials apart, and a new source is a change', () => {
    const resourced: MassDensitySelection = {
      ...ALLOY,
      properties: { ...PROPERTIES, poissonsRatio: { value: 0.33, source: 'X' } }
    };
    expect(massDensityKey(ALLOY)).not.toBe(massDensityKey(PLAIN));
    expect(massDensityKey(resourced)).toBe(massDensityKey(ALLOY));
    expect(sameMassDensitySelection(resourced, ALLOY)).toBe(false);
    const { youngsModulusMPa, ...others } = PROPERTIES;
    expect(
      sameMassDensitySelection(
        { ...PLAIN, properties: { ...others, youngsModulusMPa } },
        ALLOY
      )
    ).toBe(true);
  });
});

describe('values on the document', () => {
  it('save, undo, redo and replay whole', () => {
    const { manager, box } = withBox();
    manager.execute(
      commandFactories.setBodyMaterial({ bodyIds: [box], material: ALLOY })
    );
    const saved = JSON.parse(
      JSON.stringify(manager.document)
    ) as ProjectDocument;
    expect(assertStorableDocument(saved).bodyMaterials).toEqual({
      [box]: ALLOY
    });
    expect(
      replayCommands(blank(), manager.document.commandLog).bodyMaterials
    ).toEqual({ [box]: ALLOY });
    // The same again is no edit; another source alone is one.
    expect(
      setBodyMaterial(manager.document, { bodyIds: [box], material: ALLOY })
    ).toBe(manager.document);
    manager.execute(
      commandFactories.setBodyMaterial({
        bodyIds: [box],
        material: {
          ...ALLOY,
          properties: {
            ...PROPERTIES,
            yieldStrengthMPa: { value: 503, source: 'Test report' }
          }
        }
      })
    );
    const source = () => {
      const material = bodyMaterialReader(manager.document)(box)!;
      return materialProperties(material).yieldStrengthMPa?.source;
    };
    expect(source()).toBe('Test report');
    manager.undo();
    expect(source()).toBe('Supplier data sheet');
    manager.redo();
    expect(source()).toBe('Test report');
  });

  it('do not share their objects with the command that set them', () => {
    const { manager, box } = withBox();
    const material = structuredClone(ALLOY);
    const document = setBodyMaterial(manager.document, {
      bodyIds: [box],
      material
    });
    (
      material as { properties: MaterialProperties }
    ).properties.yieldStrengthMPa!.value = 1;
    expect(document.bodyMaterials).toEqual({ [box]: ALLOY });
  });

  it('are refused below schema v177 wherever they are held', () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(177);
    const v176 = (value: ProjectDocument) => () =>
      normalizeDocument({
        ...structuredClone(value),
        schemaVersion: 176 as never
      });
    const refused = /Material strength values require project schema v177/;
    const { manager, box } = withBox();
    manager.execute(
      commandFactories.setBodyMaterial({ bodyIds: [box], material: PLAIN })
    );
    // A density alone is as it was.
    expect(v176(manager.document)).not.toThrow();
    manager.execute(
      commandFactories.setBodyMaterial({ bodyIds: [box], material: ALLOY })
    );
    const held = manager.document;
    expect(v176(held)).toThrow(refused);
    const cleared = { ...held, bodyMaterials: { [box]: PLAIN } };
    // Held by undo history and the log, then by the log alone.
    expect(v176(cleared)).toThrow(refused);
    const { editHistory: _history, ...logged } = cleared;
    expect(v176(logged)).toThrow(refused);
    // By undo history alone, after the command was undone.
    manager.undo();
    expect(manager.document.bodyMaterials).toEqual({ [box]: PLAIN });
    expect(v176(manager.document)).toThrow(refused);
    expect(() =>
      setBodyMaterial(
        { ...cleared, schemaVersion: 176 as never },
        { bodyIds: [box], material: ALLOY }
      )
    ).toThrow(refused);
  });

  it('are refused below schema v177 in a configuration row', () => {
    const { manager, box } = withBox();
    const column = { kind: 'material' } as const;
    manager.execute(
      commandFactories.createConfigurations({ rowId: 'a', name: 'A' })
    );
    manager.execute(
      commandFactories.addConfigurationColumn({ column, material: PLAIN })
    );
    manager.execute(
      commandFactories.setConfigurationCell({
        rowId: 'a',
        column,
        value: ALLOY
      })
    );
    // The row replaces the body's own while it is active.
    expect(bodyMaterialReader(manager.document)(box)).toEqual(ALLOY);
    const refused = /Material strength values require project schema v177/;
    const v176 = (value: ProjectDocument) => () =>
      normalizeDocument({
        ...structuredClone(value),
        schemaVersion: 176 as never
      });
    expect(v176(manager.document)).toThrow(refused);
    const set = structuredClone(manager.document.configurations!);
    set.rows[0]!.material = PLAIN;
    const {
      editHistory: _history,
      commandLog,
      ...rest
    } = { ...manager.document, configurations: set };
    expect(v176({ ...rest, commandLog })).toThrow(refused);
    expect(
      v176({ ...rest, commandLog: commandLog.slice(0, -1) })
    ).not.toThrow();
  });

  it('are refused malformed in a configuration command, which would replay as no material', () => {
    const { manager } = withBox();
    const column = { kind: 'material' } as const;
    manager.execute(
      commandFactories.createConfigurations({ rowId: 'a', name: 'A' })
    );
    manager.execute(
      commandFactories.addConfigurationColumn({ column, material: PLAIN })
    );
    manager.execute(
      commandFactories.setConfigurationCell({
        rowId: 'a',
        column,
        value: PLAIN
      })
    );
    const { editHistory: _history, ...document } = manager.document;
    for (const unknown of [
      { ...PLAIN, properties: { hardness: { value: 1 } } },
      // Values belong to a custom material only; replay would drop these.
      { ...STEEL, properties: PROPERTIES },
      { kind: 'unit', properties: PROPERTIES }
    ] as never[]) {
      for (const [kind, key] of [
        ['configuration.column.add', 'material'],
        ['configuration.cell.set', 'value']
      ]) {
        const commandLog = structuredClone(document.commandLog);
        const command = commandLog.find((entry) => entry.kind === kind)!;
        (command.payload as Record<string, unknown>)[key!] = unknown;
        expect(() => normalizeDocument({ ...document, commandLog })).toThrow(
          /has a material this version does not know/
        );
        expect(() =>
          normalizeDocument({
            ...document,
            commandLog,
            schemaVersion: 176 as never
          })
        ).toThrow(/require project schema v177/);
      }
      expect(() =>
        manager.execute(
          commandFactories.setConfigurationCell({
            rowId: 'a',
            column,
            value: unknown
          })
        )
      ).toThrow(/does not know/);
    }
    expect(manager.document.configurations!.rows[0]!.material).toEqual(PLAIN);
  });

  it('leave the geometry key as it was, on a body and in a configuration row', () => {
    const { manager, box } = withBox();
    const column = { kind: 'material' } as const;
    manager.execute(
      commandFactories.createConfigurations({ rowId: 'a', name: 'A' })
    );
    const key = geometryContentKey(manager.document);
    manager.execute(
      commandFactories.setBodyMaterial({ bodyIds: [box], material: ALLOY })
    );
    manager.execute(
      commandFactories.addConfigurationColumn({ column, material: PLAIN })
    );
    manager.execute(
      commandFactories.setConfigurationCell({
        rowId: 'a',
        column,
        value: ALLOY
      })
    );
    expect(geometryContentKey(manager.document)).toBe(key);
    manager.execute(
      commandFactories.addConfigurationColumn({
        column: { kind: 'body', bodyId: box }
      })
    );
    expect(geometryContentKey(manager.document)).not.toBe(key);
  });

  it('are named in a save-state comparison of a configuration row', () => {
    const { manager } = withBox();
    const column = { kind: 'material' } as const;
    const set = (rowId: string, value: MassDensitySelection) =>
      manager.execute(
        commandFactories.setConfigurationCell({ rowId, column, value })
      );
    const bare = manager.document;
    manager.execute(
      commandFactories.createConfigurations({ rowId: 'a', name: 'A' })
    );
    manager.execute(
      commandFactories.addConfigurationColumn({ column, material: ALLOY })
    );
    manager.execute(
      commandFactories.addConfigurationRow({ rowId: 'b', name: 'B' })
    );
    const before = manager.document;
    expect(diffSaveStates(before, before).identical).toBe(true);
    set('a', {
      ...ALLOY,
      properties: { ...PROPERTIES, yieldStrengthMPa: { value: 355 } }
    });
    set('b', STEEL);
    const diff = diffSaveStates(before, manager.document);
    expect(diff.identical).toBe(false);
    expect(diff.configurations.changed).toEqual([
      { id: 'a', name: 'A', changes: ['material strength values changed'] },
      {
        id: 'b',
        name: 'B',
        changes: [
          'material changed from Custom · 2810 kg/m³ to Steel · 7850 kg/m³'
        ]
      }
    ]);
    expect(diffSaveStates(bare, before).configurations.added).toEqual([
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' }
    ]);
    manager.execute(commandFactories.activateConfiguration({ rowId: 'b' }));
    expect(
      diffSaveStates(before, manager.document).configurations.changed[1]
    ).toMatchObject({ changes: ['made active', expect.any(String)] });
  });

  it('show in a save-state comparison when a material column replaces each body’s own', () => {
    const { manager, box } = withBox();
    const column = { kind: 'material' } as const;
    manager.execute(
      commandFactories.setBodyMaterial({ bodyIds: [box], material: STEEL })
    );
    manager.execute(
      commandFactories.createConfigurations({ rowId: 'a', name: 'A' })
    );
    const before = manager.document;
    manager.execute(commandFactories.addConfigurationColumn({ column }));
    expect(bodyMaterialReader(before)(box)).toEqual(STEEL);
    expect(bodyMaterialReader(manager.document)(box)).toEqual({ kind: 'unit' });
    const added = diffSaveStates(before, manager.document);
    expect(added.identical).toBe(false);
    expect(added.configurations.changed).toEqual([
      {
        id: 'a',
        name: 'A',
        changes: ['material changed from each body’s own to unit density']
      }
    ]);
    const removed = diffSaveStates(manager.document, before);
    expect(removed.identical).toBe(false);
    expect(removed.configurations.changed[0]!.changes).toEqual([
      'material changed from unit density to each body’s own'
    ]);
  });

  it('are named in a save-state comparison, where the density stays', () => {
    const { manager, box } = withBox();
    manager.execute(
      commandFactories.setBodyMaterial({ bodyIds: [box], material: PLAIN })
    );
    const before = manager.document;
    manager.execute(
      commandFactories.setBodyMaterial({ bodyIds: [box], material: ALLOY })
    );
    expect(diffSaveStates(before, manager.document).bodies.changed).toEqual([
      expect.objectContaining({
        id: box,
        changes: ['material strength values changed']
      })
    ]);
  });

  it('go with a link without history', () => {
    const { manager } = withBox();
    const frozen = frozenShareDocument(manager.document, [
      {
        name: 'Box',
        stepText: 'ISO-10303-21;',
        color: null,
        opacity: null,
        material: ALLOY
      }
    ]);
    expect(Object.values(frozen.bodyMaterials ?? {})).toEqual([ALLOY]);
    expect(frozenShareDocumentProblem(frozen)).toBeNull();
  });

  it('list parts of one density but other strength apart, by what differs', () => {
    const { manager, box } = withBox();
    manager.execute(
      commandFactories.transformBody({
        name: 'Copy',
        targetBodyId: box,
        translation: { x: 20, y: 0, z: 0 },
        copy: true
      })
    );
    const copy = manager.document.bodyOrder.at(-1)!;
    for (const [bodyId, material] of [
      [box, PLAIN],
      [copy, ALLOY]
    ] as const)
      manager.execute(
        commandFactories.setBodyMaterial({ bodyIds: [bodyId], material })
      );
    manager.execute(
      commandFactories.renameNode({
        nodeId: listNodesByKind(manager.document, 'body').find(
          (node) => node.bodyId === copy
        )!.id,
        name: 'Box Body'
      })
    );
    const document = addAssemblyComponents(manager.document, {
      components: [box, copy].map((bodyId, index) => ({
        componentId: `c${index}`,
        name: `P${index + 1}`,
        bodyId,
        grounded: index === 0
      }))
    });
    for (const bodyId of [box, copy])
      document.derived.bodyRepresentations[bodyId] = {
        bodyId,
        name: 'Plate',
        volume: 1000,
        consumed: false
      } as never;
    const bom = deriveAssemblyBom(document);
    expect(bom.rows.map((row) => row.name)).toEqual([
      'Box Body (2810 kg/m³)',
      "Box Body (2810 kg/m³, stiffness 71.7 GPa, Poisson's ratio 0.33, yield strength 503 MPa)"
    ]);
    // The material column stays short.
    expect(assemblyBomToCsv(bom).match(/,2810 kg\/m³,/g)).toHaveLength(2);
  });
});

describe('units', () => {
  it('follow the shown length unit for stiffness and strength alone', () => {
    // 36 ksi and 29,000 ksi are how A36 steel is known in inches.
    expect(materialPropertyText('yieldStrengthMPa', 250, 'inch')).toBe(
      '36.2594'
    );
    const { toStored, toShown } = materialPropertyDisplay(
      'yieldStrengthMPa',
      'inch'
    );
    expect(toStored(1)).toBeCloseTo(6.894757293, 9);
    expect(toShown(toStored(36))).toBeCloseTo(36, 12);
    for (const units of ['mm', 'cm', 'm'] as const) {
      expect(materialPropertyText('youngsModulusMPa', 200_000, units)).toBe(
        '200'
      );
      expect(materialPropertyText('yieldStrengthMPa', 250, units)).toBe('250');
    }
    for (const name of [
      'poissonsRatio',
      'thermalExpansionPerK',
      'thermalConductivityWPerMK'
    ] as const)
      expect(materialPropertyDisplay(name, 'inch').unit).toBe(
        materialPropertyDisplay(name, 'mm').unit
      );
  });

  it('store a typed expansion exactly, and say what range is taken', () => {
    const expansion = materialPropertyDisplay('thermalExpansionPerK', 'mm');
    for (const [typed, stored] of [
      [11.7, 11.7e-6],
      [23.6, 23.6e-6],
      [95, 95e-6]
    ] as const) {
      expect(expansion.toStored(typed)).toBe(stored);
      expect(materialPropertyText('thermalExpansionPerK', stored, 'mm')).toBe(
        String(typed)
      );
    }
    expect(
      MATERIAL_PROPERTY_NAMES.map((name) => materialPropertyRange(name, 'mm'))
    ).toEqual([
      'above 0 and at most 10000 GPa',
      'from 0 to below 0.5',
      'above 0 and at most 100000 MPa',
      'from -1000 to 1000 µm/(m·K)',
      'above 0 and at most 100000 W/(m·K)'
    ]);
  });
});
