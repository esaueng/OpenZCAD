import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import config from '../../vitest.config';

// Run both adapters against the very same documents and installed Remus.
const baseline = process.env.CAD_PERF_BASELINE_ROOT;
export default defineConfig({
  ...config,
  resolve: {
    alias: {
      ...config.resolve?.alias,
      ...(baseline && {
        '../../packages/kernel-adapter/src/exact': resolve(
          baseline,
          'packages/kernel-adapter/src/exact.ts'
        )
      })
    }
  },
  test: {
    include: ['test/perf/cold-replay.test.ts'],
    env: { COLD_REPLAY: '1' },
    setupFiles: [],
    maxWorkers: 1,
    testTimeout: 900_000
  }
});
