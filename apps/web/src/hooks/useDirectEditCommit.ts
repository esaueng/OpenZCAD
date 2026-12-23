import { useRef } from 'react';
import { refusalOfWorkerError } from '../lib/workerRefusal';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import {
  placeDirectEditCandidate,
  resolveCommand,
  type AnyCommand,
  type CommandManager
} from '@openzcad/command-system';
import {
  directEditVerdict,
  introducesBuildFailure
} from '../lib/directEditVerdict';
import { errorMessage } from '../lib/errors';
import type { CommandDiagnostic } from '../lib/interaction/machine';
import { splitRefusal } from '../lib/featureValidation';
import type { ValidatedFeatureTarget } from './useValidatedFeatureCommit';
import { faceDragTraceEnabled, traceFaceDrag } from '../lib/faceDragTrace';
import { validationRebuilds } from '../lib/validationRebuild';

/**
 * A release while another edit's exact check still runs. Picking another
 * face during that check leaves the first edit validating; a release on the
 * new pick used to be dropped (#2517 only said so), so every drag made while
 * a slow check ran was lost. It now waits its turn and lands after it.
 */
export const DIRECT_EDIT_QUEUED =
  'Queued: this edit applies as soon as the edit being checked finishes.';

/**
 * A queued release whose edit could not be carried onto the document the
 * edits ahead of it left (its face is gone or no longer one face).
 */
export const DIRECT_EDIT_NOT_CARRIED =
  'The edit before this one changed the model, so this one could not be applied to it. Drag it again.';

/**
 * The same release planned again on a newer document: what a command built
 * for the document it was let go on cannot be trusted to mean there (it
 * may name a renumbered face, or restore a dimension the edit ahead of it
 * changed). Null when the release has no meaning there.
 */
export type DirectEditRebase = (document: ProjectDocument) => {
  command: AnyCommand;
  successMessage: string;
  validationTargets?: readonly ValidatedFeatureTarget[];
  fallback?: DirectEditFallback;
} | null;

/**
 * `Context` is the host's own record of one release, made when the hand lets
 * go (`onValidationStart`) and handed back with that release's outcome. A
 * release can wait behind another, so the host's notion of "the edit being
 * checked" at the time an outcome lands is not necessarily this one.
 */
export interface DirectEditCommitOptions<Context = void> {
  manager(): CommandManager | null;
  /**
   * Rebuilds a candidate document against the exact kernel. `signal` fires
   * when the check is cancelled: a rebuild still queued in the worker is
   * then skipped. `context` is the release's own (`onValidationStart`), which
   * a queued release behind it does not share.
   */
  derive(
    document: ProjectDocument,
    signal?: AbortSignal,
    context?: Context
  ): Promise<ProjectDocument['derived']>;
  /**
   * Applies the command for real. False means it was refused. `derived` is
   * the exact rebuild the validation already produced for this command;
   * attaching it at commit time renders the new geometry immediately instead
   * of flashing the stale meshes until the broadcast rebuild echoes back.
   */
  commit(command: AnyCommand, derived: ProjectDocument['derived']): boolean;
  /**
   * The hand let go and the edit is accepted: it is checked now, or queued
   * behind the edit being checked. Called once per release, at release time.
   * What it returns comes back with this release's outcome.
   */
  onValidationStart(value: number): Context;
  /**
   * A queued release's check starts now: the edits ahead of it have landed
   * or been refused, so the document it is checked against may be newer
   * than the one it was let go on.
   */
  onDequeued?(context: Context): void;
  /**
   * The exact rebuild refused this edit. The host owns where that shows: a
   * running command displays it itself, and only a host with no such surface
   * should fall back to the status line.
   */
  onValidationFailed(
    diagnostic: CommandDiagnostic,
    value: number,
    context: Context
  ): void;
  /** The edit landed; the target body is the new selection. */
  onCommitted(bodyId: BodyId, context: Context): void;
  /**
   * The release was cancelled (`cancel`) before it landed: nothing of it
   * reached the document. Called for each release cancelled, oldest first.
   */
  onCancelled?(value: number, context: Context): void;
  onBusy(busy: boolean): void;
  /**
   * A release queued behind the edit being checked. The host shows it where
   * the hand is: an operation card mutes the status line, so a status alone
   * left the release looking silent. Without it the message goes to
   * `onStatus`.
   */
  onQueued?(message: string): void;
  /** `tone`, when given, is the outcome's own (StatusEntry.tone). */
  onStatus(message: string, options?: { tone?: 'ready' | 'warning' }): void;
}

/**
 * A rebuild the live preview already ran for this exact command. Reused only
 * when the document is still the one it was computed against, so a preview
 * that passed is never followed by a second wait — or a different answer —
 * for the same value on release.
 *
 * `derived` may still be running: a release at the value whose preview is in
 * flight awaits that rebuild instead of queuing the same edit behind it in the
 * worker, which serialises kernel work and cannot abandon a started rebuild.
 * The commit judges the result exactly as it would its own rebuild.
 */
export interface PrecomputedDirectEditDerived {
  baseProjectId: ProjectDocument['projectId'];
  baseVersion: number;
  /** Absent when no rebuild was started: the commit derives its own. */
  derived?: ProjectDocument['derived'] | Promise<ProjectDocument['derived']>;
  /**
   * Stops the worker rebuild `derived` waits on, when a set-aside release
   * made it: a resumed release that reuses it is cancelled through it.
   */
  abort?: AbortController;
}

/**
 * A release set aside by {@link DirectEditCommit.supersede}: everything its
 * `run` was given, with its exact rebuild (running or done) as `precomputed`
 * for the document it was validating against. Committing it later is one
 * more `run` with these arguments; nothing of it reached the document.
 */
/**
 * A second way to build the same edit, tried once when the exact kernel
 * refuses the first: the same face offset placed before the fillets it could
 * not carry (`offsetBeforeBlends`). It is never a different edit, and it is
 * judged like the first, by the same rebuild and the same verdict; when it
 * is refused too, the first refusal is the one reported.
 */
export interface DirectEditFallback {
  /** Whether the first refusal is one the second route may answer. */
  applies(rejection: CommandDiagnostic): boolean;
  /** The second route, built only once it is wanted; null when none exists. */
  build(): DirectEditRoute | null;
  /** The second route committed. */
  onUsed?(): void;
}

export interface DirectEditRoute {
  command: AnyCommand;
  successMessage: string;
  validationTargets?: readonly ValidatedFeatureTarget[];
  /**
   * The same route amended by what its refused rebuild showed (edge picks
   * that follow the edges it moved), for one more rebuild; null when the
   * rebuild shows nothing to amend.
   */
  retry?(refused: ProjectDocument['derived']): DirectEditRoute | null;
}

/** More rebuilds than any run of blends needs; a bound, not a budget. */
const SECOND_ROUTE_REBUILDS = 8;

export interface SupersededDirectEdit {
  command: AnyCommand;
  targetBodyId: BodyId;
  successMessage: string;
  submittedValue: number;
  onSuccess?: () => void;
  validationTargets?: readonly ValidatedFeatureTarget[];
  fallback?: DirectEditFallback;
  rebase?: DirectEditRebase;
  /**
   * The document it was let go on. `derived` is its rebuild, running or
   * done; absent for a release taken back while it was still queued, which
   * never started one.
   */
  precomputed: PrecomputedDirectEditDerived & {
    derived?: Promise<ProjectDocument['derived']>;
  };
}

export interface DirectEditCommit {
  /**
   * Validates a direct edit against the exact kernel and commits it only if
   * the rebuild is sound. Resolves to whether it landed. A release made
   * while another edit is being checked is never dropped: it waits, in
   * release order, and is checked against the document the edits ahead of
   * it leave. There a command built for the document it was let go on is
   * planned again by `rebase`; without one, or when that finds no meaning
   * for it, it is refused (`DIRECT_EDIT_NOT_CARRIED`), never replayed.
   */
  run(
    command: AnyCommand,
    targetBodyId: BodyId,
    successMessage: string,
    submittedValue?: number,
    onSuccess?: () => void,
    validationTargets?: readonly ValidatedFeatureTarget[],
    precomputed?: PrecomputedDirectEditDerived,
    fallback?: DirectEditFallback,
    rebase?: DirectEditRebase
  ): Promise<boolean>;
  /**
   * Sets aside the newest release (the one queued last, else the edit still
   * validating), so the hand can take its handle again without waiting for
   * the exact kernel: the edit will neither
   * commit nor report a refusal, and the next `run` may start at once. Its
   * rebuild keeps running in the worker and is handed back, so a later
   * `run` of the same edit (the hand let go where it was, or the new
   * gesture was cancelled) commits from it instead of rebuilding it.
   *
   * The busy flag stays raised while the set-aside edit is pending: the
   * next `run` takes it over, and `discard` lowers it when the edit is
   * dropped instead, so no other edit starts in between.
   *
   * Null when nothing is queued or validating, or when the validation has
   * already answered and the edit is committing.
   */
  supersede(): SupersededDirectEdit | null;
  /**
   * Drops the edit `supersede` set aside without committing it, lowering
   * the busy flag it kept raised unless a `run` has taken that over since.
   */
  discard(): void;
  /**
   * Whether a `run` would start now: nothing validating, committing or
   * queued. A `run` made otherwise waits its turn.
   */
  idle(): boolean;
  /** How many releases wait behind the edit being checked. */
  queued(): number;
  /**
   * When (`performance.now()`) the check now running started, or null when
   * none runs: what an indicator of a long wait counts from.
   */
  checkingSince(): number | null;
  /**
   * Abandons the edit being checked and every release queued behind it:
   * none of them lands or reports a refusal, and a rebuild of theirs still
   * queued in the worker is skipped. Too late for an edit already
   * committing, which lands. Returns how many releases were cancelled.
   */
  cancel(): number;
}

/**
 * The commit path every direct manipulation goes through.
 *
 * A handle drag cannot commit optimistically: the kernel will accept a
 * command and still hand back something the gesture did not mean — a body
 * that vanished, a warning attached to this feature, a result that no longer
 * matches the document it was computed against. The edit is rebuilt, judged,
 * and only then applied, so a refused edit leaves the model untouched and
 * the handle re-armed at its last good value.
 *
 * One edit checked at a time. Two overlapping validations would race to
 * commit against documents neither of them measured, so a release made
 * while another is checked waits in release order and is checked against
 * the document the edits ahead of it leave; a newer gesture on the same
 * handle sets the older one aside first (`supersede`), so it never lands.
 */
export function useDirectEditCommit<Context = void>(
  options: DirectEditCommitOptions<Context>
): DirectEditCommit {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  // The edit validating, until it answers. `supersede` takes it out of here,
  // which is how its `run` learns, when the rebuild answers, that it no
  // longer owns the commit, the busy flag or the refusal.
  const inFlight = useRef<InFlightEdit<Context> | null>(null);
  // Set while a validated edit is being committed: too late to set aside.
  const committing = useRef(false);
  // An edit `supersede` set aside, still holding the busy flag up for the
  // `run` that commits it, or until `discard` drops it.
  const setAside = useRef(false);
  // Releases let go while another edit was checked, oldest first. Each
  // starts when the one ahead of it has landed or been refused.
  const queue = useRef<QueuedRelease<Context>[]>([]);
  const busy = () =>
    inFlight.current !== null || committing.current || queue.current.length > 0;
  const discard = () => {
    if (!setAside.current) return;
    setAside.current = false;
    if (!busy()) optionsRef.current.onBusy(false);
  };
  // Starts the oldest queued release whose workspace is still the open one;
  // with none left, lowers the busy flag unless a set-aside edit holds it.
  const drain = () => {
    const host = optionsRef.current;
    for (let next = queue.current.shift(); next; next = queue.current.shift()) {
      const manager = host.manager();
      // Another project, none, or the same one closed and opened again (a
      // new manager, whose version count may match): nothing of it can land
      // there.
      if (
        !manager ||
        manager !== next.manager ||
        manager.document.projectId !== next.baseProjectId
      ) {
        next.resolve(false);
        continue;
      }
      host.onDequeued?.(next.context);
      if (faceDragTraceEnabled())
        traceFaceDrag('dequeued', { value: next.args.submittedValue });
      const args = carried(manager.document, next);
      if (!args) {
        report(
          host,
          { message: DIRECT_EDIT_NOT_CARRIED },
          next.args.submittedValue,
          next.context
        );
        next.resolve(false);
        continue;
      }
      void execute(manager, args, next.context).then(next.resolve, () =>
        next.resolve(false)
      );
      return;
    }
    if (!setAside.current) host.onBusy(false);
  };

  async function execute(
    manager: CommandManager,
    {
      command,
      targetBodyId,
      successMessage,
      submittedValue,
      onSuccess,
      validationTargets,
      precomputed,
      fallback,
      rebase
    }: RunArgs,
    context: Context
  ): Promise<boolean> {
    const host = optionsRef.current;
    const startedAt = performance.now();
    if (faceDragTraceEnabled())
      traceFaceDrag('release', { value: submittedValue });
    const reusable =
      precomputed !== undefined &&
      precomputed.baseProjectId === manager.document.projectId &&
      precomputed.baseVersion === manager.document.version;
    // A resumed release waits on the rebuild its set-aside run started:
    // Cancel has to stop that one, not a controller no request has seen.
    const abort =
      reusable &&
      precomputed.derived instanceof Promise &&
      precomputed.abort &&
      !precomputed.abort.signal.aborted
        ? precomputed.abort
        : new AbortController();
    const record: InFlightEdit<Context> = {
      edit: null,
      startedAt,
      value: submittedValue,
      context,
      abort
    };
    inFlight.current = record;
    // Whether this run still owns its edit. Read after every await.
    const owned = () => inFlight.current === record;
    const current = manager.document;
    host.onBusy(true);
    host.onStatus('Checking geometry…');
    try {
      const checked = resolvedOn(command, current);
      checked.validate(current);
      const preview = placeDirectEditCandidate(current, checked.apply(current));
      const shared = reusable ? precomputed.derived : undefined;
      const pending =
        shared === undefined
          ? host.derive(preview, abort.signal, context)
          : shared instanceof Promise
            ? // A shared rebuild that failed outright (worker or kernel error,
              // not a refusal) says nothing about this command: derive it
              // afresh, exactly as a commit without a preview would.
              shared.catch(() => host.derive(preview, abort.signal, context))
            : Promise.resolve(shared);
      // Never an unhandled rejection: a set-aside edit is awaited by no one.
      pending.catch(() => undefined);
      record.edit = {
        command,
        targetBodyId,
        successMessage,
        submittedValue,
        ...(onSuccess ? { onSuccess } : {}),
        ...(validationTargets ? { validationTargets } : {}),
        ...(fallback ? { fallback } : {}),
        ...(rebase ? { rebase } : {}),
        precomputed: {
          baseProjectId: current.projectId,
          baseVersion: current.version,
          derived: pending,
          abort
        }
      };
      // Cancelled: answer now, not when a rebuild no one waits for ends (a
      // shared preview rebuild cannot be stopped from here).
      const cancelled = new Promise<never>((_, reject) => {
        abort.signal.addEventListener(
          'abort',
          () => reject(new Error('Edit cancelled.')),
          { once: true }
        );
      });
      cancelled.catch(() => undefined);
      const derived = await Promise.race([pending, cancelled]);
      if (!owned()) return false;
      if (faceDragTraceEnabled())
        traceFaceDrag('validated', {
          value: submittedValue,
          ms: performance.now() - startedAt,
          // The history path the check took (`ValidationRebuild`).
          ...validationRebuilds.get(derived)
        });
      const moved = () =>
        host.manager() !== manager ||
        manager.document.projectId !== current.projectId ||
        manager.document.version !== current.version;
      const documentMoved = moved();
      const rejection = directEditVerdict({
        command: checked,
        targetBodyId,
        derived,
        base: current,
        documentMoved,
        ...(validationTargets ? { validationTargets } : {})
      });
      let landing = { command: checked, derived, successMessage };
      // Reported rather than thrown: a refusal is an answer, and rebuilding
      // it from an Error's message would drop the feature it names — which
      // is the part the user can act on.
      if (rejection) {
        // The second route answers only a refusal of the first on a
        // document that stood still. Anything it cannot build, validate or
        // derive leaves the first refusal standing, as if it did not exist.
        let second: typeof landing | null = null;
        if (!documentMoved && fallback?.applies(rejection)) {
          try {
            let route = fallback.build();
            for (
              let rebuilds = 0;
              route && rebuilds < SECOND_ROUTE_REBUILDS;
              rebuilds += 1
            ) {
              route.command.validate(current);
              const routed = await host.derive(
                placeDirectEditCandidate(current, route.command.apply(current)),
                abort.signal,
                context
              );
              if (!owned()) return false;
              // Placed earlier in history, the route replays features the
              // first never touched: none of them may stop building.
              if (
                !directEditVerdict({
                  command: route.command,
                  targetBodyId,
                  derived: routed,
                  base: current,
                  documentMoved: moved(),
                  ...(route.validationTargets
                    ? { validationTargets: route.validationTargets }
                    : {})
                }) &&
                !introducesBuildFailure(current.derived, routed)
              ) {
                second = {
                  command: route.command,
                  derived: routed,
                  successMessage: route.successMessage
                };
                break;
              }
              route = moved() ? null : (route.retry?.(routed) ?? null);
            }
          } catch {
            if (!owned()) return false;
          }
        }
        if (!second) {
          report(host, rejection, submittedValue, context);
          return false;
        }
        landing = second;
      }
      committing.current = true;
      if (!host.commit(landing.command, landing.derived)) {
        throw new Error('The validated edit could not be committed.');
      }
      if (faceDragTraceEnabled())
        traceFaceDrag('committed', {
          value: submittedValue,
          ms: performance.now() - startedAt
        });
      if (landing.command !== checked) fallback?.onUsed?.();
      host.onCommitted(targetBodyId, context);
      onSuccess?.();
      host.onStatus(landing.successMessage, { tone: 'ready' });
      return true;
    } catch (error) {
      // Set aside meanwhile: its refusal is no longer anyone's to show.
      if (!owned()) return false;
      const message = errorMessage(error, 'Operation was not applied.');
      // One owner per diagnostic. `onValidationFailed` hands the rejection to
      // the command that caused it, which shows it at the handle the user is
      // looking at; echoing it into the workspace status line as well is how
      // the same failure used to appear twice, and how one copy went stale
      // while the other moved on.
      report(
        host,
        splitRefusal(message, refusalOfWorkerError(error)),
        submittedValue,
        context
      );
      return false;
    } finally {
      committing.current = false;
      if (owned()) {
        inFlight.current = null;
        drain();
      }
    }
  }

  return {
    supersede() {
      // The newest release is the one under the hand: a queued one is taken
      // back before it started anything.
      const waiting = queue.current.pop();
      if (waiting) {
        waiting.resolve(false);
        setAside.current = true;
        if (faceDragTraceEnabled())
          traceFaceDrag('superseded', {
            value: waiting.args.submittedValue,
            ms: 0
          });
        const { args } = waiting;
        return {
          command: args.command,
          targetBodyId: args.targetBodyId,
          successMessage: args.successMessage,
          submittedValue: args.submittedValue,
          ...(args.onSuccess ? { onSuccess: args.onSuccess } : {}),
          ...(args.validationTargets
            ? { validationTargets: args.validationTargets }
            : {}),
          ...(args.fallback ? { fallback: args.fallback } : {}),
          ...(args.rebase ? { rebase: args.rebase } : {}),
          precomputed: {
            baseProjectId: waiting.baseProjectId,
            baseVersion: waiting.baseVersion
          }
        };
      }
      const active = inFlight.current;
      if (!active?.edit || committing.current) return null;
      inFlight.current = null;
      setAside.current = true;
      if (faceDragTraceEnabled())
        traceFaceDrag('superseded', {
          value: active.edit.submittedValue,
          ms: performance.now() - active.startedAt
        });
      return active.edit;
    },
    discard,
    idle() {
      return !busy();
    },
    queued() {
      return queue.current.length;
    },
    checkingSince() {
      return inFlight.current?.startedAt ?? null;
    },
    cancel() {
      const host = optionsRef.current;
      const active = committing.current ? null : inFlight.current;
      const waiting = queue.current.splice(0);
      let cancelled = 0;
      if (active) {
        // Its run reads this when its rebuild answers: no longer its edit.
        inFlight.current = null;
        active.abort.abort();
        if (faceDragTraceEnabled())
          traceFaceDrag('cancelled', {
            value: active.value,
            ms: performance.now() - active.startedAt
          });
        host.onCancelled?.(active.value, active.context);
        cancelled += 1;
      }
      for (const release of waiting) {
        release.resolve(false);
        host.onCancelled?.(release.args.submittedValue, release.context);
        cancelled += 1;
      }
      // An edit committing keeps the flag; it lowers it as it lands.
      if (cancelled > 0 && !busy() && !setAside.current) host.onBusy(false);
      return cancelled;
    },
    run(
      command,
      targetBodyId,
      successMessage,
      submittedValue = 0,
      onSuccess,
      validationTargets,
      precomputed,
      fallback,
      rebase
    ) {
      const host = optionsRef.current;
      const manager = host.manager();
      if (!manager) {
        // No document left to commit a set-aside edit to: it is dropped.
        discard();
        return Promise.resolve(false);
      }
      const args: RunArgs = {
        command,
        targetBodyId,
        successMessage,
        submittedValue,
        ...(onSuccess ? { onSuccess } : {}),
        ...(validationTargets ? { validationTargets } : {}),
        ...(precomputed ? { precomputed } : {}),
        ...(fallback ? { fallback } : {}),
        ...(rebase ? { rebase } : {})
      };
      // A new release takes over the busy flag a set-aside edit kept raised.
      // Only a release does: an older queued one starting is no reason to
      // let go of a retaken drag's hold.
      setAside.current = false;
      if (busy()) {
        // One edit checked at a time, but the hand let go expecting this
        // one: it waits its turn rather than being dropped.
        const context = host.onValidationStart(submittedValue);
        if (host.onQueued) host.onQueued(DIRECT_EDIT_QUEUED);
        else host.onStatus(DIRECT_EDIT_QUEUED);
        if (faceDragTraceEnabled())
          traceFaceDrag('queued', { value: submittedValue });
        return new Promise<boolean>((resolve) => {
          queue.current.push({
            args,
            context,
            manager,
            baseProjectId: manager.document.projectId,
            baseVersion: manager.document.version,
            resolve
          });
        });
      }
      return execute(manager, args, host.onValidationStart(submittedValue));
    }
  };
}

interface InFlightEdit<Context> {
  edit: SupersededDirectEdit | null;
  startedAt: number;
  value: number;
  context: Context;
  abort: AbortController;
}

interface RunArgs {
  command: AnyCommand;
  targetBodyId: BodyId;
  successMessage: string;
  submittedValue: number;
  onSuccess?: () => void;
  validationTargets?: readonly ValidatedFeatureTarget[];
  precomputed?: PrecomputedDirectEditDerived;
  fallback?: DirectEditFallback;
  rebase?: DirectEditRebase;
}

interface QueuedRelease<Context> {
  args: RunArgs;
  context: Context;
  /** The workspace it was let go in: a reopened project has a new one. */
  manager: CommandManager;
  baseProjectId: ProjectDocument['projectId'];
  baseVersion: number;
  resolve(landed: boolean): void;
}

/**
 * A queued release as it applies to `document`: itself on the document it
 * was let go on (the edits ahead of it were refused), planned again by its
 * `rebase` on a newer one, null when it has no meaning there.
 */
function carried<Context>(
  document: ProjectDocument,
  queued: QueuedRelease<Context>
): RunArgs | null {
  if (document.version === queued.baseVersion) return queued.args;
  let replanned: ReturnType<DirectEditRebase>;
  try {
    replanned = queued.args.rebase?.(document) ?? null;
  } catch {
    // A plan that cannot be made is a release with no meaning there.
    return null;
  }
  if (!replanned) return null;
  // Everything planned for the old document goes: its rebuild, its targets
  // and its second route.
  const {
    precomputed: _staleRebuild,
    fallback: _staleRoute,
    validationTargets: _staleTargets,
    ...kept
  } = queued.args;
  return {
    ...kept,
    command: replanned.command,
    successMessage: replanned.successMessage,
    ...(replanned.validationTargets
      ? { validationTargets: replanned.validationTargets }
      : {}),
    ...(replanned.fallback ? { fallback: replanned.fallback } : {})
  };
}

/** A refusal for its own release, whichever release the host shows now. */
function report<Context>(
  host: DirectEditCommitOptions<Context>,
  diagnostic: CommandDiagnostic,
  value: number,
  context: Context
): void {
  host.onValidationFailed(diagnostic, value, context);
}

/**
 * `command` as it lands on `document`, for a command that decides what it
 * does on the document it meets (`AnyCommand.resolve`: a face push/pull
 * folds into the Offset face before it, or appends). The check rebuilds
 * that answer, and the commit must land the same one: a document installed
 * meanwhile at the same version (an account save's echo) is the same
 * model to every check, and must not turn a validated fold into an append
 * beside a rebuild of the fold. Everything else about the command (kind,
 * label, payload) stays the caller's.
 */
function resolvedOn(
  command: AnyCommand,
  document: ProjectDocument
): AnyCommand {
  if (!command.resolve) return command;
  const resolved = resolveCommand(command, document);
  return {
    ...command,
    resolve: () => resolved,
    validate: (next) => resolved.validate(next),
    apply: (next) => resolved.apply(next)
  };
}
