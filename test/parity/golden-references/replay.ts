/**
 * Replays one stored project and records where each stored face and edge
 * reference lands (design T9, `docs/design/persistent-references.md` §5.2).
 *
 * The build is the ordinary cold one. The re-capture slot
 * (`reference-recapture-slot.ts`) reports every reference lookup it makes
 * with the handle it chose; nothing is replaced. Each handle is then measured
 * directly in the kernel, so "where it landed" never repeats the hash or the
 * witness that chose it.
 */
import { createHash } from 'node:crypto';

import { CommandManager } from '@openzcad/command-system';
import {
  listConversionReferenceSites,
  normalizeDocument,
  type ConversionReferenceSite
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody,
  type BodyId,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';

import { topologyReferenceRepairCommand } from '../../../apps/web/src/lib/topologyReferenceRepairs';
import {
  claimReferenceRecapture,
  referenceRecaptureFeature,
  type FingerprintProbe,
  type ReferenceRecaptureHooks
} from '../../../packages/kernel-adapter/src/reference-recapture-slot';
import type { RemusKernel } from '../../../packages/kernel-adapter/src/remus-runtime';
import { historyKernelOf } from '../../support/exact-adapter-access';

type Point = [number, number, number];

/** Geometry that identifies one face or edge without its hash. */
export interface Landing {
  kind: 'face' | 'edge';
  /** Surface or curve class, as the kernel names it. */
  type: string;
  /** Face area or edge length, document units. */
  size: number;
  /** Area centroid of the face, or arc-length centroid of the edge. */
  point: Point;
  /**
   * Face: its analytic surface parameters, directions up to sign.
   * Edge: the low and high corner of its bounding box.
   */
  carrier: Record<string, number | number[]>;
}

export interface ReferenceResult {
  /**
   * `lineage`, `hash-fallback` or `legacy-hash` as the resolver reports it,
   * `hash-map` for a pick stored as a bare hash, or `lost: <reason>`.
   */
  how: string;
  /** Usually one; a pick looked up on several solids may land on more. */
  on: Landing[];
}

export interface ReplayResult {
  /** Every rebuild warning, verbatim. */
  warnings: string[];
  /** Reference repairs the build proposes: `<kind> <feature name>`. */
  repairs: string[];
  /** `Feature name (node id) field` → where the reference resolved. */
  references: Record<string, ReferenceResult>;
  /** Volume of each body left at the end of history, by name and id. */
  volumes: Record<string, number>;
  /**
   * Published face and edge hashes of the plain bodies: those built before
   * the first feature that holds a reference.
   */
  hashes: Record<string, { faces: number[]; edges: number[] }>;
  /** Where each datum point was built, by feature. Absent without any. */
  datums?: Record<string, Point>;
}

export interface Replay {
  result: ReplayResult;
  /** The state the app would read its reference repairs from. */
  derived: DerivedState;
}

/** The document exactly as stored, opened the way the app opens it. */
export function openStoredProject(text: string): ProjectDocument {
  return normalizeDocument(JSON.parse(text) as ProjectDocument);
}

/** Digest of a stored document's content; formatting does not change it. */
export function documentDigest(text: string): string {
  return createHash('sha256')
    .update(JSON.stringify(JSON.parse(text)))
    .digest('hex');
}

/**
 * The same document as saved before references carried lineage: every stored
 * v5 reference that sits beside its hash is deleted, and nothing else. A
 * reference with no hash beside it (a wrap's face, a datum's) has no older
 * form and stays. Null when nothing was deleted.
 */
export function hashOnlyVariant(
  document: ProjectDocument
): ProjectDocument | null {
  let stripped = 0;
  const strip = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    const holder = value as Record<string, unknown>;
    for (const key of Object.keys(holder)) {
      const hashKey = key
        .replace(/References$/, 'Hashes')
        .replace(/Reference$/, 'Hash');
      if (hashKey !== key && holder[hashKey] !== undefined) {
        delete holder[key];
        stripped += 1;
      } else strip(holder[key]);
    }
  };
  const copy = structuredClone(document);
  strip(copy.nodes);
  return stripped > 0 ? copy : null;
}

// ---------------------------------------------------------------- geometry

/** Chord deflection for centroids and boxes, document units. */
const SAMPLE_DEFLECTION = 0.01;

const rounded = (value: number): number => {
  const result = Number(value.toFixed(9));
  return result === 0 ? 0 : result;
};
const roundedPoint = (point: readonly number[]): Point =>
  [0, 1, 2].map((axis) => rounded(point[axis]!)) as Point;

function weightedMean(parts: { weight: number; at: number[] }[]): Point {
  const total = parts.reduce((sum, part) => sum + part.weight, 0);
  return roundedPoint(
    [0, 1, 2].map(
      (axis) =>
        parts.reduce((sum, part) => sum + part.weight * part.at[axis]!, 0) /
        total
    )
  );
}

const pointOf = (values: ArrayLike<number>, index: number): Point => [
  values[index * 3]!,
  values[index * 3 + 1]!,
  values[index * 3 + 2]!
];
const mean = (points: Point[]): number[] =>
  [0, 1, 2].map(
    (axis) =>
      points.reduce((sum, point) => sum + point[axis]!, 0) / points.length
  );
const minus = (a: Point, b: Point): Point => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2]
];

/** Surface parameters with every direction's first real component positive. */
function faceCarrier(
  kernel: RemusKernel,
  face: number
): Record<string, number | number[]> {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(kernel.getAnalyticSurfaceParams(face)) as typeof raw;
  } catch {
    return {}; // A freeform face has no analytic carrier.
  }
  const carrier: Record<string, number | number[]> = {};
  let flip = 1;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'number') carrier[key] = rounded(value);
    else if (Array.isArray(value) && value.every(Number.isFinite)) {
      const direction = key === 'normal' || key === 'axis';
      const lead = (value as number[]).find((part) => Math.abs(part) > 1e-6);
      const sign = direction && lead !== undefined && lead < 0 ? -1 : 1;
      if (key === 'normal') flip = sign;
      carrier[key] = (value as number[]).map((part) => rounded(part * sign));
    }
  }
  if (typeof carrier.d === 'number') carrier.d = rounded(carrier.d * flip);
  return carrier;
}

function measure(
  kernel: RemusKernel,
  kind: 'face' | 'edge',
  handle: number
): Landing {
  if (kind === 'face') {
    const mesh = kernel.tessellateFace(handle, SAMPLE_DEFLECTION);
    try {
      const { positions, indices } = mesh;
      const triangles = [];
      for (let index = 0; index < indices.length; index += 3) {
        const [a, b, c] = [0, 1, 2].map((corner) =>
          pointOf(positions, indices[index + corner]!)
        ) as [Point, Point, Point];
        const [u, v] = [minus(b, a), minus(c, a)];
        triangles.push({
          weight: Math.hypot(
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0]
          ),
          at: mean([a, b, c])
        });
      }
      return {
        kind,
        type: kernel.getSurfaceType(handle),
        size: rounded(kernel.faceArea(handle, SAMPLE_DEFLECTION)),
        point: weightedMean(triangles),
        carrier: faceCarrier(kernel, handle)
      };
    } finally {
      mesh.free();
    }
  }
  const samples = kernel.sampleEdge(handle, SAMPLE_DEFLECTION);
  const points = Array.from({ length: samples.length / 3 }, (_, index) =>
    pointOf(samples, index)
  );
  const corner = (pick: (...values: number[]) => number) =>
    roundedPoint(
      [0, 1, 2].map((axis) => pick(...points.map((point) => point[axis]!)))
    );
  return {
    kind,
    type: kernel.getEdgeCurveType(handle),
    size: rounded(kernel.edgeLength(handle)),
    point: weightedMean(
      points.slice(1).map((point, index) => ({
        weight: Math.hypot(...minus(point, points[index]!)),
        at: mean([point, points[index]!])
      }))
    ),
    carrier: { low: corner(Math.min), high: corner(Math.max) }
  };
}

// ---------------------------------------------------------------- lookups

interface Lookup {
  key: string;
  how: string;
  handles: number[];
}

/** A hash → handles map that reports each `get`. */
class ObservedMap extends Map<number, number[]> {
  constructor(
    source: Map<number, number[]>,
    private readonly onGet: (hash: number, handles: number[]) => void
  ) {
    super(source);
  }

  override get(hash: number): number[] | undefined {
    const handles = super.get(hash);
    this.onGet(hash, handles ?? []);
    return handles;
  }
}

function lookupKey(
  feature: string | null,
  kind: string,
  hash: number,
  lineageName = ''
): string {
  return [feature, kind, hash, lineageName].join('|');
}

/** Records every reference lookup of a build, measured as it happens. */
class LookupRecorder implements ReferenceRecaptureHooks {
  readonly results = new Map<string, ReferenceResult>();

  constructor(
    private readonly adapter: ExactKernelAdapter,
    /** The keys of the document's stored references; others are ignored. */
    private readonly wanted: ReadonlySet<string>
  ) {}

  private record(kind: 'face' | 'edge', { key, how, handles }: Lookup): void {
    if (!this.wanted.has(key)) return;
    const known = this.results.get(key);
    if (handles.length === 0) {
      // A pick on a body of several solids is tried on each: a miss counts
      // only when no solid has it.
      if (!known) this.results.set(key, { how, on: [] });
      return;
    }
    const kernel = historyKernelOf(this.adapter);
    if (!kernel) throw new Error('A lookup ran outside a build.');
    const on = known?.on ?? [];
    for (const handle of handles) {
      const landing = measure(kernel, kind, handle);
      if (
        !on.some((other) => JSON.stringify(other) === JSON.stringify(landing))
      )
        on.push(landing);
    }
    this.results.set(key, { how, on });
  }

  resolveTopology: ReferenceRecaptureHooks['resolveTopology'] = (
    reference,
    _candidates,
    _availability,
    resolve
  ) => {
    const result = resolve(reference);
    const handle =
      result.status === 'resolved' ? result.candidate.value : undefined;
    if (result.status === 'resolved' && typeof handle !== 'number')
      throw new Error('A resolved reference carries no kernel handle.');
    this.record(reference.kind, {
      key: lookupKey(
        referenceRecaptureFeature(),
        reference.kind,
        reference.currentHash,
        'lineageName' in reference ? reference.lineageName : ''
      ),
      how: result.status === 'resolved' ? result.via : `lost: ${result.reason}`,
      handles: typeof handle === 'number' ? [handle] : []
    });
    return result;
  };

  fingerprintMap(
    map: Map<number, number[]>,
    probe: FingerprintProbe
  ): Map<number, number[]> {
    return new ObservedMap(map, (hash, handles) =>
      this.record(probe.kind, {
        key: lookupKey(referenceRecaptureFeature(), probe.kind, hash),
        how:
          handles.length === 1
            ? 'hash-map'
            : handles.length === 0
              ? 'lost: hash-not-found'
              : 'lost: ambiguous-hash',
        handles
      })
    );
  }

  /** Sketch regions resolve without the kernel; nothing to observe. */
  resolveProfile: ReferenceRecaptureHooks['resolveProfile'] = (
    reference,
    _profiles,
    resolve
  ) => resolve(reference);
}

/** The feature whose build looks up what a node stores. */
function lookupFeature(
  document: ProjectDocument,
  nodeId: string
): string | undefined {
  const node = document.nodes[nodeId];
  if (node?.kind === 'feature') return node.featureId;
  const sketch =
    node?.kind === 'sketch-object' && node.parentId
      ? document.nodes[node.parentId]
      : node;
  if (sketch?.kind !== 'sketch') return undefined;
  for (const other of Object.values(document.nodes))
    if (
      other.kind === 'feature' &&
      other.data.featureKind === 'sketch' &&
      other.data.sketchId === sketch.sketchId
    )
      return other.featureId;
  return undefined;
}

type TopologySite = Extract<
  ConversionReferenceSite,
  { kind: 'topology' | 'hash' }
>;

/**
 * Every stored face and edge reference. A hash stored beside the v5
 * reference it belongs to is one reference, not two; sketch-region
 * fingerprints name no kernel geometry.
 */
export function storedReferences(document: ProjectDocument): TopologySite[] {
  const sites = listConversionReferenceSites(document).filter(
    (site): site is TopologySite =>
      site.kind === 'topology' ||
      (site.kind === 'hash' && site.profile === undefined)
  );
  const named = new Set(
    sites.flatMap((site) =>
      site.kind === 'topology'
        ? [`${site.nodeId}|${site.reference.currentHash}`]
        : []
    )
  );
  return sites.filter(
    (site) =>
      site.kind === 'topology' || !named.has(`${site.nodeId}|${site.hash}`)
  );
}

/** The lookup keys a stored reference may be resolved under. */
function siteKeys(document: ProjectDocument, site: TopologySite): string[] {
  const feature = lookupFeature(document, site.nodeId) ?? null;
  return site.kind === 'topology'
    ? [
        lookupKey(
          feature,
          site.reference.kind,
          site.reference.currentHash,
          site.reference.lineageName
        )
      ]
    : [
        lookupKey(feature, 'face', site.hash),
        lookupKey(feature, 'edge', site.hash)
      ];
}

// ---------------------------------------------------------------- bodies

function plainBodies(document: ProjectDocument): BodyId[] {
  const holders = new Set(
    storedReferences(document).map((site) =>
      lookupFeature(document, site.nodeId)
    )
  );
  const first = document.featureOrder.findIndex((id) => holders.has(id));
  const before = new Set<string>(
    first < 0 ? document.featureOrder : document.featureOrder.slice(0, first)
  );
  return document.bodyOrder.filter((bodyId) =>
    Object.values(document.nodes).some(
      (node) =>
        node.kind === 'body' &&
        node.bodyId === bodyId &&
        before.has(node.featureId)
    )
  );
}

const featureName = (document: ProjectDocument, featureId: string): string =>
  Object.values(document.nodes).find(
    (node) => node.kind === 'feature' && node.featureId === featureId
  )?.name ?? featureId;

function repairsOf(document: ProjectDocument, derived: DerivedState): string[] {
  const nameOf = (featureId: string) => featureName(document, featureId);
  return [
    ...(derived.referenceRepairs ?? []).map(
      (repair) => `edge references ${nameOf(repair.featureId)}`
    ),
    ...(derived.faceReferenceRepairs ?? []).map(
      (repair) => `face reference ${nameOf(repair.featureId)}`
    ),
    ...(derived.edgeHashRepairs ?? []).map(
      (repair) => `edge hashes ${nameOf(repair.featureId)}`
    )
  ].sort();
}

const holderOf = (site: TopologySite) => `${site.subject} ${site.field}`;
const hashOf = (site: TopologySite) =>
  site.kind === 'topology' ? site.reference.currentHash : site.hash;

/**
 * The document after the app has stored the repairs `derived` proposes, with
 * the app's own command. A repair the command does not take stays unapplied,
 * so the next rebuild proposes it again.
 */
export function applyRepairs(
  document: ProjectDocument,
  derived: DerivedState
): ProjectDocument {
  const command = topologyReferenceRepairCommand(document, derived);
  return command ? new CommandManager(document).normalize(command) : document;
}

/**
 * What a rebuild of the repaired document must give, from the pinned result
 * of the document before: the same warnings, volumes and landings, every
 * repaired hash now resolving by its lineage, and nothing left to repair.
 */
export function expectedAfterRepairs(
  document: ProjectDocument,
  repaired: ProjectDocument,
  expected: ReplayResult
): ReplayResult {
  const after = storedReferences(repaired);
  return {
    ...expected,
    repairs: [],
    references: Object.fromEntries(
      storedReferences(document).flatMap((site) => {
        const pinned = expected.references[holderOf(site)];
        if (!pinned) return [];
        const now = after.find(
          (other) =>
            other.nodeId === site.nodeId && hashOf(other) === hashOf(site)
        );
        return [
          [
            holderOf(now ?? site),
            site.kind === 'hash' && now?.kind === 'topology'
              ? { ...pinned, how: 'lineage' }
              : pinned
          ]
        ];
      })
    )
  };
}

/** Rebuilds `document` on a fresh adapter and reports what it found. */
export async function replayProject(
  document: ProjectDocument
): Promise<Replay> {
  const claim = claimReferenceRecapture();
  if (!claim) throw new Error('Another build holds the re-capture slot.');
  const adapter = await createExactKernelAdapter();
  try {
    const sites = storedReferences(document).map((site) => ({
      holder: holderOf(site),
      keys: siteKeys(document, site)
    }));
    const recorder = new LookupRecorder(
      adapter,
      new Set(sites.flatMap((site) => site.keys))
    );
    const derived = await claim.build(recorder, () =>
      adapter.syncDocument(document)
    );
    const name = (bodyId: BodyId) =>
      `${derived.bodyRepresentations[bodyId]!.name} (${bodyId})`;
    const built = document.bodyOrder.filter(
      (bodyId) => derived.bodyRepresentations[bodyId]
    );
    const datums = Object.entries(derived.datumPoints ?? {}).map(
      ([featureId, { x, y, z }]): [string, Point] => [
        `${featureName(document, featureId)} (${featureId})`,
        roundedPoint([x, y, z])
      ]
    );
    const result: ReplayResult = {
      warnings: [...derived.warnings],
      repairs: repairsOf(document, derived),
      references: Object.fromEntries(
        sites.map(({ holder, keys }) => [
          holder,
          keys.map((key) => recorder.results.get(key)).find(Boolean) ?? {
            how: 'lost: never looked up',
            on: []
          }
        ])
      ),
      volumes: Object.fromEntries(
        built
          .filter((bodyId) => !derived.bodyRepresentations[bodyId]!.consumed)
          .map((bodyId) => [
            name(bodyId),
            derived.bodyRepresentations[bodyId]!.volume
          ])
      ),
      hashes: Object.fromEntries(
        plainBodies(document)
          .filter((bodyId) => derived.bodyRepresentations[bodyId])
          .map((bodyId) => {
            const { topology } = requireExactBody(
              derived.bodyRepresentations[bodyId]!
            );
            const sorted = (entries: readonly { hash: number }[] = []) =>
              entries.map((entry) => entry.hash).sort((a, b) => a - b);
            return [
              name(bodyId),
              {
                faces: sorted(topology?.faces),
                edges: sorted(topology?.edges)
              }
            ];
          })
      ),
      ...(datums.length > 0 ? { datums: Object.fromEntries(datums) } : {})
    };
    return { result, derived };
  } finally {
    adapter.dispose();
    claim.release();
  }
}
