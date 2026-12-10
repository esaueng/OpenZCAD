import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A refusal is the source's to say (StatusEntry.refusal), never read from
 * the words (re-check of #2546): a saved view named "No Change" posted
 * "No Change." and stayed as a refusal, while refusals led by a name ("Lug
 * is already combined into …") lost the refusal look. Each refusing source
 * passes `refusal: true` with its message; these hold the families the
 * review named to it.
 */
const src = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(src, path), 'utf8');

/** The status call opened at `open`, arguments and all. */
function callFrom(source: string, open: number): string {
  let depth = 0;
  for (
    let index = source.indexOf('(', open);
    index < source.length;
    index += 1
  ) {
    const char = source[index];
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (depth === 0) return source.slice(open, index + 1);
  }
  return source.slice(open);
}

/**
 * The status call that says the message at `at`: the one whose arguments
 * hold it, or else the next one within a few lines (a message built first,
 * `const message = …; setStatus(message, …)`).
 */
function statusCallFor(source: string, at: number): string | null {
  const before = [...source.slice(0, at).matchAll(STATUS_CALL)].at(-1);
  if (before?.index !== undefined) {
    const call = callFrom(source, before.index);
    if (before.index + call.length > at) return call;
  }
  STATUS_CALL.lastIndex = at;
  const next = STATUS_CALL.exec(source);
  STATUS_CALL.lastIndex = 0;
  return next && next.index - at < 240 ? callFrom(source, next.index) : null;
}

// `openingStatus` is a sketch handler's status line, scoped to the sketch
// opening it began in (#2998).
const STATUS_CALL =
  /\b(?:setStatus|onStatus|openingStatus|status\.setStatus)\(/g;

const FAMILIES: Array<[string, string, string]> = [
  ['App.tsx', 'a consumed Boolean operand', 'is already combined into'],
  ['App.tsx', 'a reshaped blend edge', 'reshaped that edge, so it cannot'],
  ['App.tsx', 'an ambiguous blend edge', 'so it cannot be matched to one'],
  ['App.tsx', 'an in-place edit it cannot apply', 'could not be edited.`'],
  ['App.tsx', 'a constraint in conflict', 'was not added: it conflicts'],
  ['App.tsx', 'a constraint that could not apply', 'no change was applied.`'],
  [
    'App.tsx',
    'an assistant edit on a consumed body',
    "'Patch preview failed.'"
  ],
  ['App.tsx', 'a refused command (a reorder)', "'Command failed.'"],
  ['App.tsx', 'a refused transaction', "'Edit failed.'"],
  ['App.tsx', 'a face set Offset', 'These faces cannot be offset together.'],
  ['App.tsx', 'faces on two bodies', 'Faces on different bodies cannot'],
  ['App.tsx', 'a parameter left unchanged', 'was not changed.`'],
  ['App.tsx', 'a direct edit refused', 'name ? `${name}: ${shownMessage}`'],
  ['App.tsx', 'a refused carry', "if (carried && 'refusal' in carried) {"],
  ['App.tsx', 'a locked project', 'cannotSentence(action, reason)'],
  [
    'lib/assembly/gearMeshJoint.ts',
    'an unusable gear placement',
    'gearMeshErrorText('
  ],
  [
    'lib/assembly/gearCoupling.ts',
    'an unusable gear coupling',
    'gearMeshErrorText('
  ],
  ['lib/assembly/assembleWorkspace.ts', 'a joint refused', 'result.error'],
  [
    'hooks/useValidatedFeatureCommit.ts',
    'a validated feature refused',
    "'Operation was not applied.'"
  ],
  ['lib/stepImportRun.ts', 'a STEP import refused', 'status.setStatus(thrown'],
  [
    'lib/projectInsertRun.ts',
    'an insert refused',
    'was not inserted. ${refusal}'
  ],
  // Re-check of #2546, round 3.
  ['lib/sketch/edits.ts', 'a sketch planner refusal', 'outcome.reason'],
  ['lib/sketch/edits.ts', 'a sketch plan refused', 'plan.reason'],
  ['lib/sketch/edits.ts', 'a sketch value refused', 'steps.error'],
  ['App.tsx', 'an unmatched blend edge run', 'could not be matched to the'],
  ['App.tsx', 'an invalid Move transform', 'transform must be finite'],
  ['App.tsx', 'a constraint during a solve', 'the sketch is still solving'],
  [
    'App.tsx',
    'the saved-version export gate',
    'previewLiveOutputReason(output)'
  ],
  [
    'App.tsx',
    'a file refused before it was read',
    'function refuseImportOnCard'
  ],
  ['App.tsx', 'a project rename refused', 'Cannot rename this project'],
  ['App.tsx', 'a text over its budget', 'setStatus(textRefusal'],
  ['App.tsx', 'a snap a dimension cannot use', 'setStatus(snapRefusal'],
  ['lib/stepImportRun.ts', 'a STEP over its size', 'STEP import is limited to'],
  ['lib/stepImportRun.ts', 'storage blocked', 'LOCAL_STORAGE_BLOCKED_MESSAGE'],
  ['lib/stepImportRun.ts', 'no storage for it', 'storageUnavailableMessage('],
  [
    'lib/stepImportRun.ts',
    'the commit lock held',
    'VALIDATED_FEATURE_BUSY_STATUS'
  ],
  [
    'lib/projectInsertRun.ts',
    'an insert that failed',
    'Project insert failed.'
  ],
  // #2510: a re-pick that would drop or misplace a callout's fields.
  [
    'components/DrawingWorkspace.tsx',
    'a re-pick refused',
    'holeCallouts\n      );\n    if (refusal) {'
  ]
];

/**
 * Every status call whose words speak of refusing (the vocabulary below)
 * is marked, or is here with the reason it is not one. A new unmarked
 * refusal fails this sweep; so does an entry that no longer matches.
 */
const SWEPT = [
  'App.tsx',
  'lib/stepImportRun.ts',
  'lib/projectInsertRun.ts',
  'lib/sketch/edits.ts',
  'hooks/useValidatedFeatureCommit.ts',
  'lib/assembly/assembleWorkspace.ts',
  'lib/assembly/gearCoupling.ts',
  'lib/assembly/gearMeshJoint.ts',
  'lib/featureDeletionRun.ts',
  'lib/meshExportPackage.ts',
  'hooks/useMeasurementWorkbench.ts',
  'hooks/useInPlaceCommand.ts',
  'hooks/useDirectEditCommit.ts',
  'hooks/useRetakenRelease.ts'
];

const VOCABULARY =
  /refus|cannot|can['’]t|not (?:created|applied|changed|added|inserted|imported)|no change|is limited to/i;

const REVIEWED: ReadonlyArray<{ snippet: string; reason: string }> = [
  {
    snippet: 'canceled; no change was applied.',
    reason: 'the user cancelled: an outcome, not a refusal'
  },
  {
    snippet: 'you cancelled it.',
    reason: 'the user cancelled: an outcome, not a refusal'
  },
  {
    snippet: 'discardedRefusalMessage(',
    reason: 'the user discarded a parked refusal: an outcome'
  },
  {
    snippet: 'Discarded the failed',
    reason: 'the user discarded a parked refusal: an outcome'
  },
  {
    snippet: 'There is no refused rebuild to save',
    reason: 'an answer that there is nothing to save, not a refusal'
  },
  {
    snippet:
      "setStatus(errorMessage(error, 'That configuration cannot be built.'))",
    reason:
      'the mesh dialog’s background row refresh: nobody asked for it (re-check of #2546)'
  },
  {
    snippet: 'the model kept changing while it rebuilt',
    reason: 'superseded by the user’s own edits, as a validated run is'
  }
];

/** Source with comments blanked, offsets kept. */
function uncommented(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (comment) =>
    comment.replace(/[^\n]/g, ' ')
  );
}

/**
 * Every status call in `source`: `setStatus(…)`, `host.onStatus(…)`,
 * `openingStatus(…)`.
 */
function statusCalls(source: string): string[] {
  const calls: string[] = [];
  const opener =
    /(?<![\w$])(?:[A-Za-z_$][\w$]*\.)*(?:setStatus|onStatus|openingStatus)\(/g;
  for (const match of source.matchAll(opener)) {
    const call = callFrom(source, match.index);
    const args = call.slice(match[0].length, -1).trim();
    // A declaration's parameters, not a call.
    if (args === '' || /^[\w$]+\??\s*:\s/.test(args)) continue;
    calls.push(call.replace(/\s+/g, ' '));
  }
  return calls;
}

describe('refusals are marked at their source', () => {
  it.each(FAMILIES)('%s: %s', (file, _family, snippet) => {
    const source = read(file);
    let from = 0;
    let seen = 0;
    // Every call carrying the snippet, not just the first.
    for (;;) {
      const at = source.indexOf(snippet, from);
      if (at === -1) break;
      from = at + snippet.length;
      const lineStart = source.lastIndexOf('\n', at) + 1;
      if (/^\s*(?:\/\/|\*)/.test(source.slice(lineStart, at))) continue;
      const call = statusCallFor(source, at);
      if (call === null) continue;
      expect(call, `${file}: ${snippet}`).toMatch(/refusal: true/);
      seen += 1;
    }
    expect(seen, `${file}: ${snippet}`).toBeGreaterThan(0);
  });

  it('says the text outline budget’s refusal by its source', () => {
    expect(read('App.tsx')).toMatch(
      /statusRefusal=\{\s*textOutlineBudgetError\s*\?\s*true/
    );
  });

  it('reads no refusal from the words in the readout', () => {
    const readout = read('components/WorkspaceReadout.tsx');
    // The staying, the Why? and the close follow the flag alone; the
    // warnings counter's pattern is the one text test left.
    expect(readout).toMatch(
      /staysUntilClosed = !compactShell && statusRefusal/
    );
    expect(readout).not.toMatch(/REFUSAL_LEAD/);
    expect(readout.match(/REFUSAL_PATTERN\.test/g)).toHaveLength(1);
  });

  it('sweeps every status call that speaks of refusing', () => {
    const unexplained: string[] = [];
    const used = new Set<string>();
    for (const file of SWEPT) {
      for (const call of statusCalls(uncommented(read(file)))) {
        if (!VOCABULARY.test(call) || /refusal: true/.test(call)) continue;
        const reviewed = REVIEWED.find(({ snippet }) => call.includes(snippet));
        if (reviewed) used.add(reviewed.snippet);
        else unexplained.push(`${file}: ${call.slice(0, 160)}`);
      }
    }
    expect(unexplained).toEqual([]);
    // No stale entry: each still answers for a call.
    expect(
      REVIEWED.map(({ snippet }) => snippet).filter((s) => !used.has(s))
    ).toEqual([]);
  });
});

describe('only what the user asked for is a refusal', () => {
  const app = read('App.tsx');

  it('marks a refused command only on the paths the user drives', () => {
    // executeCommand's catch marks only when asked; the user's paths go
    // through requestCommand / requestTransaction, which hand the executors
    // to lib/userRequest (its own test holds that they pass asked = true).
    expect(app).toMatch(
      /function requestCommand\([\s\S]*?return askedCommand\(executeCommand, command, derived, permission\)/
    );
    expect(app).toMatch(
      /function requestTransaction\([\s\S]*?return askedTransaction\(\s*executeTransaction,\s*label,\s*commands,\s*derived,\s*permission\s*\)/
    );
    expect(app).toMatch(
      /errorMessage\(error, 'Command failed\.'\),\s*asked \? \{ refusal: true \} : undefined/
    );
    // A first import's automatic rename and the configuration runner (a
    // background row refresh among its callers) stay unmarked.
    expect(app).toMatch(
      /projectRenameDisabledReasonRef\.current === null\) \{\s*executeCommand\(/
    );
    expect(app).toMatch(/execute: \(single\) => executeCommand\(single\)/);
    // Every other use asks: calls and handed-on references alike (re-check
    // of #2546: PMI edits, reference dimensions and the motion study were
    // handed executeCommand itself). Object keys and comments aside, the
    // two definitions, the two wrappers, the automatic rename and the
    // configuration runner's two.
    const uses = [
      ...uncommented(app).matchAll(
        /(?<![\w.$])execute(?:Command|Transaction)\b(?!\s*:)/g
      )
    ];
    expect(uses.length).toBe(7);
  });
});
