/**
 * M11 (schema v169): a Split by several tools in one step.
 *
 * The pinned Remus `split` cuts one solid by one plane into two. A Split by
 * N tools cuts every piece the earlier tools made by each later tool in turn,
 * so the pieces are the non-empty cells the N planes cut the body into, each
 * named by its side of every tool (`+` toward the tool's normal, `-` away).
 * The order the cuts are made in changes no cell, so the cells are sorted by
 * their sides (`+` before `-`) and the order is the same on every rebuild.
 *
 * A piece a later tool does not reach is not cut: its side is read from its
 * bounding box when the box lies wholly on one side of the plane (a piece of
 * planar faces only), and otherwise from the kernel, which refuses a plane
 * that misses or only touches the solid (then its centre of mass says which
 * side it is on).
 * Every tool must cut at least one piece, so a tool that misses the body, or
 * repeats another, is refused by its number (and a datum's name), never
 * skipped: nothing changes silently.
 */
import type { Vector3 } from '@openzcad/shared';

import { AdapterRefusal } from './adapter-refusal';
import { readFacePlaneFrame } from './exact-face-plane-frame';
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';
import { kernelRefusalOf } from './kernel-refusal';
import { operationErrorCategory } from './remus-operation-refusal';
import type { RemusKernel } from './remus-runtime';

/** One cutting plane, resolved, with the words that name it to the user. */
export interface SplitToolPlane {
  point: Vector3;
  /** Unit length. */
  normal: Vector3;
  /** "Tool 2" or "Tool 2 (Datum plane 1)". */
  label: string;
}

/** A piece of the body and its side of every tool so far. */
export interface SplitToolPiece {
  solid: number;
  sides: string;
}

/**
 * The kernel's own "on the plane" slack (see `exact-split-contact.ts`),
 * scaled by the box the piece fills.
 */
const KERNEL_LINEAR = 1e-7;
const KERNEL_RELATIVE = 1e-10;

function signedDistance(plane: SplitToolPlane, p: Vector3): number {
  return (
    plane.normal.x * (p.x - plane.point.x) +
    plane.normal.y * (p.y - plane.point.y) +
    plane.normal.z * (p.z - plane.point.z)
  );
}

function boxCorners(box: ArrayLike<number>): Vector3[] | null {
  const [x0, y0, z0, x1, y1, z1] = Array.from(box);
  if (
    ![x0, y0, z0, x1, y1, z1].every(
      (value) => typeof value === 'number' && Number.isFinite(value)
    ) ||
    x1! < x0! ||
    y1! < y0! ||
    z1! < z0!
  ) {
    return null;
  }
  const corners: Vector3[] = [];
  for (const x of [x0!, x1!])
    for (const y of [y0!, y1!])
      for (const z of [z0!, z1!]) corners.push({ x, y, z });
  return corners;
}

function boxSlack(corners: readonly Vector3[]): number {
  const a = corners[0]!;
  const b = corners[corners.length - 1]!;
  return Math.max(
    KERNEL_LINEAR,
    Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * KERNEL_RELATIVE
  );
}

/** Whether every face of the solid is an analytic plane. */
function allPlanar(kernel: RemusKernel, solid: number): boolean {
  const faces = Array.from(kernel.getSolidFaces(solid));
  return (
    faces.length > 0 &&
    faces.every(
      (face) => readFacePlaneFrame(kernel, face).surfaceType === 'plane'
    )
  );
}

/**
 * The side a solid lies on when its bounding box does (within the slack, so
 * a piece whose face lies on the plane counts as on its side), else null.
 * The kernel's box spans the vertices only, so it is read only for a body of
 * planar faces, which lies in the hull of its vertices; a curved one is left
 * to the kernel's own cut.
 */
function sideByBox(
  kernel: RemusKernel,
  solid: number,
  plane: SplitToolPlane
): '+' | '-' | null {
  let corners: Vector3[] | null;
  try {
    if (!allPlanar(kernel, solid)) return null;
    corners = boxCorners(kernel.boundingBox(solid));
  } catch {
    return null;
  }
  if (!corners) return null;
  const slack = boxSlack(corners);
  const distances = corners.map((corner) => signedDistance(plane, corner));
  if (distances.every((distance) => distance >= -slack)) return '+';
  if (distances.every((distance) => distance <= slack)) return '-';
  return null;
}

/**
 * The side of a solid the kernel found the plane does not cut. A solid on
 * one side of a plane has its centre of mass on that side too, strictly
 * unless it has no volume off the plane; null when that cannot be read.
 */
function sideOfUncut(
  kernel: RemusKernel,
  solid: number,
  plane: SplitToolPlane
): '+' | '-' | null {
  try {
    const centre = kernel.centerOfMass(solid, MEASUREMENT_DEFLECTION);
    const corners = boxCorners(kernel.boundingBox(solid));
    const slack = corners ? boxSlack(corners) : KERNEL_LINEAR;
    const distance = signedDistance(plane, {
      x: centre[0]!,
      y: centre[1]!,
      z: centre[2]!
    });
    if (!Number.isFinite(distance) || Math.abs(distance) <= slack) return null;
    return distance > 0 ? '+' : '-';
  } catch {
    return null;
  }
}

/**
 * Cuts `solid` by every tool in turn and returns the pieces in piece order.
 * Throws a typed refusal naming the tool that cuts nothing, or that the
 * kernel refuses for another reason.
 */
export function cutBySplitTools(
  kernel: RemusKernel,
  solid: number,
  tools: readonly SplitToolPlane[]
): SplitToolPiece[] {
  let pieces: SplitToolPiece[] = [{ solid, sides: '' }];
  for (const tool of tools) {
    const next: SplitToolPiece[] = [];
    let cut = false;
    for (const piece of pieces) {
      const side = sideByBox(kernel, piece.solid, tool);
      if (side) {
        next.push({ solid: piece.solid, sides: piece.sides + side });
        continue;
      }
      let halves: ArrayLike<number>;
      try {
        halves = kernel.split(
          piece.solid,
          tool.point.x,
          tool.point.y,
          tool.point.z,
          tool.normal.x,
          tool.normal.y,
          tool.normal.z
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const category =
          kernelRefusalOf(error)?.category ?? operationErrorCategory(message);
        // A plane that misses or only touches this piece leaves it whole on
        // one side; any other refusal is the tool's.
        const uncut =
          category === 'invalid_input' || category === 'unsupported'
            ? sideOfUncut(kernel, piece.solid, tool)
            : null;
        if (uncut) {
          next.push({ solid: piece.solid, sides: piece.sides + uncut });
          continue;
        }
        throw new AdapterRefusal(
          'split_tool_refused',
          `${tool.label} could not cut the body here: ${message}`,
          error
        );
      }
      const positive = halves[0];
      const negative = halves[1];
      if (positive === undefined || negative === undefined) {
        throw new AdapterRefusal(
          'split_tool_refused',
          `${tool.label} did not cut the body into two.`
        );
      }
      cut = true;
      next.push(
        { solid: positive, sides: `${piece.sides}+` },
        { solid: negative, sides: `${piece.sides}-` }
      );
    }
    if (!cut) {
      throw new AdapterRefusal(
        'split_tool_misses_body',
        `${tool.label} does not cut the body. Move it onto the body, or remove it.`
      );
    }
    pieces = next;
  }
  return pieces.sort((a, b) =>
    a.sides < b.sides ? -1 : a.sides > b.sides ? 1 : 0
  );
}

/**
 * The refusal for a Split whose tools now cut the body into other pieces
 * than the ones it stores: a piece cannot appear or vanish without the
 * Split being edited. `pieces` carries the sides the build found, so an
 * edit can store them.
 */
export function splitPiecesChanged(
  stored: readonly string[],
  found: readonly string[]
): AdapterRefusal {
  return new AdapterRefusal(
    'split_pieces_changed',
    found.length === stored.length
      ? `Split now cuts the body into different pieces than the ${stored.length} it made. Edit the Split to keep the new pieces.`
      : `Split now cuts the body into ${found.length} pieces where it made ${stored.length}. Edit the Split to keep the new pieces.`,
    undefined,
    undefined,
    found
  );
}
