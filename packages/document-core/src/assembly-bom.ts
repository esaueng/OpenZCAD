import {
  MATERIAL_PROPERTY_LABELS,
  MATERIAL_PROPERTY_NAMES,
  materialPropertyDisplay,
  materialPropertyText,
  massDensityKey,
  massKg,
  materialPresetById,
  ownEntry,
  resolveDensityKgPerM3,
  isFeatureSuppressed,
  millimetresPerUnit,
  standardPartDesignation,
  standardPartProblem,
  type BodyId,
  type FeatureData,
  type FeatureNode,
  type MassDensitySelection,
  type ProjectDocument
} from '@openzcad/shared';
import { assemblyComponentBodies } from './assembly';
import { bodyMaterialReader } from './body-materials';

/**
 * AS03 bill of materials, derived from the assembly alone: no stored state,
 * no geometry, no kernel. Components showing one body, or copies proven to
 * differ only by rigid placement, share a row. A mirror, scale or shape edit
 * starts a different part identity. Unknown provenance never groups parts.
 *
 * Deterministic by construction. Rows are ordered by the first component that
 * shows each part, in the assembly's saved display order; instances inside a
 * row keep that order too. Names come from the document's body nodes, so a
 * renamed body renames its row and nothing reads derived meshes, clocks or
 * locale. The same document gives the same rows on every machine and after
 * every save and reopen.
 *
 * F02: a part has the material the document gives its body, or its
 * configuration row's (`bodyMaterialReader`), so two copies of one shape in
 * different materials are two parts. Material and mass are listed once any
 * part has a material; without one the BOM is as it was before schema v176.
 * A mass needs the body's exact volume: a mesh, or a body still being
 * analysed, has none.
 *
 * An unresolved component stays in the table and export as Missing; a broken
 * reference must never silently reduce the quantities.
 *
 * F06 (#2390): a part whose own Configuration names another row is listed
 * as that row shows it (`AssemblyBomRowPart`), never as the active row does,
 * so the BOM lists the parts Assemble draws.
 */
export interface AssemblyBomInstance {
  componentId: string;
  name: string;
}

export interface AssemblyBomRow {
  /** 1-based position in the BOM. */
  item: number;
  quantity: number;
  status: 'ready' | 'missing';
  /** The part's name: its body's name in the document. */
  name: string;
  /** First live body representing this part, or the unresolved body reference. */
  bodyId: BodyId;
  /** Components showing this part, in display order. */
  instances: AssemblyBomInstance[];
  /** F02: what the part is made of; absent when nothing says. */
  material?: MassDensitySelection;
  /** The mass of every part the row counts; null while one is not known. */
  totalMassKg?: number | null;
}

/**
 * F06 (#2390): a part whose own Configuration names another row than the
 * model's active one, as Assemble draws it (`assemblyRowDrawnParts`): the
 * body its row's own build shows for it, and that build. The BOM reads the
 * part from its row alone. With no body (the row suppresses, consumes or
 * hides it, failed to build, or is not built yet) it is listed Missing,
 * whatever the active row builds; the active row's geometry is not that
 * row's.
 */
export interface AssemblyBomRowPart {
  rowId: string;
  rowName: string;
  /** The body the row's build shows for the part, or null for none. */
  bodyId: BodyId | null;
  /**
   * The row's own build, which names the body and says which copies and
   * standard parts it holds; null while there is none.
   */
  document: ProjectDocument | null;
  /**
   * #2856: set only when `document` is a settled build of the row: clean,
   * waiting on no font or source (not a stand-in). It is the content key
   * (`geometryContentKey`) of the model that build was made from, so a
   * reader can tell a build of the model as it now stands from one made
   * before an edit. Absent: which bodies the row builds is not known.
   */
  settledContentKey?: string;
}

export interface AssemblyBom {
  rows: AssemblyBomRow[];
  /** Sum of every row's quantity. */
  totalQuantity: number;
}

/**
 * A body is live while it has a representation that no later feature
 * consumed: the rule the viewport and the Assemble panels use. It reads
 * `derived`, so it needs a rebuilt document; on one never rebuilt every
 * component's own body counts as missing until the rebuild lands.
 */
export function isLiveAssemblyBody(
  document: ProjectDocument,
  bodyId: BodyId
): boolean {
  const body = ownEntry(document.derived.bodyRepresentations, bodyId);
  return Boolean(body && !body.consumed);
}

/**
 * M17: a standard part's row, from its catalogue designation, and how many
 * parts its body holds (one per bore of a hole it is in). The length is the
 * one the exact build placed (a hole-matched length included), else a
 * literal stored one; with neither, the designation names no length. Parts
 * of one designation are one part, whichever feature placed them.
 */
interface StandardPartRow {
  designation: string;
  count: number;
  /**
   * In a hole, with no build of this part to say how many bores it stands
   * in or at what length: `count` and `designation` are not known.
   */
  uncounted: boolean;
}

function standardPartRow(
  document: ProjectDocument,
  feature: FeatureNode & {
    data: Extract<FeatureData, { featureKind: 'standard-part' }>;
  }
): StandardPartRow | null {
  const data = feature.data;
  if (standardPartProblem(data) !== null) return null;
  const built = document.derived.standardParts?.[feature.featureId];
  const stored =
    typeof data.length === 'number'
      ? data.length * millimetresPerUnit(document.units)
      : null;
  const lengths = built?.lengthsMm ?? [stored];
  const distinct = [
    ...new Set(
      lengths.map((length) =>
        length === null ? null : Number(length.toPrecision(9))
      )
    )
  ];
  const length = distinct.length === 1 ? (distinct[0] ?? undefined) : undefined;
  const designation = standardPartDesignation(data, length);
  return {
    designation:
      distinct.length > 1 ? `${designation} (mixed lengths)` : designation,
    count: Math.max(1, lengths.length),
    uncounted: data.hole !== undefined && built === undefined
  };
}

/**
 * Shape identities at each point in history. A rigid copy inherits its
 * source's identity at the time it is made, not the source's final identity:
 * a later in-place scale or edit of that source cannot change an earlier
 * copy. Patterns hold an aggregate body, not separate assembly instances,
 * so they, mirrors and every other new result keep their own identity.
 * Expression-backed scales are conservative: only an absent or literal 1
 * proves a rigid placement without evaluating geometry or parameter units.
 */
function partIdentities(document: ProjectDocument): {
  identities: Map<BodyId, string>;
  standard: Map<BodyId, StandardPartRow>;
} {
  const features = new Map(
    Object.values(document.nodes)
      .filter((node): node is FeatureNode => node.kind === 'feature')
      .map((node) => [node.featureId, node])
  );
  const identities = new Map<BodyId, string>();
  // M17: the standard part each body shows, which a rigid copy keeps.
  const standard = new Map<BodyId, StandardPartRow>();
  for (const id of document.featureOrder) {
    const feature = features.get(id);
    if (!feature || isFeatureSuppressed(feature)) continue;
    const data = feature.data;
    const own = `feature:${feature.featureId}`;
    if (data.featureKind === 'transform') {
      const rigid =
        data.transform.scale === undefined || data.transform.scale === 1;
      if (data.copy === true) {
        if (feature.bodyId) {
          identities.set(
            feature.bodyId,
            (rigid && identities.get(data.targetBodyId)) || own
          );
          const source = rigid ? standard.get(data.targetBodyId) : undefined;
          if (source) standard.set(feature.bodyId, source);
        }
      } else if (!rigid) {
        identities.set(data.targetBodyId, own);
        standard.delete(data.targetBodyId);
      }
    } else if (data.featureKind === 'standard-part' && feature.bodyId) {
      const row = standardPartRow(
        document,
        feature as FeatureNode & { data: typeof data }
      );
      identities.set(feature.bodyId, row ? `standard:${row.designation}` : own);
      if (row) standard.set(feature.bodyId, row);
    } else if (feature.bodyId) {
      identities.set(feature.bodyId, own);
    } else if (data.featureKind === 'direct-edit') {
      identities.set(data.targetBodyId, own);
      standard.delete(data.targetBodyId);
    }
  }
  return { identities, standard };
}

export function deriveAssemblyBom(
  document: ProjectDocument,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId),
  /**
   * Each part pinned to another row, by component id, as its row shows it.
   * Without it every part is read from the active row, as a caller with no
   * row builds (a drawing sheet) does.
   */
  rowParts: ReadonlyMap<string, AssemblyBomRowPart> = new Map()
): AssemblyBom {
  const components = document.assembly?.components ?? [];
  if (components.length === 0) return { rows: [], totalQuantity: 0 };
  const resolved = assemblyComponentBodies(document, isLive);
  // One reading of each build's history and names: the model's, and each
  // pinned row's own, since a row may suppress or resize what it copies.
  const readings = new Map<ProjectDocument, BuildReading>();
  const reading = (built: ProjectDocument): BuildReading => {
    let found = readings.get(built);
    if (!found) {
      const bodyNames = new Map<BodyId, string>();
      for (const node of Object.values(built.nodes))
        if (node.kind === 'body') bodyNames.set(node.bodyId, node.name);
      found = { ...partIdentities(built), bodyNames };
      readings.set(built, found);
    }
    return found;
  };
  // Read from this document, never from a pinned row's build: that build is
  // kept across a material change, which rebuilds nothing.
  const materials = new Map<
    string | undefined,
    ReturnType<typeof bodyMaterialReader>
  >();
  const materialOf = (bodyId: BodyId, rowId: string | undefined) => {
    let read = materials.get(rowId);
    if (!read) {
      read = bodyMaterialReader(document, rowId);
      materials.set(rowId, read);
    }
    const material = read(bodyId);
    return material && resolveDensityKgPerM3(material) !== null
      ? material
      : null;
  };
  const rows = new Map<string, AssemblyBomRow>();
  for (const component of components) {
    const pinned = rowParts.get(component.id);
    const liveBodyId = pinned
      ? pinned.bodyId
      : (resolved.get(component.id) ?? null);
    const built = (pinned && liveBodyId && pinned.document) || document;
    const { identities, standard, bodyNames } = reading(built);
    const bodyId = liveBodyId ?? component.bodyId;
    // A pinned part in a hole that its row's own build placed no standard
    // part for (#2807) cannot be counted: it stays Missing rather than be
    // listed as one part at no length.
    const status =
      liveBodyId === null || (pinned && standard.get(bodyId)?.uncounted)
        ? 'missing'
        : 'ready';
    const identity = identities.get(bodyId) ?? `body:${bodyId}`;
    // M17: a standard part is listed by its designation, once per part.
    const part = status === 'ready' ? standard.get(bodyId) : undefined;
    const material =
      status === 'ready' ? materialOf(bodyId, pinned?.rowId) : null;
    const made = material ? `:made of ${massDensityKey(material)}` : '';
    // A pinned part's shape is its row's: it shares a row only with parts
    // of that row, except a standard part, which its designation names.
    const key =
      status === 'missing'
        ? `missing:${bodyId}`
        : pinned && !part
          ? `ready:row:${pinned.rowId}:${identity}${made}`
          : `ready:${identity}${made}`;
    let row = rows.get(key);
    if (!row) {
      const name =
        part?.designation ||
        bodyNames.get(bodyId)?.trim() ||
        ownEntry(built.derived.bodyRepresentations, bodyId)?.name.trim() ||
        component.name;
      row = {
        item: rows.size + 1,
        quantity: 0,
        status,
        // Two rows' parts of one body differ: the row names which it is.
        name: pinned && !part ? `${name} (${pinned.rowName})` : name,
        bodyId,
        instances: [],
        ...(material ? { material, totalMassKg: 0 } : {})
      };
      rows.set(key, row);
    }
    row.quantity += part?.count ?? 1;
    row.instances.push({ componentId: component.id, name: component.name });
    if (material && typeof row.totalMassKg === 'number') {
      // The whole body's volume: a standard part's holds every part counted.
      const body = ownEntry(built.derived.bodyRepresentations, bodyId);
      row.totalMassKg =
        !body || body.meshReference || body.analysis === 'pending'
          ? null
          : row.totalMassKg +
            massKg(body.volume, built.units, resolveDensityKgPerM3(material)!);
    }
  }
  const list = [...rows.values()];
  // Rows that read alike but for their material say which each is.
  const byName = new Map<string, AssemblyBomRow[]>();
  for (const row of list)
    if (row.status === 'ready')
      byName.set(row.name, [...(byName.get(row.name) ?? []), row]);
  for (const alike of byName.values()) {
    const texts = (text: (material: MassDensitySelection) => string) =>
      new Set(alike.map((row) => row.material && text(row.material))).size;
    const materials = texts(massDensityKey);
    if (materials <= 1) continue;
    // Typed materials of one density tell apart by their other values.
    const short = texts(materialName) === materials;
    for (const row of alike)
      if (row.material)
        row.name = `${row.name} (${(short ? materialName : materialDetail)(row.material)})`;
  }
  return {
    rows: list,
    totalQuantity: list.reduce((sum, row) => sum + row.quantity, 0)
  };
}

/** "Steel", or "1200 kg/m³" for a typed density. */
function materialName(material: MassDensitySelection): string {
  if (material.kind === 'preset')
    return materialPresetById(material.presetId)?.label ?? '';
  return material.kind === 'custom' ? `${material.densityKgPerM3} kg/m³` : '';
}

/** The same with every value typed for it, as in "yield strength 45 MPa". */
function materialDetail(material: MassDensitySelection): string {
  const typed = material.kind === 'custom' ? material.properties : undefined;
  return [
    materialName(material),
    ...MATERIAL_PROPERTY_NAMES.flatMap((name) => {
      const entry = typed?.[name];
      if (!entry) return [];
      const { unit } = materialPropertyDisplay(name, 'mm');
      const value = materialPropertyText(name, entry.value, 'mm');
      return `${MATERIAL_PROPERTY_LABELS[name]} ${value} ${unit}`.trim();
    })
  ].join(', ');
}

interface BuildReading {
  identities: Map<BodyId, string>;
  standard: Map<BodyId, StandardPartRow>;
  bodyNames: Map<BodyId, string>;
}

/**
 * The BOM as a table: the one shape every reader of the BOM takes it in.
 * The Assemble sidebar, the CSV export and later drawing rows (a parts list
 * on a sheet, balloons pointing at a part's item number) read the same
 * columns, the same text and the same item numbers, so a part never has one
 * number on screen and another on paper.
 *
 * Cells are plain text, already formatted, with no locale: a table reader
 * lays them out and never reformats them. Column order is the CSV order;
 * `key` is the CSV header name and stays stable, `label` is what a person
 * reads. `numeric` cells align to the end.
 */
export type AssemblyBomColumnKey =
  'item' | 'quantity' | 'part' | 'instances' | 'source_body' | 'status';

/** F02: listed after the others, once any part has a material. */
export type AssemblyBomMaterialColumnKey = 'material' | 'total_mass_kg';

export interface AssemblyBomColumn<
  Key = AssemblyBomColumnKey | AssemblyBomMaterialColumnKey
> {
  key: Key;
  label: string;
  numeric: boolean;
}

export interface AssemblyBomTableRow {
  item: number;
  status: AssemblyBomRow['status'];
  /** Components this row counts, in display order. */
  componentIds: string[];
  cells: Record<AssemblyBomColumnKey, string> &
    Partial<Record<AssemblyBomMaterialColumnKey, string>>;
}

export interface AssemblyBomTable {
  columns: readonly AssemblyBomColumn[];
  rows: AssemblyBomTableRow[];
  totalQuantity: number;
  /** Item number of each component's row: what a balloon on a part shows. */
  itemByComponent: ReadonlyMap<string, number>;
}

export const ASSEMBLY_BOM_COLUMNS: readonly AssemblyBomColumn<AssemblyBomColumnKey>[] =
  [
    { key: 'item', label: 'Item', numeric: true },
    { key: 'quantity', label: 'Qty', numeric: true },
    { key: 'part', label: 'Part', numeric: false },
    { key: 'instances', label: 'Instances', numeric: false },
    { key: 'source_body', label: 'Source body', numeric: false },
    { key: 'status', label: 'Status', numeric: false }
  ];

export const ASSEMBLY_BOM_MATERIAL_COLUMNS: readonly AssemblyBomColumn<AssemblyBomMaterialColumnKey>[] =
  [
    { key: 'material', label: 'Material', numeric: false },
    { key: 'total_mass_kg', label: 'Total mass (kg)', numeric: true }
  ];

/** The header of a BOM no part of which has a material. */
export const ASSEMBLY_BOM_CSV_HEADER = ASSEMBLY_BOM_COLUMNS.map(
  (column) => column.key
).join(',');

export function assemblyBomTable(bom: AssemblyBom): AssemblyBomTable {
  const itemByComponent = new Map<string, number>();
  const withMaterial = bom.rows.some((row) => row.material !== undefined);
  const rows = bom.rows.map((row) => {
    for (const instance of row.instances)
      itemByComponent.set(instance.componentId, row.item);
    return {
      item: row.item,
      status: row.status,
      componentIds: row.instances.map((instance) => instance.componentId),
      cells: {
        item: String(row.item),
        quantity: String(row.quantity),
        part: row.name,
        instances: row.instances.map((instance) => instance.name).join('; '),
        source_body: row.bodyId,
        status: row.status,
        ...(withMaterial
          ? {
              material: row.material ? materialName(row.material) : '',
              total_mass_kg:
                typeof row.totalMassKg === 'number'
                  ? String(Number(row.totalMassKg.toPrecision(6)))
                  : ''
            }
          : {})
      }
    };
  });
  return {
    columns: withMaterial
      ? [...ASSEMBLY_BOM_COLUMNS, ...ASSEMBLY_BOM_MATERIAL_COLUMNS]
      : ASSEMBLY_BOM_COLUMNS,
    rows,
    totalQuantity: bom.totalQuantity,
    itemByComponent
  };
}

/**
 * #2390: a Missing row every part of which is still waiting for its own
 * configuration row to build (`checking`, by component id): not known to be
 * missing. Every reader of the BOM says Checking for it, and nothing writes
 * it out (a CSV, a sheet's export) until the row lands.
 */
export function assemblyBomRowChecking(
  row: Pick<AssemblyBomTableRow, 'status' | 'componentIds'>,
  checking: ReadonlySet<string> | undefined
): boolean {
  return (
    row.status === 'missing' &&
    row.componentIds.length > 0 &&
    row.componentIds.every((id) => checking?.has(id) ?? false)
  );
}

/**
 * The BOM as CSV, one line per row after the header, `\n` line ends and no
 * trailing newline. Cells that a spreadsheet would read as a formula are
 * prefixed with an apostrophe, the same guard the measurement CSV uses.
 */
export function assemblyBomToCsv(bom: AssemblyBom | AssemblyBomTable): string {
  const table = 'itemByComponent' in bom ? bom : assemblyBomTable(bom);
  return [
    table.columns.map((column) => column.key).join(','),
    ...table.rows.map((row) =>
      table.columns
        .map((column) =>
          column.numeric || column.key === 'status'
            ? (row.cells[column.key] ?? '')
            : csvCell(row.cells[column.key] ?? '')
        )
        .join(',')
    )
  ].join('\n');
}

function csvCell(value: string): string {
  const text =
    /^[=+\-@\t\r]/.test(value) || /^\s+[=+\-@]/.test(value)
      ? `'${value}`
      : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
