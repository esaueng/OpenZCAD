// Compiled code may be shared. Each worker still instantiates its own memory,
// imports and kernel state. This module is scoped to one worker and bundle.
let compiled: WebAssembly.Module | undefined;

/**
 * The core binary's fetch and compile, begun before the bindings that
 * import it have loaded (see `beginPatternKernelCompile`). Settles null on
 * any failure, which leaves the loader to fetch the binary itself.
 */
let early:
  { url: string; module: Promise<WebAssembly.Module | null> } | undefined;

export function patternKernelModule(): WebAssembly.Module | undefined {
  return compiled;
}

export function rememberPatternKernelModule(module: WebAssembly.Module): void {
  compiled = module;
  early = undefined;
}

/**
 * Starts fetching and compiling the core Remus binary at `url` now, so it
 * runs alongside the JavaScript chunks whose evaluation would otherwise be
 * the first to ask for it. Only the loader that names the same `url` adopts
 * it (`load-pattern-kernel.ts`); a failure is never reported here and never
 * reused: the loader then fetches as it always did, with its own errors
 * and retries. Does nothing once a module is compiled or a compile runs.
 */
export function beginPatternKernelCompile(
  url: string,
  fetcher: typeof fetch = fetch
): void {
  if (compiled || early) return;
  const pending = {
    url,
    module: (async () => {
      const response = await fetcher(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return typeof WebAssembly.compileStreaming === 'function' &&
        response.headers.get('Content-Type')?.startsWith('application/wasm')
        ? await WebAssembly.compileStreaming(response)
        : await WebAssembly.compile(await response.arrayBuffer());
    })().catch(() => {
      // A later load begins afresh instead of awaiting this failure.
      if (early === pending) early = undefined;
      return null;
    })
  };
  early = pending;
}

/**
 * The early compile of `url`, if one was begun for it. One begun for any
 * other binary is dropped: its bytes are not what the bindings import.
 */
export function earlyPatternKernelModule(
  url: string
): Promise<WebAssembly.Module | null> | undefined {
  if (!early) return undefined;
  if (early.url === url) return early.module;
  early = undefined;
  return undefined;
}
