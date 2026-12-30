/** Kept apart from the catalog, which the app's entry chunk does not carry. */
export function isModelLibraryPath(pathname: string): boolean {
  return /^\/models(\/|$)/.test(pathname);
}
