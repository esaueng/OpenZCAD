/**
 * Where a History step can go a step at a time (the compact History's
 * Move up and Move down): read from the list as it is now, not as it was
 * when the menu opened, so an undo or a collaborator's reorder under an
 * open menu offers the moves the step has where it stands.
 */
export function historyMoveSteps(
  features: readonly { featureId: string }[],
  featureId: string
): { up: boolean; down: boolean } {
  const at = features.findIndex((feature) => feature.featureId === featureId);
  if (at < 0) return { up: false, down: false };
  return { up: at > 0, down: at < features.length - 1 };
}
