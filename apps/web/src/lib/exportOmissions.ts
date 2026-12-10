import {
  featureConsumedBodyIds,
  featureReplacedInputBody,
  findBodyNode,
  findSketch,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  isFeatureManuallySuppressed,
  isFeatureRollbackSuppressed,
  isFeatureSuppressed,
  ownEntry,
  splitOtherBodyIds,
  transformStampBodyIds
} from '@openzcad/shared';
import type {
  BodyId,
  FeatureId,
  FeatureNode,
  FeatureWarning,
  ProjectDocument,
  SketchId,
  SketchNode
} from '@openzcad/shared';
import { affectedFeatureTargets } from './affectedFeatureTargets';
import { sketchesWithBrokenProjections } from './sketch/projection';
import {
  featureStaleSketchReads,
  linkedProjectionBody,
  staleSketchEntitySources
} from './sketchReadProvenance';

/**
 * Every body id `source` builds or stands under, and every one downstream
 * of it: its own results, the results `affectedFeatureTargets` walks to,
 * and the id each manually suppressed step hands one of those on under
 * (ADR-017: the build shows the input, unchanged, under the suppressed
 * step's result id), with what builds on that id in turn. The pass-through
 * is read from the build's own table (`featureReplacedInputBody`), so a
 * step that edits its body in place, or is paused by the rollback marker,
 * hands nothing on. `features` is the document's history order.
 *
 * Each id is given with the history index of the first step on the branch
 * that builds it (#2829): an in-place edit downstream of `source` (a Move
 * about a datum taken from it) changes its body only from that step on.
 */
function branchBodyIds(
  document: ProjectDocument,
  features: readonly FeatureNode[],
  source: FeatureNode
): Map<BodyId, number> {
  const bodies = new Map<BodyId, number>();
  const indexOf = (featureId: FeatureId) =>
    features.findIndex((feature) => feature.featureId === featureId);
  const add = (bodyId: BodyId, at: number) => {
    if (!(bodies.get(bodyId)! <= at)) bodies.set(bodyId, at);
  };
  const addTargets = (from: ProjectDocument, featureId: FeatureId) => {
    for (const target of affectedFeatureTargets(from, featureId))
      add(target.resultBodyId, indexOf(target.featureId));
  };
  const from = indexOf(source.featureId);
  for (const bodyId of [
    ...(source.bodyId ? [source.bodyId] : []),
    ...splitOtherBodyIds(source.data),
    ...transformStampBodyIds(source.data)
  ])
    add(bodyId, from);
  addTargets(document, source.featureId);
  for (const [offset, feature] of features.slice(from + 1).entries()) {
    if (
      !isFeatureManuallySuppressed(feature) ||
      isFeatureRollbackSuppressed(feature) ||
      !feature.bodyId
    )
      continue;
    const passed = featureReplacedInputBody(feature);
    const at = from + 1 + offset;
    // #2853: the stand-in is the input as it stands at this step, so it is
    // on the branch only if the input already was before it; an in-place
    // edit later on (a Move about a datum taken from `source`) does not
    // reach back to it.
    if (passed === null || !(bodies.get(passed)! < at)) continue;
    add(feature.bodyId, at);
    // What builds on the stand-in is walked as it would be were the step
    // active: the same dependency rules, from the same result id.
    const { [FEATURE_SUPPRESSED_METADATA_KEY]: _suppressed, ...metadata } =
      feature.metadata ?? {};
    const active: ProjectDocument = {
      ...document,
      nodes: { ...document.nodes, [feature.id]: { ...feature, metadata } }
    };
    addTargets(active, feature.featureId);
  }
  return bodies;
}

/** A saved body a failed feature left without geometry (#2254). */
export interface OmittedExportBody {
  bodyId: BodyId;
  /** The body record's own name: no representation is on screen to name it. */
  bodyName: string;
  /** The first failed feature, in history order, on this body's branch. */
  featureId: FeatureId;
  featureName: string;
}

/**
 * Saved bodies an export leaves out because a feature on their branch failed
 * to rebuild and built nothing in their place (#2254).
 *
 * `failedHistoryExportBodies` withholds the bodies a failure leaves standing
 * in for the design. A failed feature that creates a new body (an Extrude
 * whose profile broke) leaves nothing on screen at all: the project still
 * records the body, but no representation exists, so nothing was withheld
 * and the export wrote the rest of the model with a plain success. This
 * names those bodies so the export can say which output is missing and why.
 *
 * A body a later feature takes out of the live set is not named: its
 * consumer's result is the output, and is withheld or named in its place.
 * Which bodies those are is the build's own rule (`featureConsumedBodyIds`):
 * a feature that replaces its input, a boolean's or Split's consumed
 * operand, and the input a manually suppressed step hands on under its own
 * id. A Move or direct edit rewrites its body in place under the same id and
 * consumes nothing, so the body it edits is still the output and is named.
 * A failure on another body's branch names nothing here. Attribution reads
 * the typed feature-warning record, as `failedHistoryExportBodies` does;
 * without one, nothing is named.
 */
export function omittedFailedHistoryBodies(
  document: ProjectDocument,
  featureWarnings: readonly FeatureWarning[] | undefined = document.derived
    .featureWarnings
): OmittedExportBody[] {
  const failed = new Set(
    (featureWarnings ?? [])
      .filter(
        (warning) =>
          warning.kind === 'build-failed' || warning.kind === 'refusal'
      )
      .map((warning) => warning.featureId)
  );
  if (failed.size === 0) return [];
  const features = listFeaturesInOrder(document);
  const consumed = new Set<BodyId>(features.flatMap(featureConsumedBodyIds));
  const omitted = new Map<BodyId, OmittedExportBody>();
  for (const feature of features) {
    if (!failed.has(feature.featureId)) continue;
    for (const bodyId of branchBodyIds(document, features, feature).keys()) {
      if (omitted.has(bodyId) || consumed.has(bodyId)) continue;
      // A body on screen is the failed-history guard's to withhold.
      if (ownEntry(document.derived.bodyRepresentations, bodyId)) continue;
      const record = findBodyNode(document, bodyId);
      if (!record) continue;
      omitted.set(bodyId, {
        bodyId,
        bodyName: record.name,
        featureId: feature.featureId,
        featureName: feature.name
      });
    }
  }
  return [...omitted.values()];
}

/** A body built from a sketch whose linked projection is broken (#2255). */
export interface StaleProjectionExportBody {
  bodyId: BodyId;
  sketchId: SketchId;
  /** The sketch's History name. */
  sketchName: string;
}

/**
 * Bodies the exact build made from the last valid geometry of a sketch
 * whose linked projection is broken (#2255). A broken projection keeps
 * building from its stored geometry, so the dependent feature reports no
 * failure and its body looks sound, but it no longer follows the edge it
 * was projected from. The export still writes it (that geometry is what
 * the model shows), and says which bodies are written from it.
 *
 * A body is named for what its features read, not for sharing a sketch:
 * only a feature that reads a stale entity of the sketch (the broken
 * projection, or one a relation ties to it; `sketchReadProvenance`) builds
 * from retained geometry, so a solid from an independent profile beside a
 * broken construction projection is not named. From such a feature the
 * note follows the body as the build does: to every result downstream of
 * it, and under the id a manually suppressed step hands it on under
 * (`branchBodyIds`). Consumed bodies and suppressed sketches or readers
 * name nothing.
 *
 * The provenance is transitive. A later sketch may hold a linked projection
 * of an edge of such a body: that projection resolves, so nothing marks it
 * broken, yet it is the edge of a solid that no longer follows the model.
 * It counts as stale too, and so does what is built from it, to any depth,
 * each named for the sketch whose projection is actually broken: that is
 * the one to repair. Where one sketch holds projections of several such
 * solids, a body is named for the one its feature reads (the profile's),
 * not for a projection it leaves unused.
 *
 * A body is named for the nearest broken sketch it reads, not for the first
 * walk to reach it: the feature that builds it names it for what it reads
 * itself (a sketch's own broken projection before one that resolves on a
 * stale solid), and a body it does not build from a sketch, for the latest
 * such feature upstream of it. A Cap built from Rim's broken projections of
 * a Plate is named for Rim, though the Plate is stale through Outline.
 */
export function staleProjectionExportBodies(
  document: ProjectDocument
): StaleProjectionExportBody[] {
  const { bodies } = staleProjectionAttributions(document);
  const stale: StaleProjectionExportBody[] = [];
  for (const [bodyId, { origin }] of bodies) {
    const body = ownEntry(document.derived.bodyRepresentations, bodyId);
    if (!body || body.consumed) continue;
    stale.push({ bodyId: body.bodyId, ...origin });
  }
  return stale;
}

/** The broken sketch a body built from last-valid geometry traces to. */
type StaleOrigin = { sketchId: SketchId; sketchName: string };

/**
 * How near a body's origin is: read by the feature that builds it, from
 * the sketch's own broken projection (0) or one that resolves on a stale
 * solid (1), or reached downstream of the feature at `reader` (2).
 */
type StaleAttribution = {
  origin: StaleOrigin;
  rank: 0 | 1 | 2;
  reader: number;
};

/**
 * Every body id built from last-valid geometry, on screen or not, with the
 * broken sketch it traces back to (see {@link staleProjectionExportBodies}),
 * and every sheet-metal feature whose flat pattern may unfold such geometry
 * ({@link sheetMetalStaleSketchReads}), with the sketch it is named for (a
 * broken projection before one that resolves on a stale solid, then the
 * first sketch in history).
 */
function staleProjectionAttributions(document: ProjectDocument): {
  bodies: Map<BodyId, StaleAttribution>;
  sheets: Map<FeatureId, { origin: StaleOrigin; rank: 0 | 1 }>;
} {
  const traced = new Map<BodyId, StaleAttribution>();
  const sheets = new Map<FeatureId, { origin: StaleOrigin; rank: 0 | 1 }>();
  // The same walk by the flat pattern's rule, kept apart from `traced`:
  // staleness a sheet's pattern counts (a stale construction bend line the
  // shared provenance leaves out) follows a projection of that sheet's body,
  // or of anything built from one, into a later sheet, and what only the
  // shared provenance counts (a retired id a whole-sketch read keeps) does
  // not. The flat pattern's trace never changes what `traced` counts or
  // names; it reads the note's names (#2971, `nearestForSheets`), never
  // what the note counts.
  const sheetTraced = new Map<BodyId, StaleOrigin>();
  // #2829: the history index from which each traced body is stale, in each
  // trace. A sketch reads a body as it stands at the sketch, so a link to it
  // is stale only if the body was by then; a later in-place edit that makes
  // it stale (a Move about a datum taken from a stale part) does not reach
  // back to a sketch before it.
  const since = new Map<BodyId, number>();
  const sheetSince = new Map<BodyId, number>();
  const mark = (stale: Map<BodyId, number>, bodyId: BodyId, at: number) => {
    if (!(stale.get(bodyId)! <= at)) stale.set(bodyId, at);
  };
  const broken = sketchesWithBrokenProjections(document);
  if (broken.size === 0) return { bodies: traced, sheets };
  const features = listFeaturesInOrder(document);
  const states = document.derived.sketchProjections ?? {};
  const nearer = (next: StaleAttribution, held: StaleAttribution) =>
    next.rank !== held.rank
      ? next.rank < held.rank
      : // The later of two upstream readers is the nearer, and the same
        // reader carries its own latest resolution (`readers`); of two of
        // the body's own reads, the first sketch in history stays.
        next.rank === 2 && next.reader >= held.reader;
  // #2480: the sketch each reader (by history index) is named for so far,
  // by the rule its own bodies are: its own broken projection before one
  // that resolves on a stale solid, then the first sketch in history. A
  // body downstream of the reader (a linked copy of a Loft) carries that
  // resolution rather than the origin of whichever sketch reached it
  // first, so it names the sketch the feature it follows names.
  const readers = new Map<number, { origin: StaleOrigin; rank: 0 | 1 }>();
  // Every body id built from last-valid geometry so far, on screen or not,
  // with the broken sketch it traces back to. History order: every sketch a
  // body's features read is before it, so whether a body is stale at a
  // sketch projecting it (`since`) is settled before that sketch is read.
  const attribute = (bodyId: BodyId, next: StaleAttribution) => {
    const held = traced.get(bodyId);
    if (!held || nearer(next, held)) traced.set(bodyId, next);
  };
  // #2971, #3101: every name `traced` gave each body, in the order given,
  // with the history index from which it holds. `traced` keeps the last
  // nearest name whatever its index (the name the body is exported under),
  // so a later in-place edit (a Move about a datum taken from another stale
  // part) would rename it for every sketch; a sketch reads the body as it
  // stands there (`tracedAt`), in both traces.
  const tracedLog = new Map<
    BodyId,
    { next: StaleAttribution; from: number }[]
  >();
  const tracedAt = (bodyId: BodyId, index: number) => {
    let held: StaleAttribution | undefined;
    for (const { next, from } of tracedLog.get(bodyId) ?? [])
      if (from < index && (!held || nearer(next, held))) held = next;
    return held?.origin;
  };
  features.forEach((feature, index) => {
    if (feature.data.featureKind !== 'sketch' || isFeatureSuppressed(feature))
      return;
    const sketch = findSketch(document, feature.data.sketchId);
    if (!sketch) return;
    // Each stale entity, with the projection it is stale through.
    const staleAt = (stale: Map<BodyId, number>) => (bodyId: BodyId) =>
      (stale.get(bodyId) ?? Infinity) < index;
    const sources = staleSketchEntitySources(document, sketch, staleAt(since));
    const sheetSources = staleSketchEntitySources(
      document,
      sketch,
      staleAt(sheetSince)
    );
    if (sources.size === 0 && sheetSources.size === 0) return;
    const own = { sketchId: sketch.sketchId, sketchName: feature.name };
    // A broken projection names this sketch; one that resolves on a stale
    // solid, the broken sketch that solid traces back to.
    const originIn =
      (
        entries: ReadonlyMap<string, string>,
        bodyOrigin: (bodyId: BodyId) => StaleOrigin | undefined
      ) =>
      (entity: string) => {
        const projection = entries.get(entity)!;
        if (ownEntry(states, projection)?.status === 'broken') return own;
        const source = linkedProjectionBody(document, projection);
        return source === null ? undefined : bodyOrigin(source);
      };
    const nearestBy =
      (originOf: (entity: string) => StaleOrigin | undefined) =>
      (entities: readonly string[]) => {
        const origins = entities.flatMap((entity) => originOf(entity) ?? []);
        return origins.find((entry) => entry === own) ?? origins[0];
      };
    const nearest = nearestBy(
      originIn(sources, (bodyId) => tracedAt(bodyId, index))
    );
    // #2971: a body the export note also counts stale here is named as
    // the note names it as it stands here, so a refusal sends the user to
    // the same sketch to repair; one only this trace counts keeps the first
    // sketch to reach it.
    const nearestForSheets = nearestBy(
      originIn(
        sheetSources,
        (bodyId) => tracedAt(bodyId, index) ?? sheetTraced.get(bodyId)
      )
    );
    features.slice(index + 1).forEach((reader, offset) => {
      if (isFeatureSuppressed(reader)) return;
      // The flat pattern's trace: what a sheet's pattern may be cut from
      // (every live profile curve and bend line, which covers all the
      // shared provenance names), and what it says any other feature reads.
      const sheetOrigin = nearestForSheets(
        reader.data.featureKind === 'sheet-metal'
          ? sheetMetalStaleSketchReads(
              document,
              reader.data,
              sketch,
              sheetSources
            )
          : featureStaleSketchReads(
              document,
              reader,
              sketch,
              sheetSources.keys()
            )
      );
      if (sheetOrigin) {
        for (const [bodyId, from] of branchBodyIds(
          document,
          features,
          reader
        )) {
          if (!sheetTraced.has(bodyId)) sheetTraced.set(bodyId, sheetOrigin);
          mark(sheetSince, bodyId, from);
        }
        if (reader.data.featureKind === 'sheet-metal') {
          const rank = sheetOrigin === own ? 0 : 1;
          const held = sheets.get(reader.featureId);
          if (!held || rank < held.rank)
            sheets.set(reader.featureId, { origin: sheetOrigin, rank });
        }
      }
      if (sources.size === 0) return;
      // Named for what the feature reads: this sketch's own broken
      // projection first, as the nearest repair, then the first it reads.
      const origin = nearest(
        featureStaleSketchReads(document, reader, sketch, sources.keys())
      );
      if (!origin) return;
      const at = index + 1 + offset;
      const built = new Set(readerResultBodyIds(reader));
      const rank = origin === own ? 0 : 1;
      const resolved = readers.get(at);
      if (!resolved || rank < resolved.rank) readers.set(at, { origin, rank });
      const carried = readers.get(at)!.origin;
      for (const [bodyId, from] of branchBodyIds(document, features, reader)) {
        mark(since, bodyId, from);
        const next: StaleAttribution = built.has(bodyId)
          ? { origin, rank, reader: at }
          : { origin: carried, rank: 2, reader: at };
        attribute(bodyId, next);
        const log = tracedLog.get(bodyId);
        if (log) log.push({ next, from });
        else tracedLog.set(bodyId, [{ next, from }]);
      }
    });
  });
  return { bodies: traced, sheets };
}

/**
 * #2458: the broken sketch a sheet-metal feature folds its own blank or
 * bend lines from, or null when they follow the model. A flat pattern goes
 * to a laser or a punch, so unlike a solid (which an export writes with
 * {@link staleProjectionExportMessage}) one cut from a stale outline is
 * scrap: the pattern is refused instead.
 *
 * The rule is {@link staleProjectionExportBodies}': the feature reads a
 * stale entity of a sketch (a broken linked projection, one resolving on a
 * solid itself built from last-valid geometry, or one a relation ties to
 * either), and only what it reads counts, so a broken construction
 * projection beside an independent blank refuses nothing. A sheet whose
 * body is only downstream of a stale feature (its sketch placed on such a
 * solid's face, say), or edited later by a feature that reads one, still
 * unfolds the blank it reads; its body is named when it is exported as a
 * solid. What a later feature does to the body does not refuse it either:
 * the pattern is of the sheet itself.
 */
export function staleSheetMetalSource(
  document: ProjectDocument,
  featureId: FeatureId
): StaleOrigin | null {
  return (
    staleProjectionAttributions(document).sheets.get(featureId)?.origin ?? null
  );
}

/**
 * #2458: the `stale` entities of `sketch` a sheet's flat pattern may be
 * cut from. Coarser than {@link featureStaleSketchReads} on purpose: a
 * blank's saved profile names the entities it was drawn from, but the
 * kernel finds its cell by area and sample point among every profile curve
 * of the sketch, so a stale curve the profile does not name (a segment
 * replaced by a projection, a profile saved without provenance) can still
 * bound or split it. Every stale non-construction entity of the blank's
 * sketch counts (a live sketch object, not a retired id a relation still
 * names), and every stale bend line, construction or not, by the id its
 * bend names.
 */
function sheetMetalStaleSketchReads(
  document: ProjectDocument,
  data: Extract<FeatureNode['data'], { featureKind: 'sheet-metal' }>,
  sketch: SketchNode,
  stale: ReadonlyMap<string, string>
): string[] {
  const lines = new Set<string>(
    data.bends
      .filter((bend) => bend.line.sketchId === sketch.sketchId)
      .map((bend) => bend.line.objectId)
  );
  const blank = data.sketchId === sketch.sketchId;
  const live = new Set<string>(sketch.objectIds);
  return [...stale.keys()].filter((id) => {
    if (lines.has(id)) return true;
    if (!blank || !live.has(id)) return false;
    // A live profile curve; not a retired id a relation still names (a
    // converted shape's source), which bounds nothing.
    const node = ownEntry(document.nodes, id);
    return node?.kind === 'sketch-object' && !node.data.construction;
  });
}

/** #2458: why a sheet's flat pattern is refused (`staleSheetMetalSource`). */
export function staleFlatPatternMessage(
  sheetName: string,
  origin: StaleOrigin
): string {
  return `“${sheetName}” is folded from the last valid geometry of “${origin.sketchName}”, whose linked projection is broken, so its flat pattern does not follow the edited model. Re-pick or unlink the broken projection to export it.`;
}

/**
 * The bodies `feature` itself builds: its result, a Split's second half, a
 * linked copy's stamps, and the body an in-place Move or direct edit
 * rewrites, as `affectedFeatureTargets` reads a feature's result.
 */
function readerResultBodyIds(feature: FeatureNode): BodyId[] {
  const { data } = feature;
  const result =
    feature.bodyId ??
    (data.featureKind === 'transform' || data.featureKind === 'direct-edit'
      ? data.targetBodyId
      : undefined);
  return [
    ...(result ? [result] : []),
    ...splitOtherBodyIds(data),
    ...transformStampBodyIds(data)
  ];
}

const quoted = (names: readonly string[]) =>
  names.map((name) => `“${name}”`).join(', ');

function subjectOf(names: readonly string[], many = 'bodies'): string {
  return names.length === 1
    ? names[0]!
    : `${names.length} ${many} (${names.join(', ')})`;
}

/** One sentence naming the bodies a failure left without geometry. */
export function omittedExportMessage(
  omitted: readonly OmittedExportBody[]
): string | null {
  if (omitted.length === 0) return null;
  const names = omitted.map((entry) => entry.bodyName);
  const features = [...new Set(omitted.map((entry) => entry.featureName))];
  const one = names.length === 1;
  const cause =
    features.length === 1
      ? `“${features[0]}” failed to rebuild`
      : `${features.length} features failed to rebuild (${quoted(features)})`;
  return `${subjectOf(names)} not exported: ${cause}, so ${one ? 'it has' : 'they have'} no geometry to write. Fix or suppress the failed feature in History to export ${one ? 'it' : 'them'}.`;
}

/**
 * An assembly part Assemble draws from its own configuration row, where a
 * feature failed to rebuild and built nothing for it (`AssemblyRowDraw`
 * `failed`).
 */
export interface RowFailedExportPart {
  partName: string;
  rowName: string;
  featureName: string;
}

/** One sentence naming the parts a failure in their own row left out. */
export function rowFailedExportMessage(
  parts: readonly RowFailedExportPart[]
): string | null {
  if (parts.length === 0) return null;
  const names = parts.map((entry) => entry.partName);
  const causes = [
    ...new Set(
      parts.map((entry) => `“${entry.featureName}” in ${entry.rowName}`)
    )
  ];
  const one = names.length === 1;
  const cause =
    causes.length === 1
      ? `${causes[0]} failed to rebuild`
      : `${causes.length} features failed to rebuild (${causes.join(', ')})`;
  return `${subjectOf(names, 'parts')} not exported: ${cause}, so ${one ? 'it has' : 'they have'} no geometry to write. Fix or suppress the failed feature in that configuration to export ${one ? 'it' : 'them'}.`;
}

/** One sentence naming the bodies written from last-valid sketch geometry. */
export function staleProjectionExportMessage(
  stale: readonly StaleProjectionExportBody[],
  bodyName: (bodyId: BodyId) => string
): string | null {
  if (stale.length === 0) return null;
  const names = stale.map((entry) => bodyName(entry.bodyId));
  const sketches = [...new Set(stale.map((entry) => entry.sketchName))];
  const one = names.length === 1;
  const source =
    sketches.length === 1
      ? `“${sketches[0]}”`
      : `${sketches.length} sketches (${quoted(sketches)})`;
  return `${subjectOf(names)} ${one ? 'is' : 'are'} exported from the last valid geometry of ${source}, whose linked ${sketches.length === 1 ? 'projection is' : 'projections are'} broken, so ${one ? 'it does' : 'they do'} not follow the edited model. Re-pick or unlink the broken projection to update ${one ? 'it' : 'them'}.`;
}
