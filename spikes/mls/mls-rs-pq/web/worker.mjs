import { createHooks, installWindowShim, summarize } from '../../harness/hooks.mjs';
import { cases as matrix, SIZE_CASES, runCase } from '../suite.mjs';

installWindowShim();

self.onmessage = async ({ data: { pkg = 'mls-rs-pq', sizes = [50] } }) => {
  try {
    const t0 = performance.now();
    const mod = await import(`../../pkg/${pkg}/openzcad_mls_spike_pq.js`);
    await mod.default();
    const loadMs = +(performance.now() - t0).toFixed(1);
    await new Promise((resolve) => {
      const req = indexedDB.deleteDatabase('openzcad-mls-spike');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
    const cases = [...matrix(pkg), ...SIZE_CASES.filter((c) => sizes.includes(c.leaves))];
    const results = [];
    for (const c of cases) {
      const r = await runCase(mod, c, createHooks);
      results.push({ ...r, summary: r.report ? summarize(r.report) : null });
      self.postMessage({ progress: `${r.ok ? 'PASS' : 'FAIL'} ${c.id} (${r.ms} ms)` });
    }
    self.postMessage({ host: navigator.userAgent, pkg, loadMs, results });
  } catch (error) {
    self.postMessage({ error: String(error?.stack ?? error) });
  }
};
