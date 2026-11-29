import { writeFileSync } from 'node:fs';

import { it } from 'vitest';

import { replayProject, type ReplayOptions } from './support/replay-project';

/**
 * The vitest entry `pnpm replay:project` runs (scripts/replay-project.mjs):
 * the workspace aliases only resolve under vitest. Skipped unless the
 * wrapper passes a request, so the ordinary suites never touch it.
 */
const request = process.env.OPENZCAD_REPLAY_REQUEST;
const reportPath = process.env.OPENZCAD_REPLAY_REPORT;

it.skipIf(!request || !reportPath)(
  'replays the requested project',
  async () => {
    const options = JSON.parse(request!) as ReplayOptions;
    try {
      const report = await replayProject(options);
      writeFileSync(reportPath!, JSON.stringify({ report }));
    } catch (error) {
      writeFileSync(
        reportPath!,
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error)
        })
      );
      throw error;
    }
  },
  // Large customer projects rebuild for minutes.
  60 * 60_000
);
