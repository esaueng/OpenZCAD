import {
  coupledJointValues,
  evaluateTrack,
  motionStudyDrivers,
  motionStudyValues,
  type AssemblyMotionStudy,
  type AssemblySet
} from '@openzcad/shared';
import { POSE_VALUE_TOLERANCE } from './motionStudy';

/** What a track's row reads at the playhead (#2155). */
export interface TrackReadout {
  /** The value the track's keys ask for there. */
  requested: number;
  /**
   * The value the joint is solved to there: its limits, and a coupled
   * group's, applied. `requested` when nothing held it.
   */
  solved: number;
  /**
   * Which limit held the joint short of `requested`: `max` below it, `min`
   * above it. Null when the joint reaches it. A track a coupled track
   * overrides (#2297) also reads one here: its lead sets the joint.
   */
  limit: 'min' | 'max' | null;
}

/**
 * Each track's readout at study time `t`, in track order. Keys keyed
 * before a joint's limit was tightened stay as authored; the joint is held
 * at the limit, and that is what the parts show.
 */
export function trackReadouts(
  set: AssemblySet,
  study: AssemblyMotionStudy,
  t: number
): TrackReadout[] {
  const solvedValues = coupledJointValues(
    set,
    motionStudyValues(set, study, t),
    motionStudyDrivers(study)
  );
  return study.tracks.map((track) => {
    const requested = evaluateTrack(track, t);
    const solved = solvedValues.get(track.jointId)?.[track.dof];
    if (
      solved === undefined ||
      Math.abs(solved - requested) <= POSE_VALUE_TOLERANCE
    )
      return { requested, solved: requested, limit: null };
    return { requested, solved, limit: solved < requested ? 'max' : 'min' };
  });
}
