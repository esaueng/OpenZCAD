// The stage (c) spike matrix, shared by the Node runner (run-node.mjs) and
// the browser worker (web/worker.mjs). Each case calls one exported WASM
// function and states what its report must show.

export const PROJECT_ID = '0f7c6a52-3d1e-4b8a-9f3e-6c2d1b0a9e87';
export const CLASSICAL = 0x0002;
export const PQ = 0xf002;
const ROUNDS = 12;

const names = (report) => report.steps.map((s) => s.name);
const failed = (report) => report.steps.filter((s) => !s.ok);
const step = (report, name) => report.steps.find((s) => s.name === name);

/** Every step passed; optionally exactly these step names in order. */
function allPass(expectedNames) {
  return (report) => {
    const problems = failed(report).map((s) => `${s.name}: ${s.detail}`);
    if (expectedNames) {
      const got = names(report).join(' | ');
      const want = expectedNames.join(' | ');
      if (got !== want) problems.push(`steps differ:\n  got  ${got}\n  want ${want}`);
    }
    return problems;
  };
}

const MAIN = [
  'create + add A2 via Welcome',
  'add B1 with editor role',
  'Update proposal by B1, committed by A1',
  'timed path-only commits',
  'timed Welcome joins',
  'policy: editor Add rejected',
  'policy: uncertified external commit rejected',
  'conflicting commits, loser rebases',
  'state persisted, reloaded, commits again',
  'external-commit rejoin of wiped A2',
  'remove A2',
  'B self-removal (SelfRemove)'
];
const MAIN_PQ_TIGHT = MAIN.map((n) =>
  n === 'Update proposal by B1, committed by A1'
    ? 'PQ policy: by-reference Update refused'
    : n
);
const REJOIN = [
  'rejoin: wiped sole member',
  'library: resumption PSK in an external Commit',
  'rejoin refused: revoked device with a fresh PSK',
  "rejoin refused: PSK older than the user's newest revocation",
  'rejoin accepted: unrevoked device, PSK inside the window',
  'rejoin refused: PSK outside the retention window',
  "rejoin refused: PSK from before the member's role change",
  'rejoin refused: removed member, PSK from before removal'
];

/** A ReInit case. `stock` / `patched`: the expected outcome with mls-rs as
 * released and with the spike's one-line patch to its ReInit check
 * ('joins': every remaining device ends in the PQ group; 'NotASubgroup': the
 * owner cannot create it). */
function reinit(id, leaves, remove, omit, offline, stock, patched, note) {
  return (pkg) => {
    const outcome = pkg.includes('patched') ? patched : stock;
    return {
      id,
      group: 'reinit',
      note,
      run: (mod, hooks) =>
        mod.run_reinit_scenario(PROJECT_ID, hooks, leaves, remove, omit, offline, true, false),
      expect: (report) => {
        const create = step(report, 'owner creates the PQ group from the reinit');
        if (!create) return [`no create step: ${JSON.stringify(report.steps)}`];
        if (outcome === 'NotASubgroup') {
          return !create.ok && create.detail.includes('NotASubgroup')
            ? []
            : [`expected NotASubgroup, got ${create.ok ? 'success' : create.detail}`];
        }
        const problems = failed(report).map((s) => `${s.name}: ${s.detail}`);
        if (!step(report, 'PQ group agreement')?.ok) problems.push('no PQ agreement');
        return problems;
      }
    };
  };
}

/** The fresh-group fallback (no reinit PSK): every sparse layout joins;
 * an incomplete roster is refused by the members' own check. */
function fresh(id, leaves, remove, omit, offline, outcome, note) {
  return () => ({
    id,
    group: 'reinit-fresh',
    note,
    run: (mod, hooks) =>
      mod.run_reinit_scenario(PROJECT_ID, hooks, leaves, remove, omit, offline, true, true),
    expect: (report) => {
      const problems = failed(report).map((s) => `${s.name}: ${s.detail}`);
      const joinStep = step(report, 'members check the fresh group against the ReInit and join');
      if (!joinStep) problems.push('no join step');
      if (outcome === 'joins' && !step(report, 'PQ group agreement')?.ok) problems.push('no PQ agreement');
      if (outcome === 'refused' && !/every member refused/.test(joinStep?.detail ?? '')) problems.push('incomplete roster not refused');
      return problems;
    }
  });
}

const J = 'joins';
const N = 'NotASubgroup';
const REINIT = [
  reinit('reinit-dense-4', 4, '', '', 3, J, J, '4 leaves, no blank leaf'),
  reinit('reinit-blank-right-5', 5, '4', '', 3, J, J, '5 leaves, rightmost removed: trailing blank trimmed'),
  reinit('reinit-blank-middle-5', 5, '2', '', 3, N, J, '5 leaves, a middle leaf removed'),
  reinit('reinit-blank-middle-6', 6, '2', '', 3, N, J, '6 leaves, a middle leaf removed'),
  reinit('reinit-blanks-9', 9, '2,5,7', '', 3, N, J, '9 leaves, three removed'),
  reinit('reinit-blank-right-and-middle-6', 6, '2,5', '', 3, N, J, '6 leaves, a middle and the rightmost removed'),
  reinit('reinit-omit-5', 5, '', '4', 3, N, N, 'one KeyPackage left out (dense old tree)'),
  reinit('reinit-omit-sparse-6', 6, '2', '5', 3, N, N, 'a middle leaf removed and a KeyPackage left out'),
  fresh('fresh-blank-middle-5', 5, '2', '', 3, 'joins', 'fallback: a middle leaf removed'),
  fresh('fresh-blanks-9', 9, '2,5,7', '', 3, 'joins', 'fallback: three removed'),
  fresh('fresh-omit-sparse-6', 6, '2', '5', 3, 'refused', 'fallback: a KeyPackage left out')
];

export const cases = (pkg) => [
  {
    id: 'conformance',
    group: 'provider',
    run: (mod) => mod.run_conformance(),
    expect: allPass()
  },
  ...[
    [CLASSICAL, false],
    [CLASSICAL, true],
    [PQ, false],
    [PQ, true]
  ].flatMap(([suite, tight]) => {
    const tag = `${suite === PQ ? 'pq' : 'classical'}${tight ? '-tightened' : ''}`;
    return [
      {
        id: `main-${tag}`,
        group: 'scenario',
        run: (mod, hooks) => mod.run_scenario(PROJECT_ID, hooks, ROUNDS, suite, tight),
        expect: (report) => [
          ...(report.cipher_suite === suite ? [] : [`suite ${report.cipher_suite}`]),
          ...allPass(suite === PQ && tight ? MAIN_PQ_TIGHT : MAIN)(report)
        ]
      },
      {
        id: `rejoin-${tag}`,
        group: 'scenario',
        run: (mod, hooks) => mod.run_rejoin_scenario(PROJECT_ID, hooks, suite, tight),
        expect: allPass(REJOIN)
      }
    ];
  }),
  ...REINIT.map((make) => make(pkg)),
  {
    id: 'key-packages',
    group: 'key-packages',
    run: (mod, hooks) => mod.run_key_package_scenario(PROJECT_ID, hooks),
    expect: allPass()
  },
  ...[
    [PQ, 'pq'],
    [CLASSICAL, 'classical']
  ].map(([suite, tag]) => ({
    id: `policy-${tag}`,
    group: 'policy',
    run: (mod, hooks) => mod.run_pq_policy_scenario(PROJECT_ID, hooks, suite),
    expect: allPass()
  }))
];

/** Message sizes; heavier, so the browsers run only the member cap.
 * `cert`: leaf-certification bytes (0 = by suite: 73 classical, 3382 PQ v3).
 * `tree`: Welcome and GroupInfo carry the ratchet tree (production does). */
export const SIZE_CASES = [
  [PQ, 16, 0, true, ''],
  [PQ, 50, 0, true, ''],
  [CLASSICAL, 50, 0, true, ''],
  [PQ, 50, 73, true, '-v2cert'],
  [PQ, 50, 0, false, '-notree'],
  [PQ, 50, 73, false, '-v2cert-notree'],
  [PQ, 100, 0, true, ''],
  [PQ, 100, 73, false, '-v2cert-notree'],
  [CLASSICAL, 100, 0, true, '']
].map(([suite, leaves, cert, tree, tag]) => ({
  id: `sizes-${suite === PQ ? 'pq' : 'classical'}-${leaves}${tag}`,
  group: 'sizes',
  leaves,
  run: (mod, hooks) => mod.run_size_scenario(PROJECT_ID, hooks, leaves, suite, cert, tree),
  expect: allPass()
}));

export async function runCase(mod, c, createHooks) {
  const { hooks } = createHooks();
  const t0 = performance.now();
  let report;
  try {
    report = JSON.parse(await c.run(mod, hooks));
  } catch (error) {
    return { id: c.id, ok: false, problems: [String(error?.stack ?? error)] };
  }
  const problems = c.expect(report);
  return {
    id: c.id,
    group: c.group,
    note: c.note,
    ok: problems.length === 0,
    problems,
    ms: +(performance.now() - t0).toFixed(1),
    report
  };
}
