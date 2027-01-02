import {
  bodyMaterialPayloadProblem,
  bodyMaterialsError,
  configurationMaterial,
  sameMassDensitySelection,
  UNIT_MASS_DENSITY_SELECTION,
  type BodyId,
  type BodyMaterials,
  type BodyMaterialSetInput,
  type FeatureNode,
  type MassDensitySelection,
  type ProjectDocument
} from '@openzcad/shared';
import { featureReplacedInputBody } from './body-consumption';
import {
  assertBodyMaterialSchema,
  assertMaterialPropertiesSchema
} from './document-content-schema';

/**
 * F02 body materials (schema v176). A material belongs to a part, not to a
 * step of its history:
 *
 * - A step that remakes one body (a hole, fillet, shell, cut, added extrude,
 *   pattern, a subtract's target) gives the same part under a new id. The
 *   part has one material, recorded on the first body of that run, so adding,
 *   reordering, suppressing, rolling back or deleting such a step keeps it.
 * - A step that makes another body out of one (a union or intersect, a Split's
 *   pieces, a copy, a mirror) starts a part of its own. It takes the material
 *   of its source, a combine that of its first body, until it is given its
 *   own.
 * - Setting a part's material never changes another live body: one that only
 *   had it from this part (a copy, a mirror, a kept original) is written down
 *   with what it had.
 *
 * It follows the stored history alone, never geometry or suppression, so the
 * same document reads the same everywhere. No rebuild reads any of it.
 */
export interface BodySource {
  bodyId: BodyId;
  /** The result is the same part as its source, under a new id. */
  samePart: boolean;
  /** The source is gone once the result is made. */
  consumed: boolean;
}

function sourceOf(feature: FeatureNode): BodySource | null {
  const data = feature.data;
  const replaced = featureReplacedInputBody(feature);
  if (replaced !== null)
    return {
      bodyId: replaced,
      samePart: data.featureKind !== 'boolean' || data.operation === 'subtract',
      consumed: true
    };
  switch (data.featureKind) {
    case 'boolean': {
      // Its target is kept (M11), so the result is another body beside it.
      const first = data.targetBodyIds[0];
      return first ? { bodyId: first, samePart: false, consumed: false } : null;
    }
    case 'split':
      return {
        bodyId: data.targetBodyId,
        samePart: false,
        consumed: data.keepOriginal !== true
      };
    case 'mirror':
    case 'transform':
      return { bodyId: data.targetBodyId, samePart: false, consumed: false };
    default:
      return null;
  }
}

/** Every body's source; null for one made from nothing. */
export function bodySources(
  document: Pick<ProjectDocument, 'nodes'>
): Map<BodyId, BodySource | null> {
  const nodes = Object.values(document.nodes);
  const features = new Map(
    nodes.flatMap((node) =>
      node.kind === 'feature' ? [[node.featureId, node] as const] : []
    )
  );
  const sources = new Map<BodyId, BodySource | null>();
  for (const node of nodes) {
    if (node.kind !== 'body') continue;
    const feature = features.get(node.featureId);
    const source = feature ? sourceOf(feature) : null;
    sources.set(node.bodyId, source?.bodyId === node.bodyId ? null : source);
  }
  return sources;
}

/** The recorded material a body has or takes from its source, or null. */
function recordedMaterial(
  sources: ReadonlyMap<BodyId, BodySource | null>,
  materials: BodyMaterials,
  bodyId: BodyId
): MassDensitySelection | null {
  const seen = new Set<BodyId>();
  for (
    let at: BodyId | undefined = bodyId;
    at !== undefined && !seen.has(at);
    at = sources.get(at)?.bodyId
  ) {
    seen.add(at);
    if (Object.hasOwn(materials, at)) return materials[at] ?? null;
  }
  return null;
}

/**
 * Reads what each body of `document` is made of: the material of the
 * configuration row, when the table has a material column, else the body's
 * own. Null when the document says nothing about the body, which is unit
 * density; `unit` when someone chose no material. `rowId` reads another row
 * than the active one.
 */
export function bodyMaterialReader(
  document: Pick<ProjectDocument, 'nodes' | 'configurations' | 'bodyMaterials'>,
  rowId?: string
): (bodyId: BodyId) => MassDensitySelection | null {
  const table = document.configurations;
  const configured = configurationMaterial(
    table && rowId !== undefined ? { ...table, activeRowId: rowId } : table
  );
  if (configured) return () => configured;
  const materials = document.bodyMaterials;
  if (!materials) return () => null;
  const sources = bodySources(document);
  return (bodyId) => recordedMaterial(sources, materials, bodyId);
}

/** The configuration row a body was written from, and its body there. */
export interface WrittenBodyRow {
  rowId: string;
  bodyId: BodyId;
}

/**
 * What a body is made of where it is written into another project or a share
 * without history: a part pinned to a configuration row is written as that
 * row shows it, so it has that row's material. The writer says which row, if
 * any, it took each body from: a copy of a pinned part is not pinned.
 */
export function writtenBodyMaterial(
  document: ProjectDocument,
  bodyId: BodyId,
  row: WrittenBodyRow | null | undefined
): MassDensitySelection | null {
  return bodyMaterialReader(document, row?.rowId)(row?.bodyId ?? bodyId);
}

function sameMaterial(
  a: MassDensitySelection | null,
  b: MassDensitySelection | null
): boolean {
  return a && b ? sameMassDensitySelection(a, b) : a === b;
}

/** `materials` with one part's material set; see the contract above. */
function withPartMaterial(
  sources: ReadonlyMap<BodyId, BodySource | null>,
  materials: BodyMaterials,
  bodyId: BodyId,
  material: MassDensitySelection
): BodyMaterials {
  // The part: back to its first body, and on through the steps after this one.
  const part = new Set<BodyId>([bodyId]);
  let first = bodyId;
  for (;;) {
    const source = sources.get(first);
    if (!source?.samePart || !sources.has(source.bodyId)) break;
    if (part.has(source.bodyId)) break;
    first = source.bodyId;
    part.add(first);
  }
  // What this body goes on to be made into, none of it live beside it.
  const later = new Set<BodyId>([bodyId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, source] of sources) {
      if (!source?.consumed || !later.has(source.bodyId) || later.has(id))
        continue;
      later.add(id);
      if (source.samePart && part.has(source.bodyId)) part.add(id);
      grew = true;
    }
  }
  const next: BodyMaterials = { ...materials };
  for (const id of part) delete next[id];
  if (
    material.kind !== 'unit' ||
    // Cleared, but its source would hand it a material again.
    (recordedMaterial(sources, next, first) ?? material).kind !== 'unit'
  )
    next[first] = structuredClone(material);
  // Another live body that had its material from this part keeps what it had.
  for (const [id, source] of sources) {
    if (!source || part.has(id) || later.has(id)) continue;
    if (!part.has(source.bodyId) && !later.has(source.bodyId)) continue;
    const had = recordedMaterial(sources, materials, id);
    if (sameMaterial(had, recordedMaterial(sources, next, id))) continue;
    next[id] = structuredClone(had ?? UNIT_MASS_DENSITY_SELECTION);
  }
  return next;
}

/** Sets what the listed bodies are made of, as one step (schema v176). */
export function setBodyMaterial(
  document: ProjectDocument,
  input: BodyMaterialSetInput
): ProjectDocument {
  assertBodyMaterialSchema(document.schemaVersion);
  const problem = bodyMaterialPayloadProblem(input);
  if (problem) throw new Error(problem);
  assertMaterialPropertiesSchema(document.schemaVersion, input.material);
  const sources = bodySources(document);
  const missing = input.bodyIds.find((bodyId) => !sources.has(bodyId));
  if (missing) throw new Error(`Body ${missing} is not in this project.`);
  const before = document.bodyMaterials ?? {};
  let materials = before;
  for (const bodyId of input.bodyIds) {
    const has = recordedMaterial(sources, materials, bodyId);
    if (sameMaterial(has ?? UNIT_MASS_DENSITY_SELECTION, input.material))
      continue;
    materials = withPartMaterial(sources, materials, bodyId, input.material);
  }
  // Nothing changed: the command manager records no edit.
  if (materials === before) return document;
  // Entries of bodies deleted since: undoing the delete restores the section
  // as it was then, so nothing is lost by dropping them here.
  const entries = Object.entries(materials).filter(([bodyId]) =>
    sources.has(bodyId as BodyId)
  );
  // The entry can go on another body than the one named (a part's first, a
  // copy's), so what would be stored is held to the section's own limits.
  const refused = bodyMaterialsError(Object.fromEntries(entries));
  if (refused) throw new Error(refused);
  const { bodyMaterials: _previous, ...rest } = document;
  return {
    ...rest,
    // Fresh arrays: the command manager appends this command to the log of
    // the document returned here, and a shared array would write it into
    // the previous document too.
    commandLog: [...document.commandLog],
    revisions: [...document.revisions],
    checkpoints: [...document.checkpoints],
    ...(entries.length > 0
      ? { bodyMaterials: Object.fromEntries(entries) }
      : {}),
    version: document.version + 1
  };
}
