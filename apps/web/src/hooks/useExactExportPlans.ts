import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import type {
  ExactExportPlan,
  ExactExportTarget
} from '@openzcad/kernel-adapter/exact';
import { canonicalProjectContentKey } from '../worker/exactRebuildCache';

/**
 * #2097, #2102, F06: one STEP or IGES export the controls ask about: the
 * open document and the row the export writes.
 */
export interface ExactExportRequest {
  document: ProjectDocument;
  /** Another configuration row, as an opaque id; null for the active row. */
  rowId: string | null;
  /** The active row's scope (`exportBodyIds`); empty for another row. */
  bodyIds: readonly BodyId[];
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
  /** Null while the kernel reads it, or once the read failed. */
  plan: ExactExportPlan | null;
  /** Why the read failed after its retries; null otherwise. */
  failure: string | null;
  promise: Promise<ExactExportPlan>;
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

function sameBodies(a: readonly BodyId[], b: readonly BodyId[]): boolean {
  return a.length === b.length && a.every((bodyId, i) => bodyId === b[i]);
}

/** Whether two requests are the same one, by object (no key computed). */
function sameRequest(a: ExactExportRequest, b: ExactExportRequest): boolean {
  return (
    a.document === b.document &&
    a.rowId === b.rowId &&
    sameBodies(a.bodyIds, b.bodyIds)
  );
}

function targetOf(request: ExactExportRequest): ExactExportTarget {
  return request.rowId === null
    ? { rowId: null, bodyIds: [...request.bodyIds] }
    : { rowId: request.rowId };
}

/**
 * An entry kept only while an open entry point shows it, and read again by
 * a click: a read that failed, or a plan of this device's moment
 * (`ExactExportPlan.transient`: an import source not reachable yet), which
 * would otherwise stand after the source is back.
 */
function heldOnlyWhileShown(entry: Entry): boolean {
  return entry.failure !== null || entry.plan?.transient === true;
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
 */
export function useExactExportPlans(
  plan: PlanExactExport,
  wanted: readonly ExactExportRequest[],
  options: { debounceMs?: number; capacity?: number; retryMs?: number } = {}
) {
  const debounceMs = options.debounceMs ?? 120;
  const capacity = options.capacity ?? 16;
  const retryMs = options.retryMs ?? 400;
  const entries = useRef<Entry[]>([]);
  const planRef = useRef(plan);
  planRef.current = plan;
  const mounted = useRef(true);
  const [, changed] = useReducer((count: number) => count + 1, 0);

  const matches = useCallback(
    (entry: Entry, request: ExactExportRequest): boolean => {
      const { document } = request;
      if (
        entry.projectId !== document.projectId ||
        entry.rowId !== request.rowId ||
        !sameBodies(entry.bodyIds, request.bodyIds)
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
        plan: null,
        failure: null,
        promise: Promise.resolve(null as never)
      };
      entry.promise = planRef.current(request.document, targetOf(request)).then(
        (read) => {
          entry.plan = read;
          if (mounted.current) changed();
          return read;
        },
        (error: unknown) => {
          // A read that failed is not a plan: it is never served from the
          // cache. While an entry point shows it, it is read again a few
          // times, then said to have failed until one opens it again.
          entries.current = entries.current.filter((other) => other !== entry);
          const shown = mounted.current && isShown(entry);
          if (shown && attempt < EXACT_EXPORT_PLAN_RETRIES) {
            setTimeout(() => {
              if (mounted.current && isShown(entry) && find(request) === null)
                startRef.current(request, attempt + 1);
            }, retryMs);
          } else if (shown) {
            entry.failure = failureText(error);
            entries.current = [entry, ...entries.current].slice(0, capacity);
          }
          if (mounted.current) changed();
          throw error;
        }
      );
      // `ensure` callers handle the error; the cache only drops the entry.
      entry.promise.catch(() => undefined);
      entries.current = [entry, ...entries.current].slice(0, capacity);
      changed();
      return entry;
    },
    [capacity, retryMs, find, isShown]
  );
  startRef.current = start;

  useEffect(() => {
    // A failed read or a transient plan is kept only while an entry point
    // shows it: closed, it is read again when one opens.
    const kept = entries.current.filter(
      (entry) => !heldOnlyWhileShown(entry) || isShown(entry)
    );
    if (kept.length !== entries.current.length) entries.current = kept;
    const missing = wantedRef.current.requests.filter(
      (request) => find(request) === null
    );
    if (missing.length === 0) return;
    const timer = setTimeout(() => {
      for (const request of missing) if (find(request) === null) start(request);
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [wantedToken, debounceMs, find, start, isShown]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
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
   * read or a transient plan is read again.
   */
  const ensure = (request: ExactExportRequest): Promise<ExactExportPlan> => {
    const entry = find(request);
    if (entry && !heldOnlyWhileShown(entry)) return entry.promise;
    if (entry)
      entries.current = entries.current.filter((other) => other !== entry);
    return start(request).promise;
  };

  return { stateFor, ensure };
}
