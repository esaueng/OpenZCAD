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
 * Only a face set that bounds a void is refused: one that is closed (every
 * edge of it borders two of its faces) and encloses negative volume. Which
 * faces share an edge is read from the kernel's edge adjacency, so it is
 * exact topology. The sign is read from each face's own mesh in double
 * precision rather than from the kernel measure that misfiled the shell.
 * Single-precision positions hold a point 80 km from the origin to 8 mm,
 * which lost the sign of a 3 mm cavity and let the shell through.
 *
 * Any other outer shell in separate parts is written, with a warning that
 * names the body: separate pieces of material (a union the kernel left in
 * two lumps, a mesh file with two objects) face outward and are sound
 * solids, and a loose open face (a stray facet in a mesh file) encloses
 * nothing, so neither is a cavity. The file still holds one shell that is
 * not connected, which the person exporting it is told.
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

/** What a solid's outer shell holds, as far as the exact writers care. */
export interface OuterShellReading {
  /**
   * The outer shell's face sets joined by shared edges: one in a sound
   * solid, and where the sets could not be read.
   */
  faceSets: number;
  /** The closed sets among them that enclose a void. */
  misfiledCavities: number;
}

const CONNECTED: OuterShellReading = { faceSets: 1, misfiledCavities: 0 };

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
 * Six times the volume `face`'s own mesh sweeps from `origin`, signed by the
 * way the face looks; null where the kernel cannot mesh the face.
 *
 * `tessellateFace` returns double-precision positions wound to the face's
 * outward side. Faces are meshed one at a time, so the faces of a set need
 * not meet vertex for vertex along a curved edge: the sum over a closed set
 * is its enclosed volume to within the chord tolerance, which is far inside
 * what the sign needs.
 */
function sweptVolume(
  kernel: RemusKernel,
  face: number,
  deflection: number,
  origin: readonly [number, number, number]
): number | null {
  let mesh: ReturnType<RemusKernel['tessellateFace']>;
  try {
    mesh = kernel.tessellateFace(face, deflection);
  } catch {
    return null;
  }
  try {
    const positions = mesh.positions;
    const indices = mesh.indices;
    const [ox, oy, oz] = origin;
    let volume = 0;
    for (let index = 0; index + 2 < indices.length; index += 3) {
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
    return volume;
  } finally {
    mesh.free();
  }
}

/**
 * The face sets of `solid`'s outer shell, and how many are sealed cavities
 * filed there.
 *
 * Faces are grouped into sets joined by shared edges. A sound solid has one
 * set per shell, which one adjacency read settles for nearly every body.
 * Only an outer shell in more than one set is looked at further, and only
 * the faces of its closed sets are meshed. A set is a misfiled cavity when
 * it is closed and the volume it encloses is negative: its faces look into
 * a void.
 *
 * A set is closed when every edge of it is listed with exactly two of its
 * faces (a seam lists its one face twice). A set with an edge that borders
 * one face encloses no volume, so the sign of what its faces sweep says
 * nothing and is not read.
 *
 * Reads as one connected set where the sets cannot be told apart, and counts
 * no cavity in a set with a face that has no mesh: the check refuses what it
 * has shown, not what it could not read.
 */
export function readOuterShell(
  kernel: RemusKernel,
  solid: number
): OuterShellReading {
  const shells = kernel.getSolidShells(solid);
  const faces = kernel.getSolidFaces(solid);
  if (shells.length === 0 || faces.length === 0) return CONNECTED;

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
  const sharing = Object.values(
    JSON.parse(kernel.edgeToFaceMap(solid)) as Record<string, number[]>
  );
  for (const edgeFaces of sharing) {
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
  if (sets <= shells.length) return CONNECTED;

  const outerFaces = kernel.getShellFaces(shells[0]!);
  const outerSets = new Set<number>();
  for (const face of outerFaces) {
    const ordinal = ordinalOf.get(face);
    if (ordinal === undefined) return CONNECTED;
    outerSets.add(root(ordinal));
  }
  if (outerSets.size <= 1) return CONNECTED;

  // An edge that borders one face, or more than two, leaves its set open.
  const open = new Set<number>();
  for (const edgeFaces of sharing) {
    if (edgeFaces.length === 2) continue;
    for (const face of edgeFaces) {
      const ordinal = ordinalOf.get(face);
      if (ordinal !== undefined) open.add(root(ordinal));
    }
  }

  const bounds = kernel.boundingBox(solid);
  const diagonal = Math.hypot(
    bounds[3]! - bounds[0]!,
    bounds[4]! - bounds[1]!,
    bounds[5]! - bounds[2]!
  );
  if (!(diagonal > 0)) {
    return { faceSets: outerSets.size, misfiledCavities: 0 };
  }
  // Measured from the box's corner, in doubles, so a body far from the
  // origin does not lose the sign to cancellation.
  const origin = [bounds[0]!, bounds[1]!, bounds[2]!] as const;
  const deflection = diagonal * SIGN_DEFLECTION_RATIO;
  const enclosed = new Map<number, number>();
  const unread = new Set<number>(open);
  for (const face of outerFaces) {
    const set = root(ordinalOf.get(face)!);
    if (unread.has(set)) continue;
    const volume = sweptVolume(kernel, face, deflection, origin);
    if (volume === null) {
      unread.add(set);
      continue;
    }
    enclosed.set(set, (enclosed.get(set) ?? 0) + volume);
  }
  let misfiledCavities = 0;
  for (const [set, volume] of enclosed) {
    if (!unread.has(set) && volume < 0) misfiledCavities += 1;
  }
  return { faceSets: outerSets.size, misfiledCavities };
}

/** How many of `solid`'s sealed cavities are filed in its outer shell. */
export function misfiledCavityCount(
  kernel: RemusKernel,
  solid: number
): number {
  return readOuterShell(kernel, solid).misfiledCavities;
}

/**
 * What an exact export says of a body whose outer shell is in separate
 * parts, none of them a misfiled cavity. The whole sentence a person reads.
 */
export function disconnectedShellWarning(
  format: ExactShellFormat,
  bodyName: string
): string {
  const subject = bodyName.trim().length > 0 ? `"${bodyName}"` : 'A body';
  return `${subject} was written to the ${format} file with an outer surface in separate parts that share no edge, where an exact ${format} solid is expected to hold one connected shell. Some programs may repair or reject it.`;
}

/**
 * Check the outer shells an exact export is about to write. Reads the
 * solids only.
 *
 * Refuses the export where a body holds a misfiled cavity, naming every
 * such body. Returns one {@link disconnectedShellWarning} for each other
 * body whose outer shell is in separate parts, in file order; empty for the
 * bodies nearly every export holds.
 */
export function inspectExactShellExport(
  kernel: RemusKernel,
  format: ExactShellFormat,
  bodies: readonly ExactExportBody[]
): string[] {
  const refused: string[] = [];
  const warnings: string[] = [];
  for (const body of bodies) {
    const shells = body.solids.map((solid) => readOuterShell(kernel, solid));
    if (shells.some((shell) => shell.misfiledCavities > 0)) {
      refused.push(body.name);
    } else if (shells.some((shell) => shell.faceSets > 1)) {
      warnings.push(disconnectedShellWarning(format, body.name));
    }
  }
  if (refused.length > 0) {
    throw new MisfiledCavityExportError(format, refused);
  }
  return warnings;
}
