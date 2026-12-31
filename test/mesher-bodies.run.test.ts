import { writeFileSync } from 'node:fs';

import { it } from 'vitest';

import {
  writeMesherBodies,
  type MesherBodiesOptions
} from './support/mesher-bodies';
import { MESHER_BODY_RECIPES } from './support/mesher-body-recipes';

/**
 * The vitest entry `pnpm build:mesher-bodies` runs
 * (scripts/build-mesher-bodies.mjs): the workspace aliases only resolve under
 * vitest. Skipped unless the wrapper passes a request, so the ordinary suites
 * never build the full set.
 */
const request = process.env.OPENZCAD_MESHER_BODIES_REQUEST;
const reportPath = process.env.OPENZCAD_MESHER_BODIES_REPORT;

it.skipIf(!request || !reportPath)(
  'builds the requested bodies',
  async () => {
    const options = JSON.parse(request!) as MesherBodiesOptions;
    try {
      const report = await writeMesherBodies(MESHER_BODY_RECIPES, options);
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
  30 * 60_000
);
