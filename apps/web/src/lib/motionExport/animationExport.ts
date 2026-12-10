import {
  assemblyDeclinedLoops,
  assemblyExplodeOffset,
  solveAssembly,
  transformToMatrix4,
  type AssemblyMotionStudy,
  type AssemblySet,
  type BodyId
} from '@openzcad/shared';
import type { ViewportImageSource } from '../../components/viewer/viewportImage';
import {
  frameScheduleYield,
  gifWriter,
  webmWriter,
  webmType
} from './animationWriters';
import { getAssemblyRuntime } from '../assembly/assemblyRuntime';
import {
  loopStudyContext,
  loopStudyPose,
  studyDeclinedLoopRefusal
} from '../assembly/loopDrive';
import { motionFrameSchedule } from './frameSchedule';
import { avoidWindowsReservedName } from '@openzcad/shared';

export type AnimationFormat = 'gif' | 'webm';
export type AnimationSize = 'viewport' | '720' | '1080';

export function animationFormats(): AnimationFormat[] {
  const formats: AnimationFormat[] = [];
  if (webmType()) formats.push('webm');
  if (typeof Worker === 'function') formats.push('gif');
  return formats;
}

export function animationFileName(
  project: string,
  study: string,
  format: AnimationFormat
) {
  const clean = (name: string) =>
    [...name.replace(/[<>:"/\\|?*]/g, '-')]
      .filter((char) => char.charCodeAt(0) >= 32)
      .join('')
      .trim()
      .slice(0, 80)
      .replace(/[. ]+$/, '');
  // #2508: `NUL.v2 - Spin.gif` would still name a device on Windows.
  return avoidWindowsReservedName(
    `${clean(project) || 'Project'} - ${clean(study) || 'Animation'}.${format}`
  );
}

export async function encodeStudy(
  set: AssemblySet,
  study: AssemblyMotionStudy,
  source: ViewportImageSource,
  options: { format: AnimationFormat; size: AnimationSize; fps: number },
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void
): Promise<Blob> {
  signal.throwIfAborted();
  const noMotion = new Error(
    `“${study.name}” has no visible motion at this frame rate.`
  );
  if (
    !study.tracks.some(({ keys }) =>
      keys.some(({ value }) => value !== keys[0]?.value)
    )
  )
    throw noMotion;

  const view = source.motionView();
  if (!view) throw new Error('The assembly viewport is unavailable.');
  if (!view.bodyByComponent.size) throw noMotion;
  const { width, height } =
    options.size === 'viewport'
      ? source.viewSize()
      : {
          width: options.size === '720' ? 1280 : 1920,
          height: Number(options.size)
        };
  if (Math.min(width, height) < 1 || Math.max(width, height) > source.maxSide)
    throw new Error('Choose a size supported by this viewport.');

  // One loop context for every check and frame (the parts the viewport
  // builds): the poses checked are the poses drawn.
  const context = loopStudyContext();
  // AS09: a loop the study cannot follow holds from its stop to the end,
  // even where no frame falls: such a study is refused, never exported.
  const end = loopStudyPose(set, study, study.durationS, context);
  if (end.notice)
    throw new Error(`“${study.name}” can’t be exported: ${end.notice.message}`);
  const schedule = motionFrameSchedule(study.durationS, options.fps);
  // #2909: a loop the solver declines is not solved, so the study sets its
  // keyed joints on their own and can interpolate it open between keys
  // that each line up. Refused at the first frame where it does not line
  // up, before any frame is drawn, as the interference sweep refuses it.
  const declined = assemblyDeclinedLoops(set, context);
  if (declined.length > 0) {
    let yieldedAt = performance.now();
    for (let i = 0; i < schedule.count; i++) {
      if (performance.now() - yieldedAt > 16) {
        await frameScheduleYield(0, signal);
        yieldedAt = performance.now();
      }
      const refusal = studyDeclinedLoopRefusal(
        set,
        study,
        [schedule.frame(i).timeS],
        context,
        declined
      );
      if (refusal)
        throw new Error(`“${study.name}” can’t be exported: ${refusal}`);
    }
  }
  const { exploded, explodeOverrides } = getAssemblyRuntime();
  const offsets = new Map(
    exploded
      ? [...view.bodyByComponent.keys()].map((id) => [
          id,
          explodeOverrides.get(id) ?? assemblyExplodeOffset(set, id)
        ])
      : []
  );
  const matricesAt = (timeS: number) => {
    // The frames playback shows, loops closed (AS09). A loop the study
    // cannot follow is refused, never exported open or held.
    const pose = loopStudyPose(set, study, timeS, context);
    if (pose.notice)
      throw new Error(
        `“${study.name}” can’t be exported: ${pose.notice.message}`
      );
    const { poses } = solveAssembly(
      set,
      pose.overrides,
      pose.drivers,
      context.staleComponents
    );
    const matrices = new Map<BodyId, number[]>();
    for (const [id, bodyId] of view.bodyByComponent) {
      const pose = poses.get(id);
      if (!pose) continue;
      const offset = offsets.get(id);
      const translated = offset
        ? {
            q: pose.q,
            t: {
              x: pose.t.x + offset.x,
              y: pose.t.y + offset.y,
              z: pose.t.z + offset.z
            }
          }
        : pose;
      matrices.set(bodyId, transformToMatrix4(translated));
    }
    return matrices;
  };

  // Constant tracks, a grounded part or a joint clamped at its limit can
  // otherwise produce a large, unusable file before the refusal.
  onProgress(0, schedule.count);
  const first = matricesAt(0);
  let moves = false;
  for (let i = 1; i < schedule.count && !moves; i++) {
    if (i % 32 === 0) await frameScheduleYield(0, signal);
    for (const [bodyId, matrix] of matricesAt(schedule.frame(i).timeS)) {
      const previous = first.get(bodyId);
      if (
        previous &&
        matrix.some(
          (value, index) => Math.abs(value - previous[index]!) > 1e-12
        )
      ) {
        moves = true;
        break;
      }
    }
  }
  if (!moves) throw noMotion;

  const writer =
    options.format === 'gif'
      ? gifWriter(width, height, study.playback === 'loop', signal)
      : webmWriter(width, height, signal);
  try {
    for (let i = 0; i < schedule.count; i++) {
      // Yield before each expensive readback so Cancel can run even on a
      // slow GPU. The schedule is independent of the time a draw takes.
      await frameScheduleYield(0, signal);
      const frame = schedule.frame(i);
      const bodyMatrices = i === 0 ? first : matricesAt(frame.timeS);
      const pixels = view.capture({
        width,
        height,
        transparent: false,
        showGrid: false,
        bodyMatrices
      });
      await writer.add(pixels.rgba, frame);
      onProgress(i + 1, schedule.count);
    }
    return await writer.finish();
  } finally {
    writer.dispose();
  }
}
