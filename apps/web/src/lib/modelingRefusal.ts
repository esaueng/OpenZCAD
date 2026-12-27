/** Keep engine diagnostics available while leading with a useful recovery. */
export function modelingRefusalSummary(
  reason: string,
  operation?: string
): string | null {
  if (
    operation === 'Intersect' &&
    /solid has no vertices|empty result|no intersection/i.test(reason)
  ) {
    return 'Intersect would leave no solid. Move the bodies so they overlap, then try again.';
  }
  if (
    /empty result:.*(?:cut|subtract).*(?:target fully contained in tool|identical solids)/i.test(
      reason
    )
  ) {
    return 'This cut would remove the entire target body. Reduce its size or move it.';
  }
  // The Direction chosen points away from the body.
  if (/through-all has no target/i.test(reason)) {
    return /either side/i.test(reason)
      ? 'There is no body to go through on either side of the sketch.'
      : 'There is no body to go through on this side of the sketch. Try the other direction.';
  }
  // A hole that runs out through an edge or a corner is the usual reason its
  // cut has no exact result; the general sentence named no way out.
  if (operation === 'Hole' && /could not be cut exactly/i.test(reason)) {
    return "This hole can't be cut here, usually because it breaks through an edge. Move it further in or make it smaller.";
  }
  return null;
}
