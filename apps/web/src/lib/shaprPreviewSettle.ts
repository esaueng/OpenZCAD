/**
 * Settles the Shapr3D preview an apply was for, and only that one.
 *
 * An apply can finish after its project was left and another pair was opened
 * in the next project. That newer preview is not this apply's to close or to
 * mark failed, so it is returned unchanged; `settle` runs only on the preview
 * whose `.shapr` file the apply started with.
 */
export function settleOwnShaprPreview<T extends { shaprFile: File }>(
  current: T | null,
  shaprFile: File,
  settle: (own: T) => T | null
): T | null {
  if (!current || current.shaprFile !== shaprFile) return current;
  return settle(current);
}
