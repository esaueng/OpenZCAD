import {
  describeMassDensitySelection,
  sameMassDensitySelection,
  FEATURE_SUPPRESSED_METADATA_KEY,
  UNIT_MASS_DENSITY_SELECTION,
  type ConfigurationRow,
  type DocumentNode,
  type MassDensitySelection,
  type ProjectDocument,
  type SerializedCommand,
  type UnitSystem
} from '@openzcad/shared';
import { UNITS_CONVERT_SCHEMA_VERSION } from './document-content-schema';
import { bodyMaterialReader } from './body-materials';
import { normalizeDocument } from './index';
import {
  UNITS_CONVERT_COMMAND_KIND,
  runUnitsConversion,
  unitsConvertValueCount,
  type UnitsConvertInput
} from './units-convert-command';

/**
 * L03: what changed between two save states, in the terms the model is
 * edited in — features, sketches, parameters, bodies and drawing sheets —
 * rather than as a text diff of the stored document.
 *
 * Pure and local: it reads two decrypted documents in the browser and sends
 * nothing anywhere, so it is as safe on an encrypted project as opening
 * either save (ADR-024). It compares canonical content only: save points,
 * revisions, the command log, undo history and derived meshes are the record
 * of how a model got somewhere, not part of what it is.
 */

export interface SaveStateDiffItem {
  id: string;
  name: string;
}

export interface SaveStateChangedItem extends SaveStateDiffItem {
  /** Short phrases: "renamed from “Pad”", "suppressed", "edited". */
  changes: string[];
}

export interface SaveStateDiffGroup {
  added: SaveStateDiffItem[];
  removed: SaveStateDiffItem[];
  changed: SaveStateChangedItem[];
}

export interface SaveStateParameterChange {
  name: string;
  before: string | null;
  after: string | null;
  /**
   * Its other settings changed — what it measures, the bodies a toggle
   * shows, its description or exposure — whether or not its expression did.
   */
  settingsChanged?: boolean;
}

export interface SaveStateDiff {
  features: SaveStateDiffGroup & {
    /** The features both have now run in a different order. */
    reordered: boolean;
  };
  sketches: SaveStateDiffGroup;
  bodies: SaveStateDiffGroup;
  /** Added, removed or re-expressed parameters, by name. */
  parameters: SaveStateParameterChange[];
  drawingSheets: SaveStateDiffGroup;
  /** F06: the configuration table's rows. */
  configurations: SaveStateDiffGroup;
  /** L16: the simulation studies. */
  studies: SaveStateDiffGroup;
  /**
   * Project-level fields: its name and units. A recorded stored-unit
   * conversion is reported as {@link unitConversion} instead of a units row.
   */
  properties: { field: 'name' | 'units'; before: string; after: string }[];
  /**
   * I03: the later state converted the earlier one's stored units with a
   * recorded `units.convert`. Every value it scaled is compared as scaled,
   * so this one summary stands for them instead of a row per value.
   */
  unitConversion?: { from: UnitSystem; to: UnitSystem; values: number };
  /** Nothing in the model differs. */
  identical: boolean;
}

/** JSON with object keys sorted, so equal values compare equal. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : inner
  );
}

/** A node as the model reads it: without bookkeeping that every save moves. */
function modelContent(node: DocumentNode): unknown {
  const { revisionId: _revision, name: _name, metadata, ...rest } = node;
  const { [FEATURE_SUPPRESSED_METADATA_KEY]: _suppressed, ...kept } =
    metadata ?? {};
  return { ...rest, metadata: kept };
}

function suppressed(node: DocumentNode): boolean {
  return node.metadata?.[FEATURE_SUPPRESSED_METADATA_KEY] === true;
}

function nodesOfKind<K extends DocumentNode['kind']>(
  document: ProjectDocument,
  kind: K,
  order: readonly string[] | null
): Extract<DocumentNode, { kind: K }>[] {
  const all = Object.values(document.nodes).filter(
    (node): node is Extract<DocumentNode, { kind: K }> => node.kind === kind
  );
  if (!order) return all;
  const rank = new Map(order.map((id, index) => [id, index]));
  return all.sort(
    (left, right) =>
      (rank.get(idOf(left)) ?? Infinity) - (rank.get(idOf(right)) ?? Infinity)
  );
}

function idOf(node: DocumentNode): string {
  switch (node.kind) {
    case 'feature':
      return node.featureId;
    case 'sketch':
      return node.sketchId;
    case 'body':
      return node.bodyId;
    case 'parameter':
      return node.parameterId;
    default:
      return node.id;
  }
}

/** The sketch with its objects, which live in nodes of their own. */
function sketchContent(
  document: ProjectDocument,
  node: Extract<DocumentNode, { kind: 'sketch' }>
): string {
  return stable({
    sketch: modelContent(node),
    objects: node.objectIds.map((id) => {
      const object = document.nodes[id];
      return object ? modelContent(object) : null;
    })
  });
}

function group<T extends DocumentNode>(
  before: readonly T[],
  after: readonly T[],
  content: (node: T, side: 'before' | 'after') => string,
  extra?: (previous: T, next: T) => string[]
): SaveStateDiffGroup {
  const earlier = new Map(before.map((node) => [idOf(node), node]));
  const later = new Map(after.map((node) => [idOf(node), node]));
  const item = (node: T): SaveStateDiffItem => ({
    id: idOf(node),
    name: node.name
  });
  const changed: SaveStateChangedItem[] = [];
  for (const next of after) {
    const previous = earlier.get(idOf(next));
    if (!previous) continue;
    const changes: string[] = [];
    if (previous.name !== next.name)
      changes.push(`renamed from “${previous.name}”`);
    changes.push(...(extra?.(previous, next) ?? []));
    if (content(previous, 'before') !== content(next, 'after'))
      changes.push('edited');
    if (changes.length) changed.push({ ...item(next), changes });
  }
  return {
    added: after.filter((node) => !earlier.has(idOf(node))).map(item),
    removed: before.filter((node) => !later.has(idOf(node))).map(item),
    changed
  };
}

function commandLeaves(
  commands: readonly SerializedCommand[]
): SerializedCommand[] {
  return commands.flatMap((command) =>
    command.kind === 'transaction' && Array.isArray(command.payload)
      ? commandLeaves(command.payload as SerializedCommand[])
      : [command]
  );
}

/**
 * `before` with the stored-unit conversion `after` recorded applied to it,
 * when `after`'s log holds one from `before`'s unit to its own that applies
 * to `before` cleanly: the baseline the rest of the comparison reads, so a
 * scaled value is not an edit. The newest such command wins.
 *
 * A save state written before the project reached the command's schema
 * (a v153 checkpoint of a project converted on v154) is normalized first,
 * as opening it would, so the command applies to it.
 */
function convertedBaseline(
  before: ProjectDocument,
  after: ProjectDocument
): { document: ProjectDocument; values: number } | undefined {
  if (before.units === after.units) return undefined;
  let baseline = before;
  if (
    typeof before.schemaVersion === 'number' &&
    before.schemaVersion < UNITS_CONVERT_SCHEMA_VERSION
  )
    try {
      baseline = normalizeDocument(before);
    } catch {
      return undefined;
    }
  const conversions = commandLeaves(after.commandLog).filter(
    (command) => command.kind === UNITS_CONVERT_COMMAND_KIND
  );
  for (const command of conversions.reverse()) {
    const payload = command.payload as Partial<UnitsConvertInput> | undefined;
    if (payload?.from !== before.units || payload.to !== after.units) continue;
    try {
      const result = runUnitsConversion(baseline, payload as UnitsConvertInput);
      if (result.ok)
        return {
          document: result.document,
          values: unitsConvertValueCount(result.report)
        };
    } catch {
      // A payload this reader cannot apply: compare without a baseline.
    }
  }
  return undefined;
}

/** "changed from Steel · 7850 kg/m³ to …", or null for the same material. */
function materialChange(
  before: MassDensitySelection | null | undefined,
  after: MassDensitySelection | null | undefined
): string | null {
  const held = before ?? UNIT_MASS_DENSITY_SELECTION;
  const holds = after ?? UNIT_MASS_DENSITY_SELECTION;
  const was = describeMassDensitySelection(held);
  const now = describeMassDensitySelection(holds);
  if (was !== now) return `material changed from ${was} to ${now}`;
  return sameMassDensitySelection(held, holds)
    ? null
    : 'material strength values changed';
}

/**
 * The same for a configuration row, where no material is not unit density:
 * without a material column each body keeps its own.
 */
function rowMaterialChange(
  before: MassDensitySelection | undefined,
  after: MassDensitySelection | undefined
): string | null {
  if (before && after) return materialChange(before, after);
  if (after)
    return `material changed from each body’s own to ${describeMassDensitySelection(after)}`;
  return before
    ? `material changed from ${describeMassDensitySelection(before)} to each body’s own`
    : null;
}

/**
 * The configuration rows, by id. The active row's parameters and suppressions
 * are the model's own while it is active, and are compared there.
 */
function configurationChanges(
  before: ProjectDocument,
  after: ProjectDocument
): SaveStateDiffGroup {
  const rows = (document: ProjectDocument) =>
    document.configurations?.rows ?? [];
  const active = (document: ProjectDocument, rowId: string) =>
    document.configurations?.activeRowId === rowId;
  const named = ({ id, name }: ConfigurationRow) => ({ id, name });
  const earlier = new Map(rows(before).map((row) => [row.id, row]));
  const later = new Set(rows(after).map((row) => row.id));
  return {
    added: rows(after)
      .filter((row) => !earlier.has(row.id))
      .map(named),
    removed: rows(before)
      .filter((row) => !later.has(row.id))
      .map(named),
    changed: rows(after).flatMap((row) => {
      const previous = earlier.get(row.id);
      if (!previous) return [];
      const live = active(before, row.id) || active(after, row.id);
      const cells = ({ parameters, suppressed, bodies }: ConfigurationRow) =>
        stable({
          parameters: live ? Object.keys(parameters).sort() : parameters,
          suppressed: live ? Object.keys(suppressed).sort() : suppressed,
          bodies
        });
      const material = rowMaterialChange(previous.material, row.material);
      const changes = [
        ...(previous.name !== row.name
          ? [`renamed from “${previous.name}”`]
          : []),
        ...(active(after, row.id) && !active(before, row.id)
          ? ['made active']
          : []),
        ...(cells(previous) !== cells(row) ? ['edited'] : []),
        ...(material ? [material] : [])
      ];
      return changes.length ? [{ ...named(row), changes }] : [];
    })
  };
}

/** A section's named entries, by id: drawing sheets, studies. */
function namedListChanges(
  before: readonly (SaveStateDiffItem & { content: string })[],
  after: readonly (SaveStateDiffItem & { content: string })[]
): SaveStateDiffGroup {
  const earlier = new Map(before.map((entry) => [entry.id, entry]));
  const later = new Set(after.map((entry) => entry.id));
  const named = ({ id, name }: SaveStateDiffItem) => ({ id, name });
  return {
    added: after.filter((entry) => !earlier.has(entry.id)).map(named),
    removed: before.filter((entry) => !later.has(entry.id)).map(named),
    changed: after.flatMap((entry) => {
      const previous = earlier.get(entry.id);
      if (!previous) return [];
      const changes = [
        ...(previous.name !== entry.name
          ? [`renamed from “${previous.name}”`]
          : []),
        ...(previous.content !== entry.content ? ['edited'] : [])
      ];
      return changes.length ? [{ ...named(entry), changes }] : [];
    })
  };
}

/** What changed from `before` to `after`. */
export function diffSaveStates(
  original: ProjectDocument,
  after: ProjectDocument
): SaveStateDiff {
  const conversion = convertedBaseline(original, after);
  const before = conversion?.document ?? original;
  const beforeFeatures = nodesOfKind(before, 'feature', before.featureOrder);
  const afterFeatures = nodesOfKind(after, 'feature', after.featureOrder);
  const features = group(
    beforeFeatures,
    afterFeatures,
    (node) => stable(modelContent(node)),
    (previous, next) =>
      suppressed(previous) === suppressed(next)
        ? []
        : [suppressed(next) ? 'suppressed' : 'unsuppressed']
  );
  const shared = (order: readonly string[], other: ReadonlySet<string>) =>
    order.filter((id) => other.has(id));
  const reordered =
    shared(before.featureOrder, new Set(after.featureOrder)).join(' ') !==
    shared(after.featureOrder, new Set(before.featureOrder)).join(' ');

  const sketches = group(
    nodesOfKind(before, 'sketch', before.sketchOrder),
    nodesOfKind(after, 'sketch', after.sketchOrder),
    (node, side) => sketchContent(side === 'before' ? before : after, node)
  );
  // The bodies' own materials: a configuration row's is the table's.
  const materialBefore = bodyMaterialReader({
    ...before,
    configurations: undefined
  });
  const materialAfter = bodyMaterialReader({
    ...after,
    configurations: undefined
  });
  const bodies = group(
    nodesOfKind(before, 'body', before.bodyOrder),
    nodesOfKind(after, 'body', after.bodyOrder),
    (node) => stable(modelContent(node)),
    // F02: a part's material is recorded on one of its bodies: named there,
    // not again on every later step's body that takes it.
    ({ bodyId }) => {
      const recorded = (document: ProjectDocument) =>
        stable(document.bodyMaterials?.[bodyId]);
      if (recorded(before) === recorded(after)) return [];
      const change = materialChange(
        materialBefore(bodyId),
        materialAfter(bodyId)
      );
      return change ? [change] : [];
    }
  );

  // By name: its expression, and every other canonical setting apart from
  // the cached evaluation (`value`), which follows from the rest.
  const parameterSettings = (document: ProjectDocument) =>
    new Map(
      nodesOfKind(document, 'parameter', document.parameterOrder).map(
        (node) => {
          const {
            value: _value,
            expression,
            ...settings
          } = modelContent(node) as Record<string, unknown> & {
            value?: unknown;
            expression: string;
          };
          const { id: _id, parentId: _parentId, ...rest } = settings;
          return [node.name, { expression, settings: stable(rest) }];
        }
      )
    );
  const earlierParameters = parameterSettings(before);
  const laterParameters = parameterSettings(after);
  const parameters: SaveStateParameterChange[] = [];
  for (const [name, next] of laterParameters) {
    const previous = earlierParameters.get(name);
    const settingsChanged =
      previous !== undefined && previous.settings !== next.settings;
    if (previous?.expression !== next.expression || settingsChanged)
      parameters.push({
        name,
        before: previous?.expression ?? null,
        after: next.expression,
        ...(settingsChanged ? { settingsChanged } : {})
      });
  }
  for (const [name, previous] of earlierParameters)
    if (!laterParameters.has(name))
      parameters.push({ name, before: previous.expression, after: null });

  const sheets = (document: ProjectDocument) =>
    (document.drawings?.sheets ?? []).map((sheet) => ({
      id: sheet.sheetId,
      name: sheet.name,
      content: stable({ ...sheet, name: undefined })
    }));
  const drawingSheets = namedListChanges(sheets(before), sheets(after));
  const studyList = (document: ProjectDocument) =>
    (document.simulation?.studies ?? []).map((study) => ({
      id: study.studyId,
      name: study.name,
      content: stable({ ...study, name: undefined })
    }));
  const studies = namedListChanges(studyList(before), studyList(after));

  const configurations = configurationChanges(before, after);
  const properties: SaveStateDiff['properties'] = [];
  if (before.name !== after.name)
    properties.push({ field: 'name', before: before.name, after: after.name });
  if (before.units !== after.units)
    properties.push({
      field: 'units',
      before: String(before.units),
      after: String(after.units)
    });
  const unitConversion = conversion && {
    from: original.units,
    to: after.units,
    values: conversion.values
  };

  const empty = (entry: SaveStateDiffGroup) =>
    !entry.added.length && !entry.removed.length && !entry.changed.length;
  return {
    features: { ...features, reordered },
    sketches,
    bodies,
    parameters,
    drawingSheets,
    configurations,
    studies,
    properties,
    ...(unitConversion ? { unitConversion } : {}),
    identical:
      !unitConversion &&
      empty(features) &&
      !reordered &&
      empty(sketches) &&
      empty(bodies) &&
      parameters.length === 0 &&
      empty(drawingSheets) &&
      empty(configurations) &&
      empty(studies) &&
      properties.length === 0
  };
}
