import { useEffect, useMemo, useRef, useState } from 'react';
import type { DrawRowRequest } from '@openzcad/kernel-adapter/exact';
import type { ProjectDocument } from '@openzcad/shared';
import { readDrawRow } from './evaluateDrawingRow';
import { rowBodiesBytes, TOPOLOGY_RECORD_BYTES } from './rowBodies';
import {
  isWaiting,
  type DrawingRowBuild,
  type RequestDrawRow
} from './rowBuild';
import { ROW_SEPARATOR } from './viewConfigurations';

/**
 * F06 (#2463): Draw's one cache of configuration rows, by request key: a
 * row (and the model content its key holds) with what Draw asks of it.
 * Each entry is the whole of one worker answer (`drawConfigurationRow`):
 * nothing Draw draws of a row is asked for, kept or matched apart from it.
 *
 * - `loading`: asked for, not answered.
 * - `ready`: the row built, or stood in; a stand-in that waited on a font or
 *   a source is held only for the fonts it was built with (`waitingAt`),
 *   never as settled: once one lands it is asked for again.
 * - `failed`: the row cannot be built, with why: settled.
 * - `outage`: the worker could not answer, `attempts` times in a row. Never
 *   the row's answer: asked again (capped) only when the worker respawns, a
 *   font or a source lands, or the content changes (a new key).
 */
export type DrawRowEntry =
  | { state: 'loading' }
  | {
      state: 'ready';
      read: Exclude<DrawingRowBuild, { kind: 'failed' }>;
      waitingAt?: string;
    }
  | { state: 'failed'; read: Extract<DrawingRowBuild, { kind: 'failed' }> }
  | { state: 'outage'; message: string; attempts: number };

type Stored =
  | { state: 'loading'; rowKey: string }
  | {
      state: 'ready';
      rowKey: string;
      read: Exclude<DrawingRowBuild, { kind: 'failed' }>;
      waitingAt?: string;
    }
  | {
      state: 'failed';
      rowKey: string;
      read: Extract<DrawingRowBuild, { kind: 'failed' }>;
    }
  | {
      state: 'outage';
      rowKey: string;
      message: string;
      attempts: number;
      /** The worker spawn and fonts it was refused under. */
      trigger: string;
    };

/** Tries of one request before it is an outage. */
export const DRAW_ROW_ATTEMPTS = 3;

/** By `${projectId}${ROW_SEPARATOR}${request key}`, oldest first. */
const cache = new Map<string, Stored>();

/** One request for a row: its key, and what is asked of the row. */
export interface DrawRowAsk {
  key: string;
  request: DrawRowRequest;
}

/**
 * The request key of `rowKey` (a row and its model content) with
 * `request`: the bodies and section cuts Draw asks of it. Another view on
 * the row asks again for the whole set, under a new key.
 */
export function drawRowKey(rowKey: string, request: DrawRowRequest): string {
  const bodies = [...new Set(request.bodyIds)].sort().join(',');
  const sections = request.sections
    .map((section) => `${section.key}=${[...section.bodyIds].sort().join(',')}`)
    .sort()
    .join(';');
  return `${rowKey}${ROW_SEPARATOR}${bodies}${ROW_SEPARATOR}${sections}`;
}

/** Forgets every row Draw holds (a reset of Draw's caches; tests). */
export function resetDrawRows(): void {
  cache.clear();
}

/**
 * The bodies each row of `projectId` holds, by row key: what Draw keeps
 * of other rows' builds (tests).
 */
export function heldDrawRowBodies(projectId: string): Record<string, string[]> {
  const held: Record<string, string[]> = {};
  const prefix = `${projectId}${ROW_SEPARATOR}`;
  for (const [id, entry] of cache)
    if (id.startsWith(prefix) && entry.state === 'ready')
      held[entry.rowKey] = Object.keys(entry.read.built.bodies).sort();
  return held;
}

/** A mesh's buffers, in bytes. */
function meshBytes(mesh: {
  vertices: ArrayBufferView;
  indices: ArrayBufferView;
  edges: readonly ArrayBufferView[];
}): number {
  return (
    mesh.vertices.byteLength +
    mesh.indices.byteLength +
    mesh.edges.reduce((sum, edge) => sum + edge.byteLength, 0)
  );
}

/**
 * About what a row's document holds, in bytes: a flat allowance per node.
 * Approximate, as `rowBodiesBytes`' record allowance is.
 */
const DOCUMENT_NODE_BYTES = 1024;

/**
 * #2463: everything an answer keeps alive, in bytes: its display bodies
 * (`rowBodiesBytes`), every tessellation and every cut's buffers, and an
 * estimate for its row document. #2554: a cut's edge records count as
 * `rowBodiesBytes` counts a body's, their sampled points included.
 */
export function drawRowBytes(
  read: Exclude<DrawingRowBuild, { kind: 'failed' }>
): number {
  let bytes = rowBodiesBytes(read.built.bodies);
  for (const mesh of Object.values(read.built.tessellations))
    bytes += meshBytes(mesh);
  for (const section of Object.values(read.built.sections))
    if ('bodies' in section)
      for (const body of Object.values(section.bodies)) {
        bytes += meshBytes(body) + body.cutFaces.length * 8;
        for (const edge of body.edgeTopology)
          bytes += TOPOLOGY_RECORD_BYTES + edge.points.length * 8;
      }
  bytes += Object.keys(read.row.nodes).length * DOCUMENT_NODE_BYTES;
  return bytes;
}

function storedBytes(entry: Stored): number {
  return entry.state === 'ready' ? drawRowBytes(entry.read) : 0;
}

/**
 * Keeps what `wanted` names, and of the rest, newest first, what fits
 * `budgetBytes`.
 */
function evict(
  projectId: string,
  wanted: ReadonlySet<string>,
  budgetBytes: number
): void {
  const prefix = `${projectId}${ROW_SEPARATOR}`;
  const others = [...cache].filter(
    ([id, entry]) =>
      !wanted.has(id) && entry.state !== 'loading' && id.startsWith(prefix)
  );
  let bytes = others.reduce((sum, [, entry]) => sum + storedBytes(entry), 0);
  for (const [id, entry] of others) {
    if (bytes <= budgetBytes) break;
    cache.delete(id);
    bytes -= storedBytes(entry);
  }
}

/** An entry as a reader sees it now: a superseded waiting build is not. */
function shown(entry: Stored | undefined, resources: string): DrawRowEntry {
  if (!entry || entry.state === 'loading') return { state: 'loading' };
  if (entry.state === 'ready') {
    if (entry.waitingAt !== undefined && entry.waitingAt !== resources)
      return { state: 'loading' };
    return entry.waitingAt !== undefined
      ? { state: 'ready', read: entry.read, waitingAt: entry.waitingAt }
      : { state: 'ready', read: entry.read };
  }
  if (entry.state === 'failed') return { state: 'failed', read: entry.read };
  return {
    state: 'outage',
    message: entry.message,
    attempts: entry.attempts
  };
}

/**
 * F06 (#2463): each row Draw asks for, by row key, as the one cache holds
 * it, asking the worker for what it does not hold. A request is asked once
 * per key; the worker's refusals are tried again in the same request, up to
 * `DRAW_ROW_ATTEMPTS`, and then held as an outage, asked again only when
 * the worker respawns (`workerSpawns`), a font or a source lands
 * (`resources`), the model is built again (`active` returns), or the key
 * changes. Nothing is set while nothing settles: a render never asks again
 * by itself.
 */
export function useDrawRows(
  asks: ReadonlyMap<string, DrawRowAsk>,
  /** Whether rows are wanted now (the model is built). */
  active: boolean,
  document: ProjectDocument,
  requestDrawRow: RequestDrawRow | undefined,
  resources: string,
  workerSpawns: number,
  /** What rows no sheet asks for may keep, in bytes (`rowBodiesBytes`). */
  budgetBytes: number
): ReadonlyMap<string, DrawRowEntry> {
  const projectId = document.projectId;
  const latest = useRef({ document, requestDrawRow, asks, budgetBytes });
  latest.current = { document, requestDrawRow, asks, budgetBytes };
  const lifetime = useRef<AbortController | null>(null);
  const [revision, setRevision] = useState(0);
  /** Counts the model coming back built: a recovery, as a respawn is. */
  const recoveries = useRef(0);
  const wasActive = useRef(active);
  useEffect(() => {
    const owned = new AbortController();
    lifetime.current = owned;
    return () => {
      owned.abort();
      lifetime.current = null;
    };
  }, []);
  const signature = JSON.stringify(
    [...asks].map(([rowKey, ask]) => [rowKey, ask.key]).sort()
  );
  const hasRequest = requestDrawRow !== undefined;
  useEffect(() => {
    const {
      document: current,
      requestDrawRow: request,
      asks: wanted,
      budgetBytes: budget
    } = latest.current;
    const ids = new Set(
      [...wanted.values()].map(
        (ask) => `${projectId}${ROW_SEPARATOR}${ask.key}`
      )
    );
    evict(projectId, ids, budget);
    if (active && !wasActive.current) recoveries.current += 1;
    wasActive.current = active;
    if (!active || !request || !lifetime.current) return;
    const { signal } = lifetime.current;
    // #2855: what this hook is now told of a settled request: its lifetime
    // as it is now, which a Strict Mode replay renews (the request asked
    // under the one before it is aborted, while the replay skipped the row
    // as loading), and a real unmount ends. Nothing for an unmounted hook.
    const notify = () => {
      const live = lifetime.current;
      if (live && !live.signal.aborted) setRevision((value) => value + 1);
    };
    const trigger = `${workerSpawns}|${resources}|${recoveries.current}`;
    for (const [rowKey, ask] of wanted) {
      const id = `${projectId}${ROW_SEPARATOR}${ask.key}`;
      const held = cache.get(id);
      if (held?.state === 'loading' || held?.state === 'failed') continue;
      if (held?.state === 'ready' && shown(held, resources).state === 'ready')
        continue;
      // Held until the worker respawns or a font lands: no render asks.
      if (held?.state === 'outage' && held.trigger === trigger) continue;
      cache.set(id, { state: 'loading', rowKey });
      const rowId = rowKey.split(ROW_SEPARATOR)[0]!;
      const settle = (entry: Stored | null) => {
        if (cache.get(id)?.state !== 'loading') return;
        if (entry) cache.set(id, entry);
        else cache.delete(id);
        // Its sheet may have left the screen while it was being built: kept
        // within the budget, by the requests as they are now.
        const now = latest.current;
        evict(
          projectId,
          new Set(
            [...now.asks.values()].map(
              (ask) => `${projectId}${ROW_SEPARATOR}${ask.key}`
            )
          ),
          now.budgetBytes
        );
        notify();
      };
      const attempt = (tries: number): void => {
        request(current, rowId, ask.request, signal)
          .then((result) => readDrawRow(result, rowId))
          .then(
            (read) =>
              settle(
                read.kind === 'failed'
                  ? { state: 'failed', rowKey, read }
                  : isWaiting(read)
                    ? { state: 'ready', rowKey, read, waitingAt: resources }
                    : { state: 'ready', rowKey, read }
              ),
            (error: unknown) => {
              if (signal.aborted) {
                if (cache.get(id)?.state === 'loading') {
                  cache.delete(id);
                  // A replay that skipped it as loading asks for it again.
                  notify();
                }
                return;
              }
              if (tries < DRAW_ROW_ATTEMPTS) {
                attempt(tries + 1);
                return;
              }
              settle({
                state: 'outage',
                rowKey,
                message:
                  error instanceof Error
                    ? error.message
                    : 'The geometry worker is unavailable.',
                attempts: tries,
                trigger
              });
            }
          );
      };
      attempt(1);
    }
    // The key list stands for the requests. Run again as each answer
    // settles (`revision`): one that waited on a font, and settled after a
    // font landed under it, no longer stands for its row and is asked for
    // again at once. A settled answer is not asked for again by this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    signature,
    active,
    hasRequest,
    resources,
    workerSpawns,
    projectId,
    revision
  ]);
  return useMemo(
    () =>
      new Map(
        [...asks].map(
          ([rowKey, ask]) =>
            [
              rowKey,
              shown(
                cache.get(`${projectId}${ROW_SEPARATOR}${ask.key}`),
                resources
              )
            ] as const
        )
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature, revision, resources, projectId]
  );
}
