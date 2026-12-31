import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  alreadyFacesSketch,
  centredSketchPose,
  clearSketchPose,
  drawnPose,
  lookIntoStage,
  sameSketchObjects,
  screenSlide,
  sketchClearMove,
  sizeForStage,
  sketchReturnUp,
  slideIntoStage,
  withRelationsLane
} from './sketchCamera';

describe('sketch camera continuity', () => {
  it('keeps a face-on view regardless of its roll, but aligns an oblique view', () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 100);
    camera.up.set(1, 0, 0);
    camera.lookAt(0, 0, 0);
    expect(alreadyFacesSketch(camera, { x: 0, y: 0, z: 1 })).toBe(true);
    expect(
      sketchReturnUp(camera).distanceTo(new THREE.Vector3(1, 0, 0))
    ).toBeLessThan(1e-9);
    camera.position.set(0, -10, 100);
    camera.lookAt(0, 0, 0);
    expect(alreadyFacesSketch(camera, { x: 0, y: 0, z: 1 })).toBe(false);
    expect(alreadyFacesSketch(camera, { x: 0, y: 0, z: -1 })).toBe(false);
    expect(alreadyFacesSketch(camera, { x: 0, y: 0, z: 0 })).toBe(false);
  });

  it('reads a zoomed flat view as the distance that draws it the same size', () => {
    const camera = new THREE.PerspectiveCamera(90);
    camera.position.set(5, 0, 100);
    const orthographic = new THREE.OrthographicCamera(-160, 160, 100, -100);
    orthographic.position.set(5, 0, 100);
    orthographic.zoom = 4;
    const controls = { target: new THREE.Vector3(5, 0, 0) };
    const flat = drawnPose({
      camera,
      orthographic,
      projection: 'orthographic',
      controls
    });
    // Half the height seen is 100 / 4, and at 90 degrees that is the distance.
    expect(flat.position.toArray()).toEqual([5, 0, expect.closeTo(25, 9)]);
    expect(flat.target.toArray()).toEqual([5, 0, 0]);
    const deep = drawnPose({
      camera,
      orthographic,
      projection: 'perspective',
      controls
    });
    expect(deep.position.z).toBeCloseTo(100, 9);
  });
});

describe('clearSketchPose', () => {
  const camera = new THREE.PerspectiveCamera(45, 834 / 1194, 0.1, 4000);
  const origin = new THREE.Vector3();
  const normal = new THREE.Vector3(0, 0, 1);
  // The demo's bracket: its origin at one corner of it.
  const model = new THREE.Box3(
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(80, 40, 40)
  );
  const pose = {
    position: new THREE.Vector3(0, -0.02, 260),
    target: new THREE.Vector3()
  };
  // The strip an iPad held upright leaves between its rail and its panel.
  const stage = { minX: -0.85, maxX: 0.1, minY: -0.8, maxY: 0.9 };
  const within = (corners: THREE.Vector3[]) =>
    corners.every(
      (corner) =>
        corner.x >= stage.minX &&
        corner.x <= stage.maxX &&
        corner.y >= stage.minY &&
        corner.y <= stage.maxY
    );
  const subject = { origin, normal, up: null, model };

  // The iPad review: the part ended up wholly under the panel and the rails.
  it('frames the origin and the model in what is left clear', () => {
    const framed = clearSketchPose(camera, pose, subject, stage, within)!;
    const there = camera.clone();
    there.position.copy(framed.position);
    there.up.set(0, 0, 1);
    there.lookAt(framed.target);
    there.updateMatrixWorld();
    const corners = [origin, model.min, model.max].map((point) =>
      point.clone().project(there)
    );
    expect(within(corners)).toBe(true);
    // Still head-on to the plane.
    expect(alreadyFacesSketch(there, normal)).toBe(true);
  });

  it('keeps the pose while nothing is in the way, or there is no model', () => {
    expect(
      clearSketchPose(camera, pose, subject, stage, () => true)
    ).toBeNull();
    expect(
      clearSketchPose(camera, pose, subject, undefined, within)
    ).toBeNull();
    expect(
      clearSketchPose(
        camera,
        pose,
        { ...subject, model: new THREE.Box3() },
        stage,
        within
      )
    ).toBeNull();
  });
});

describe('centredSketchPose', () => {
  const camera = new THREE.PerspectiveCamera(45, 1024 / 768, 0.1, 4000);
  const origin = new THREE.Vector3(10, 0, 0);
  const pose = {
    position: new THREE.Vector3(10, 0, 200),
    target: origin.clone(),
    up: new THREE.Vector3(0, 1, 0),
    near: 0.1,
    far: 4000
  };

  it('stands the origin midway across the stage a docked panel leaves', () => {
    // 1024 px with Parameters docked: clear from 62 to 660 px.
    const stage = { minX: -0.88, maxX: 0.29, minY: -1, maxY: 1 };
    const { position, target } = centredSketchPose(camera, pose, origin, stage);
    const there = camera.clone();
    there.position.copy(position);
    there.up.copy(pose.up);
    there.lookAt(target);
    there.updateMatrixWorld();
    const at = origin.clone().project(there);
    expect(at.x).toBeCloseTo((stage.minX + stage.maxX) / 2, 6);
    expect(at.y).toBeCloseTo(0, 6);
    // From as far back, as straight on.
    expect(position.z).toBeCloseTo(200, 6);
    expect(target.z).toBeCloseTo(0, 6);
  });

  it('stops at the relations rail, there yet or not', () => {
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    const canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 800);
    shell.append(canvas);
    const stage = { minX: -0.9, maxX: 0.4, minY: -1, maxY: 1 };
    expect(withRelationsLane(canvas, stage)?.maxX).toBeCloseTo(0.3, 9);
    // Two columns wide in a short window.
    const rail = document.createElement('div');
    rail.className = 'sketch-relations';
    rail.getBoundingClientRect = () => new DOMRect(600, 100, 80, 400);
    shell.append(rail);
    expect(withRelationsLane(canvas, stage)?.maxX).toBeCloseTo(0.2, 9);
    // The compact shell draws its relations in the sheet.
    shell.dataset.shell = 'compact';
    expect(withRelationsLane(canvas, stage)).toBe(stage);
  });

  it('keeps the view where nothing covers the canvas', () => {
    expect(centredSketchPose(camera, pose, origin, undefined)).toBe(pose);
  });
});

describe('the size of the planes for the stage', () => {
  const stage = { minX: -1, maxX: 1, minY: -0.6, maxY: 0.2 };

  it('draws them smaller where they are taller than it, to a finger’s size', () => {
    expect(sizeForStage([{ y: -0.2 }, { y: 0.5 }], stage)).toBe(1);
    expect(sizeForStage([{ y: -0.5 }, { y: 0.5 }], stage)).toBeCloseTo(
      0.784,
      9
    );
    expect(sizeForStage([{ y: -1 }, { y: 1 }], stage)).toBe(0.6);
  });
});

describe('a slide into the stage', () => {
  const stage = { minX: -0.8, maxX: 0.6, minY: -0.8, maxY: 0.5 };

  it('moves only along the axis something runs out of', () => {
    // The plane chooser's card over the top edge of Right YZ at 1280 px.
    const slide = slideIntoStage(
      [
        { x: -0.3, y: -0.2 },
        { x: 0.3, y: 0.7 }
      ],
      stage
    )!;
    expect(slide.dx).toBe(0);
    expect(slide.dy).toBeCloseTo(-0.4, 9);
    expect(slideIntoStage([{ x: 0, y: 0 }], stage)).toBeNull();
  });

  it('is the camera travel that draws the point there', () => {
    const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 4000);
    camera.position.set(120, -160, 90);
    camera.up.set(0, 0, 1);
    camera.lookAt(5, 5, 0);
    camera.updateMatrixWorld();
    const anchor = new THREE.Vector3();
    const before = anchor.clone().project(camera);
    const travel = screenSlide(camera, anchor, 0.2, -0.3);
    camera.position.add(travel);
    camera.updateMatrixWorld();
    const after = anchor.clone().project(camera);
    expect(after.x - before.x).toBeCloseTo(0.2, 6);
    expect(after.y - before.y).toBeCloseTo(-0.3, 6);
  });
});

describe('a look past the planes on a phone', () => {
  // Held landscape, the sheet over the right half: the planes stood under it.
  const stage = { minX: -0.95, maxX: 0, minY: -0.7, maxY: 0.7 };
  const camera = new THREE.PerspectiveCamera(45, 852 / 393, 0.1, 4000);
  camera.position.set(140, -160, 120);
  camera.up.set(0, 0, 1);
  camera.lookAt(0, 0, 0);
  /** Three panels on the origin's axes, `reach` along each at full size. */
  const panels = (reach: number) => (size: number) =>
    [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 0],
      [1, 0, 1],
      [0, 1, 1]
    ].map(([x, y, z]) =>
      new THREE.Vector3(x, y, z).multiplyScalar(reach * size)
    );
  const drawnFrom = (
    look: { direction: THREE.Vector3 | null; size: number },
    corners: (size: number) => THREE.Vector3[]
  ) => {
    const eye = camera.clone();
    eye.lookAt(eye.position.clone().add(look.direction!));
    eye.updateMatrixWorld();
    return new THREE.Box3().setFromPoints(
      corners(look.size).map((corner) => corner.project(eye))
    );
  };

  it('brings them whole into the middle of what the sheet leaves', () => {
    const look = lookIntoStage(camera, panels(30), stage, true);
    expect(look.size).toBe(1);
    const { min, max } = drawnFrom(look, panels(30));
    expect((min.x + max.x) / 2).toBeCloseTo(-0.475, 1);
    expect(min.x).toBeGreaterThan(stage.minX);
    expect(max.x).toBeLessThan(stage.maxX);
    expect(min.y).toBeGreaterThanOrEqual(stage.minY);
    expect(max.y).toBeLessThanOrEqual(stage.maxY);
  });

  it('draws them smaller where the stage is shorter than they are', () => {
    const look = lookIntoStage(camera, panels(110), stage, true);
    expect(look.size).toBeLessThan(1);
    expect(look.size).toBeGreaterThan(0.6);
    const { min, max } = drawnFrom(look, panels(110));
    expect(max.y - min.y).toBeLessThan(stage.maxY - stage.minY);
    expect(min.y).toBeGreaterThanOrEqual(stage.minY);
    expect(max.y).toBeLessThanOrEqual(stage.maxY);
    // Never to a sliver, in a stage with no room for a finger.
    expect(lookIntoStage(camera, panels(700), stage, true).size).toBe(0.6);
  });

  it('leaves the view where they are clear, or a part has no room to come', () => {
    const whole = { minX: -1, maxX: 1, minY: -1, maxY: 1 };
    expect(lookIntoStage(camera, panels(30), whole, true)).toEqual({
      direction: null,
      size: 1
    });
    const part = (size: number) => [...panels(700)(1), ...panels(30)(size)];
    expect(lookIntoStage(camera, part, stage, false)).toEqual({
      direction: null,
      size: 0.6
    });
    // A part with room to spare gives them theirs, drawn smaller.
    const beside = (size: number) => [...panels(20)(1), ...panels(110)(size)];
    const look = lookIntoStage(camera, beside, stage, false);
    expect(look.size).toBeLessThan(1);
    expect(drawnFrom(look, beside).max.y).toBeLessThanOrEqual(stage.maxY);
  });

  it('finds them again off a turned screen', () => {
    const turned = camera.clone();
    turned.aspect = 393 / 852;
    turned.updateProjectionMatrix();
    turned.lookAt(70, 60, 0);
    const upright = { minX: -0.9, maxX: 0.9, minY: -0.2, maxY: 0.8 };
    const look = lookIntoStage(turned, panels(20), upright, true);
    turned.lookAt(turned.position.clone().add(look.direction!));
    turned.updateMatrixWorld();
    const at = panels(20)(look.size).map((corner) => corner.project(turned));
    expect(slideIntoStage(at, upright)).toBeNull();
  });
});

describe('sketchClearMove', () => {
  // 1440 px, Constraints folded: the card and the relations rail.
  const cards = { left: 361, top: 160, right: 631, bottom: 606 };
  const rail = { left: 1040, top: 200, right: 1080, bottom: 700 };
  const shape = (left: number, right: number) => ({
    left,
    right,
    top: 400,
    bottom: 480
  });

  it('slides a shape off the card, just past it', () => {
    expect(sketchClearMove(shape(463, 763), cards, rail, 1440)).toEqual({
      deltaX: 655 - 463,
      scale: 1
    });
  });

  it('slides one off the relations rail, and off the panel past it', () => {
    expect(sketchClearMove(shape(800, 1070), cards, rail, 1440)).toEqual({
      deltaX: 1016 - 1070,
      scale: 1
    });
    // Level with neither end of the rail, it still runs under the panel.
    const above = { left: 800, right: 1130, top: 100, bottom: 150 };
    expect(sketchClearMove(above, cards, rail, 1440)?.deltaX).toBe(1016 - 1130);
  });

  it('puts one too wide for the room in its middle, and says what fits', () => {
    const move = sketchClearMove(shape(500, 1222), cards, rail, 1440)!;
    expect(move.deltaX).toBe((655 + 1016) / 2 - 861);
    expect(move.scale).toBeCloseTo(0.5, 9);
  });

  it('places one in the room as the view is backed off to fit it', () => {
    const clear = shape(671, 1032);
    expect(sketchClearMove(clear, cards, rail, 1440)).toBeNull();
    expect(sketchClearMove(clear, cards, rail, 1440, true)?.deltaX).toBe(-16);
  });

  it('leaves one beside them, or only touching, where the user put it', () => {
    expect(sketchClearMove(shape(640, 1030), cards, rail, 1440)).toBeNull();
    expect(sketchClearMove(shape(625, 1045), cards, rail, 1440)).toBeNull();
    // Below the card.
    const below = { left: 400, right: 900, top: 640, bottom: 690 };
    expect(sketchClearMove(below, cards, rail, 1440)).toBeNull();
  });
});

describe('sameSketchObjects', () => {
  it('sees an edit, not a list made anew', () => {
    const line = { id: 'a', data: { end: 1 } };
    const arc = { id: 'b', data: {} };
    expect(sameSketchObjects([line, arc], [{ ...line }, arc])).toBe(true);
    expect(
      sameSketchObjects([line, arc], [{ ...line, data: { end: 2 } }, arc])
    ).toBe(false);
    expect(sameSketchObjects([line], [line, arc])).toBe(false);
    expect(sameSketchObjects(undefined, [])).toBe(false);
  });
});
