// Serve spikes/mls and run the stage (c) matrix in Playwright Chromium and
// WebKit, one page at a time. From the repository root, after build.sh:
//   node spikes/mls/mls-rs-pq/web/run-browsers.mjs [--pkg mls-rs-pq] [--browsers chromium,webkit]
// Safari/WKWebView is not covered here: it needs macOS (open
// <server>/mls-rs-pq/web/?auto=1 in Safari; the page POSTs its results).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { chromium, webkit } from '@playwright/test';

const ROOT = new URL('../../', import.meta.url).pathname; // spikes/mls
const RESULTS = new URL('../../results/stage-c/', import.meta.url);
const args = process.argv.slice(2);
const opt = (name, def) => (args.includes(name) ? args[args.indexOf(name) + 1] : def);
const PKG = opt('--pkg', 'mls-rs-pq');
const BROWSERS = opt('--browsers', 'chromium,webkit').split(',');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };

const server = createServer(async (req, res) => {
  const path = normalize(join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!path.startsWith(ROOT)) return res.writeHead(403).end();
  try {
    const file = await readFile(path.endsWith('/') ? join(path, 'index.html') : path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/html' });
    res.end(file);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/mls-rs-pq/web/`;
await mkdir(RESULTS, { recursive: true });

let failed = 0;
for (const name of BROWSERS) {
  const type = { chromium, webkit }[name];
  const browser = await type.launch();
  const page = await browser.newPage();
  page.on('console', (m) => m.type() === 'error' && console.error(`[${name}] ${m.text()}`));
  await page.goto(url);
  const result = await page.evaluate((pkg) => window.runSpike({ pkg, sizes: [50] }), PKG);
  const version = await browser.version();
  await browser.close();
  const bad = result.results.filter((r) => !r.ok);
  failed += bad.length;
  for (const r of result.results) {
    console.log(`[${name}] ${r.ok ? 'PASS' : 'FAIL'} ${r.id} (${r.ms} ms)${r.ok ? '' : '\n  ' + r.problems.join('\n  ')}`);
  }
  await writeFile(
    new URL(`browser-${name}-${PKG}.json`, RESULTS),
    JSON.stringify({ browser: name, version, ...result, passed: result.results.length - bad.length, failed: bad.map((r) => r.id) }, null, 2) + '\n'
  );
}
server.close();
process.exit(failed ? 1 : 0);
