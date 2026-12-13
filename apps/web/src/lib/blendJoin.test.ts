import { describe, expect, it } from 'vitest';
import type { EdgeTopology } from '@openzcad/shared';
import { blendInputArcPredecessor } from './blendJoin';

/** An arc of the r10 circle about +z at the origin, sampled from a to b. */
function arc(
  hash: number,
  fromDeg: number,
  toDeg: number,
  circle = { center: { x: 0, y: 0, z: 0 }, radius: 10 }
): EdgeTopology {
  const points: number[] = [];
  const steps = 12;
  for (let step = 0; step <= steps; step += 1) {
    const angle =
      ((fromDeg + ((toDeg - fromDeg) * step) / steps) * Math.PI) / 180;
    points.push(
      circle.center.x + circle.radius * Math.cos(angle),
      circle.center.y + circle.radius * Math.sin(angle),
      circle.center.z
    );
  }
  return {
    topologyId: `edge-${hash}`,
    hash,
    points,
    curve: {
      type: 'CIRCLE',
      circle: { ...circle, axis: { x: 0, y: 0, z: 1 } }
    }
  };
}

describe('blendInputArcPredecessor', () => {
  it('names the one input arc a shortened arc lies within', () => {
    const input = [arc(1, 0, 90), arc(2, 90, 180), arc(3, 180, 360)];
    expect(blendInputArcPredecessor(arc(9, 10, 90), input)?.hash).toBe(1);
    // Sampled the other way round.
    expect(blendInputArcPredecessor(arc(9, 170, 100), input)?.hash).toBe(2);
    // Across the angle where atan2 wraps.
    expect(blendInputArcPredecessor(arc(9, 200, 350), input)?.hash).toBe(3);
  });

  it('names none for an arc beyond every input arc, or across two', () => {
    const input = [arc(1, 0, 90), arc(2, 90, 180)];
    expect(blendInputArcPredecessor(arc(9, -20, -5), input)).toBeNull();
    expect(blendInputArcPredecessor(arc(9, 60, 120), input)).toBeNull();
  });

  it('names none on another circle', () => {
    const input = [arc(1, 0, 90)];
    expect(
      blendInputArcPredecessor(
        arc(9, 10, 80, { center: { x: 0, y: 0, z: 0 }, radius: 11 }),
        input
      )
    ).toBeNull();
    expect(
      blendInputArcPredecessor(
        arc(9, 10, 80, { center: { x: 0, y: 0, z: 1 }, radius: 10 }),
        input
      )
    ).toBeNull();
  });

  it("names none for an arc that runs across the input arc's gap", () => {
    // Review: 340°–380° wraps past 360° into the sector a 0°–350° arc lacks.
    const input = [arc(1, 0, 350)];
    expect(blendInputArcPredecessor(arc(9, 340, 380), input)).toBeNull();
    expect(blendInputArcPredecessor(arc(9, 300, 345), input)?.hash).toBe(1);
  });

  it('names a whole input circle for an arc across its sampling seam', () => {
    expect(
      blendInputArcPredecessor(arc(9, 340, 380), [arc(1, 0, 360)])?.hash
    ).toBe(1);
  });

  it('refuses rather than guesses when two input arcs hold it', () => {
    const input = [arc(1, 0, 90), arc(2, 0, 90)];
    expect(blendInputArcPredecessor(arc(9, 10, 80), input)).toBeNull();
  });
});
