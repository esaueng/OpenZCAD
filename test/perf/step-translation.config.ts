import { defineConfig } from 'vitest/config';
import config from '../../vitest.config';

/** W01: `STEP_TRANSLATION_PERF_RUN=1 pnpm exec vitest run --config test/perf/step-translation.config.ts` */
export default defineConfig({
  ...config,
  test: {
    include: ['test/perf/step-translation.bench.ts'],
    maxWorkers: 1,
    testTimeout: 3_600_000
  }
});
