import { useSyncExternalStore } from 'react';
import type {
  AssemblyCouplingEnd,
  AssemblyDofLimit,
  AssemblyJoint,
  AssemblyFrame,
  AssemblyFrameSource,
  AssemblyJointKind,
  AssemblyPlacement,
  AssemblyPlayback,
  AssemblyLoopDiagnostic,
  BodyId,
  Vector3
} from '@openzcad/shared';
import type { AssemblyCard } from '../statusLifetime';
import type { GearMeshDraft } from './gearMesh';
import type { LoopDriveMode, LoopDriveOutcome } from './loopDrive';
import type { MotionSetupDraft } from './motionSetup';

/**
 * The Assemble workspace's transient state (AS01/AS02/AS06/AS07): what is
 * selected, the joint tool's picks, and every value that moves parts on
 * screen without being saved — a drag in progress, an Animate sweep, a
 * motion study playing or scrubbed. Saved content lives only in
 * `document.assembly` and changes only through `assembly.*` commands; this
 * store never writes the document. It commits through the handlers the app
 * registers, so the viewport and the panels can each read and drive it
 * without threading props through the app shell.
 */

/** A joint end the user picked in the viewport, in its component's coordinates. */
export interface AssemblyFramePick {
  componentId: string;
  bodyId: BodyId;
  /** In the component's modelled (unplaced) coordinates. */
  frame: AssemblyFrame;
  source: AssemblyFrameSource;
}

export interface AssemblyJointToolState {
  /** Which end the next viewport pick fills; 'review' once both are set. */
  step: 'parent' | 'child' | 'review';
  /** Optional instance chosen in the parts list for the next geometry pick. */
  pickComponentId?: string | null;
  /** The end that stays (target). Picked second in the UI, stored as parent. */
  parent: AssemblyFramePick | null;
  /** The end that moves. Picked first in the UI. */
  child: AssemblyFramePick | null;
  kind: AssemblyJointKind;
  /** Reverse the moving end's axis (snapped joints only). */
  flip: boolean;
  /** Quarter turns of the moving end's frame about its axis (snapped joints). */
  quarterTurns: number;
  /** Plays the joint's motion while the tool is open. */
  preview: boolean;
  /**
   * Limits the new joint starts with, per free value of `kind`; absent or
   * null leaves a value unlimited. Cleared when the kind changes.
   */
  limits?: (AssemblyDofLimit | null)[];
  /**
   * The limit fields that hold text they refused, by label: `limits` still
   * has the number before it, so nothing is created until it is put right.
   */
  refusedLimits?: readonly string[];
}

export type AssemblyPlaybackState =
  | {
      kind: 'joint';
      jointId: string;
      dof: number;
      mode: AssemblyPlayback;
      /** Seconds for one sweep across the range. */
      sweepS: number;
      /** performance.now() at start, ms. */
      startedAtMs: number;
      /**
       * Repeating sweeps only: stop after this many cycles, finishing on the
       * saved pose. Absent plays until paused (the Play control's default).
       */
      cycles?: number;
    }
  | {
      kind: 'study';
      studyId: string;
      /** Playback speed multiplier (0.5, 1, 2). */
      speed: number;
      /**
       * Playback phase at `startedAtMs`, seconds: the study time on the way
       * out, past the duration on Back and forth's return leg.
       */
      fromS: number;
      startedAtMs: number;
    };

/** Make it move's draft while its card is open (never saved until Create). */
export interface AssemblyMotionSetupState {
  draft: MotionSetupDraft;
  /** The joint Create would add, shown and swept in the viewport; null when invalid. */
  preview: AssemblyJoint | null;
  /** Sweeps the preview joint through the draft's range and cycle. */
  previewing: boolean;
}

export interface AssemblyRuntimeState {
  /** True while the Assemble workspace (or a playing View) shows the assembly. */
  active: boolean;
  /** Active part for details and grounding; the last member of the selection. */
  selectedComponentId: string | null;
  selectedComponentIds: readonly string[];
  selectedJointId: string | null;
  selectedStudyId: string | null;
  /**
   * Joint values shown instead of the saved ones; never saved. The
   * player's preview while one is on (`preview`), else the edit layer
   * (`editOverrides`). Draw from these; save, key or edit only from the
   * edit layer.
   */
  overrides: ReadonlyMap<string, readonly number[]>;
  /** The motions `overrides` drive: the preview's, else `editDrivers`. */
  drivers: readonly AssemblyCouplingEnd[];
  /**
   * The edit layer: transient joint values a drag, a slider, a scrub or
   * playback put there, and what a pose commit saves. It never holds a
   * preview's values; a preview only covers it on screen.
   */
  editOverrides: ReadonlyMap<string, readonly number[]>;
  /**
   * The motions the edit values drive, most recent first. Where joints are
   * coupled, the group follows the first of these that belongs to it (the
   * part being dragged, the track being played) and ignores what the other
   * members' transient values say. Always names joints in `editOverrides`.
   */
  editDrivers: readonly AssemblyCouplingEnd[];
  /**
   * The motions among `editDrivers` that the user moved (a drag, a slider,
   * a typed value), most recent first; never the ones a scrub or playback
   * put there. This is what a pose commit says was moved: a motion study
   * keys from it and refuses a coupled move it does not account for.
   */
  moved: readonly AssemblyCouplingEnd[];
  /** Placements of free components shown instead of the saved ones. */
  placementOverrides: ReadonlyMap<string, AssemblyPlacement>;
  playback: AssemblyPlaybackState | null;
  /** The motion study playhead, seconds, while a study is open. */
  studyTimeS: number;
  jointTool: AssemblyJointToolState | null;
  motionSetup: AssemblyMotionSetupState | null;
  /** Mesh gears' draft while its card is open (never saved until Mesh). */
  gearMesh: GearMeshDraft | null;
  /**
   * AS03: show the assembly exploded, each part pulled out by its stored
   * offset. A view toggle, never saved; a drag then moves the exploded part
   * rather than its joint.
   */
  exploded: boolean;
  /** Exploded-view offsets shown instead of the saved ones during a drag. */
  explodeOverrides: ReadonlyMap<string, Vector3>;
  /**
   * The player's preview layer (AS06), shown over the edit layer: its own
   * values, never copied into the edit layer, a drag or a commit. Any
   * write to the edit layer ends it, and ending it discards exactly this
   * layer.
   */
  preview: AssemblyPreviewLayer | null;
  /** `preview`'s id, or null: the one `startPreview` handed out. */
  previewId: number | null;
  /**
   * AS09: why the last value set on a closed loop stopped short or was
   * refused; null after one that moved as asked, and when the edit values
   * are cleared. The edit layer then holds the last closed pose.
   */
  loopNotice: AssemblyLoopDiagnostic | null;
  /**
   * Which motion a viewport drag drives, by joint, where the user chose one
   * (a ball joint's Turn Z, Y or X, #2379). A view choice, never saved; a
   * joint not listed drags its first motion.
   */
  dragDofs: ReadonlyMap<string, number>;
  /**
   * Changes each time an edit pauses a playing study (`pauseStudyForEdit`,
   * #2985), and only then: the timeline leaves the pose that pause shows,
   * with the edit over it, until the edit commits. 0 before any.
   */
  studyEditPause: number;
}

export interface AssemblyPreviewLayer {
  id: number;
  overrides: ReadonlyMap<string, readonly number[]>;
  drivers: readonly AssemblyCouplingEnd[];
}

/**
 * What the store's methods write. The shown values (`overrides`,
 * `drivers`) and `previewId` follow from the layers, so nothing writes
 * them directly.
 */
type RuntimePatch = Partial<
  Omit<AssemblyRuntimeState, 'overrides' | 'drivers' | 'previewId'>
>;

/** Commits the app performs on the store's behalf (registered by App). */
export interface AssemblyCommitHandlers {
  /** One undo step: the values a drag or a position left the joints at. */
  commitPose(
    values: Record<string, number[]>,
    placements?: Record<string, AssemblyPlacement>,
    drivers?: readonly AssemblyCouplingEnd[]
  ): void;
  /** The joint tool's Create: the app builds and executes the joint command. */
  createJoint(tool: AssemblyJointToolState): void;
  /** One undo step: the exploded-view offsets a drag left parts at. */
  commitExplode?(offsets: Record<string, Vector3>): void;
}

const INITIAL_EDIT: ReadonlyMap<string, readonly number[]> = new Map();
const INITIAL_DRIVERS: readonly AssemblyCouplingEnd[] = [];
const INITIAL: AssemblyRuntimeState = {
  active: false,
  selectedComponentId: null,
  selectedComponentIds: [],
  selectedJointId: null,
  selectedStudyId: null,
  overrides: INITIAL_EDIT,
  drivers: INITIAL_DRIVERS,
  editOverrides: INITIAL_EDIT,
  editDrivers: INITIAL_DRIVERS,
  moved: [],
  placementOverrides: new Map(),
  playback: null,
  studyTimeS: 0,
  jointTool: null,
  motionSetup: null,
  gearMesh: null,
  exploded: false,
  explodeOverrides: new Map(),
  preview: null,
  previewId: null,
  loopNotice: null,
  dragDofs: new Map(),
  studyEditPause: 0
};

let state: AssemblyRuntimeState = INITIAL;
const listeners = new Set<() => void>();
let handlers: AssemblyCommitHandlers | null = null;

/**
 * Takes a joint pose commit while a motion study is open, keying it at the
 * playhead instead of saving the rest pose. `moved` are the motions the
 * user moved, most recent first, without the drivers a scrub or playback
 * left. True when it took the pose.
 */
export type StudyPoseSink = (
  values: Record<string, number[]>,
  moved: readonly AssemblyCouplingEnd[]
) => boolean;
let studyPoseSink: StudyPoseSink | null = null;

/**
 * AS09: moves a closed loop with one of its joint motions (registered by
 * the workspace, which knows the document). Null when the motion is in no
 * loop it solves: the value is then set on its own.
 */
export type AssemblyLoopDriver = (
  editOverrides: ReadonlyMap<string, readonly number[]>,
  driver: AssemblyCouplingEnd & { value: number },
  mode: LoopDriveMode
) => LoopDriveOutcome | null;
let loopDriver: AssemblyLoopDriver | null = null;
let lastPreviewId = 0;
let lastStudyEditPause = 0;

function emit(next: AssemblyRuntimeState): void {
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

function patch(partial: RuntimePatch): void {
  // Drivers only ever name values that are still there: whatever replaces
  // or clears the edit values drops the drivers that went with them.
  const edit = partial.editOverrides;
  if (edit && !partial.editDrivers) {
    const kept = state.editDrivers.filter((d) => edit.has(d.jointId));
    if (kept.length !== state.editDrivers.length)
      partial = { ...partial, editDrivers: kept };
  }
  if (edit && !partial.moved) {
    const kept = state.moved.filter((d) => edit.has(d.jointId));
    if (kept.length !== state.moved.length)
      partial = { ...partial, moved: kept };
  }
  // New edit values end the preview, discarding exactly its layer.
  if (edit && edit !== state.editOverrides && !('preview' in partial))
    partial = { ...partial, preview: null };
  const next = { ...state, ...partial };
  const preview = next.preview;
  emit({
    ...next,
    overrides: preview ? preview.overrides : next.editOverrides,
    drivers: preview ? preview.drivers : next.editDrivers,
    previewId: preview ? preview.id : null
  });
}

export function getAssemblyRuntime(): AssemblyRuntimeState {
  return state;
}

export function subscribeAssemblyRuntime(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Which card has the panel, if one does. */
export function openAssemblyCard(
  state: AssemblyRuntimeState
): AssemblyCard | null {
  if (state.jointTool) return 'joint';
  if (state.motionSetup) return 'motion';
  return state.gearMesh ? 'gears' : null;
}

/** React binding; pass a selector that returns a stable value. */
export function useAssemblyRuntime<T>(
  select: (s: AssemblyRuntimeState) => T
): T {
  return useSyncExternalStore(
    subscribeAssemblyRuntime,
    () => select(state),
    () => select(INITIAL)
  );
}

export function registerAssemblyCommitHandlers(
  next: AssemblyCommitHandlers | null
): void {
  handlers = next;
}

export function registerAssemblyLoopDriver(
  next: AssemblyLoopDriver | null
): void {
  loopDriver = next;
}

/** The open motion study timeline registers itself while it can edit. */
export function registerStudyPoseSink(next: StudyPoseSink | null): void {
  studyPoseSink = next;
}

/**
 * Whether a pose commit now is keyed into the open study at the playhead
 * (its timeline is showing and can edit), rather than saved as the rest
 * pose: what `commitOverrides` checks before it hands the pose over. A
 * study can be selected with no timeline to key it (an interference
 * sweep's Show at in the compact tray), and its pose then must not be
 * built on, or a commit would save it as the rest pose (#3034).
 */
export function studyKeysPose(): boolean {
  return (
    studyPoseSink !== null &&
    state.selectedStudyId !== null &&
    state.placementOverrides.size === 0
  );
}

export const assemblyRuntime = {
  /** Back to nothing selected, nothing playing, no tool: on project switch. */
  reset(): void {
    emit({ ...INITIAL, active: state.active });
  },
  setActive(active: boolean): void {
    if (active === state.active) return;
    // Leaving the workspace stops motion and drops unsaved poses.
    patch(
      active
        ? { active }
        : {
            active,
            playback: null,
            editOverrides: new Map(),
            preview: null,
            exploded: false,
            explodeOverrides: new Map(),
            placementOverrides: new Map(),
            jointTool: null,
            motionSetup: null,
            gearMesh: null
          }
    );
  },
  selectComponent(componentId: string | null, additive = false): void {
    const ids = !componentId
      ? []
      : additive
        ? state.selectedComponentIds.includes(componentId)
          ? state.selectedComponentIds.filter((id) => id !== componentId)
          : [...state.selectedComponentIds, componentId]
        : [componentId];
    patch({
      selectedComponentIds: ids,
      selectedComponentId: ids.at(-1) ?? null,
      selectedJointId: componentId ? null : state.selectedJointId
    });
  },
  /** Selects exactly these parts (a BOM row's instances); [] clears. */
  selectComponents(componentIds: readonly string[]): void {
    const ids = [...new Set(componentIds)];
    patch({
      selectedComponentIds: ids,
      selectedComponentId: ids.at(-1) ?? null,
      selectedJointId: ids.length > 0 ? null : state.selectedJointId
    });
  },
  selectJoint(jointId: string | null): void {
    patch({
      selectedJointId: jointId,
      selectedComponentIds: jointId ? [] : state.selectedComponentIds,
      selectedComponentId: jointId ? null : state.selectedComponentId
    });
  },
  selectStudy(studyId: string | null): void {
    patch({ selectedStudyId: studyId, studyTimeS: 0 });
  },
  /**
   * A transient value for one joint (drag, slider); null drops it. `dof` is
   * the motion being moved: it becomes the first driver, so joints coupled
   * to it follow it rather than a value an earlier scrub left behind.
   * False when a closed loop refused the value and nothing changed (a typed
   * value it cannot reach): the caller then commits nothing.
   *
   * `endPlayback`: the edit ends whatever plays, as `stop` would, and starts
   * from the saved pose. It does so only once the value is accepted: a
   * refused one leaves the playback, and the pose it shows, running (#2876).
   */
  setOverride(
    jointId: string,
    values: readonly number[] | null,
    dof?: number,
    mode: LoopDriveMode = 'gesture',
    { endPlayback = false }: { endPlayback?: boolean } = {}
  ): boolean {
    // An edit during a preview starts from the saved pose: it drops the
    // preview, and the transient values under it, rather than build on them.
    // So does one that ends playback.
    const fresh = state.preview !== null || endPlayback;
    let overrides = fresh
      ? new Map<string, readonly number[]>()
      : new Map(state.editOverrides);
    let loopNotice: AssemblyLoopDiagnostic | null = null;
    // AS09: a motion in a closed loop moves the whole loop, or stops at
    // the last closed pose (a gesture), or changes nothing (a typed value).
    const looped =
      values && dof !== undefined && loopDriver
        ? loopDriver(overrides, { jointId, dof, value: values[dof] ?? 0 }, mode)
        : null;
    // A refused typed value changes nothing: not the edit layer, not a
    // preview over it.
    if (looped?.notice && mode === 'typed') {
      patch({ loopNotice: looped.notice });
      return false;
    }
    const ended = endPlayback ? { playback: null } : {};
    if (looped) {
      overrides = looped.overrides;
      loopNotice = looped.notice;
    } else if (values) overrides.set(jointId, [...values]);
    else overrides.delete(jointId);
    if (!values || dof === undefined) {
      patch(
        fresh
          ? {
              ...ended,
              editOverrides: overrides,
              editDrivers: [],
              moved: [],
              loopNotice
            }
          : { editOverrides: overrides, loopNotice }
      );
      return true;
    }
    const toFront = (
      list: readonly AssemblyCouplingEnd[]
    ): readonly AssemblyCouplingEnd[] =>
      list[0]?.jointId === jointId && list[0].dof === dof
        ? list
        : [
            { jointId, dof },
            ...list.filter((d) => d.jointId !== jointId || d.dof !== dof)
          ];
    patch({
      ...ended,
      editOverrides: overrides,
      editDrivers: toFront(fresh ? [] : state.editDrivers),
      moved: toFront(fresh ? [] : state.moved),
      loopNotice
    });
    return true;
  },
  /**
   * Begins a player preview (AS06) and returns its id. It is a layer over
   * the edit values, starting with what is shown now. The poses it then
   * shows with `showPreview` are never saved: a drag or an edit starts from
   * the saved pose instead, and anything that writes the edit values ends
   * the preview.
   */
  startPreview(): number {
    lastPreviewId += 1;
    patch({
      preview: {
        id: lastPreviewId,
        overrides: state.overrides,
        drivers: state.drivers
      }
    });
    return lastPreviewId;
  },
  /**
   * Shows a frame of the preview `previewId`; false, showing nothing, once
   * that preview has ended.
   */
  showPreview(
    previewId: number,
    overrides: ReadonlyMap<string, readonly number[]>,
    drivers: readonly AssemblyCouplingEnd[] = []
  ): boolean {
    if (state.preview?.id !== previewId) return false;
    patch({ preview: { id: previewId, overrides, drivers } });
    return true;
  },
  /**
   * Ends the preview `previewId`, if it is still on, discarding exactly its
   * layer: the edit values under it show again.
   */
  endPreview(previewId: number): void {
    if (state.preview?.id !== previewId) return;
    patch({ preview: null });
  },
  /**
   * Replaces every edit value at once (playback frames, a scrub), with the
   * motions they drive in precedence order. Nothing the user moved is
   * carried over, unless `moved` restores it (a cancelled drag putting
   * back what was there).
   */
  setOverrides(
    overrides: ReadonlyMap<string, readonly number[]>,
    drivers: readonly AssemblyCouplingEnd[] = [],
    moved: readonly AssemblyCouplingEnd[] = [],
    loopNotice: AssemblyLoopDiagnostic | null = null
  ): void {
    // A new pose (a frame, a scrub) replaces the one a loop notice was
    // about (AS09), with its own: a study's loop held at a stop.
    patch({
      editOverrides: overrides,
      editDrivers: drivers,
      moved,
      loopNotice
    });
  },
  setPlacementOverride(
    componentId: string,
    placement: AssemblyPlacement | null
  ): void {
    const placementOverrides = new Map(state.placementOverrides);
    if (placement) placementOverrides.set(componentId, placement);
    else placementOverrides.delete(componentId);
    // Moving a part ends a preview: its pose is never saved with it.
    patch({ placementOverrides, preview: null });
  },
  clearOverrides(): void {
    if (
      state.editOverrides.size === 0 &&
      state.placementOverrides.size === 0 &&
      state.preview === null &&
      state.loopNotice === null
    )
      return;
    patch({
      editOverrides: new Map(),
      placementOverrides: new Map(),
      preview: null,
      loopNotice: null
    });
  },
  /**
   * Saves the edit values as one undo step and clears them. While a motion
   * study is open its timeline keys them at the playhead instead and the
   * study then shows them. A preview's pose is only looked at (AS06): it
   * is never among what this saves.
   */
  commitOverrides(): void {
    if (state.editOverrides.size === 0 && state.placementOverrides.size === 0)
      return;
    const values = Object.fromEntries(
      [...state.editOverrides].map(([id, v]) => [id, [...v]])
    );
    // A free part's placement is not part of a study: that pose saves.
    if (
      studyPoseSink &&
      state.selectedStudyId &&
      state.placementOverrides.size === 0 &&
      studyPoseSink(values, state.moved)
    )
      return;
    if (!handlers) return;
    const placements = Object.fromEntries(state.placementOverrides);
    handlers.commitPose(
      values,
      state.placementOverrides.size > 0 ? placements : undefined,
      state.editDrivers
    );
    patch({ editOverrides: new Map(), placementOverrides: new Map() });
  },
  startJointSweep(
    jointId: string,
    dof: number,
    mode: AssemblyPlayback,
    sweepS: number,
    cycles?: number
  ): void {
    patch({
      playback: {
        kind: 'joint',
        jointId,
        dof,
        mode,
        sweepS,
        startedAtMs: performance.now(),
        ...(cycles !== undefined ? { cycles } : {})
      },
      selectedJointId: jointId,
      // Its frames keep only a notice a value refused while it plays.
      loopNotice: null
    });
  },
  startStudy(studyId: string, speed = 1, fromS = state.studyTimeS): void {
    patch({
      playback: {
        kind: 'study',
        studyId,
        speed,
        fromS,
        startedAtMs: performance.now()
      },
      selectedStudyId: studyId
    });
  },
  /**
   * Changes a playing study's speed from where its clock stands now. The
   * clock restarts at its current phase, not the shown study time: on
   * Back and forth's return leg that time is also a point on the way out,
   * and restarting there would turn the motion around (#2296).
   */
  setStudySpeed(speed: number, nowMs = performance.now()): void {
    const playback = state.playback;
    if (playback?.kind !== 'study') return;
    const elapsedS = Math.max(0, (nowMs - playback.startedAtMs) / 1000);
    patch({
      playback: {
        ...playback,
        speed,
        fromS: playback.fromS + elapsedS * playback.speed,
        startedAtMs: nowMs
      }
    });
  },
  /**
   * Stops a motion study's clock where it is, keeping the pose it shows,
   * as a pause at that frame would (#2835). Anything else playing is left
   * to `stop`.
   */
  pauseStudy(): void {
    if (state.playback?.kind !== 'study') return;
    patch({ playback: null });
  },
  /**
   * Pauses a playing study for an edit taken while it plays (a joint's
   * slider step, #2985): the clock stops where it is, and the edit layer
   * shows the study's pose there (`overrides`, its loops closed), which
   * the edit then builds on rather than on whatever was last drawn. The
   * timeline then keeps the edit shown until it commits, instead of
   * showing the study's pose over it. Nothing happens unless a study
   * plays.
   */
  pauseStudyForEdit(
    overrides: ReadonlyMap<string, readonly number[]>,
    drivers: readonly AssemblyCouplingEnd[] = [],
    loopNotice: AssemblyLoopDiagnostic | null = null
  ): void {
    if (state.playback?.kind !== 'study') return;
    lastStudyEditPause += 1;
    patch({
      playback: null,
      editOverrides: overrides,
      editDrivers: drivers,
      moved: [],
      loopNotice,
      studyEditPause: lastStudyEditPause
    });
  },
  /** Stops playback; the parts return to their saved values. */
  stop(): void {
    if (
      !state.playback &&
      state.editOverrides.size === 0 &&
      state.preview === null &&
      state.loopNotice === null
    )
      return;
    // The pose a loop notice was about goes with it (AS09).
    patch({
      playback: null,
      editOverrides: new Map(),
      preview: null,
      loopNotice: null
    });
  },
  setStudyTime(t: number): void {
    patch({ studyTimeS: Math.max(0, t) });
  },
  openJointTool(kind: AssemblyJointKind = 'revolute'): void {
    patch({
      playback: null,
      editOverrides: new Map(),
      // Frames are picked and parts placed on the assembled pose.
      exploded: false,
      explodeOverrides: new Map(),
      motionSetup: null,
      gearMesh: null,
      jointTool: {
        step: 'child',
        parent: null,
        child: null,
        kind,
        flip: false,
        quarterTurns: 0,
        preview: true
      }
    });
  },
  /** Fills the end the tool is waiting for with a viewport pick. */
  pickJointFrame(pick: AssemblyFramePick): void {
    const tool = state.jointTool;
    if (!tool || tool.step === 'review') return;
    if (tool.pickComponentId && tool.pickComponentId !== pick.componentId)
      return;
    if (tool.step === 'child') {
      patch({
        jointTool: {
          ...tool,
          child: pick,
          step: 'parent',
          pickComponentId: null
        }
      });
      return;
    }
    if (tool.child && tool.child.componentId === pick.componentId) return;
    patch({
      jointTool: {
        ...tool,
        parent: pick,
        step: 'review',
        pickComponentId: null
      }
    });
  },
  updateJointTool(
    partial: Partial<Omit<AssemblyJointToolState, 'parent' | 'child'>>
  ): void {
    if (!state.jointTool) return;
    patch({ jointTool: { ...state.jointTool, ...partial } });
  },
  /** Clears one end so the next pick fills it again. */
  repickJointEnd(end: 'parent' | 'child'): void {
    const tool = state.jointTool;
    if (!tool) return;
    patch({
      jointTool: { ...tool, [end]: null, step: end, pickComponentId: null }
    });
  },
  createJoint(): void {
    const tool = state.jointTool;
    if (!tool || tool.step !== 'review' || !handlers) return;
    handlers.createJoint(tool);
    patch({ jointTool: null, editOverrides: new Map() });
  },
  closeJointTool(): void {
    if (state.jointTool) patch({ jointTool: null, editOverrides: new Map() });
  },
  /** Opens Make it move with a starting draft; stops playback and the joint tool. */
  openMotionSetup(draft: MotionSetupDraft, previewing = true): void {
    patch({
      playback: null,
      editOverrides: new Map(),
      // Frames are picked and parts placed on the assembled pose.
      exploded: false,
      explodeOverrides: new Map(),
      jointTool: null,
      gearMesh: null,
      motionSetup: { draft, preview: null, previewing }
    });
  },
  updateMotionSetup(
    partial: Partial<MotionSetupDraft>,
    previewing?: boolean
  ): void {
    const setup = state.motionSetup;
    if (!setup) return;
    patch({
      motionSetup: {
        ...setup,
        draft: { ...setup.draft, ...partial },
        previewing: previewing ?? setup.previewing
      }
    });
  },
  /** The card publishes the joint its draft makes, for the viewport. */
  setMotionSetupPreview(preview: AssemblyJoint | null): void {
    const setup = state.motionSetup;
    // Compared by content: the card rebuilds the same joint on every render.
    if (
      !setup ||
      setup.preview === preview ||
      JSON.stringify(setup.preview) === JSON.stringify(preview)
    )
      return;
    const editOverrides = preview ? state.editOverrides : new Map();
    patch({ motionSetup: { ...setup, preview }, editOverrides });
  },
  closeMotionSetup(): void {
    if (state.motionSetup)
      patch({ motionSetup: null, editOverrides: new Map() });
  },
  /** Opens Mesh gears with a starting pair; closes the other tools. */
  openGearMesh(draft: GearMeshDraft): void {
    patch({
      playback: null,
      editOverrides: new Map(),
      // Frames are picked and parts placed on the assembled pose.
      exploded: false,
      explodeOverrides: new Map(),
      jointTool: null,
      motionSetup: null,
      gearMesh: draft
    });
  },
  updateGearMesh(partial: Partial<GearMeshDraft>): void {
    if (state.gearMesh) patch({ gearMesh: { ...state.gearMesh, ...partial } });
  },
  closeGearMesh(): void {
    if (state.gearMesh) patch({ gearMesh: null });
  },
  /** The motion a drag on the view moves through `jointId` (#2379). */
  setDragDof(jointId: string, dof: number): void {
    if ((state.dragDofs.get(jointId) ?? 0) === dof) return;
    const dragDofs = new Map(state.dragDofs);
    if (dof === 0) dragDofs.delete(jointId);
    else dragDofs.set(jointId, dof);
    patch({ dragDofs });
  },
  /**
   * AS03 view toggle. Exploding closes the joint tools (they pick frames on
   * the assembled pose); collapsing drops any drag in progress.
   */
  setExploded(exploded: boolean): void {
    if (exploded === state.exploded) return;
    patch(
      exploded
        ? {
            exploded,
            jointTool: null,
            motionSetup: null,
            gearMesh: null,
            // Closing a tool drops the values its preview was showing.
            editOverrides:
              state.jointTool || state.motionSetup
                ? new Map()
                : state.editOverrides
          }
        : { exploded, explodeOverrides: new Map() }
    );
  },
  /** A transient offset for one part (a drag); null drops it. */
  setExplodeOverride(componentId: string, offset: Vector3 | null): void {
    const next = new Map(state.explodeOverrides);
    if (offset) next.set(componentId, offset);
    else next.delete(componentId);
    patch({ explodeOverrides: next });
  },
  clearExplodeOverrides(): void {
    if (state.explodeOverrides.size > 0) patch({ explodeOverrides: new Map() });
  },
  /** Saves the dragged offsets as one undo step and clears them. */
  commitExplodeOverrides(): void {
    if (state.explodeOverrides.size === 0) return;
    const offsets = Object.fromEntries(
      [...state.explodeOverrides].map(([id, v]) => [id, { ...v }])
    );
    handlers?.commitExplode?.(offsets);
    patch({ explodeOverrides: new Map() });
  }
};
