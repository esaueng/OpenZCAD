import {
  motionStudyDrivers,
  motionStudyValues,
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
import { motionFrameSchedule } from './frameSchedule';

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
  return `${clean(project) || 'Project'} - ${clean(study) || 'Animation'}.${format}`;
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

  const schedule = motionFrameSchedule(study.durationS, options.fps);
  const drivers = motionStudyDrivers(study);
  const writer =
    options.format === 'gif'
      ? gifWriter(width, height, signal)
      : webmWriter(width, height, signal);
  let first: Map<BodyId, number[]> | undefined;
  let moves = false;
  try {
    onProgress(0, schedule.count);
    for (let i = 0; i < schedule.count; i++) {
      // Yield before each expensive readback so Cancel can run even on a
      // slow GPU. The schedule is independent of the time a draw takes.
      await frameScheduleYield(0, signal);
      const frame = schedule.frame(i);
      const { poses } = solveAssembly(
        set,
        motionStudyValues(set, study, frame.timeS),
        drivers
      );
      const bodyMatrices = new Map<BodyId, number[]>();
      for (const [id, bodyId] of view.bodyByComponent) {
        const pose = poses.get(id);
        if (!pose) continue;
        const matrix = transformToMatrix4(pose);
        const previous = first?.get(bodyId);
        if (!moves && previous)
          moves = matrix.some(
            (value, index) => Math.abs(value - previous[index]!) > 1e-12
          );
        bodyMatrices.set(bodyId, matrix);
      }
      first ??= bodyMatrices;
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
    if (!moves) throw noMotion;
    return await writer.finish();
  } finally {
    writer.dispose();
  }
}
