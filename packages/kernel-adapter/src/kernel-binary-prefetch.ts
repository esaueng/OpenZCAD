// The same `?url` module vite-plugin-wasm gives the bindings, so the same
// hashed asset: what `load-pattern-kernel.ts` matches before adopting it.
import kernelBinaryUrl from 'remus-wasm/remus_wasm_bg.wasm?url';
import { beginPatternKernelCompile } from './pattern-kernel-module';

/**
 * Geometry worker only, as an exact kernel load begins: fetches and
 * compiles the core binary alongside the JavaScript chunks of
 * `@openzcad/kernel-adapter/exact`, whose evaluation used to be the first
 * to ask for it. A worker that never loads the kernel never calls this.
 */
export function prefetchKernelBinary(): void {
  beginPatternKernelCompile(kernelBinaryUrl);
}
