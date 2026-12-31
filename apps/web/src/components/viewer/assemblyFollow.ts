import * as THREE from 'three';
import {
  coupledJointLimits,
  jointSweepRange,
  solveAssembly,
  ASSEMBLY_JOINT_DOFS,
  type AssemblyDofLimit,
  type AssemblyMotionStudy
} from '@openzcad/shared';
import {
  getAssemblyRuntime,
  subscribeAssemblyRuntime,
  type AssemblyRuntimeState
} from '../../lib/assembly/assemblyRuntime';
import {
  motionSetupPreviewValues,
  toolPreviewValues
} from '../../lib/assembly/assemblyPlayback';
import {
  MOTION_SETUP_PREVIEW_JOINT_ID,
  TOOL_PREVIEW_JOINT_ID,
  type AssemblyViewModel
} from '../../lib/assembly/assemblyView';
import { sliderRange } from '../../lib/assembly/assemblyUi';
import { drivenBlock, loopStudyPose } from '../../lib/assembly/loopDrive';
import type { AutoCameraVerdict } from '../../lib/autoCamera';
import {
  cornersClearOfStage,
  cornersWithinFrame,
  measureClearStageRequestFrame
} from '../../lib/fitFrame';
import { boxCorners, legsBetween, sweptReach } from './assemblySweep';

/** A place along a motion's way: the values shown there, and what drives. */
type Step = Pick<AssemblyRuntimeState, 'overrides' | 'drivers'> & {
  /** Where values turn back before the next step: the two ends of all of it. */
  until?: readonly [Values, Values];
};
type Values = AssemblyRuntimeState['overrides'];

/** The part Assemble's panel is working on, and where it is going. */
export interface FollowedMotion {
  /** Another one is another motion, or another choice in the panel. */
  key: string;
  /** The parts to keep in view. */
  parts: readonly string[];
  /** Plays by itself: all of its way is looked at once, as it starts. */
  plays: boolean;
  /**
   * The steps along its way: the whole of it, or a `share` of it either side
   * of where the part is. None where it is just the part, standing.
   */
  way(share: number): readonly Step[];
}

/**
 * Steps a way is solved at. The motion between two is followed, not lost:
 * straight from one to the next where one motion drives it all.
 */
const WAY_STEPS = 8;
const STEPS = Array.from({ length: WAY_STEPS + 1 }, (_, i) => i / WAY_STEPS);

/**
 * The most poses solved for a study's way, however many keys it has, and the
 * most pieces any way is looked at in, however many turns.
 */
const MOST_POSES = 64;

/** At most `most` of `items`, spread evenly from the first to the last. */
function spread<T>(items: readonly T[], most: number): readonly T[] {
  if (items.length <= most) return items;
  if (most < 2) return items.slice(0, most);
  return Array.from(
    { length: most },
    (_, i) => items[Math.round((i * (items.length - 1)) / (most - 1))]!
  );
}

/**
 * When to look at a study: at every key, where a motion turns back, and in
 * steps between one and the next, however short the time between them.
 * Several tracks do not go straight from step to step together (one eases, or
 * stops at its limit first), so they get as many steps as there are poses to
 * spend. With more keys than that, first at the start and the end, as a key
 * outside the looks is not seen from either side, then where each track is
 * lowest and highest, then evenly among the rest.
 */
export function studyTimes({
  durationS,
  tracks
}: Pick<AssemblyMotionStudy, 'durationS' | 'tracks'>): number[] {
  const inOrder = (times: readonly number[]) =>
    [...new Set(times)].sort((a, b) => a - b);
  const keyed = inOrder([
    0,
    ...tracks.flatMap(({ keys }) => keys.map(({ t }) => t)),
    durationS
  ]);
  const gaps = keyed.length - 1;
  const steps = Math.min(
    tracks.length > 1 ? MOST_POSES : WAY_STEPS,
    Math.floor((MOST_POSES - 1) / gaps)
  );
  if (steps >= 1)
    return keyed.flatMap((from, i) => {
      const to = keyed[i + 1];
      return to === undefined
        ? [from]
        : Array.from(
            { length: steps },
            (_, step) => from + ((to - from) * step) / steps
          );
    });
  const furthest = inOrder(
    tracks.flatMap(({ keys }) => {
      const [first] = keys;
      if (!first) return [];
      let [low, high] = [first, first];
      for (const key of keys) {
        if (key.value < low.value) low = key;
        if (key.value > high.value) high = key;
      }
      return [low.t, high.t];
    })
  );
  const ends = [keyed[0]!, keyed.at(-1)!];
  const kept = [
    ...ends,
    ...spread(
      furthest.filter((time) => !ends.includes(time)),
      MOST_POSES - ends.length
    )
  ];
  const rest = keyed.filter((time) => !kept.includes(time));
  return inOrder([...kept, ...spread(rest, MOST_POSES - kept.length)]);
}

/** `step` with the keys its study passes on the way to `next`, by their times. */
function withKeysPassed(
  step: Step,
  next: Step | undefined,
  { tracks }: Pick<AssemblyMotionStudy, 'tracks'>,
  from: number,
  until = from
): Step {
  const passed = tracks.flatMap(({ jointId, dof, keys }) => {
    const values = keys.filter(({ t }) => t > from && t < until);
    return values.length > 0
      ? [{ jointId, dof, values: values.map(({ value }) => value) }]
      : [];
  });
  if (!next || passed.length === 0) return step;
  const [least, most] = [new Map(step.overrides), new Map(next.overrides)];
  for (const { jointId, dof, values } of passed) {
    const [start, end] = [least.get(jointId), most.get(jointId)];
    if (!start || !end) continue;
    const all = [start[dof] ?? 0, end[dof] ?? 0, ...values];
    const to = (value: number) => (was: number, i: number) =>
      i === dof ? value : was;
    least.set(jointId, start.map(to(Math.min(...all))));
    most.set(jointId, end.map(to(Math.max(...all))));
  }
  return { ...step, until: [least, most] };
}

type Followed = Pick<
  AssemblyRuntimeState,
  | 'editDrivers'
  | 'jointTool'
  | 'motionSetup'
  | 'moved'
  | 'overrides'
  | 'playback'
  | 'selectedComponentId'
  | 'selectedJointId'
  | 'selectedStudyId'
>;

/**
 * What to keep in view: what plays, else the part being set up, else the
 * joint being moved, else what is selected.
 */
export function followedMotion(
  view: Pick<AssemblyViewModel, 'set' | 'loops' | 'lengthUnit'>,
  runtime: Followed
): FollowedMotion | null {
  const { set } = view;
  const { playback, jointTool, motionSetup } = runtime;
  const joint = (id: string | null | undefined) =>
    set.joints.find((candidate) => candidate.id === id);
  const stands = (what: string, componentId: string): FollowedMotion => ({
    key: `${what}:${componentId}`,
    plays: false,
    parts: [componentId],
    way: () => []
  });

  /** A study's whole way, whoever moves its playhead. */
  const study = (id: string, key: string): FollowedMotion | null => {
    const found = set.studies.find((candidate) => candidate.id === id);
    if (!found) return null;
    return {
      key,
      plays: true,
      parts: found.tracks.flatMap(
        (track) => joint(track.jointId)?.child.componentId ?? []
      ),
      way: () => {
        const times = studyTimes(found);
        const steps = times.map((t) => loopStudyPose(set, found, t));
        return steps.map((step, i) =>
          withKeysPassed(step, steps[i + 1], found, times[i]!, times[i + 1])
        );
      }
    };
  };
  const shown = (
    id: string,
    values: number[],
    drivers: Step['drivers']
  ): Step => ({
    overrides: new Map(runtime.overrides).set(id, values),
    drivers
  });
  /** A joint's way across `range` of one of its motions. */
  const across = (
    id: string,
    dof: number,
    values: readonly number[],
    range: AssemblyDofLimit | null
  ): readonly Step[] =>
    range
      ? STEPS.map((step) => {
          const next = [...values];
          next[dof] = range.min + (range.max - range.min) * step;
          return shown(id, next, [{ jointId: id, dof }]);
        })
      : [];

  if (playback?.kind === 'study')
    return study(playback.studyId, `plays:${playback.startedAtMs}`);
  if (playback) {
    const playing = joint(playback.jointId);
    if (!playing) return null;
    const { kind, values } = playing;
    const limits = coupledJointLimits(set, playing);
    return {
      key: `plays:${playback.startedAtMs}`,
      plays: true,
      parts: [playing.child.componentId],
      way: () =>
        across(
          playing.id,
          playback.dof,
          values,
          jointSweepRange({ kind, limits }, playback.dof)
        )
    };
  }
  if (jointTool?.step === 'review' && jointTool.child) {
    const { child, kind, flip, quarterTurns } = jointTool;
    // Its preview off, or a joint nothing moves on: the part just stands.
    if (!toolPreviewValues(jointTool, 0))
      return stands('adds', child.componentId);
    return {
      key: `adds:${JSON.stringify([child, kind, flip, quarterTurns])}`,
      plays: true,
      parts: [child.componentId],
      way: () =>
        STEPS.flatMap((step) => {
          // Half the preview's swing, out.
          const values = toolPreviewValues(jointTool, (step * Math.PI) / 2.2);
          return values ? [shown(TOOL_PREVIEW_JOINT_ID, values, [])] : [];
        })
    };
  }
  if (motionSetup?.preview) {
    const { draft, preview } = motionSetup;
    if (!motionSetupPreviewValues(motionSetup, 0))
      return stands('sets', preview.child.componentId);
    return {
      key: `sets:${JSON.stringify(draft)}`,
      plays: true,
      parts: [preview.child.componentId],
      way: () =>
        across(
          MOTION_SETUP_PREVIEW_JOINT_ID,
          0,
          preview.values,
          jointSweepRange(preview, 0)
        )
    };
  }
  const [driver] = runtime.editDrivers;
  // The open animation's playhead, dragged.
  if (driver && runtime.selectedStudyId && runtime.moved.length === 0)
    return study(runtime.selectedStudyId, `scrubs:${runtime.selectedStudyId}`);
  const moving = joint(driver?.jointId);
  if (driver && moving) {
    const values = runtime.overrides.get(moving.id) ?? moving.values;
    const value = values[driver.dof] ?? 0;
    const unit = ASSEMBLY_JOINT_DOFS[moving.kind][driver.dof];
    return {
      key: `moves:${moving.id}:${driver.dof}`,
      plays: false,
      parts: [moving.child.componentId],
      way: (share) => {
        // A loop's parts go where its solver puts them.
        if (!unit || drivenBlock(view.loops, moving.id)) return [];
        const { min, max } = sliderRange(
          unit,
          coupledJointLimits(set, moving)[driver.dof],
          value,
          view.lengthUnit
        );
        return across(moving.id, driver.dof, values, {
          min: value - (value - min) * share,
          max: value + (max - value) * share
        });
      }
    };
  }
  const selected = joint(runtime.selectedJointId);
  if (selected)
    return stands(`joint:${selected.id}`, selected.child.componentId);
  if (runtime.selectedComponentId)
    return stands('part', runtime.selectedComponentId);
  return null;
}

export interface AssemblyFollowDeps {
  canvas: HTMLElement;
  objectsByBodyId: ReadonlyMap<string, THREE.Object3D>;
  camera(): THREE.Camera;
  /** What an automatic camera move wanted since then may do now. */
  mayMove(since: number): AutoCameraVerdict;
  /** Whether nobody has moved the view since it was last fitted. */
  viewStands(): boolean;
  /** Glides to where the model and all of `reach` stand clear. */
  frame(reach: THREE.Box3): void;
}

/** A phone's Assembly sheet, up (phone-stage.css). */
const SHEET = '.assembly-panel-float.is-sheet:not(.is-closed)';

/** Values settle for this long between looks at a part on the move, in ms. */
const LOOK_EVERY_MS = 100;

/**
 * The most a joint's travel may take of the view, in sizes of the model: on
 * a longer one only the travel around the part is framed, or the model it
 * moves on would be a speck.
 */
const MOST_REACH = 4;

/**
 * Keeps the part being worked on in view above a phone's Assembly sheet: a
 * value set in the sheet moved its part under it, or out behind the top bar.
 *
 * One glide takes in the model and the whole of the motion, so the camera
 * stays put while the part moves. It leaves alone a view the part is already
 * in; one the user placed themselves (zoomed in on a joint, say) it leaves
 * for as long as the part's middle shows. And as every camera move of the
 * app's own, it yields to the user's.
 *
 * Beside the wider layouts' panel the view stays the user's, as it was.
 */
export class AssemblyFollow {
  private view: AssemblyViewModel | null = null;
  /** What was last asked for a look, and when. */
  private wanted = '';
  private since = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: AssemblyFollowDeps) {
    // A part selected in the panel changes no pose.
    this.unsubscribe = subscribeAssemblyRuntime(() => this.note());
  }

  /** The parts stand where `view` puts them now. */
  setView(view: AssemblyViewModel | null): void {
    this.view = view;
    this.note();
  }

  dispose(): void {
    this.unsubscribe();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.view = null;
  }

  private note(): void {
    const { view } = this;
    const motion = view && followedMotion(view, getAssemblyRuntime());
    if (!view || !motion) {
      this.wanted = '';
      return;
    }
    const poses = motion.plays
      ? []
      : motion.parts.map((id) =>
          view.matrices.get(view.renderBodyByComponent.get(id)!)
        );
    const wanted = `${motion.key} ${poses.join(' ')}`;
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    this.since = performance.now();
    this.timer ??= setTimeout(this.look, LOOK_EVERY_MS);
  }

  private readonly look = () => {
    this.timer = null;
    const { view, deps } = this;
    if (!view || !this.wanted) return;
    if (!this.sheetStands()) {
      // Looked at again if the sheet comes up over a motion still playing.
      this.wanted = '';
      return;
    }
    const verdict = deps.mayMove(this.since);
    if (verdict === 'wait') this.timer = setTimeout(this.look, LOOK_EVERY_MS);
    if (verdict !== 'go') return;
    const motion = followedMotion(view, getAssemblyRuntime());
    if (!motion) return;
    const now = this.boxAt(view, motion.parts);
    if (now.isEmpty()) return;
    if (motion.plays) {
      const reach = this.reach(view, motion, 1).union(now);
      if (!this.shows(reach)) deps.frame(reach);
      return;
    }
    if (this.shows(now)) return;
    const model = this.boxAt(view, [...view.renderBodyByComponent.keys()]);
    const most = size(model) * MOST_REACH;
    const reach = [1, 1 / 2, 1 / 4]
      .map((share) => this.reach(view, motion, share).union(now))
      .find((box) => size(box) <= most);
    deps.frame(reach ?? now);
  };

  private sheetStands(): boolean {
    return !!this.deps.canvas.closest('.viewer-area')?.querySelector(SHEET);
  }

  /** Whether the stage over the sheet has `box` in it. */
  private shows(box: THREE.Box3): boolean {
    const { canvas, viewStands } = this.deps;
    const camera = this.deps.camera();
    camera.updateMatrixWorld();
    if (viewStands())
      return cornersClearOfStage(
        canvas,
        boxCorners(box).map((corner) => corner.project(camera))
      );
    const frame = measureClearStageRequestFrame(canvas);
    const middle = box.getCenter(new THREE.Vector3()).project(camera);
    return !frame || cornersWithinFrame([middle], frame);
  }

  /** The box around `parts` where they are drawn. */
  private boxAt(view: AssemblyViewModel, parts: readonly string[]): THREE.Box3 {
    const box = new THREE.Box3();
    for (const id of parts) {
      const object = this.deps.objectsByBodyId.get(
        view.renderBodyByComponent.get(id)!
      );
      if (object?.visible) box.expandByObject(object);
    }
    return box;
  }

  /** The box around everything the motion moves, all along its way. */
  private reach(
    view: AssemblyViewModel,
    motion: FollowedMotion,
    share: number
  ): THREE.Box3 {
    // Drawn apart, the parts are not where the joints put them.
    const way = view.exploded ? [] : motion.way(share);
    const solve = (overrides: Values, { drivers }: Step) =>
      solveAssembly(view.set, overrides, drivers, view.staleComponents);
    const legs = legsBetween(way.map((step) => solve(step.overrides, step)));
    return sweptReach(
      view.set,
      legs.map((leg, i) => {
        const step = way[i]!;
        if (!step.until) return leg;
        const [least, most] = step.until;
        return {
          ...leg,
          from: solve(least, step).values,
          to: solve(most, step).values
        };
      }),
      (id) => {
        const object = this.deps.objectsByBodyId.get(
          view.renderBodyByComponent.get(id)!
        );
        return object?.visible ? ownBox(object) : null;
      },
      {
        straight: way.every(({ drivers }) => drivers.length < 2)
          ? MOST_POSES
          : 0,
        stale: view.staleComponents
      }
    );
  }
}

function size(box: THREE.Box3): number {
  return box.getSize(new THREE.Vector3()).length();
}

/** The box around a body as it was modelled, before its pose. */
function ownBox(object: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  const unposed = object.matrixWorld.clone().invert();
  object.traverse((child) => {
    const { geometry } = child as Partial<THREE.Mesh>;
    if (!geometry) return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (geometry.boundingBox)
      box.union(
        geometry.boundingBox
          .clone()
          .applyMatrix4(unposed.clone().multiply(child.matrixWorld))
      );
  });
  return box;
}
