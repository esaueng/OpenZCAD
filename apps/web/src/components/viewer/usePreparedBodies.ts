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
}
const NOTHING_SHOWN: Bodies = Object.freeze([]);

function sameBodySet(a: Bodies, b: Bodies) {
  const ids = new Set(a.map((body) => body.bodyId));
  return a.length === b.length && b.every((body) => ids.has(body.bodyId));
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
 * an edit, merge or undo never blanks a body. Only a failed worker (an error,
 * a malformed reply, or no progress within the chunk's deadline) falls back
 * to the renderer's own main-thread preparation, for the rest of the session.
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
  /** The newest body each preparation was recorded for, by body id. */
  const lastPrepared = useRef(new Map<Body['bodyId'], Body>());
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
      const recent = lastPrepared.current.get(body.bodyId);
      const carried = [
        shown,
        recent && preparedBodies.get(recent)?.geometry ? recent : undefined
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
  }, [source, restored, progress]);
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
    if (active.current) return;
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
      bodies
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
          if (latestSource.current === request.source)
            restored.remember(body, result);
          preparedBodies.set(body, result);
          lastPrepared.current.set(body.bodyId, body);
          const newer = latest.get(body.bodyId);
          if (
            newer &&
            newer !== body &&
            !preparedBodies.has(newer) &&
            sameBodyRenderGeometry(body, newer) &&
            sameBodyPickingTopology(body, newer)
          ) {
            preparedBodies.set(newer, result);
            lastPrepared.current.set(body.bodyId, newer);
          }
        });
        setProgress((value) => value + 1);
      },
      complete() {
        if (active.current === request) active.current = null;
        performance.mark?.('oz:viewer.prepared', {
          detail: { workerMs, bodies: bodies.length }
        });
        // A structural change since this request leaves it nothing to show:
        // its bodies are cached for the next request, which shows them.
        setReady((previous) =>
          request.id > previous.id &&
          sameBodySet(request.source, latestSource.current)
            ? {
                id: request.id,
                source: request.source,
                presentation: request.presentation
              }
            : { ...previous }
        );
      }
    });
  }, [source, ready, presentation, restored, progress, unavailable]);

  const bodies = !preparing ? source : progressive ? partial! : ready.source;
  const shownPresentation =
    !preparing || progressive
      ? presentation
      : displayed.current.source === ready.source
        ? displayed.current.presentation
        : ready.presentation;
  useLayoutEffect(() => {
    latestSource.current = source;
    displayed.current = { source: bodies, presentation: shownPresentation };
  }, [bodies, shownPresentation, source]);
  return {
    bodies,
    presentation: shownPresentation,
    preparing,
    /** Bodies of `source` not drawn yet, for framing the opening view. */
    waiting: progressive ? source.filter(waitsForPreparation) : NOTHING_SHOWN
  };
}
