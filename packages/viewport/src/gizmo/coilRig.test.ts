import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildCoilHandle, COIL_RIG_KIND } from './coilRig';

/** A coil about +Z through the origin, starting out along +X: radius 10, 4 per turn. */
const PARAMS = {
  center: { x: 0, y: 0, z: 0 },
  axis: { x: 0, y: 0, z: 1 },
  startDirection: { x: 1, y: 0, z: 0 },
  radius: 10,
  pitch: 4,
  turns: 3
};

describe('coil end rig', () => {
  it('sits where the coil ends, a whole number of turns above its start', () => {
    const rig = buildCoilHandle(PARAMS);
    expect(rig.kind).toBe(COIL_RIG_KIND);
    expect(rig.group.position.x).toBeCloseTo(10);
    expect(rig.group.position.y).toBeCloseTo(0);
    expect(rig.group.position.z).toBeCloseTo(12);
    // A quarter turn more is a quarter of the way round, right-handed.
    rig.setValue(3.25);
    expect(rig.group.position.x).toBeCloseTo(0);
    expect(rig.group.position.y).toBeCloseTo(10);
    expect(rig.group.position.z).toBeCloseTo(13);
    rig.dispose();
  });

  it('winds on past a full turn from above, without jumping back', () => {
    const rig = buildCoilHandle(PARAMS);
    // Looking down the axis at the point a quarter turn on.
    const down = (x: number, y: number) =>
      new THREE.Ray(new THREE.Vector3(x, y, 100), new THREE.Vector3(0, 0, -1));
    expect(rig.valueFromRay!(down(0, 10), 3)).toBeCloseTo(3.25);
    // Just short of the start direction, coming from 3.9 turns: 3.95, not 0.95.
    const angle = -0.05 * Math.PI * 2;
    expect(
      rig.valueFromRay!(down(10 * Math.cos(angle), 10 * Math.sin(angle)), 3.9)
    ).toBeCloseTo(3.95);
    rig.dispose();
  });

  it('reads the height along the axis when seen from the side', () => {
    const rig = buildCoilHandle(PARAMS);
    const side = new THREE.Ray(
      new THREE.Vector3(-100, 0, 10),
      new THREE.Vector3(1, 0, 0)
    );
    // 10 up the axis at 4 per turn is two and a half turns.
    expect(rig.valueFromRay!(side, 3)).toBeCloseTo(2.5);
    rig.dispose();
  });

  describe('with a pitch that runs against the axis', () => {
    // One turn climbing −4.2 along +Z: the coil still turns right-handed
    // about +Z, and its end is 4.2 below its start, where the built coil's
    // end cap is.
    const BACK = { ...PARAMS, pitch: -4.2, turns: 1 };

    it('sits on the end of the coil as built, below its start', () => {
      const rig = buildCoilHandle(BACK);
      expect(rig.group.position.x).toBeCloseTo(10);
      expect(rig.group.position.y).toBeCloseTo(0);
      expect(rig.group.position.z).toBeCloseTo(-4.2);
      // A quarter turn more goes the same way round, and further down.
      rig.setValue(1.25);
      expect(rig.group.position.x).toBeCloseTo(0);
      expect(rig.group.position.y).toBeCloseTo(10);
      expect(rig.group.position.z).toBeCloseTo(-5.25);
      // Its direction of travel there: round the axis, and down.
      expect(rig.direction.x).toBeLessThan(0);
      expect(rig.direction.z).toBeLessThan(0);
      // The chip stands level with the end, outside the coil.
      const chip = rig.chipAnchor(1);
      expect(chip.z).toBeCloseTo(-5.25);
      expect(chip.y).toBeGreaterThan(10);
      rig.dispose();
    });

    it('reads a drag down the axis as more turns', () => {
      const rig = buildCoilHandle(BACK);
      const side = (z: number) =>
        new THREE.Ray(
          new THREE.Vector3(-100, 0, z),
          new THREE.Vector3(1, 0, 0)
        );
      // 10.5 down the axis at 4.2 per turn is two and a half turns.
      expect(rig.valueFromRay!(side(-10.5), 1)).toBeCloseTo(2.5);
      // Above the start there is no coil: the fewest turns, not a count.
      expect(rig.valueFromRay!(side(8.4), 1)).toBeCloseTo(0.05);
      rig.dispose();
    });

    it('winds on from above the same way round', () => {
      const rig = buildCoilHandle(BACK);
      const down = new THREE.Ray(
        new THREE.Vector3(0, 10, 100),
        new THREE.Vector3(0, 0, -1)
      );
      expect(rig.valueFromRay!(down, 1)).toBeCloseTo(1.25);
      rig.dispose();
    });
  });

  it('reads a perspective ray through the end as the end, not past it', () => {
    const rig = buildCoilHandle(PARAMS);
    // A camera low and to one side, looking through the end at (10, 0, 12).
    const eye = new THREE.Vector3(60, -40, 20);
    const through = new THREE.Vector3(10, 0, 12).sub(eye).normalize();
    expect(through.z).toBeGreaterThan(-0.3);
    expect(rig.valueFromRay!(new THREE.Ray(eye, through), 3)).toBeCloseTo(3);
    rig.dispose();
  });

  describe('reads a drag one way from its grab to its end', () => {
    const COIL = { ...PARAMS, pitch: 2.5 };
    const at = (turns: number) => {
      const angle = turns * Math.PI * 2;
      return new THREE.Vector3(
        10 * Math.cos(angle),
        10 * Math.sin(angle),
        2.5 * turns
      );
    };
    const rayFrom = (eye: THREE.Vector3, through: THREE.Vector3) =>
      new THREE.Ray(eye, through.clone().sub(eye).normalize());

    it('follows the coil round where the view passes edge-on', () => {
      const rig = buildCoilHandle(COIL);
      // Close in, the rays through the coil's near side look down on it and
      // those through its far side skim it: the drag crosses from one to the
      // other, where the height gave the quarter turn as two whole ones.
      const eye = new THREE.Vector3(22, -22, 19);
      const grab = { ray: rayFrom(eye, at(3)), value: 3 };
      expect(-grab.ray.direction.z).toBeGreaterThan(0.3);
      expect(-rayFrom(eye, at(3.25)).direction.z).toBeLessThan(0.3);
      let turns = 3;
      for (let step = 1; step <= 16; step += 1) {
        const wanted = 3 + (0.25 * step) / 16;
        turns = rig.valueFromRay!(
          rayFrom(eye, at(wanted)),
          turns,
          undefined,
          grab
        )!;
        expect(Math.abs(turns - wanted)).toBeLessThan(0.03);
      }
      rig.dispose();
    });

    it('keeps to the height once taken from the side', () => {
      const rig = buildCoilHandle(COIL);
      const eye = new THREE.Vector3(40, 0, 15);
      const grab = { ray: rayFrom(eye, at(3)), value: 3 };
      expect(-grab.ray.direction.z).toBeLessThan(0.3);
      // Straight down past two turns, to where the view looks down on the
      // coil enough to read an angle: two fewer, where the angle, which had
      // not changed, gave none.
      const below = rayFrom(eye, at(1));
      expect(-below.direction.z).toBeGreaterThan(0.3);
      const turns = rig.valueFromRay!(below, 3, undefined, grab)!;
      expect(turns).toBeCloseTo(1, 6);
      expect(rig.valueFromRay!(below, turns, undefined, grab)).toBeCloseTo(1);
      rig.dispose();
    });

    it('reads a still pointer from the side as one number of turns', () => {
      const rig = buildCoilHandle(COIL);
      const eye = new THREE.Vector3(40, 0, 15);
      const grab = { ray: rayFrom(eye, at(3)), value: 3 };
      // Half a turn off, the end is on the coil's far side. Read under it
      // there, a pointer moved by a hair went from 1.5 turns to 0.1 and 1.2.
      let turns = 3;
      for (let step = 0; step < 6; step += 1) {
        const pointer = new THREE.Vector3(10, 0, 3.75 + step * 0.001);
        turns =
          Math.round(
            rig.valueFromRay!(rayFrom(eye, pointer), turns, undefined, grab)! *
              10
          ) / 10;
        expect(turns).toBeCloseTo(1.5, 6);
      }
      rig.dispose();
    });
  });
});
