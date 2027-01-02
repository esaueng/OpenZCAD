import {
  isFeatureSuppressed,
  type BodyId,
  type FeatureId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import { listFeaturesInOrder } from './feature-order';
import { findBodyNode, findFeature } from './node-queries';

/**
 * M11: what a re-pick of a Boolean's bodies would break downstream.
 *
 * A Boolean names each result face and edge for the operand slot it came
 * from, by position: `boolean.face.operand.<i>.<the operand's own name>`
 * (and `boolean.edge.between.<slot>.<name>|<slot>.<name>` for an edge two
 * operands made). The operand's name carries no document id, so two boxes
 * name their faces alike. Changing which body stands at a position
 * therefore re-points every stored reference to that slot at another body's
 * face with the same box-relative name, or at nothing: a Union of Block and
 * Post re-picked as Post and Block puts an offset of Post's wall on Block's
 * end, with no warning. So a re-pick that changes the body at a position a
 * later reference reads through is refused, naming what reads it; it is
 * never rebound.
 *
 * What counts as reading a slot:
 * - a stored reference produced by the Boolean itself (its faces and edges
 *   carried unchanged through later fillets, offsets and moves keep that
 *   producer), read exactly from its slot prefix;
 * - a reference produced by a later feature that builds on the Boolean's
 *   result (a pattern or another Boolean wraps the names it inherits in a
 *   prefix of its own), read conservatively: every `operand.<i>.` segment
 *   past that feature's own leading slot counts, so a deeper Boolean's slot
 *   with the same index may refuse a re-pick that would in fact be safe. It
 *   never misses one.
 * - a Boolean that may pass its Base through unchanged (one with
 *   `activeWhen`, which a configuration or parameter can turn off, one that
 *   is suppressed, or one a configuration row's suppression column can
 *   suppress) adds no prefix of its own there, so the names a
 *   later feature publishes from it carry the Base's own names alone. Every
 *   such reference is then taken to read the Base as well.
 *
 * Positions whose body is unchanged (a tool added at the end, the last tool
 * removed while nothing reads it, the operation or Keep originals changed)
 * break nothing. A reference held by hash alone carries no slot: its own
 * replay refuses it if its face is gone.
 */
export interface BooleanRepickBreak {
  /** The node holding the reference: a feature, sketch or other node. */
  holderName: string;
  /** The operand bodies, by their old position, that it reads through. */
  operandBodyIds: BodyId[];
}

const OWN_SLOT = /^boolean\.(?:face|edge)\.(operand\.(\d+)|target|tool)\./;
const OWN_BETWEEN = /^boolean\.edge\.between\.(.*)$/;
const SLOT_AT_START = /^(?:operand\.(\d+)|(target)|(tool))\./;
const ANY_OPERAND = /(?:^|[.|])operand\.(\d+)\./g;
const WRAPPER =
  /^(?:boolean\.(?:face|edge)\.(?:operand\.\d+|target|tool)|pattern\.(?:face|edge)\.instance\.\d+)\./;

type Slot = number | 'target' | 'tool';

function slotOf(match: RegExpMatchArray): Slot {
  if (match[2] !== undefined) return Number(match[2]);
  return match[1] === 'target' ? 'target' : 'tool';
}

/** The slots a name the Boolean itself published reads through. */
function ownSlots(lineageName: string): Slot[] {
  const between = OWN_BETWEEN.exec(lineageName);
  if (between) {
    return between[1]!.split('|').flatMap((part) => {
      const match = SLOT_AT_START.exec(part);
      if (!match) return [];
      return [
        match[1] !== undefined
          ? Number(match[1])
          : match[2] !== undefined
            ? ('target' as const)
            : ('tool' as const)
      ];
    });
  }
  const match = OWN_SLOT.exec(lineageName);
  return match ? [slotOf(match)] : [];
}

/** Every operand index a later feature's name might read through. */
function inheritedSlots(lineageName: string): Slot[] {
  const inner = lineageName.replace(WRAPPER, '');
  return [...inner.matchAll(ANY_OPERAND)].map((match) => Number(match[1]));
}

interface StoredName {
  producingFeatureId: FeatureId;
  lineageName: string;
}

function isStoredName(value: unknown): value is StoredName {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as StoredName).producingFeatureId === 'string' &&
    typeof (value as StoredName).lineageName === 'string'
  );
}

function collectNames(value: unknown, into: StoredName[], depth = 0): void {
  if (depth > 64 || typeof value !== 'object' || value === null) return;
  if (isStoredName(value)) into.push(value);
  if (Array.isArray(value)) {
    for (const item of value) collectNames(item, into, depth + 1);
    return;
  }
  for (const item of Object.values(value)) {
    collectNames(item, into, depth + 1);
  }
}

/** The Boolean and every later feature that builds on what it made. */
function featuresOnResult(
  document: ProjectDocument,
  boolean: FeatureNode
): Set<FeatureId> {
  const features = listFeaturesInOrder(document);
  const at = features.findIndex(
    (feature) => feature.featureId === boolean.featureId
  );
  const onChain = new Set<FeatureId>([boolean.featureId]);
  const bodies = new Set<string>(boolean.bodyId ? [boolean.bodyId] : []);
  const madeBy = (featureId: FeatureId) =>
    Object.values(document.nodes).flatMap((node) =>
      node.kind === 'body' && node.featureId === featureId ? [node.bodyId] : []
    );
  for (const feature of features.slice(at + 1)) {
    const names: string[] = [];
    const scan = (value: unknown, depth = 0): void => {
      if (depth > 32) return;
      if (typeof value === 'string') names.push(value);
      else if (typeof value === 'object' && value !== null) {
        for (const item of Object.values(value)) scan(item, depth + 1);
      }
    };
    scan(feature.data);
    if (!names.some((name) => bodies.has(name))) continue;
    onChain.add(feature.featureId);
    if (feature.bodyId) bodies.add(feature.bodyId);
    for (const bodyId of madeBy(feature.featureId)) bodies.add(bodyId);
  }
  return onChain;
}

/**
 * The stored references a change of `featureId`'s operands from what it
 * holds to `nextTargetBodyIds` would re-point, by the node that holds them.
 * Empty when no position changes body, or nothing reads a changed one.
 */
export function booleanRepickBreaks(
  document: ProjectDocument,
  featureId: FeatureId,
  nextTargetBodyIds: readonly BodyId[]
): BooleanRepickBreak[] {
  const feature = findFeature(document, featureId);
  if (!feature || feature.data.featureKind !== 'boolean') return [];
  const before = feature.data.targetBodyIds;
  const changed = (index: number) => before[index] !== nextTargetBodyIds[index];
  const slotChanged = (slot: Slot): number[] => {
    if (slot === 'target') return changed(0) ? [0] : [];
    if (slot === 'tool') {
      return before.flatMap((_, index) =>
        index > 0 && changed(index) ? [index] : []
      );
    }
    return slot < before.length && changed(slot) ? [slot] : [];
  };
  if (!before.some((_, index) => changed(index))) return [];
  const chain = featuresOnResult(document, feature);
  const passesBase =
    feature.data.activeWhen !== undefined ||
    isFeatureSuppressed(feature) ||
    // A configuration row may suppress it, whichever row is active now.
    (document.configurations?.columns ?? []).some(
      (column) =>
        column.kind === 'suppression' && column.featureId === featureId
    );
  const breaks = new Map<string, { name: string; indices: Set<number> }>();
  const record = (holder: string, name: string, indices: number[]) => {
    if (indices.length === 0) return;
    const entry = breaks.get(holder) ?? { name, indices: new Set<number>() };
    for (const index of indices) entry.indices.add(index);
    breaks.set(holder, entry);
  };
  const scanHolder = (holder: string, name: string, value: unknown) => {
    const names: StoredName[] = [];
    collectNames(value, names);
    for (const stored of names) {
      if (stored.producingFeatureId === featureId) {
        record(holder, name, ownSlots(stored.lineageName).flatMap(slotChanged));
      } else if (chain.has(stored.producingFeatureId)) {
        const slots: Slot[] = inheritedSlots(stored.lineageName);
        record(
          holder,
          name,
          (passesBase ? [0, ...slots] : slots).flatMap(slotChanged)
        );
      }
    }
  };
  for (const [id, node] of Object.entries(document.nodes)) {
    if (node.kind === 'feature' && node.featureId === featureId) continue;
    // A sketch entity's reference (a projected edge) is its sketch's.
    const parent =
      node.kind === 'sketch-object' && node.parentId
        ? document.nodes[node.parentId]
        : undefined;
    scanHolder(parent?.id ?? id, parent?.name ?? node.name, node);
  }
  if (document.drawings) scanHolder('drawings', 'Drawings', document.drawings);
  if (document.pmi) scanHolder('pmi', 'Model annotations', document.pmi);
  for (const study of document.simulation?.studies ?? [])
    scanHolder(study.studyId, study.name, study);
  if (document.assembly) scanHolder('assembly', 'Assembly', document.assembly);
  return [...breaks.values()].map((entry) => ({
    holderName: entry.name,
    operandBodyIds: [...entry.indices]
      .sort((a, b) => a - b)
      .map((index) => before[index]!)
  }));
}

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * The sentence a refused re-pick shows, or null when `nextTargetBodyIds`
 * breaks nothing: what reads through a changed position, and from which
 * operand, by name.
 */
export function booleanRepickRefusal(
  document: ProjectDocument,
  featureId: FeatureId,
  nextTargetBodyIds: readonly BodyId[]
): string | null {
  const breaks = booleanRepickBreaks(document, featureId, nextTargetBodyIds);
  if (breaks.length === 0) return null;
  const feature = findFeature(document, featureId)!;
  const holders = breaks.map((entry) => entry.holderName);
  const operands = [
    ...new Set(breaks.flatMap((entry) => entry.operandBodyIds))
  ].map((bodyId) => findBodyNode(document, bodyId)?.name ?? 'a body');
  const them = holders.length === 1 ? holders[0]! : 'them';
  return (
    `${feature.name} cannot change its bodies this way: ${listed(holders)} ` +
    `${holders.length === 1 ? 'uses' : 'use'} faces or edges from ` +
    `${listed(operands)}, which would move onto another body. ` +
    `Edit or delete ${them} first.`
  );
}

/** Throws {@link booleanRepickRefusal}'s sentence when there is one. */
export function assertBooleanRepickKeepsReferences(
  document: ProjectDocument,
  featureId: FeatureId,
  nextTargetBodyIds: readonly BodyId[]
): void {
  const refusal = booleanRepickRefusal(document, featureId, nextTargetBodyIds);
  if (refusal) throw new Error(refusal);
}
