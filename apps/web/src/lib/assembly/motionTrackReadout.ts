import {
  assemblyJointForest,
  coupledJointValues,
  evaluateTrack,
  liveAssemblyCouplings,
  motionStudyDrivers,
  motionStudyValues,
  type AssemblyCouplingEnd,
  type AssemblyMotionStudy,
  type AssemblySet
} from '@openzcad/shared';
import { POSE_VALUE_TOLERANCE, type JointValueSource } from './motionStudy';

/** What a track's row reads at the playhead (#2155). */
export interface TrackReadout {
  /** The value the track's keys ask for there. */
  requested: number;
  /**
   * The value the joint is solved to there, as the parts show it.
   * `requested` when nothing held it.
   */
  solved: number;
  /**
   * What held the joint short of `requested`: its own maximum or minimum,
   * or (`held`) the parts it moves with: a coupled joint's limit, a loop's
   * reach. Null when it reaches it. A track a coupled track overrides
   * (#2297) reads `held` too: its lead sets the joint.
   */
  limit: 'min' | 'max' | 'held' | null;
}

/** The candidate pose the parts are solved from at a study time. */
export interface StudyPose {
  overrides: JointValueSource;
  drivers: readonly AssemblyCouplingEnd[];
}

/**
 * Each track's readout at study time `t`, in track order. `pose` is the
 * study's pose there as the viewport is given it (`loopStudyPose`: loops
 * closed); it is solved as the viewport solves it, limits applied and
 * couplings through a stale part (`staleComponents`) left out. Keys keyed
 * before a joint's limit was tightened stay as authored.
 */
export function trackReadouts(
  set: AssemblySet,
  study: AssemblyMotionStudy,
  t: number,
  pose: StudyPose = {
    overrides: motionStudyValues(set, study, t),
    drivers: motionStudyDrivers(study)
  },
  staleComponents?: ReadonlySet<string>
): TrackReadout[] {
  // As solveAssembly settles values, without posing the parts.
  const couplings =
    set.couplings &&
    liveAssemblyCouplings(
      set.couplings,
      assemblyJointForest(set, staleComponents).unsolved,
      staleComponents
    );
  const solvedValues = coupledJointValues(
    couplings ? { ...set, couplings } : set,
    pose.overrides,
    pose.drivers
  );
  const joints = new Map(set.joints.map((j) => [j.id, j]));
  return study.tracks.map((track) => {
    const requested = evaluateTrack(track, t);
    const solved = solvedValues.get(track.jointId)?.[track.dof];
    if (
      solved === undefined ||
      Math.abs(solved - requested) <= POSE_VALUE_TOLERANCE
    )
      return { requested, solved: requested, limit: null };
    const own = joints.get(track.jointId)?.limits[track.dof];
    const at = (bound: number) =>
      Math.abs(solved - bound) <= POSE_VALUE_TOLERANCE;
    const limit =
      own && solved < requested && at(own.max)
        ? 'max'
        : own && solved > requested && at(own.min)
          ? 'min'
          : 'held';
    return { requested, solved, limit };
  });
}
