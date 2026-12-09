/**
 * Which face a Remus face-move refusal blames, when it blames one.
 *
 * Every `TopologyChange` refusal prints a face ("would change topology at
 * face Some(Id(200)), edge None: …"), but only some put the offending face
 * there. The collision checks name the moving face that reached a face it
 * does not border ("swept face reaches nonadjacent face 207 before
 * completing the move", and its "re-limited face" form). Whole-solid checks
 * (strict validation, the volume check, the construction map) print the
 * FIRST face of the move, whichever face caused the failure. Only the first
 * kind may pin a multi-face step's refusal on one face (#2377); every other
 * reason names the whole step.
 *
 * Wording pinned to Remus `crates/operations/src/push_pull.rs` at the
 * kernel pin.
 */
const MOVING_FACE_COLLIDED =
  /would change topology at face Some\(Id\((\d+)\)\), edge [^:]*: (?:swept|re-limited) face reaches nonadjacent face \d+ before completing the move/;

/** The handle of the moving face the refusal blames, if it blames one. */
export function kernelRefusedMovingFace(message: string): number | undefined {
  const match = MOVING_FACE_COLLIDED.exec(message);
  return match ? Number(match[1]) : undefined;
}
