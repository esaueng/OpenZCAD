/**
 * The exact writers' guard against a sealed cavity filed in the outer shell.
 *
 * Such a body has the right material, validates and meshes closed, but its
 * cavity's faces sit in the OUTER shell, as a second face set that shares no
 * edge with the first. A mesh file makes one: a hollow part whose inner
 * surface faces inward is imported as a single shell. Before Remus 1c7415d
 * the exact boolean pipeline made one too (PR #2454, esaueng/remus#2031): a
 * through hole drilled beside a cylindrical cavity, whose three-face shell
 * read zero signed volume and was filed as outer. That pin and later file the
 * cavity as an inner shell (esaueng/remus#2287); the guard stays for bodies
 * that come from files.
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
 *
 * The same goes for a cavity shell in separate parts: separate sealed
 * cavities the kernel filed as one inner shell ({@link cavityShellsInParts}).
 * Each part faces into its own void, so the body is written and named.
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
  return outerShellOf(kernel, solid, readFaceSets(kernel, solid));
}

function outerShellOf(
  kernel: RemusKernel,
  solid: number,
  read: FaceSets | null
): OuterShellReading {
  if (!read) return CONNECTED;
  const { shells, ordinalOf, root, sharing } = read;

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

/**
 * How many of `solid`'s cavity (inner) shells are in separate parts that
 * share no edge.
 *
 * A STEP file may list separate cavities as ONE void `CLOSED_SHELL`, and
 * the reader keeps it: one inner shell in two face sets, where a shell per
 * cavity is the sound form. Before Remus 1c7415d a Subtract whose tool lay
 * wholly inside the target as one shell in two lumps built the same shell;
 * that pin cuts one inner shell per lump (esaueng/remus#2287). The material
 * is right and the kernel validates it, but STEP then lists one void
 * `CLOSED_SHELL` that is not connected, which ISO 10303-42 does not allow.
 * Each part faces into its own void, so a reader that accepts the shell
 * reads the right body; this is a warning, as for an outer shell in separate
 * lumps, not a refusal.
 *
 * Zero where the sets cannot be read: the check reports what it has shown.
 */
export function cavityShellsInParts(
  kernel: RemusKernel,
  solid: number
): number {
  return cavityShellsInPartsOf(kernel, readFaceSets(kernel, solid));
}

function cavityShellsInPartsOf(
  kernel: RemusKernel,
  read: FaceSets | null
): number {
  if (!read) return 0;
  const { shells, ordinalOf, root } = read;
  let inParts = 0;
  for (const shell of Array.from(shells).slice(1)) {
    const sets = new Set<number>();
    for (const face of kernel.getShellFaces(shell)) {
      const ordinal = ordinalOf.get(face);
      if (ordinal === undefined) {
        sets.clear();
        break;
      }
      sets.add(root(ordinal));
    }
    if (sets.size > 1) inParts += 1;
  }
  return inParts;
}

interface FaceSets {
  shells: Uint32Array;
  ordinalOf: Map<number, number>;
  /** The set a face (by ordinal in the solid's face list) belongs to. */
  root: (ordinal: number) => number;
  /** The faces each edge borders, from the kernel's edge adjacency. */
  sharing: number[][];
}

/**
 * The faces of `solid` grouped into sets joined by shared edges, or null
 * where the solid has a connected set per shell (nearly every body, settled
 * by one adjacency read) or no shells or faces to read.
 */
function readFaceSets(kernel: RemusKernel, solid: number): FaceSets | null {
  const shells = kernel.getSolidShells(solid);
  const faces = kernel.getSolidFaces(solid);
  if (shells.length === 0 || faces.length === 0) return null;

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
  if (sets <= shells.length) return null;
  return { shells, ordinalOf, root, sharing };
}

/** How many of `solid`'s sealed cavities are filed in its outer shell. */
export function misfiledCavityCount(
  kernel: RemusKernel,
  solid: number
): number {
  return readOuterShell(kernel, solid).misfiledCavities;
}

/** Which of a body's shells an exact export found in separate parts. */
export type DisconnectedSurface = 'outer' | 'cavity' | 'outer and cavity';

/**
 * What an exact export says of a body with a shell in separate parts, none
 * of them a misfiled cavity: its outer shell (`'outer'`, the default), a
 * cavity shell holding more than one void (`'cavity'`), or both. The whole
 * sentence a person reads.
 */
export function disconnectedShellWarning(
  format: ExactShellFormat,
  bodyName: string,
  surface: DisconnectedSurface = 'outer'
): string {
  const subject = bodyName.trim().length > 0 ? `"${bodyName}"` : 'A body';
  switch (surface) {
    case 'outer':
      return `${subject} was written to the ${format} file with an outer surface in separate parts that share no edge, where an exact ${format} solid is expected to hold one connected shell. Some programs may repair or reject it.`;
    case 'cavity':
      return `${subject} was written to the ${format} file with separate internal cavities recorded as one inner surface whose parts share no edge, where an exact ${format} solid is expected to hold one connected shell per cavity. Some programs may repair or reject it.`;
    case 'outer and cavity':
      return `${subject} was written to the ${format} file with an outer surface in separate parts and separate internal cavities recorded as one inner surface, where an exact ${format} solid is expected to hold each shell connected. Some programs may repair or reject it.`;
  }
}

/**
 * Check the shells an exact export is about to write. Reads the solids only.
 *
 * Refuses the export where a body holds a misfiled cavity, naming every
 * such body. Returns one {@link disconnectedShellWarning} for each other
 * body with a shell in separate parts (its outer shell, or a cavity shell
 * that holds more than one void: {@link cavityShellsInParts}), in file
 * order; empty for the bodies nearly every export holds.
 */
export function inspectExactShellExport(
  kernel: RemusKernel,
  format: ExactShellFormat,
  bodies: readonly ExactExportBody[]
): string[] {
  const refused: string[] = [];
  const warnings: string[] = [];
  for (const body of bodies) {
    const shells = body.solids.map((solid) => {
      const read = readFaceSets(kernel, solid);
      return {
        outer: outerShellOf(kernel, solid, read),
        cavitiesInParts: cavityShellsInPartsOf(kernel, read)
      };
    });
    if (shells.some((shell) => shell.outer.misfiledCavities > 0)) {
      refused.push(body.name);
      continue;
    }
    const outer = shells.some((shell) => shell.outer.faceSets > 1);
    const cavity = shells.some((shell) => shell.cavitiesInParts > 0);
    if (outer || cavity) {
      warnings.push(
        disconnectedShellWarning(
          format,
          body.name,
          outer && cavity ? 'outer and cavity' : outer ? 'outer' : 'cavity'
        )
      );
    }
  }
  if (refused.length > 0) {
    throw new MisfiledCavityExportError(format, refused);
  }
  return warnings;
}
