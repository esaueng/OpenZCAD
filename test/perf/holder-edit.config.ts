import { defineConfig } from 'vitest/config';
import config from '../../vitest.config';

// Preserve timing output (the normal test setup suppresses console output).
export default defineConfig({
  ...config,
  test: {
    include: ['test/perf/holder-edit.bench.ts'],
    setupFiles: [],
    maxWorkers: 1,
    testTimeout: 1_800_000
  }
});
