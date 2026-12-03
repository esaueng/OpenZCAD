// Run the stage (c) spike matrix in Node. From the repository root:
//   node spikes/mls/mls-rs-pq/run-node.mjs [--pkg mls-rs-pq|mls-rs-pq-058] [--no-sizes]
// Writes spikes/mls/results/stage-c/node-<pkg>.json and exits non-zero when
// any case misses its expectation.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHooks, installWindowShim, summarize } from '../harness/hooks.mjs';
import { cases as matrix, SIZE_CASES, runCase } from './suite.mjs';

const args = process.argv.slice(2);
const pkgAt = args.indexOf('--pkg');
const PKG = pkgAt >= 0 ? args[pkgAt + 1] : 'mls-rs-pq';
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const base = new URL(`../pkg/${PKG}/`, import.meta.url);
const RESULTS = new URL('../results/stage-c/', import.meta.url);

installWindowShim();
const mod = await import(new URL('openzcad_mls_spike_pq.js', base).href);
await mod.default({ module_or_path: await readFile(new URL('openzcad_mls_spike_pq_bg.wasm', base)) });

const cases = [...matrix(PKG), ...(args.includes('--no-sizes') ? [] : SIZE_CASES)].filter(
  (c) => !only || c.id.startsWith(only)
);
const results = [];
for (const c of cases) {
  const r = await runCase(mod, c, createHooks);
  results.push(r);
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${c.id} (${r.ms} ms)${r.ok ? '' : '\n  ' + r.problems.join('\n  ')}`);
}
const out = {
  host: `node ${process.version}`,
  pkg: PKG,
  version: results.find((r) => r.report)?.report.version,
  passed: results.filter((r) => r.ok).length,
  failed: results.filter((r) => !r.ok).map((r) => r.id),
  results: results.map((r) => ({ ...r, summary: r.report ? summarize(r.report) : null }))
};
await mkdir(RESULTS, { recursive: true });
await writeFile(new URL(`node-${PKG}${only ? '-' + only : ''}.json`, RESULTS), JSON.stringify(out, null, 2) + '\n');
console.log(`${out.passed}/${results.length} passed`);
process.exit(out.failed.length ? 1 : 0);
