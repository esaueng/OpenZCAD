import { campaignCells } from './combination-matrix';
import { defineLedgerSuite } from './combination-matrix-suite';
import {
  runTwinCell,
  twinCampaignCells,
  twinReproduction
} from './imported-twin';

/**
 * How many `test/combination-matrix.full-<n>.test.ts` files the K10 full
 * campaign is spread over. One file ran 250-400 s on a hosted runner, longer
 * than any other root test file and so the floor under a CI unit shard; as
 * parts, Vitest workers and shards run it side by side.
 * `test/combination-matrix.test.ts` checks that exactly these files exist.
 */
export const CAMPAIGN_PARTS = 4;

/**
 * K10 full campaign, part `index` of {@link CAMPAIGN_PARTS}: every generated
 * cell the CI slice does not run, against `combination-matrix.full.ledger.json`,
 * and the imported-twin R-slice against
 * `combination-matrix.imported-twin.full.ledger.json`. Each part takes every
 * `CAMPAIGN_PARTS`-th cell of both. Deliberately outside
 * test/unit-ci-files.json; the parts run in the full root suite
 * (`pnpm test:unit:full`) and with
 * `pnpm exec vitest run test/combination-matrix.full-`.
 * `K10_RECORD=1` rewrites the ledgers; see combination-matrix-suite.ts.
 */
export function defineCampaignPart(index: number): void {
  const part = { index, total: CAMPAIGN_PARTS };
  defineLedgerSuite(
    `K10 combination matrix: full campaign (part ${index}/${CAMPAIGN_PARTS})`,
    new URL('../combination-matrix.full.ledger.json', import.meta.url),
    campaignCells(),
    undefined,
    { part }
  );
  defineLedgerSuite(
    `K10 imported twin: R-slice campaign (part ${index}/${CAMPAIGN_PARTS})`,
    new URL(
      '../combination-matrix.imported-twin.full.ledger.json',
      import.meta.url
    ),
    twinCampaignCells(),
    { run: runTwinCell, reproduction: twinReproduction },
    { part }
  );
}
