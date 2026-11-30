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

const STATUS_CALL = /\b(?:setStatus|onStatus|status\.setStatus)\(/g;

const FAMILIES: Array<[string, string, string]> = [
  ['App.tsx', 'a consumed Boolean operand', 'is already combined into'],
  ['App.tsx', 'a reshaped blend edge', 'reshaped that edge, so it cannot'],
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
  ]
];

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
});
