import * as THREE from 'three';
import {
  ASSEMBLY_JOINT_DOFS,
  couplingEndKey,
  couplingGroupKeys,
  frameToTransform,
  jointMotion,
  liveAssemblyCouplings,
  transformToMatrix4,
  type AssemblyJoint,
  type AssemblyJointKind,
  type AssemblySet,
  type AssemblySolution,
  type RigidTransform
} from '@openzcad/shared';

/**
 * The room a part takes on its way from one solved pose to the next.
 *
 * Poses alone do not say: eight of them along a turn of 2880° are one pose,
 * eight times, and the camera framed a part that never left it. So each
 * joint is followed from its value at one pose to its value at the next. A
 * turning point is furthest along an axis at an end of its arc or where the
 * arc crosses that axis's extreme, which is one sum however many turns the
 * arc has, and a sliding one at an end of its slide.
 *
 * With one motion between a part and what stands still, the box is that of
 * the part's own box all along its way, exactly. A corner carried by several
 * at once (a coupled planet's, on its carrier) goes through the first as the
 * middle of its arc and how far from there the arc reaches, and through the
 * next with that leeway about it: never less than its way, and little more,
 * as the way is cut into short pieces. Nor does an arc leave its circle,
 * which is the closer of the two on a long one, and the box is within both.
 * Coupled turns that undo each other are first made the one turn they come
 * to, or a part they leave level would be given its whole circle.
 */

/** The ways a joint moves, outermost first: their product is `jointMotion`. */
const MOTIONS: Readonly<
  Record<AssemblyJointKind, readonly { dof: number; axis: 'x' | 'y' | 'z' }[]>
> = {
  rigid: [],
  revolute: [{ dof: 0, axis: 'z' }],
  slider: [{ dof: 0, axis: 'z' }],
  cylindrical: [
    { dof: 1, axis: 'z' },
    { dof: 0, axis: 'z' }
  ],
  ball: [
    { dof: 0, axis: 'z' },
    { dof: 1, axis: 'y' },
    { dof: 2, axis: 'x' }
  ],
  planar: [
    { dof: 0, axis: 'x' },
    { dof: 1, axis: 'y' },
    { dof: 2, axis: 'z' }
  ]
};

const AXES = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1)
};

/** Values this close are one value: nothing moves between them. */
const STILL = 1e-9;

/** One motion of a joint, about or along `axis`, between two values. */
interface SweptMotion {
  turns: boolean;
  axis: THREE.Vector3;
  /** Radians or mm, either way round. */
  from: number;
  to: number;
  /** The coupled motions it is one of: they all go through theirs in step. */
  group?: string | undefined;
  /** Carried round at the end of this, square to the axis, and not turned. */
  arm?: THREE.Vector3;
}

/** What stands between a part and the world, the part's end first. */
type Link = THREE.Matrix4 | SweptMotion;

const FULL_TURN = 2 * Math.PI;

/** The least and most of `a·cos θ + b·sin θ` for θ between the two. */
function arcRange(a: number, b: number, from: number, to: number) {
  const [start, end] = from < to ? [from, to] : [to, from];
  const at = (angle: number) => a * Math.cos(angle) + b * Math.sin(angle);
  const reach = Math.hypot(a, b);
  const peak = Math.atan2(b, a);
  /** Whether the arc passes `angle`, on any of its turns. */
  const passes = (angle: number) =>
    angle + FULL_TURN * Math.ceil((start - angle) / FULL_TURN) <= end;
  return {
    min: passes(peak + Math.PI) ? -reach : Math.min(at(start), at(end)),
    max: passes(peak) ? reach : Math.max(at(start), at(end))
  };
}

/**
 * A corner of a part's box, and how far from there it may be: `round` across
 * the axis of the last motion it went through, `along` that axis.
 */
interface Corner {
  at: THREE.Vector3;
  round: number;
  along: number;
}

/** The same leeway about another axis, `about` before: no less, whatever way. */
function leewayAbout(
  { round, along }: Corner,
  about: THREE.Vector3,
  axis: THREE.Vector3
): Pick<Corner, 'round' | 'along'> {
  const straight = Math.min(1, Math.abs(axis.dot(about)));
  // Not the root of 1 − straight²: that is 1e-8 for two axes that are one.
  const across = axis.clone().cross(about).length();
  return {
    round: round + along * across,
    along: along * straight + round * across
  };
}

/** Where the circle a corner turns on is, and two of its radii. */
function circle(at: THREE.Vector3, { axis, arm }: SweptMotion) {
  if (arm)
    return {
      foot: at.clone(),
      out: arm.clone(),
      across: axis.clone().cross(arm)
    };
  const foot = axis.clone().multiplyScalar(at.dot(axis));
  return { foot, out: at.clone().sub(foot), across: axis.clone().cross(at) };
}

/**
 * `corner` somewhere on `motion`: a place, and what is about it. The middle
 * of its arc, or for `whole` turns the middle of the circle.
 */
function gathered(corner: Corner, motion: SweptMotion, whole: boolean) {
  const { at, round, along } = corner;
  const { turns, axis, from, to } = motion;
  const middle = (from + to) / 2;
  const half = Math.abs(to - from) / 2;
  if (!turns)
    return {
      at: at.clone().addScaledVector(axis, middle),
      round,
      along: along + half
    };
  const { foot, out, across } = circle(at, motion);
  // From half a turn on, nowhere is nearer to all of it than the axis.
  const reach = whole ? Math.PI / 2 : Math.min(half, Math.PI / 2);
  return {
    at: foot
      .addScaledVector(out, Math.cos(reach) * Math.cos(middle))
      .addScaledVector(across, Math.cos(reach) * Math.sin(middle)),
    round: round + out.length() * Math.sin(reach),
    along
  };
}

/** The box around `corners` all through `motion`, seen through `then`. */
function sweptBox(
  corners: readonly Corner[],
  motion: SweptMotion,
  then: THREE.Matrix4
): THREE.Box3 {
  const { turns, axis, from, to } = motion;
  const box = new THREE.Box3();
  const turned = new THREE.Matrix3().setFromMatrix4(then);
  const seen = axis.clone().applyMatrix3(turned);
  for (const { at, round, along } of corners) {
    const { foot, out, across } = circle(at, motion);
    foot.applyMatrix4(then);
    out.applyMatrix3(turned);
    across.applyMatrix3(turned);
    const [low, high] = [new THREE.Vector3(), new THREE.Vector3()];
    for (const side of ['x', 'y', 'z'] as const) {
      const range = turns
        ? arcRange(out[side], across[side], from, to)
        : {
            min: out[side] + Math.min(from * seen[side], to * seen[side]),
            max: out[side] + Math.max(from * seen[side], to * seen[side])
          };
      const leeway =
        round * Math.sqrt(Math.max(0, 1 - seen[side] ** 2)) +
        along * Math.abs(seen[side]);
      low[side] = foot[side] + range.min - leeway;
      high[side] = foot[side] + range.max + leeway;
    }
    box.expandByPoint(low).expandByPoint(high);
  }
  return box;
}

export function boxCorners({ min, max }: THREE.Box3): THREE.Vector3[] {
  return [min.x, max.x].flatMap((x) =>
    [min.y, max.y].flatMap((y) =>
      [min.z, max.z].map((z) => new THREE.Vector3(x, y, z))
    )
  );
}

/** Axes this close to parallel are, and lines this close (in mm) are one. */
const SAME_WAY = 1e-9;
const SAME_LINE = 1e-6;

/** Where a motion that does not move holds what is on it. */
const held = ({ turns, axis, from }: SweptMotion) =>
  turns
    ? new THREE.Matrix4().makeRotationAxis(axis, from)
    : new THREE.Matrix4().setPosition(axis.clone().multiplyScalar(from));

/**
 * The same links, with coupled motions that undo each other as what they
 * come to. Two slides one way are one slide. Two turns about one line are one
 * turn; about lines side by side, the part turns by both and is carried round
 * by the outer one, which is taken where that is less of a turn. A turn or
 * slide that comes to nothing holds still.
 */
function joined(links: readonly Link[]): Link[] {
  const motions: { before: THREE.Matrix4; motion: SweptMotion }[] = [];
  let then = new THREE.Matrix4();
  const add = (motion: SweptMotion) => {
    if (Math.abs(motion.to - motion.from) <= STILL) {
      then.premultiply(held(motion));
      return;
    }
    motions.push({ before: then, motion });
    then = new THREE.Matrix4();
  };
  for (const link of links) {
    if (link instanceof THREE.Matrix4) {
      then.premultiply(link);
      continue;
    }
    const last = motions.at(-1);
    const inner = last?.motion;
    const { axis, turns, group } = link;
    const seen = inner?.axis.clone().transformDirection(then);
    if (
      !last ||
      !inner ||
      !seen ||
      !group ||
      inner.group !== group ||
      inner.turns !== turns ||
      inner.arm ||
      seen.clone().cross(axis).length() > SAME_WAY
    ) {
      add(link);
      continue;
    }
    const way = Math.sign(seen.dot(axis));
    const both: SweptMotion = {
      ...link,
      from: link.from + way * inner.from,
      to: link.to + way * inner.to
    };
    // From the outer line to the inner one.
    const arm = new THREE.Vector3().setFromMatrixPosition(then);
    arm.addScaledVector(axis, -arm.dot(axis));
    const oneLine = !turns || arm.length() <= SAME_LINE;
    if (
      !oneLine &&
      Math.abs(both.to - both.from) > Math.abs(inner.to - inner.from)
    ) {
      add(link);
      continue;
    }
    motions.pop();
    then.multiply(last.before);
    if (oneLine) {
      add(both);
      continue;
    }
    then.premultiply(new THREE.Matrix4().setPosition(arm.clone().negate()));
    add(both);
    add({ ...link, arm });
  }
  return [...motions.flatMap(({ before, motion }) => [before, motion]), then];
}

/** The box around `own` carried all through `links`, by arcs or `whole` turns. */
function carriedBox(
  own: THREE.Box3,
  links: readonly Link[],
  whole = false
): THREE.Box3 {
  let corners: Corner[] = boxCorners(own).map((at) => ({
    at,
    round: 0,
    along: 0
  }));
  let about = AXES.z;
  let motion: SweptMotion | null = null;
  let then = new THREE.Matrix4();
  /** Through what stands since the last motion. */
  const settle = () => {
    for (const { at } of corners) at.applyMatrix4(then);
    about = about.clone().transformDirection(then);
    then = new THREE.Matrix4();
  };
  for (const link of links) {
    if (link instanceof THREE.Matrix4) {
      then.premultiply(link);
      continue;
    }
    if (motion) {
      const last: SweptMotion = motion;
      corners = corners.map((corner) => gathered(corner, last, whole));
    }
    settle();
    corners = corners.map((corner) => ({
      at: corner.at,
      ...leewayAbout(corner, about, link.axis)
    }));
    about = link.axis;
    motion = link;
  }
  if (motion) return sweptBox(corners, motion, then);
  settle();
  return new THREE.Box3().setFromPoints(corners.map(({ at }) => at));
}

const matrixOf = (transform: RigidTransform) =>
  new THREE.Matrix4().fromArray(transformToMatrix4(transform));

/**
 * A joint's motion from one of its values to another, its child's end first.
 * `group` names the coupled motions that one of its is among, if any.
 */
export function jointLinks(
  kind: AssemblyJointKind,
  from: readonly number[],
  to: readonly number[],
  group: (dof: number) => string | undefined = () => undefined
): Link[] {
  return MOTIONS[kind]
    .map(({ dof, axis }): Link => {
      const [start, end] = [from[dof] ?? 0, to[dof] ?? 0];
      if (Math.abs(end - start) <= STILL) {
        const values = ASSEMBLY_JOINT_DOFS[kind].map((_, i) =>
          i === dof ? start : 0
        );
        return matrixOf(jointMotion(kind, values));
      }
      const turns = ASSEMBLY_JOINT_DOFS[kind][dof] === 'deg';
      const unit = turns ? THREE.MathUtils.DEG2RAD : 1;
      return {
        turns,
        axis: AXES[axis],
        from: start * unit,
        to: end * unit,
        group: group(dof)
      };
    })
    .reverse();
}

/** The same links undone, from the other end. */
function undone(links: readonly Link[]): Link[] {
  return links
    .map((link) =>
      link instanceof THREE.Matrix4
        ? link.clone().invert()
        : { ...link, from: -link.from, to: -link.to }
    )
    .reverse();
}

/** A joint on the move between a part and its root, and the next one up. */
interface Carrier {
  joint: AssemblyJoint;
  /** Reached from its parent, as the solve did. */
  forward: boolean;
  above: Carrier | null;
}

/** One stretch of a way, and all that its joints do in it. */
export interface SweptLeg {
  /** Solved for some moment of it. */
  at: AssemblySolution;
  /**
   * Each value at one end of all it takes, and at the other. Coupled values
   * go from the one to the other together; of the rest nothing is said.
   */
  from: AssemblySolution['values'];
  to: AssemblySolution['values'];
}

/** The legs from each solved pose to the next, where no value turns back. */
export const legsBetween = (way: readonly AssemblySolution[]): SweptLeg[] =>
  way.slice(1).map((next, i) => ({
    at: way[i]!,
    from: way[i]!.values,
    to: next.values
  }));

/**
 * The box around all that moves along a way, all along it. `own` is the box
 * around a part as it was modelled, or null for one that is not drawn.
 *
 * Where a part has several motions between it and its root, any of the values
 * one takes in a leg may meet any of another's, so the box is as close as
 * the legs are short. On a way with one motion driven and the rest coupled
 * to it every value goes `straight` from one end of a leg to the other: the
 * legs are then cut, into this many pieces at most in all.
 */
export function sweptReach(
  set: Pick<AssemblySet, 'joints' | 'couplings'>,
  legs: readonly SweptLeg[],
  own: (componentId: string) => THREE.Box3 | null,
  {
    straight = 0,
    stale
  }: { straight?: number; stale?: ReadonlySet<string> } = {}
): THREE.Box3 {
  const reach = new THREE.Box3();
  const [first] = legs;
  if (!first) return reach;
  const joints = new Map(set.joints.map((joint) => [joint.id, joint]));
  const boxes = new Map<string, THREE.Box3 | null>();
  const cuts = Math.max(1, Math.floor(straight / legs.length));
  // As the solve has them: what it leaves out does not go in step.
  const groups = couplingGroupKeys({
    joints: set.joints,
    couplings: liveAssemblyCouplings(
      set.couplings ?? [],
      first.at.unsolved,
      stale
    )
  });
  for (const { at: start, from, to } of legs) {
    /** How many of its motions each joint makes, of those that move. */
    const moves = new Map<string, number>();
    for (const [id, values] of from) {
      const next = to.get(id)!;
      const count = values.filter(
        (value, dof) => Math.abs(value - next[dof]!) > STILL
      ).length;
      if (count > 0) moves.set(id, count);
    }
    // Upstream parts come first, so what carries them is known.
    const carriers = new Map<string, Carrier | null>();
    for (const [id, pose] of start.poses) {
      const link = start.links.get(id);
      const joint = link && joints.get(link.jointId);
      if (!joint) {
        carriers.set(id, null);
        continue;
      }
      const { forward } = link;
      const above =
        carriers.get(
          forward ? joint.parent.componentId : joint.child.componentId
        ) ?? null;
      const carrier = moves.has(joint.id) ? { joint, forward, above } : above;
      carriers.set(id, carrier);
      if (!carrier) continue;
      if (!boxes.has(id)) boxes.set(id, own(id));
      const box = boxes.get(id);
      if (!box) continue;

      // Only what moves is followed: the rest stands as it did at the start.
      const hops: { still: THREE.Matrix4; carrier: Carrier | null }[] = [];
      let still = matrixOf(pose);
      let motions = 0;
      for (let at: Carrier | null = carrier; at; at = at.above) {
        const { parent, child } = at.joint;
        const [near, far] = at.forward ? [child, parent] : [parent, child];
        const frame = (side: typeof near) =>
          matrixOf(start.poses.get(side.componentId)!).multiply(
            matrixOf(frameToTransform(side.frame))
          );
        hops.push({ still: frame(near).invert().multiply(still), carrier: at });
        still = frame(far);
        motions += moves.get(at.joint.id)!;
      }
      hops.push({ still, carrier: null });
      const pieces = motions > 1 ? cuts : 1;
      for (let piece = 0; piece < pieces; piece += 1) {
        const between = ({ id }: AssemblyJoint, share: number) =>
          from
            .get(id)!
            .map((value, dof) => value + (to.get(id)![dof]! - value) * share);
        const links = joined(
          hops.flatMap(({ still, carrier }) => {
            if (!carrier) return [still];
            const { joint, forward } = carrier;
            const own = jointLinks(
              joint.kind,
              between(joint, piece / pieces),
              between(joint, (piece + 1) / pieces),
              (dof) => groups.get(couplingEndKey({ jointId: joint.id, dof }))
            );
            return [still, ...(forward ? own : undone(own))];
          })
        );
        const room = carriedBox(box, links);
        reach.union(
          motions > 1 ? room.intersect(carriedBox(box, links, true)) : room
        );
      }
    }
  }
  return reach;
}
