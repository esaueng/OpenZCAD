export function motionFrameSchedule(durationS: number, fps: number) {
  const count = Math.max(2, Math.ceil(durationS * fps));
  // GIF stores whole centiseconds. Rounded cumulative boundaries keep
  // fractional frame periods from accumulating drift over a study.
  const durationCs = Math.max(count * 2, Math.round(durationS * 100));
  return {
    count,
    frame(index: number) {
      return {
        timeS:
          index === count - 1 ? durationS : (index * durationS) / (count - 1),
        holdMs: (durationS * 1000) / count,
        delayCs:
          Math.round(((index + 1) * durationCs) / count) -
          Math.round((index * durationCs) / count)
      };
    }
  };
}
