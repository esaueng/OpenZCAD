import { afterEach, describe, expect, it, vi } from 'vitest';

const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);

describe('worker core kernel loading', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each(['application/wasm', 'application/octet-stream'])(
    'captures compiled code and instantiates a fresh kernel for %s',
    async (contentType) => {
      const fetch = vi.fn(
        async () =>
          new Response(wasm.slice(), {
            headers: { 'Content-Type': contentType }
          })
      );
      vi.stubGlobal('fetch', fetch);
      const { default: load } = await import('./load-pattern-kernel');
      const { patternKernelModule } = await import('./pattern-kernel-module');
      const first = await load({}, '/kernel.wasm');
      expect(patternKernelModule()).toBeInstanceOf(WebAssembly.Module);
      const second = await load({}, '/kernel.wasm');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(second).not.toBe(first);
    }
  );

  // Audit 52c94735: the geometry worker's kernel load fetched the binary
  // only once the bindings' chunks had loaded and run.
  describe('a compile begun ahead of the bindings', () => {
    function binary() {
      return new Response(wasm.slice(), {
        headers: { 'Content-Type': 'application/wasm' }
      });
    }

    it('is adopted by the loader of the same binary, still in flight', async () => {
      let respond!: (response: Response) => void;
      const early = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          })
      );
      const fetch = vi.fn(async () => binary());
      vi.stubGlobal('fetch', fetch);
      const { default: load } = await import('./load-pattern-kernel');
      const { beginPatternKernelCompile, patternKernelModule } =
        await import('./pattern-kernel-module');
      beginPatternKernelCompile('/kernel.wasm', early);
      // Begun once per worker.
      beginPatternKernelCompile('/kernel.wasm', early);
      const loading = load({}, '/kernel.wasm');
      respond(binary());
      expect(await loading).toBeDefined();
      expect(early).toHaveBeenCalledOnce();
      expect(fetch).not.toHaveBeenCalled();
      // Shared with the pattern workers, as a loader's own compile is.
      expect(patternKernelModule()).toBeInstanceOf(WebAssembly.Module);
    });

    it('leaves the loader to fetch when it failed', async () => {
      const fetch = vi.fn(async () => binary());
      vi.stubGlobal('fetch', fetch);
      const { default: load } = await import('./load-pattern-kernel');
      const { beginPatternKernelCompile } =
        await import('./pattern-kernel-module');
      beginPatternKernelCompile('/kernel.wasm', async () => {
        throw new TypeError('Failed to fetch');
      });
      await load({}, '/kernel.wasm');
      expect(fetch).toHaveBeenCalledExactlyOnceWith('/kernel.wasm');
    });

    it('is never served for a missing binary', async () => {
      const fetch = vi.fn(async () => binary());
      vi.stubGlobal('fetch', fetch);
      const { default: load } = await import('./load-pattern-kernel');
      const { beginPatternKernelCompile } =
        await import('./pattern-kernel-module');
      beginPatternKernelCompile(
        '/kernel.wasm',
        async () => new Response('Not found', { status: 404 })
      );
      await load({}, '/kernel.wasm');
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('is dropped for a loader of another binary', async () => {
      const fetch = vi.fn(async () => binary());
      const early = vi.fn(async () => binary());
      vi.stubGlobal('fetch', fetch);
      const { default: load } = await import('./load-pattern-kernel');
      const { beginPatternKernelCompile, earlyPatternKernelModule } =
        await import('./pattern-kernel-module');
      beginPatternKernelCompile('/stale.wasm', early);
      await load({}, '/kernel.wasm');
      expect(fetch).toHaveBeenCalledExactlyOnceWith('/kernel.wasm');
      expect(earlyPatternKernelModule('/stale.wasm')).toBeUndefined();
    });

    it('begins again after a failure, for a retried load', async () => {
      const { beginPatternKernelCompile, earlyPatternKernelModule } =
        await import('./pattern-kernel-module');
      beginPatternKernelCompile('/kernel.wasm', async () => {
        throw new TypeError('offline');
      });
      expect(await earlyPatternKernelModule('/kernel.wasm')).toBeNull();
      const retry = vi.fn(async () => binary());
      beginPatternKernelCompile('/kernel.wasm', retry);
      expect(await earlyPatternKernelModule('/kernel.wasm')).toBeInstanceOf(
        WebAssembly.Module
      );
      expect(retry).toHaveBeenCalledOnce();
    });
  });
});
