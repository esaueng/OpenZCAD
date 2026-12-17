import { useCallback, useEffect, useRef, useState } from 'react';
import type { BodyId, FeatureWarning, ProjectDocument } from '@openzcad/shared';
import { listFeaturesInOrder } from '@openzcad/document-core';
import type { GeometryWorkerApi } from './useGeometryWorker';
import type { KernelRefusalObservation } from '../lib/analytics';
import type { RefusalCapture, RefusalHarvester } from '../lib/refusalHarvest';
import { splitRefusal } from '../lib/featureValidation';
import { withFeatureRefusalSource } from '../lib/refusalSource';
import type { CommandDiagnostic } from '../lib/interaction/machine';

/**
 * How long a finished edit check waits for a harvester chunk that has not
 * arrived. A request that stalls without failing must not hold the check.
 */
export const HARVESTER_WAIT_MS = 1_000;

interface OwnedCapture {
  capture: RefusalCapture;
  owner: string;
  projectId: string;
  version: number;
}

function mayCarry(document: ProjectDocument): boolean {
  return listFeaturesInOrder(document).some(
    ({ data }) =>
      (data.featureKind === 'fillet' || data.featureKind === 'chamfer') &&
      data.edgeReferences === undefined
  );
}

/** Only explicit user edit checks enter here; background rebuilds use syncOnce. */
export function useRefusalHarvest(options: {
  document: ProjectDocument | null;
  currentDocument(): ProjectDocument | null | undefined;
  warnings: readonly FeatureWarning[];
  rebuild: GeometryWorkerApi['syncOnce'];
  track(observation: KernelRefusalObservation): void;
}) {
  const live = useRef(options);
  live.current = options;
  const [held, setHeld] = useState<OwnedCapture | null>(null);
  const heldRef = useRef<OwnedCapture | null>(null);
  const request = useRef({ generation: 0, owner: '' });
  // Only the release holding this exact worker check can reclaim it. A
  // detached check may finish while another size owns the same diagnostic.
  const resumable = useRef(new WeakMap<AbortSignal, () => void>());
  // The harvester loads in its own chunk, off the launcher's entry chunk.
  // It is asked for on mount, so it is there long before the first edit
  // check; a chunk that fails to load is asked for again by the next check,
  // and until then checks go unobserved rather than fail. A request that
  // outlasts HARVESTER_WAIT_MS holds one check that long; later checks stop
  // waiting for that request and are observed once it arrives.
  const harvesterRef = useRef<RefusalHarvester | null>(null);
  const loading = useRef<Promise<RefusalHarvester | null> | null>(null);
  const stalled = useRef<Promise<RefusalHarvester | null> | null>(null);
  function loadHarvester() {
    return (loading.current ??= import('../lib/refusalHarvest').then(
      ({ createRefusalHarvester }) =>
        (harvesterRef.current ??= createRefusalHarvester({
          track: (value) => live.current.track(value)
        })),
      () => {
        loading.current = null;
        return null;
      }
    ));
  }
  async function harvesterWithin(ready: Promise<RefusalHarvester | null>) {
    if (stalled.current === ready) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        stalled.current = ready;
        resolve(null);
      }, HARVESTER_WAIT_MS);
    });
    try {
      return await Promise.race([ready, late]);
    } finally {
      clearTimeout(timer);
    }
  }
  useEffect(() => {
    void loadHarvester();
  }, []);
  const projectId = options.document?.projectId;
  const version = options.document?.version;
  useEffect(() => {
    resumable.current = new WeakMap();
    const pending = request.current;
    ++pending.generation;
    harvesterRef.current?.clear();
    heldRef.current = null;
    setHeld(null);
    // A commit or project switch ends the attempt, including pending replies.
    return () => {
      ++pending.generation;
    };
  }, [projectId, version]);

  function syncForCommit(
    owner: string,
    document: ProjectDocument,
    lineageDemand?: readonly BodyId[]
  ) {
    // Legacy blends can propose a changed edge pick during an edit. Keep
    // their full validation and ordinary commit replay.
    return mayCarry(document)
      ? syncFor(owner, document)
      : syncFor(owner, document, undefined, lineageDemand, {
          proposeCarry: false
        });
  }

  async function syncFor(
    owner: string,
    ...args: Parameters<GeometryWorkerApi['syncOnce']>
  ) {
    const base = live.current.currentDocument();
    if (!base || args[0].projectId !== base.projectId)
      return live.current.rebuild(...args);
    const baseline = {
      featureWarnings: live.current.warnings,
      derived: base.derived
    };
    request.current.owner = owner;
    const attempt: { token: number; publish?: () => void } = {
      token: ++request.current.generation
    };
    const signal = args[3]?.signal;
    if (owner === 'operation' && signal) {
      resumable.current.set(signal, () => {
        const current = live.current.currentDocument();
        if (
          signal.aborted ||
          current?.projectId !== base.projectId ||
          current.version !== base.version ||
          attempt.token === request.current.generation
        )
          return;
        request.current.owner = owner;
        attempt.token = ++request.current.generation;
        heldRef.current = null;
        setHeld(null);
        attempt.publish?.();
      });
    }
    heldRef.current = null;
    setHeld(null);
    const harvesterReady = loadHarvester();
    const derived = await live.current.rebuild(...args);
    const harvester =
      harvesterRef.current ?? (await harvesterWithin(harvesterReady));
    attempt.publish = () => {
      const current = live.current.currentDocument();
      if (
        !harvester ||
        signal?.aborted ||
        attempt.token !== request.current.generation ||
        !current ||
        current.projectId !== base.projectId ||
        current.version !== base.version
      )
        return;
      try {
        const capture = harvester.observe(args[0], derived, baseline);
        const next = capture
          ? { capture, owner, projectId: base.projectId, version: base.version }
          : null;
        heldRef.current = next;
        setHeld(next);
      } catch {
        // Diagnostics must never fail the edit they observe.
      }
    };
    attempt.publish();
    return derived;
  }

  /** Match the displayed refusal as well as its editing surface and project. */
  function captureFor(
    owner: string,
    diagnostic?: string | CommandDiagnostic | null
  ) {
    const record = heldRef.current;
    const current = live.current.currentDocument();
    if (
      !record ||
      !current ||
      record.owner !== owner ||
      record.projectId !== current.projectId ||
      record.version !== current.version ||
      record.capture.document.projectId !== current.projectId ||
      !diagnostic
    )
      return null;
    const warning = record.capture.warning;
    if (typeof diagnostic === 'string')
      return diagnostic === warning.message ? record.capture : null;
    // Worded as the refusal it is matched against was (`directEditVerdict`).
    const plain = splitRefusal(
      warning.message.replace(/^Feature "[^"]+":\s*/, '').trim(),
      withFeatureRefusalSource(
        warning.kernelRefusal,
        record.capture.document,
        warning.featureId
      )
    );
    return diagnostic.message === plain.message &&
      diagnostic.detail === plain.detail &&
      (!diagnostic.culprit ||
        diagnostic.culprit.featureId === warning.featureId)
      ? record.capture
      : null;
  }

  return {
    // Read state so a new capture, even another refusal, refreshes its surfaces.
    held,
    // Two sizes of one wall can fail with identical wording. Invalidate
    // both the capture and any pending observation as soon as the hand moves.
    discardOperation: useCallback(() => {
      if (request.current.owner !== 'operation') return;
      request.current.owner = '';
      ++request.current.generation;
      harvesterRef.current?.clear();
      heldRef.current = null;
      setHeld(null);
    }, []),
    resumeOperation(signal: AbortSignal | undefined) {
      if (signal) resumable.current.get(signal)?.();
    },
    captureFor,
    reproductionFor(
      owner: string,
      diagnostic: string | CommandDiagnostic | null | undefined,
      save: (capture: RefusalCapture) => void
    ): (() => void) | undefined {
      const capture = captureFor(owner, diagnostic);
      if (!capture) return undefined;
      return () => {
        if (captureFor(owner, diagnostic) === capture) save(capture);
      };
    },
    // With live lineage the workspace may adopt this exact check without
    // broadcasting again. A proposal cannot seed a persisted session, so
    // request a plain build when no edge selection can possibly carry.
    syncCandidate: ((...args) => {
      const [document, analysis, demand, options] = args;
      if (
        !analysis &&
        demand !== undefined &&
        options?.proposeCarry === undefined &&
        !mayCarry(document)
      )
        return syncFor('operation', document, undefined, demand, {
          ...options,
          proposeCarry: false
        });
      return syncFor('operation', ...args);
    }) as GeometryWorkerApi['syncOnce'],
    syncOperationForCommit: (
      document: ProjectDocument,
      demand: readonly BodyId[]
    ) => syncForCommit('operation', document, demand),
    syncParameterCandidate: (
      name: string,
      document: ProjectDocument,
      lineageDemand?: readonly BodyId[]
    ) => syncForCommit(`parameter:${name}`, document, lineageDemand)
  };
}
