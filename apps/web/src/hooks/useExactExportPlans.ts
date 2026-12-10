import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import type {
  ExactExportPlan,
  ExactExportTarget
} from '@openzcad/kernel-adapter/exact';
import type { ActiveRowOverride } from '@openzcad/kernel-adapter/row-substitution';
import { canonicalProjectContentKey } from '../worker/exactRebuildCache';

/**
 * #2097, #2102, F06: one STEP or IGES export the controls ask about: the
 * open document and the row the export writes.
 */
export interface ExactExportRequest {
  document: ProjectDocument;
  /** Another configuration row, as an opaque id; null for the active row. */
  rowId: string | null;
  /**
   * The active row's scope as it is asked for (`exportRequestBodyIds`): the
   * bodies to write, then the ones a failed feature keeps out, which the
   * plan leaves out and names. Empty for another row.
   */
  bodyIds: readonly BodyId[];
  /**
   * #2463: the parts the user chose, for this one export, to write using
   * the active configuration (`ExactExportTarget.activeRowFor`).
   */
  activeRowFor?: readonly ActiveRowOverride[];
}

/**
 * What the controls know of a request's plan: nothing yet (no control asked
 * for it), being read, the kernel's plan, or a read that kept failing
 * (`error`), read again when an entry point opens again.
 */
export type ExactExportPlanState =
  | { status: 'unknown' }
  | { status: 'checking' }
  | { status: 'ready'; plan: ExactExportPlan }
  | { status: 'failed'; error: string };

export type PlanExactExport = (
  document: ProjectDocument,
  target: ExactExportTarget
) => Promise<ExactExportPlan>;

interface Entry {
  projectId: string;
  /** The document object last matched, for a match without a key. */
  document: ProjectDocument;
  contentKey: string;
  rowId: string | null;
  bodyIds: readonly BodyId[];
  /** `overrideKey` of the request's `activeRowFor`. */
  override: string;
  /** Null while the kernel reads it, or once the read failed. */
  plan: ExactExportPlan | null;
  /** Why the read failed after its retries; null otherwise. */
  failure: string | null;
  promise: Promise<ExactExportPlan>;
  /**
   * The opening of the entry points the read belongs to. An entry still
   * shown when they change is carried to the next one; one no longer shown
   * is dropped with its retry, and its result or rejection then ignored.
   */
  generation: number;
  /** The retry waiting to read it again, after a read that failed. */
  retry: ReturnType<typeof setTimeout> | null;
}

/** How many times a read an open entry point shows is tried again. */
export const EXACT_EXPORT_PLAN_RETRIES = 2;

const contentKeys = new WeakMap<ProjectDocument, string>();

/**
 * The content a plan is read for: the document without its derived state,
 * versions or history (`canonicalProjectContentKey`), once per object.
 */
export function exactExportContentKey(document: ProjectDocument): string {
  let key = contentKeys.get(document);
  if (key === undefined) {
    key = canonicalProjectContentKey(document);
    contentKeys.set(document, key);
  }
  return key;
}

/** #2463: a request's substitution choice, as one comparable string. */
function overrideKey(request: ExactExportRequest): string {
  return (request.activeRowFor ?? [])
    .map(({ componentId, rowId }) => `${componentId}@${rowId}`)
    .join();
}

function sameBodies(a: readonly BodyId[], b: readonly BodyId[]): boolean {
  return a.length === b.length && a.every((bodyId, i) => bodyId === b[i]);
}

/** Whether two requests are the same one, by object (no key computed). */
function sameRequest(a: ExactExportRequest, b: ExactExportRequest): boolean {
  return (
    a.document === b.document &&
    a.rowId === b.rowId &&
    sameBodies(a.bodyIds, b.bodyIds) &&
    overrideKey(a) === overrideKey(b)
  );
}

function targetOf(request: ExactExportRequest): ExactExportTarget {
  return request.rowId === null
    ? {
        rowId: null,
        bodyIds: [...request.bodyIds],
        ...(request.activeRowFor?.length
          ? { activeRowFor: request.activeRowFor }
          : {})
      }
    : { rowId: request.rowId };
}

/**
 * An entry kept only while an open entry point shows it, and read again by
 * a click: a read that failed, or a plan of this device's moment
 * (`ExactExportPlan.transient`: an import source not reachable yet), which
 * would otherwise stand after the source is back.
 */
function heldOnlyWhileShown(entry: Entry): boolean {
  return (
    entry.failure !== null ||
    entry.retry !== null ||
    entry.plan?.transient === true
  );
}

/**
 * An entry that belongs to the opening that read it: one being read (or
 * waiting to be read again), or one held only while shown. A closed entry
 * point drops these; only a plan that stands (not transient) outlives it.
 */
function ofItsOpening(entry: Entry): boolean {
  return entry.plan === null || heldOnlyWhileShown(entry);
}

function failureText(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'The export could not be checked.';
}

/**
 * #2097, #2102, F06: the kernel's STEP and IGES plans (`planExactExport`),
 * read on demand. Nothing is read while no export entry point is open:
 * `wanted` lists the requests the open ones show (the File menu, the
 * palette, the compact project sheet, a row's export selector), read after
 * `debounceMs`; `ensure` reads one now, for a click. A plan is cached by
 * project, document content, row and scope, with the row id an opaque
 * value, so a plan or refusal is shown only for the document it was read
 * for, never for a newer state or another project.
 *
 * A read that fails (the worker restarted, the build was cancelled) is
 * tried again `EXACT_EXPORT_PLAN_RETRIES` times while its entry point is
 * open, then shown as failed until an entry point opens it again. A
 * transient plan is shown but not kept: closed and reopened, or clicked,
 * it is read again.
 *
 * Reads and their retries belong to the opening that asked for them, a
 * generation bumped each time the open entry points change. A read still
 * shown is carried to the next generation; one an entry point closed on
 * is dropped, its retry cancelled, and what it later resolves or rejects
 * with is ignored (a click awaiting it still gets it).
 */
export function useExactExportPlans(
  plan: PlanExactExport,
  wanted: readonly ExactExportRequest[],
  options: {
    debounceMs?: number;
    capacity?: number;
    retryMs?: number;
    /**
     * #2459: a count of the entry points' openings, for an opening `wanted`
     * does not show (an entry point opened while another one, such as the
     * desktop app's native menu, already shows the same request). When it
     * changes, a read that failed or a transient plan is read again, as a
     * new opening reads it.
     */
    openings?: number;
  } = {}
) {
  const debounceMs = options.debounceMs ?? 120;
  const openings = options.openings ?? 0;
  const openingsRef = useRef(openings);
  const capacity = options.capacity ?? 16;
  const retryMs = options.retryMs ?? 400;
  const entries = useRef<Entry[]>([]);
  const planRef = useRef(plan);
  planRef.current = plan;
  const mounted = useRef(true);
  /** The opening of the entry points now (see above). */
  const generation = useRef(0);
  const [, changed] = useReducer((count: number) => count + 1, 0);

  const matches = useCallback(
    (entry: Entry, request: ExactExportRequest): boolean => {
      const { document } = request;
      if (
        entry.projectId !== document.projectId ||
        entry.rowId !== request.rowId ||
        !sameBodies(entry.bodyIds, request.bodyIds) ||
        entry.override !== overrideKey(request)
      )
        return false;
      if (
        entry.document !== document &&
        entry.contentKey !== exactExportContentKey(document)
      )
        return false;
      entry.document = document;
      return true;
    },
    []
  );

  const find = useCallback(
    (request: ExactExportRequest) =>
      entries.current.find((entry) => matches(entry, request)) ?? null,
    [matches]
  );

  // `wanted` is a new array each render: read it again only when it names
  // other requests.
  const wantedRef = useRef<{
    requests: readonly ExactExportRequest[];
    token: number;
  }>({ requests: [], token: 0 });
  if (
    wanted.length !== wantedRef.current.requests.length ||
    wanted.some(
      (request, i) => !sameRequest(request, wantedRef.current.requests[i]!)
    )
  )
    wantedRef.current = {
      requests: wanted,
      token: wantedRef.current.token + 1
    };
  const wantedToken = wantedRef.current.token;

  /** Whether an open entry point shows `entry`'s request now. */
  const isShown = useCallback(
    (entry: Entry) =>
      wantedRef.current.requests.some((request) => matches(entry, request)),
    [matches]
  );

  /** Drops `entry` from the cache, with the retry it waits on. */
  const drop = useCallback((entry: Entry) => {
    if (entry.retry !== null) clearTimeout(entry.retry);
    entry.retry = null;
    entries.current = entries.current.filter((other) => other !== entry);
  }, []);

  const startRef = useRef<
    (request: ExactExportRequest, attempt: number) => Entry
  >(null as never);
  const start = useCallback(
    (request: ExactExportRequest, attempt = 0): Entry => {
      const entry: Entry = {
        projectId: request.document.projectId,
        document: request.document,
        contentKey: exactExportContentKey(request.document),
        rowId: request.rowId,
        bodyIds: [...request.bodyIds],
        override: overrideKey(request),
        plan: null,
        failure: null,
        promise: Promise.resolve(null as never),
        generation: generation.current,
        retry: null
      };
      /** Whether the read still belongs to an opening now (not dropped). */
      const live = () =>
        mounted.current && entry.generation === generation.current;
      entry.promise = planRef.current(request.document, targetOf(request)).then(
        (read) => {
          if (!live()) return read;
          entry.plan = read;
          changed();
          return read;
        },
        (error: unknown) => {
          if (!live()) throw error;
          // A read that failed is not a plan: it is never served from the
          // cache. While an entry point shows it, it is read again a few
          // times, then said to have failed until one opens it again.
          if (isShown(entry) && attempt < EXACT_EXPORT_PLAN_RETRIES) {
            // Kept, still checking, until its retry reads it again.
            entry.retry = setTimeout(() => {
              entry.retry = null;
              if (!live()) return;
              drop(entry);
              if (isShown(entry) && find(request) === null)
                startRef.current(request, attempt + 1);
              else changed();
            }, retryMs);
          } else {
            drop(entry);
            if (isShown(entry)) {
              entry.failure = failureText(error);
              entries.current = [entry, ...entries.current].slice(0, capacity);
            }
          }
          changed();
          throw error;
        }
      );
      // `ensure` callers handle the error; the cache only drops the entry.
      entry.promise.catch(() => undefined);
      entries.current = [entry, ...entries.current].slice(0, capacity);
      changed();
      return entry;
    },
    [capacity, retryMs, find, isShown, drop]
  );
  startRef.current = start;

  useEffect(() => {
    // The open entry points changed: a new opening. What they still show
    // is carried to it; a read, a retry, a failed read or a transient plan
    // they no longer show is dropped, so it is read again when one opens.
    generation.current += 1;
    const reopened = openingsRef.current !== openings;
    openingsRef.current = openings;
    let dropped = false;
    for (const entry of [...entries.current]) {
      if (reopened && heldOnlyWhileShown(entry)) {
        drop(entry);
        dropped = true;
      } else if (isShown(entry)) entry.generation = generation.current;
      else if (ofItsOpening(entry)) {
        drop(entry);
        dropped = true;
      }
    }
    // A control outside the open entry points (Tweak's STEP button) may
    // have rendered the dropped entry as checking: render it again.
    if (dropped) changed();
    const missing = wantedRef.current.requests.filter(
      (request) => find(request) === null
    );
    if (missing.length === 0) return;
    const timer = setTimeout(() => {
      for (const request of missing) if (find(request) === null) start(request);
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [wantedToken, openings, debounceMs, find, start, isShown, drop]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const entry of entries.current)
        if (entry.retry !== null) clearTimeout(entry.retry);
    };
  }, []);

  /** What is known of `request`'s plan now. */
  const stateFor = (
    request: ExactExportRequest | null
  ): ExactExportPlanState => {
    if (!request) return { status: 'unknown' };
    const entry = find(request);
    if (entry?.plan) return { status: 'ready', plan: entry.plan };
    if (entry?.failure) return { status: 'failed', error: entry.failure };
    if (entry) return { status: 'checking' };
    return wantedRef.current.requests.some((other) =>
      sameRequest(other, request)
    )
      ? { status: 'checking' }
      : { status: 'unknown' };
  };

  /**
   * `request`'s plan, read now unless it is cached or being read. A failed
   * read, one waiting on its retry, or a transient plan is read again.
   */
  const ensure = (request: ExactExportRequest): Promise<ExactExportPlan> => {
    const entry = find(request);
    if (entry && !heldOnlyWhileShown(entry)) return entry.promise;
    if (entry) drop(entry);
    return start(request).promise;
  };

  return { stateFor, ensure };
}
