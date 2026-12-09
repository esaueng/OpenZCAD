/**
 * Which face a Remus face-move refusal blames, when it can be trusted to.
 *
 * Every `TopologyChange` refusal prints a face ("would change topology at
 * face Some(Id(200)), edge None: …"), but few put the offending face there:
 *
 * - Whole-solid checks (strict validation, the volume check, the
 *   construction map) print the FIRST face of the move, whichever face
 *   failed.
 * - "swept face reaches nonadjacent face N" prints the selected face whose
 *   sweep was being checked, but in a rigid blend translation that check
 *   also fails when a blend carried by ANOTHER selected face meets N, so it
 *   can blame a face that moves cleanly on its own.
 * - "re-limited face reaches nonadjacent face N" is raised only by the
 *   widening-cap check, which tests one cap's own sweep against N. It alone
 *   names the face that collided.
 *
 * So only the last may pin a multi-face step's refusal on one face (#2377);
 * every other refusal names the whole step. Wording and sites pinned to
 * Remus `crates/operations/src/push_pull.rs` at the kernel pin, where the
 * re-limited reason occurs once.
 */
const CAP_SWEEP_COLLIDED =
  /would change topology at face Some\(Id\((\d+)\)\), edge [^:]*: re-limited face reaches nonadjacent face \d+ before completing the move/;

/** The handle of the moving face the refusal blames, if it can be trusted. */
export function kernelRefusedMovingFace(message: string): number | undefined {
  const match = CAP_SWEEP_COLLIDED.exec(message);
  return match ? Number(match[1]) : undefined;
}
