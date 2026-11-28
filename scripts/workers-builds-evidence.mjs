#!/usr/bin/env node
// Estimate the Workers Builds savings of the watch paths and the Preview
// trailer gate in scripts/workers-builds.mjs, from merged PRs' history.
//
// For each merged PR it reads the Cloudflare bot's "Preview Deployments by
// commit" table (one row per preview build), reconstructs each build's push
// as the diff from the previously built commit, and applies Cloudflare's
// watch-path rules to it: excludes first, then includes, build if any path
// remains; a push with 0 files, 3000+ files or 20+ commits always builds.
// The squash commit's production build is judged on its own diff.
//
// API cost: PR metadata and bot comments come from GraphQL search, 25 PRs a
// request; every diff is computed in a local blobless clone, so the REST
// budget is untouched. Results are cached per PR, so a stopped run resumes.
//
// Approximations: a push is the diff between consecutive built commits; a
// built commit missing from the clone (force-pushed away) counts as a build;
// minutes = builds x minutes-per-build, which --total-minutes calibrates
// from the dashboard's billed minutes for the same window.
//
// Setup (once): git clone --bare --filter=blob:none <repo url> repo.git
//   git -C repo.git fetch origin '+refs/pull/*/head:refs/pull/*/head'
// Usage: node scripts/workers-builds-evidence.mjs --clone repo.git
//   [--since 2026-10-29] [--until 2026-11-28] [--repo esaueng/OpenZCAD]
//   [--total-minutes 8168 | --minutes-per-build 2] [--cache cache.json]
//   [--json results.json]

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { BUILD_WATCH_PATHS, pushTriggersBuild as wouldBuild } from './workers-builds.mjs';

const run = promisify(execFile);

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, a, i, all) => {
    if (a.startsWith('--')) pairs.push([a.slice(2), all[i + 1]]);
    return pairs;
  }, []),
);
const REPO = args.repo ?? 'esaueng/OpenZCAD';
const CLONE = args.clone;
if (!CLONE || !existsSync(CLONE)) {
  console.error('--clone <bare clone with refs/pull/*/head> is required; see the header.');
  process.exit(2);
}
const today = new Date();
const UNTIL = args.until ?? today.toISOString().slice(0, 10);
const SINCE = args.since ?? new Date(today - 30 * 864e5).toISOString().slice(0, 10);
const CACHE = args.cache ?? `${CLONE.replace(/\/$/, '')}.evidence-cache.json`;
const BOT = /cloudflare/i;
const CLOUDFLARE_APP_ID = 85455; // cloudflare-workers-and-pages
const [OWNER, NAME] = REPO.split('/');

const mustBuild = (files) => files.some((path) => MUST_BUILD.some((re) => re.test(path)));

// Paths that must keep triggering a build; test/workers-builds.test.ts holds
// the authoritative list. Reported here so a rules edit shows its cost too.
const MUST_BUILD = [
  /^apps\/web\/(?!.*\.(test|spec)\.tsx?$)/,
  /^packages\/[^/]+\/(?!.*\.(test|spec)\.tsx?$)/,
  /^scripts\//,
  /^(package\.json|pnpm-lock\.yaml|remus-checksums\.json)$/,
  /^wrangler[^/]*\.jsonc$/
];

async function git(...gitArgs) {
  const { stdout } = await run('git', ['-C', CLONE, ...gitArgs], { maxBuffer: 64 << 20 });
  return stdout.trim();
}
const lines = (s) => (s ? s.split('\n') : []);

async function resolve(sha) {
  try {
    return await git('rev-parse', '--verify', '--quiet', `${sha}^{commit}`);
  } catch {
    return null;
  }
}

async function pushDiff(base, head) {
  const files = lines(await git('diff', '--name-only', `${base}...${head}`));
  const commits = Number(await git('rev-list', '--count', `${base}..${head}`));
  return { files, commits };
}

// ---- GitHub: merged PRs with their Cloudflare preview table, via GraphQL.

const QUERY = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 25, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number title mergeCommit { oid }
      comments(first: 30) { nodes { author { login } body } }
    } }
  }
}`;

async function graphql(q, after) {
  const fields = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=${q}`];
  if (after) fields.push('-f', `after=${after}`);
  for (let attempt = 0; ; attempt++) {
    try {
      const { stdout } = await run('gh', fields, { maxBuffer: 64 << 20 });
      return JSON.parse(stdout).data.search;
    } catch (err) {
      if (attempt >= 3 || /rate limit/i.test(String(err.stderr))) throw err;
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
    }
  }
}

// Fallback for PRs without the per-build table (older legacy comments name
// only the latest commit): the commits on the PR that carry a Workers Builds
// check run. Builds of commits later force-pushed away are not visible.
async function builtCommits(numbers) {
  const parts = numbers.map((n) => `p${n}: pullRequest(number: ${n}) {
    commits(last: 60) { nodes { commit { oid
      checkSuites(first: 1, filterBy: { appId: ${CLOUDFLARE_APP_ID} }) {
        nodes { checkRuns(first: 3) { nodes { name } } } } } } } }`);
  const query = `query { repository(owner: "${OWNER}", name: "${NAME}") { ${parts.join('\n')} } }`;
  const { stdout } = await run('gh', ['api', 'graphql', '-f', `query=${query}`], { maxBuffer: 64 << 20 });
  const repo = JSON.parse(stdout).data.repository;
  return Object.fromEntries(numbers.map((n) => [n, repo[`p${n}`].commits.nodes
    .map(({ commit }) => ({
      oid: commit.oid,
      workers: commit.checkSuites.nodes.flatMap((s) => s.checkRuns.nodes.map((r) => r.name)),
    }))
    .filter((c) => c.workers.some((w) => w.startsWith('Workers Builds')))]));
}

// Search returns at most 1000 results, so walk the window a day at a time.
async function* mergedPRs() {
  for (let d = new Date(SINCE); d <= new Date(UNTIL); d = new Date(+d + 864e5)) {
    const day = d.toISOString().slice(0, 10);
    const q = `repo:${REPO} is:pr is:merged merged:${day}`;
    let after = null;
    do {
      const page = await graphql(q, after);
      for (const pr of page.nodes) if (pr.number) yield pr;
      after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (after);
    process.stderr.write(`  listed ${day}\n`);
  }
}

function previewShas(pr) {
  const bot = pr.comments.nodes.find(
    (c) => BOT.test(c.author?.login ?? '') && c.body.includes('Preview Deployments by commit'),
  );
  if (!bot) return [];
  // Rows are newest first; each row's third cell is the short commit SHA.
  return [...bot.body.matchAll(
    /<tr>\s*<td>[\s\S]*?<\/td>\s*<td>[\s\S]*?<\/td>\s*<td>([0-9a-f]{7,40})<\/td>/g,
  )].map((m) => m[1]).reverse();
}

async function analyse(pr, fallback) {
  const merge = pr.mergeCommit?.oid;
  const prodFiles = merge ? lines(await git('diff', '--name-only', `${merge}^`, merge)) : [];
  const table = previewShas(pr);
  const shas = table.length ? table : (fallback ?? []).map((c) => c.oid);
  const source = table.length ? 'table' : shas.length ? 'check-runs' : 'none';
  const pushes = [];
  let base = merge ? `${merge}^` : null;
  let first = true;
  for (const short of shas) {
    const sha = await resolve(short);
    if (!sha || !base) {
      pushes.push({ sha: short, files: [], commits: 0, build: true, unresolved: true });
      if (sha) base = sha;
      first = false;
      continue;
    }
    // The first push creates the branch: diff it from where it left main.
    const from = first ? await git('merge-base', base, sha) : base;
    const diff = await pushDiff(from, sha);
    pushes.push({ sha: short, ...diff, build: wouldBuild(diff.files, { commits: diff.commits }) });
    base = sha;
    first = false;
  }
  const violations = pushes.filter((p) => !p.build && mustBuild(p.files)).map((p) => p.sha);
  const productionBuild = wouldBuild(prodFiles);
  if (!productionBuild && mustBuild(prodFiles)) violations.push('production');
  return {
    number: pr.number,
    title: pr.title,
    source,
    previewBuilds: shas.length,
    previewBuildsAfter: pushes.filter((p) => p.build).length,
    productionBuild,
    // On demand: one preview at the final head, only if the PR builds at all.
    onDemandPreviews: shas.length && productionBuild ? 1 : 0,
    unresolved: pushes.filter((p) => p.unresolved).length,
    staleHead: pushes.length > 0 && !pushes.at(-1).build && pushes.some((p) => p.build),
    desktopOnly: prodFiles.length > 0 && prodFiles.every((f) => f.startsWith('apps/desktop/')),
    violations,
    skippedPushes: pushes.filter((p) => !p.build).map((p) => ({ sha: p.sha, files: p.files })),
  };
}

// ---- Run.

// Cached results depend on the rules, so a rules edit starts a fresh cache.
const RULES_KEY = JSON.stringify([BUILD_WATCH_PATHS, MUST_BUILD.map(String)]);
const stored = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : null;
const cache = stored?.rules === RULES_KEY ? stored.prs : {};
const results = [];
const pending = [];
async function flush() {
  const batch = pending.splice(0);
  if (!batch.length) return;
  const built = await builtCommits(batch.map((pr) => pr.number));
  for (const pr of batch) {
    cache[pr.number] = await analyse(pr, built[pr.number]);
    results.push(cache[pr.number]);
  }
}
try {
  for await (const pr of mergedPRs()) {
    if (cache[pr.number]) results.push(cache[pr.number]);
    else if (previewShas(pr).length) results.push((cache[pr.number] = await analyse(pr)));
    else if (pending.push(pr) >= 8) await flush();
  }
  await flush();
} finally {
  writeFileSync(CACHE, JSON.stringify({ rules: RULES_KEY, prs: cache }));
}

const sum = (k) => results.reduce((n, r) => n + Number(r[k]), 0);
const before = sum('previewBuilds') + results.length;
const watch = sum('previewBuildsAfter') + sum('productionBuild');
const onDemand = sum('onDemandPreviews') + sum('productionBuild');
const perBuild = args['total-minutes']
  ? Number(args['total-minutes']) / before
  : args['minutes-per-build'] ? Number(args['minutes-per-build']) : null;
const fmt = (b) => (perBuild ? `${b} builds ≈ ${Math.round(b * perBuild)} min` : `${b} builds`);
const pct = (b) => `${((100 * b) / before).toFixed(1)}%`;

console.log(`Repo ${REPO}, PRs merged ${SINCE}..${UNTIL}: ${results.length}`);
if (perBuild)
  console.log(`Minutes use ${perBuild.toFixed(2)} min/build (${args['total-minutes'] ? 'calibrated from --total-minutes' : 'given'}).`);
else console.log('No minutes given: pass --total-minutes (billed minutes for this window) to convert.');
console.log('');
console.log(`Today:                        ${fmt(before)}  (${sum('previewBuilds')} preview + ${results.length} production)`);
console.log(`Watch paths only:             ${fmt(watch)}  saves ${fmt(before - watch)} (${pct(before - watch)})`);
console.log(`Watch paths + on-demand (1x): ${fmt(onDemand)}  saves ${fmt(before - onDemand)} (${pct(before - onDemand)})`);
console.log('');
console.log(`PRs whose production build would skip: ${results.filter((r) => !r.productionBuild).length}`);
console.log(`  of which desktop-only:              ${results.filter((r) => r.desktopOnly).length}`);
console.log(`Preview pushes that would skip:        ${sum('previewBuilds') - sum('previewBuildsAfter')}`);
const by = (s) => results.filter((r) => r.source === s).length;
console.log(`Preview builds read from: bot table ${by('table')} PRs, check runs ${by('check-runs')} PRs, none found ${by('none')} PRs`);
console.log(`Built commits missing from the clone (counted as builds): ${sum('unresolved')}`);
const bad = results.filter((r) => r.violations.length);
console.log(`Rule violations (a must-build path skipped): ${bad.length}`);
for (const r of bad) console.log(`  #${r.number} ${r.violations.join(', ')}`);
const stale = results.filter((r) => r.staleHead);
console.log(`PRs whose final push would skip after earlier pushes built (preview lags head): ${stale.length}`);

if (args.json) writeFileSync(args.json, JSON.stringify(results, null, 2));
