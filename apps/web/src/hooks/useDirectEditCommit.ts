import { useRef } from 'react';
import { refusalOfWorkerError } from '../lib/workerRefusal';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import type { AnyCommand, CommandManager } from '@openzcad/command-system';
import {
  directEditVerdict,
  introducesBuildFailure
} from '../lib/directEditVerdict';
import { errorMessage } from '../lib/errors';
import type { CommandDiagnostic } from '../lib/interaction/machine';
import { splitRefusal } from '../lib/featureValidation';
import type { ValidatedFeatureTarget } from './useValidatedFeatureCommit';
import { faceDragTraceEnabled, traceFaceDrag } from '../lib/faceDragTrace';

/**
 * A release while another edit's exact check still runs. Picking another
 * face during that check leaves the first edit validating; a release on the
 * new pick used to be dropped without a word, its handle snapping back as if
 * the drag had never happened.
 */
export const DIRECT_EDIT_BUSY =
  'Another edit is still being checked, so this one was not applied. Try again when it finishes.';

export interface DirectEditCommitOptions {
  manager(): CommandManager | null;
  /** Rebuilds a candidate document against the exact kernel. */
  derive(document: ProjectDocument): Promise<ProjectDocument['derived']>;
  /**
   * The worker's own answer behind a rebuild `derive` (or a preview that
   * shared one) returned, before anything else waits on it
   * (`useRefusalHarvest.rebuiltOf`). Only {@link DirectEditRebuilds} reads
   * it; the verdict always awaits the rebuild itself. Without it a rebuild
   * answers for itself.
   */
  rebuilt?(
    rebuild: Promise<ProjectDocument['derived']>
  ): Promise<ProjectDocument['derived']>;
  /**
   * Applies the command for real. False means it was refused. `derived` is
   * the exact rebuild the validation already produced for this command;
   * attaching it at commit time renders the new geometry immediately instead
   * of flashing the stale meshes until the broadcast rebuild echoes back.
   */
  commit(command: AnyCommand, derived: ProjectDocument['derived']): boolean;
  onValidationStart(value: number): void;
  /**
   * The exact rebuild refused this edit. The host owns where that shows: a
   * running command displays it itself, and only a host with no such surface
   * should fall back to the status line.
   */
  onValidationFailed(diagnostic: CommandDiagnostic, value: number): void;
  /** The edit landed; the target body is the new selection. */
  onCommitted(bodyId: BodyId): void;
  onBusy(busy: boolean): void;
  /**
   * A release refused because another edit still validates. The host shows
   * it where the hand is: an operation card mutes the status line, so a
   * status alone left the release looking silent. Without it the message
   * goes to `onStatus`.
   */
  onBlocked?(message: string): void;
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
  derived: ProjectDocument['derived'] | Promise<ProjectDocument['derived']>;
  /**
   * A set-aside edit's own rebuilds ({@link SupersededDirectEdit}): a `run`
   * that reuses `derived` publishes any rebuild it starts for the edit into
   * the same channel, so whoever follows the edit hears of every one.
   */
  rebuilds?: DirectEditRebuilds;
}

/** Hears the rebuilds of one edit ({@link DirectEditRebuilds}). */
export interface DirectEditRebuildListener {
  /** The worker returned a rebuild of the edit. */
  rebuilt(derived: ProjectDocument['derived']): void;
  /** Every rebuild of the edit failed, and none is running. */
  failed(): void;
}

/**
 * Every exact rebuild of one edit against one document, each as soon as the
 * worker returns it: the first rebuild, a fresh one after a shared rebuild
 * failed, and those of a later `run` that reuses the edit's rebuild (a
 * set-aside release that resumes). For a display that follows a set-aside
 * release (a retaken radius drag's let-go frame); the commit never reads it.
 *
 * A validation that waits on something besides the worker (the refusal
 * harvester) answers late, and one that failed may be retried by a later
 * rebuild: following any single promise either showed the frame late or
 * stopped at the failure. Every rebuild here is of the same command on the
 * same document, so any one is the edit's geometry.
 */
export class DirectEditRebuilds {
  private latest: { derived: ProjectDocument['derived'] } | null = null;
  private failure = false;
  private validation: Promise<unknown> | null = null;
  private readonly listeners = new Set<DirectEditRebuildListener>();

  /** A rebuild of the edit started; `rebuild` is the worker's answer. */
  publish(
    rebuild: ProjectDocument['derived'] | Promise<ProjectDocument['derived']>
  ): void {
    this.failure = false;
    Promise.resolve(rebuild).then(
      (derived) => {
        this.latest = { derived };
        this.failure = false;
        for (const listener of [...this.listeners]) listener.rebuilt(derived);
      },
      () => undefined
    );
  }

  /**
   * `validation` decides the edit now, every rebuild of it included. Its
   * failure says that no rebuild is coming, unless a later validation took
   * over (and may still rebuild) or a rebuild already answered.
   */
  settleWith(validation: Promise<unknown>): void {
    // It may rebuild the edit again: no failure stands until it answers.
    this.failure = false;
    this.validation = validation;
    validation.then(undefined, () => {
      if (this.validation !== validation || this.latest) return;
      this.failure = true;
      for (const listener of [...this.listeners]) listener.failed();
    });
  }

  /**
   * Hears every rebuild from now, and, soon after, the last one returned (or
   * the failure) if there was one already. Returns the unsubscribe.
   */
  subscribe(listener: DirectEditRebuildListener): () => void {
    this.listeners.add(listener);
    const latest = this.latest;
    const failure = this.failure;
    if (latest || failure)
      queueMicrotask(() => {
        if (!this.listeners.has(listener)) return;
        if (latest) listener.rebuilt(latest.derived);
        else listener.failed();
      });
    return () => {
      this.listeners.delete(listener);
    };
  }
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
  precomputed: PrecomputedDirectEditDerived & {
    derived: Promise<ProjectDocument['derived']>;
    /** Every rebuild of the edit, for a display that follows it. */
    rebuilds: DirectEditRebuilds;
  };
}

export interface DirectEditCommit {
  /**
   * Validates a direct edit against the exact kernel and commits it only if
   * the rebuild is sound. Resolves to whether it landed.
   */
  run(
    command: AnyCommand,
    targetBodyId: BodyId,
    successMessage: string,
    submittedValue?: number,
    onSuccess?: () => void,
    validationTargets?: readonly ValidatedFeatureTarget[],
    precomputed?: PrecomputedDirectEditDerived,
    fallback?: DirectEditFallback
  ): Promise<boolean>;
  /**
   * Sets aside the edit still validating, so the hand can take its handle
   * again without waiting for the exact kernel: the edit will neither
   * commit nor report a refusal, and the next `run` may start at once. Its
   * rebuild keeps running in the worker and is handed back, so a later
   * `run` of the same edit (the hand let go where it was, or the new
   * gesture was cancelled) commits from it instead of rebuilding it.
   *
   * The busy flag stays raised while the set-aside edit is pending: the
   * next `run` takes it over, and `discard` lowers it when the edit is
   * dropped instead, so no other edit starts in between.
   *
   * Null when nothing is validating, or when the validation has already
   * answered and the edit is committing.
   */
  supersede(): SupersededDirectEdit | null;
  /**
   * Drops the edit `supersede` set aside without committing it, lowering
   * the busy flag it kept raised unless a `run` has taken that over since.
   */
  discard(): void;
  /** Whether a `run` would start now: nothing validating or committing. */
  idle(): boolean;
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
 * One edit at a time. Two overlapping validations would race to commit
 * against documents neither of them measured; a newer gesture on the same
 * handle sets the older one aside first (`supersede`), so it never lands.
 */
export function useDirectEditCommit(
  options: DirectEditCommitOptions
): DirectEditCommit {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  // The edit validating, until it answers. `supersede` takes it out of here,
  // which is how its `run` learns, when the rebuild answers, that it no
  // longer owns the commit, the busy flag or the refusal.
  const inFlight = useRef<{
    edit: SupersededDirectEdit | null;
    startedAt: number;
  } | null>(null);
  // Set while a validated edit is being committed: too late to set aside.
  const committing = useRef(false);
  // An edit `supersede` set aside, still holding the busy flag up for the
  // `run` that commits it, or until `discard` drops it.
  const setAside = useRef(false);
  const discard = () => {
    if (!setAside.current) return;
    setAside.current = false;
    if (!inFlight.current && !committing.current)
      optionsRef.current.onBusy(false);
  };

  return {
    supersede() {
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
      return !inFlight.current && !committing.current;
    },
    async run(
      command,
      targetBodyId,
      successMessage,
      submittedValue = 0,
      onSuccess,
      validationTargets,
      precomputed,
      fallback
    ) {
      const host = optionsRef.current;
      const manager = host.manager();
      if (!manager) {
        // No document left to commit a set-aside edit to: it is dropped.
        discard();
        return false;
      }
      if (inFlight.current || committing.current) {
        // One edit at a time, but never silently: the hand let go expecting
        // this edit, and the one still validating is usually on another pick.
        if (host.onBlocked) host.onBlocked(DIRECT_EDIT_BUSY);
        else host.onStatus(DIRECT_EDIT_BUSY, { tone: 'warning' });
        return false;
      }
      // Takes over the busy flag a set-aside edit kept raised.
      setAside.current = false;
      const startedAt = performance.now();
      if (faceDragTraceEnabled())
        traceFaceDrag('release', { value: submittedValue });
      const record: {
        edit: SupersededDirectEdit | null;
        startedAt: number;
      } = { edit: null, startedAt };
      inFlight.current = record;
      // Whether this run still owns its edit. Read after every await.
      const owned = () => inFlight.current === record;
      host.onValidationStart(submittedValue);
      const current = manager.document;
      host.onBusy(true);
      host.onStatus('Checking geometry…');
      try {
        command.validate(current);
        const preview = command.apply(current);
        const reusable =
          precomputed !== undefined &&
          precomputed.baseProjectId === current.projectId &&
          precomputed.baseVersion === current.version;
        // Every rebuild of this edit, published as the worker returns it. A
        // set-aside edit run again keeps its channel: its rebuild may still
        // be running, and is published there already.
        const rebuilds =
          reusable && precomputed.rebuilds
            ? precomputed.rebuilds
            : new DirectEditRebuilds();
        const derive = () => {
          const rebuilt = host.derive(preview);
          rebuilds.publish(host.rebuilt?.(rebuilt) ?? rebuilt);
          return rebuilt;
        };
        let pending: Promise<ProjectDocument['derived']>;
        if (!reusable) pending = derive();
        else {
          const shared = precomputed.derived;
          if (!precomputed.rebuilds)
            rebuilds.publish(
              shared instanceof Promise
                ? (host.rebuilt?.(shared) ?? shared)
                : shared
            );
          pending =
            shared instanceof Promise
              ? // A shared rebuild that failed outright (worker or kernel
                // error, not a refusal) says nothing about this command:
                // derive it afresh, exactly as a commit without a preview
                // would.
                shared.catch(derive)
              : Promise.resolve(shared);
        }
        rebuilds.settleWith(pending);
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
          precomputed: {
            baseProjectId: current.projectId,
            baseVersion: current.version,
            derived: pending,
            rebuilds
          }
        };
        const derived = await pending;
        if (!owned()) return false;
        if (faceDragTraceEnabled())
          traceFaceDrag('validated', {
            value: submittedValue,
            ms: performance.now() - startedAt
          });
        const moved = () =>
          host.manager() !== manager ||
          manager.document.projectId !== current.projectId ||
          manager.document.version !== current.version;
        const documentMoved = moved();
        const rejection = directEditVerdict({
          command,
          targetBodyId,
          derived,
          base: current,
          documentMoved,
          ...(validationTargets ? { validationTargets } : {})
        });
        let landing = { command, derived, successMessage };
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
                const routed = await host.derive(route.command.apply(current));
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
            host.onValidationFailed(rejection, submittedValue);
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
        if (landing.command !== command) fallback?.onUsed?.();
        host.onCommitted(targetBodyId);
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
        host.onValidationFailed(
          splitRefusal(message, refusalOfWorkerError(error)),
          submittedValue
        );
        return false;
      } finally {
        committing.current = false;
        if (owned()) {
          inFlight.current = null;
          host.onBusy(false);
        }
      }
    }
  };
}
