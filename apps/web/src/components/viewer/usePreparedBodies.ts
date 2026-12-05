import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { GeometryBodyRepresentation } from '@openzcad/shared';
import { preparedBodies } from '../../../../../packages/viewport/src/render/preparedBody';
import { traceFaceDrag } from '../../lib/faceDragTrace';
import {
  sameBodyRenderGeometry,
  sameBodyPickingTopology
} from '../../../../../packages/viewport/src/render/scene';
import { denseBodyNeedsPreparation } from './bodyPreparationPolicy';
import {
  BodyPreparationChannel,
  createPreparationWorker,
  type PreparationFailure
} from './bodyPreparationChannel';
import { RestoredMeshPreparation } from './restoredMeshPreparation';

type Body = GeometryBodyRepresentation;
type Bodies = readonly Body[];
interface Snapshot<T> {
  id: number;
  source: Bodies;
  presentation: T;
}
interface Request<T> extends Snapshot<T> {
  bodies: Body[];
  /** Ids of the request's bodies whose chunk has not returned. */
  pending: Set<Body['bodyId']>;
  /** Started with nothing in flight, not as another request's replacement. */
  yields: boolean;
}
const NOTHING_SHOWN: Bodies = Object.freeze([]);

/**
 * The newest projection a preparation was recorded for, by body id, so a
 * later projection with the same mesh and topology can carry it. Holds only
 * ids the source still has: a drag whose previews each bring a new body id
 * must not keep every superseded mesh and its prepared arrays alive.
 */
export class RecentPreparations {
  private readonly byId = new Map<Body['bodyId'], Body>();
  get size() {
    return this.byId.size;
  }
  get(id: Body['bodyId']) {
    return this.byId.get(id);
  }
  record(body: Body) {
    this.byId.set(body.bodyId, body);
  }
  /** Forgets every body id `source` no longer has. */
  retain(source: Bodies) {
    const ids = new Set(source.map((body) => body.bodyId));
    for (const id of this.byId.keys()) if (!ids.has(id)) this.byId.delete(id);
  }
}

/**
 * Whether `request` should give way to a newer source at once rather than
 * finish first: it is still preparing a body the source no longer has, or
 * the source waits for a body it does not prepare. A drag of the same bodies
 * therefore finishes each request. A request that itself replaced another
 * gives way only until its first chunk returns, then finishes: a drag whose
 * previews bring new body ids abandons at most one request in a row, and
 * still shows its steps.
 */
function supersedes(
  request: Request<unknown>,
  source: Bodies,
  waiting: Body[]
) {
  if (!request.yields && request.pending.size < request.bodies.length)
    return false;
  const ids = new Set(source.map((body) => body.bodyId));
  const preparing = new Set(request.bodies.map((body) => body.bodyId));
  return (
    [...request.pending].some((id) => !ids.has(id)) ||
    waiting.some((body) => !preparing.has(body.bodyId))
  );
}
const waitsForPreparation = (body: Body) =>
  denseBodyNeedsPreparation(body) && !preparedBodies.has(body);

/**
 * Dense bodies are prepared off the main thread, always; displayed geometry
 * and its props travel together.
 *
 * Until the viewer has shown one complete frame (a first open, or a viewer
 * whose bodies were all removed), bodies appear as their preparation chunks
 * return. After that, a change that needs preparation keeps the last complete
 * frame, with the props it was shown with, until the whole change is ready, so
 * an edit, merge or undo never blanks a body. A request that completes after
 * a newer source superseded it is still shown if it is newer than the frame
 * on screen: a step of a drag, as each preview was before. Only a failed
 * worker (an error, a malformed reply, or no progress within the chunk's
 * deadline) falls back to the renderer's own main-thread preparation, for
 * the rest of the session.
 */
export function usePreparedBodies<T = undefined>(
  source: Bodies,
  presentation?: T,
  editingSketch = false
) {
  const [ready, setReady] = useState<Snapshot<T | undefined>>(() => ({
    id: 0,
    source: source.some(waitsForPreparation) ? NOTHING_SHOWN : source,
    presentation
  }));
  const [restored] = useState(() => new RestoredMeshPreparation());
  // Bumped as chunks return, so the next render shows what they prepared.
  const [progress, setProgress] = useState(0);
  const latestSource = useRef(source);
  const displayed = useRef({ source: ready.source, presentation });
  const [recent] = useState(() => new RecentPreparations());
  const channelRef = useRef<BodyPreparationChannel | null>(null);
  const warmWorker = useRef<Worker | null>(null);
  const active = useRef<Request<T | undefined> | null>(null);
  const serial = useRef(0);
  const [unavailable, setUnavailable] = useState(false);

  // Reuse an unchanged display, a preparation an earlier projection of the
  // same body received, or an exactly matching recent mesh (Undo).
  useMemo(() => {
    const displayedById = new Map(
      displayed.current.source.map((body) => [body.bodyId, body])
    );
    for (const body of source) {
      if (
        !denseBodyNeedsPreparation(body) ||
        displayedById.get(body.bodyId) === body ||
        preparedBodies.get(body)?.geometry
      )
        continue;
      // The displayed predecessor's installed object is kept as it is, so its
      // released entry still certifies readiness. Any other predecessor must
      // still hold its arrays, or the renderer would build them itself.
      const shown = displayedById.get(body.bodyId);
      const previous = recent.get(body.bodyId);
      const carried = [
        shown,
        previous && preparedBodies.get(previous)?.geometry
          ? previous
          : undefined
      ].find(
        (previous) =>
          previous &&
          previous !== body &&
          preparedBodies.has(previous) &&
          sameBodyRenderGeometry(previous, body) &&
          sameBodyPickingTopology(previous, body)
      );
      if (carried) preparedBodies.set(body, preparedBodies.get(carried)!);
      else {
        const cached = restored.restore(body);
        if (cached) preparedBodies.set(body, cached);
      }
    }
    // `progress` marks newly recorded preparations that can now be carried.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, restored, recent, progress]);
  const preparing = !unavailable && source.some(waitsForPreparation);
  // Nothing complete has been shown yet: show each body once it is ready.
  const progressive = preparing && ready.source.length === 0;
  const partial = useMemo(
    () =>
      progressive
        ? source.filter((body) => !waitsForPreparation(body))
        : undefined,
    // `progress` marks newly prepared bodies in the module-level cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [progressive, source, progress]
  );

  // Start the display worker while the user is editing the sketch. Its first
  // replacement mesh can then use the worker as soon as the kernel replies.
  const warmForSketch =
    editingSketch && !unavailable && source.some(denseBodyNeedsPreparation);
  useEffect(() => {
    if (!warmForSketch || channelRef.current) return;
    let worker: Worker;
    try {
      worker = createPreparationWorker();
    } catch {
      return;
    }
    warmWorker.current = worker;
    const discard = () => {
      if (warmWorker.current !== worker) return;
      warmWorker.current = null;
      worker.terminate();
    };
    worker.onerror = discard;
    worker.onmessageerror = discard;
    return discard;
  }, [warmForSketch]);

  useEffect(
    () => () => {
      active.current = null;
      channelRef.current?.terminate();
      channelRef.current = null;
    },
    []
  );

  useEffect(() => {
    // A reply can populate the weak cache between render and this passive effect.
    const bodies = unavailable ? [] : source.filter(waitsForPreparation);
    if (bodies.length === 0) {
      if (ready.source !== source)
        setReady({ id: ++serial.current, source, presentation });
      return;
    }
    // One request in flight, then the latest source. This bounds memory, avoids
    // copying an unchanged dense body again, and lets fast drags make progress.
    // A request for other bodies gives way at once (see `supersedes`); the
    // chunk the worker is preparing for it still lands and is shown. Only
    // once that chunk is back may the next request give way in turn: the
    // channel then holds at most one superseded request, copies no meshes
    // for previews a stalled worker will never reach, and a stall still meets
    // its deadline, which only progress extends.
    if (
      active.current &&
      (channelRef.current?.settling ||
        !supersedes(active.current, source, bodies))
    )
      return;
    const fail = (reason: PreparationFailure | 'construction') => {
      active.current = null;
      channelRef.current?.terminate();
      channelRef.current = null;
      performance.mark?.('oz:viewer.preparation-fallback', {
        detail: { reason }
      });
      traceFaceDrag('prepare-fallback', { message: reason });
      setUnavailable(true);
    };
    let channel = channelRef.current;
    if (!channel) {
      try {
        const worker = warmWorker.current ?? createPreparationWorker();
        warmWorker.current = null;
        channel = new BodyPreparationChannel(worker, fail);
        channelRef.current = channel;
      } catch {
        fail('construction');
        return;
      }
    }
    const request: Request<T | undefined> = {
      id: ++serial.current,
      source,
      presentation,
      bodies,
      pending: new Set(bodies.map((body) => body.bodyId)),
      yields: !active.current
    };
    active.current = request;
    let workerMs = 0;
    channel.start(request.id, bodies, {
      chunk(chunk, prepared, preparationMs) {
        workerMs += preparationMs ?? 0;
        // A newer projection of the same body with the same mesh and
        // topology shares this preparation instead of waiting for its own.
        const latest = new Map(
          latestSource.current.map((body) => [body.bodyId, body])
        );
        chunk.forEach((body, index) => {
          const result = prepared[index]!;
          request.pending.delete(body.bodyId);
          if (latestSource.current === request.source)
            restored.remember(body, result);
          preparedBodies.set(body, result);
          recent.record(body);
          const newer = latest.get(body.bodyId);
          if (
            newer &&
            newer !== body &&
            !preparedBodies.has(newer) &&
            sameBodyRenderGeometry(body, newer) &&
            sameBodyPickingTopology(body, newer)
          ) {
            preparedBodies.set(newer, result);
            recent.record(newer);
          }
        });
        recent.retain(latestSource.current);
        setProgress((value) => value + 1);
      },
      complete() {
        if (active.current === request) active.current = null;
        performance.mark?.('oz:viewer.prepared', {
          detail: { workerMs, bodies: bodies.length }
        });
        // Newer than what is shown, it is shown, even when a newer source
        // has superseded it: a step of a drag, with the props it had then.
        // Until a complete frame is shown, though, the latest source appears
        // body by body and frames the opening view; a superseded request
        // must not replace it.
        const superseded = latestSource.current !== request.source;
        setReady((previous) =>
          request.id > previous.id &&
          !(superseded && previous.source.length === 0)
            ? {
                id: request.id,
                source: request.source,
                presentation: request.presentation
              }
            : { ...previous }
        );
      }
    });
  }, [source, ready, presentation, restored, recent, progress, unavailable]);

  const bodies = !preparing ? source : progressive ? partial! : ready.source;
  const shownPresentation =
    !preparing || progressive
      ? presentation
      : displayed.current.source === ready.source
        ? displayed.current.presentation
        : ready.presentation;
  useLayoutEffect(() => {
    latestSource.current = source;
    recent.retain(source);
    displayed.current = { source: bodies, presentation: shownPresentation };
  }, [bodies, shownPresentation, source, recent]);
  return {
    bodies,
    presentation: shownPresentation,
    preparing,
    /** Bodies of `source` not drawn yet, for framing the opening view. */
    waiting: progressive ? source.filter(waitsForPreparation) : NOTHING_SHOWN
  };
}
