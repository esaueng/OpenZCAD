/**
 * The exact writers' guard against a sealed cavity filed in the outer shell.
 *
 * Measured on the pin (PR #2454, esaueng/remus#2031): the exact boolean
 * pipeline sorts a result's closed shells into outer and cavity shells by a
 * signed volume that reads zero for a shell made of a cylinder wall and two
 * round caps. Most such results are rejected and refuse. One is accepted: a
 * through hole drilled in a body that keeps a cylindrical cavity, where the
 * hole's handle and the stray shell cancel in the Euler count. The body it
 * returns has the right material, validates and meshes closed, but its
 * cavity's faces sit in the OUTER shell, as a second face set that shares no
 * edge with the first. Cutting the cavity last gives the same body.
 *
 * STEP and IGES write a solid shell by shell, so that body becomes one
 * `MANIFOLD_SOLID_BREP` whose `CLOSED_SHELL` holds two disconnected face
 * sets (IGES: one 514 shell in a 186 object) and no `BREP_WITH_VOIDS`. ISO
 * 10303-42 requires a closed shell to be connected, so a reader may repair
 * it, reject it or read the cavity as material. The modeling operation stays
 * available, since its geometry is right; the exact file is refused by name
 * instead, before anything is written.
 *
 * Only a face set that bounds a void is refused. Separate pieces of material
 * in one shell (a union the kernel left in two lumps) are also face sets
 * that share no edge, but each faces outward: they are told apart by the
 * sign of the volume their faces enclose, read from the tessellation rather
 * than from the kernel measure that misfiled the shell.
 */
import type { RemusKernel } from './remus-runtime';

/** The exact formats that write a solid shell by shell. */
export type ExactShellFormat = 'STEP' | 'IGES';

/** One body an exact writer is about to write, as the document names it. */
export interface ExactExportBody {
  name: string;
  solids: readonly number[];
}

/** A chord tolerance as a fraction of the solid's diagonal: sign, not size. */
const SIGN_DEFLECTION_RATIO = 1e-3;

/**
 * An exact export refused because a body's sealed cavity is filed in its
 * outer shell. `message` is the whole sentence a person reads.
 */
export class MisfiledCavityExportError extends Error {
  readonly format: ExactShellFormat;
  /** The bodies that hold a misfiled cavity, in file order. */
  readonly bodyNames: readonly string[];

  constructor(format: ExactShellFormat, bodyNames: readonly string[]) {
    const named = bodyNames.filter((name) => name.trim().length > 0);
    const quoted = named.map((name) => `"${name}"`);
    const several = bodyNames.length > 1;
    const subject =
      quoted.length === 0 || quoted.length !== bodyNames.length
        ? several
          ? `${bodyNames.length} bodies`
          : 'A body'
        : quoted.length === 1
          ? quoted[0]!
          : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)!}`;
    const object =
      several || quoted.length !== 1 ? (several ? 'them' : 'it') : quoted[0]!;
    super(
      `${format} export refused: ${subject} ${several ? 'each have' : 'has'} a sealed internal cavity that the exact modeling engine recorded as a loose part of the outer surface, which an exact ${format} file cannot describe. Export ${object} as a mesh (STL or 3MF) instead, or remove the cavity before exporting.`
    );
    this.name = 'MisfiledCavityExportError';
    this.format = format;
    this.bodyNames = bodyNames;
  }
}

/**
 * How many of `solid`'s sealed cavities are filed in its outer shell.
 *
 * Faces are grouped into sets joined by shared edges. A sound solid has one
 * set per shell, which one adjacency read settles for nearly every body.
 * Only a solid with more sets than shells is tessellated, and each extra set
 * in its outer shell is counted when the volume it encloses is negative: its
 * faces look into a void.
 *
 * Zero where the outer shell is connected, and where the sets cannot be told
 * apart (a face without a mesh group): the check refuses what it has shown,
 * not what it could not read.
 */
export function misfiledCavityCount(
  kernel: RemusKernel,
  solid: number
): number {
  const shells = kernel.getSolidShells(solid);
  const faces = kernel.getSolidFaces(solid);
  if (shells.length === 0 || faces.length === 0) return 0;

  const ordinalOf = new Map<number, number>();
  faces.forEach((face, ordinal) => ordinalOf.set(face, ordinal));
  const parent = Int32Array.from(faces, (_, ordinal) => ordinal);
  const root = (ordinal: number): number => {
    let at = ordinal;
    while (parent[at] !== at) {
      parent[at] = parent[parent[at]!]!;
      at = parent[at]!;
    }
    return at;
  };
  let sets = faces.length;
  const sharing = JSON.parse(kernel.edgeToFaceMap(solid)) as Record<
    string,
    number[]
  >;
  for (const edgeFaces of Object.values(sharing)) {
    const first = ordinalOf.get(edgeFaces[0]!);
    if (first === undefined) continue;
    for (let index = 1; index < edgeFaces.length; index += 1) {
      const next = ordinalOf.get(edgeFaces[index]!);
      if (next === undefined) continue;
      const a = root(first);
      const b = root(next);
      if (a === b) continue;
      parent[a] = b;
      sets -= 1;
    }
  }
  if (sets <= shells.length) return 0;

  const outerSets = new Set<number>();
  for (const face of kernel.getShellFaces(shells[0]!)) {
    const ordinal = ordinalOf.get(face);
    if (ordinal === undefined) return 0;
    outerSets.add(root(ordinal));
  }
  if (outerSets.size <= 1) return 0;

  const bounds = kernel.boundingBox(solid);
  const diagonal = Math.hypot(
    bounds[3]! - bounds[0]!,
    bounds[4]! - bounds[1]!,
    bounds[5]! - bounds[2]!
  );
  if (!(diagonal > 0)) return 0;
  const mesh = kernel.tessellateSolidGroupedBinary(
    solid,
    diagonal * SIGN_DEFLECTION_RATIO
  );
  try {
    const positions = mesh.positions;
    const indices = mesh.indices;
    const faceOffsets = mesh.faceOffsets;
    // One group per face, in `getSolidFaces` order.
    if (faceOffsets.length !== faces.length + 1) return 0;
    // Measured from the box's corner, so a body far from the origin does
    // not lose the sign to cancellation in single-precision positions.
    const [ox, oy, oz] = [bounds[0]!, bounds[1]!, bounds[2]!];
    const enclosed = new Map<number, number>();
    for (let ordinal = 0; ordinal < faces.length; ordinal += 1) {
      const set = root(ordinal);
      if (!outerSets.has(set)) continue;
      let volume = 0;
      for (
        let index = faceOffsets[ordinal]!;
        index < faceOffsets[ordinal + 1]!;
        index += 3
      ) {
        const a = indices[index]! * 3;
        const b = indices[index + 1]! * 3;
        const c = indices[index + 2]! * 3;
        const ax = positions[a]! - ox;
        const ay = positions[a + 1]! - oy;
        const az = positions[a + 2]! - oz;
        const bx = positions[b]! - ox;
        const by = positions[b + 1]! - oy;
        const bz = positions[b + 2]! - oz;
        const cx = positions[c]! - ox;
        const cy = positions[c + 1]! - oy;
        const cz = positions[c + 2]! - oz;
        volume +=
          ax * (by * cz - bz * cy) -
          ay * (bx * cz - bz * cx) +
          az * (bx * cy - by * cx);
      }
      enclosed.set(set, (enclosed.get(set) ?? 0) + volume);
    }
    let misfiled = 0;
    for (const volume of enclosed.values()) {
      if (volume < 0) misfiled += 1;
    }
    return misfiled;
  } finally {
    mesh.free();
  }
}

/**
 * Refuse an exact export that would write a misfiled cavity, naming every
 * body that holds one. Reads the solids only.
 */
export function refuseMisfiledCavityExport(
  kernel: RemusKernel,
  format: ExactShellFormat,
  bodies: readonly ExactExportBody[]
): void {
  const affected = bodies
    .filter((body) =>
      body.solids.some((solid) => misfiledCavityCount(kernel, solid) > 0)
    )
    .map((body) => body.name);
  if (affected.length > 0) {
    throw new MisfiledCavityExportError(format, affected);
  }
}
