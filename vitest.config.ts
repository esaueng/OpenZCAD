import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { unitTestInclude } from './scripts/unit-suites.mjs';

const WORKSPACE_PACKAGES = [
  'shared',
  'geometry',
  'document-core',
  'command-system',
  'kernel-adapter',
  'ai-contracts',
  'viewport',
  'io-step',
  'io-shapr',
  'io-stl',
  'persistence',
  'cloudflare-adapters',
  'crypto',
  'mls',
  'agent-api',
  'scripting'
] as const;

const workspaceAliases = Object.fromEntries(
  WORKSPACE_PACKAGES.map((name) => [
    `@openzcad/${name}`,
    fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url))
  ])
);

/**
 * Kernel overlay for the parity harness: point REMUS_WASM_PKG at a local
 * remus `crates/wasm/pkg` build (and REMUS_WASM_IO_PKG at its
 * `crates/wasm-io/pkg` translator build) to run every kernel test against it
 * without touching package.json or the lockfile. `remus-runtime.ts` is the
 * runtime seam, so the package aliases swap the kernel completely.
 */
const remusOverlay = {
  ...(process.env.REMUS_WASM_PKG
    ? { 'remus-wasm': process.env.REMUS_WASM_PKG }
    : {}),
  ...(process.env.REMUS_WASM_IO_PKG
    ? { 'remus-wasm-io': process.env.REMUS_WASM_IO_PKG }
    : {})
};

export default defineConfig({
  test: {
    environment: 'node',
    // Exact-kernel suites instantiate large Remus WASM modules. Keep
    // file-level parallelism bounded. The qualified kernel's refusal probes
    // are CPU-heavy; four simultaneous suites caused both the unchanged
    // sequential-fillet and unrelated glyph-audit deadlines to fail in CI.
    // Keep this limit for both the smoke and full suite.
    maxWorkers: 2,
    // Package-owned tests live beside their source so they resolve that
    // package's own dependencies (`three` is not a root dependency).
    include: unitTestInclude('root'),
    setupFiles: ['test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      include: [
        'packages/*/src/**/*.ts',
        'apps/web/worker/**/*.ts',
        'apps/web/src/lib/**/*.ts'
      ],
      exclude: ['**/*.test.ts', '**/dist/**']
    }
  },
  resolve: {
    alias: {
      ...remusOverlay,
      '@openzcad/kernel-adapter/exact': fileURLToPath(
        new URL('./packages/kernel-adapter/src/exact.ts', import.meta.url)
      ),
      '@openzcad/kernel-adapter/mesh-import-formats': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/mesh-import-formats.ts',
          import.meta.url
        )
      ),
      '@openzcad/kernel-adapter/kernel-binary-prefetch': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/kernel-binary-prefetch.ts',
          import.meta.url
        )
      ),
      '@openzcad/kernel-adapter/mesh-file-import': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/mesh-file-import.ts',
          import.meta.url
        )
      ),
      '@openzcad/kernel-adapter/topology-lineage': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/topology-lineage.ts',
          import.meta.url
        )
      ),
      '@openzcad/kernel-adapter/units-witness-match': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/units-witness-match.ts',
          import.meta.url
        )
      ),
      '@openzcad/kernel-adapter/face-attachment': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/face-attachment.ts',
          import.meta.url
        )
      ),
      '@openzcad/kernel-adapter/extrude-inference': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/extrude-inference.ts',
          import.meta.url
        )
      ),
      '@openzcad/kernel-adapter/sheet-metal-flat-pattern': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/sheet-metal-flat-pattern.ts',
          import.meta.url
        )
      ),
      '@openzcad/kernel-adapter/row-substitution': fileURLToPath(
        new URL(
          './packages/kernel-adapter/src/row-substitution.ts',
          import.meta.url
        )
      ),
      '@openzcad/ai-contracts/auto-parameterize': fileURLToPath(
        new URL(
          './packages/ai-contracts/src/auto-parameterize.ts',
          import.meta.url
        )
      ),
      '@openzcad/crypto/post-quantum': fileURLToPath(
        new URL('./packages/crypto/src/post-quantum.ts', import.meta.url)
      ),
      '@openzcad/viewport/section-plane': fileURLToPath(
        new URL('./packages/viewport/src/sectionPlane.ts', import.meta.url)
      ),
      ...workspaceAliases,
      'cloudflare:workers': fileURLToPath(
        new URL('./test/cloudflare-workers.mock.ts', import.meta.url)
      )
    }
  }
});
