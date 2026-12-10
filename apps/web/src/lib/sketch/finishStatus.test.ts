import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  currentSketchRefusal,
  sketchEditOpening,
  sketchFinishStatus,
  startedSketchWork,
  type SketchEditRefusalRecord,
  type SketchWorkSnapshot
} from './finishStatus';

const REASON =
  'Sweep: the 15 mm round no longer fits the shorter 28 mm path segment.';

const refused: SketchEditRefusalRecord = {
  generation: 3,
  entry: 7,
  sketchId: 'sketch-10',
  projectId: 'project-1',
  version: 12,
  message: REASON
};

describe('sketchFinishStatus (#2471)', () => {
  it('reports a finished sketch when no edit was refused', () => {
    expect(sketchFinishStatus('Sketch 10', null)).toEqual({
      text: 'Sketch 10 finished.',
      refusal: false
    });
    expect(sketchFinishStatus(null, null)).toEqual({
      text: 'Sketch closed.',
      refusal: false
    });
  });

  it('reports the rolled-back edit with History’s reason, not a completion', () => {
    const status = sketchFinishStatus('Sketch 10', refused);
    expect(status).toEqual({
      text: `Sketch 10 closed · edit not saved: ${REASON}`,
      refusal: true
    });
    expect(status.text).not.toContain('finished');
  });

  it('ends the sentence once, and stays readable without a reason or name', () => {
    expect(
      sketchFinishStatus('Sketch 2', { ...refused, message: 'No fit ' }).text
    ).toBe('Sketch 2 closed · edit not saved: No fit.');
    expect(sketchFinishStatus(null, { ...refused, message: ' ' }).text).toBe(
      'Sketch closed · edit not saved.'
    );
  });
});

describe('currentSketchRefusal (#2471)', () => {
  const document = { projectId: 'project-1', version: 12 };
  const finishing: Parameters<typeof currentSketchRefusal>[1] = {
    generation: 3,
    entry: 7,
    sketchId: 'sketch-10',
    document
  };

  it('holds for the sketch it refused, in its session, on the model it left', () => {
    expect(currentSketchRefusal(refused, finishing)).toBe(refused);
  });

  it('drops a refusal a later save, another sketch, session or project replaced', () => {
    const at = (change: Partial<typeof finishing>) =>
      currentSketchRefusal(refused, { ...finishing, ...change });
    expect(at({ document: { ...document, version: 13 } })).toBe(null);
    // Another sketch opened from History keeps the session (review of #2934).
    expect(at({ sketchId: 'sketch-11' })).toBe(null);
    expect(at({ sketchId: null })).toBe(null);
    expect(at({ generation: 4 })).toBe(null);
    // Review of #2934: A refused, B opened, then A opened again keeps the
    // session and the version; the earlier opening's refusal is not this
    // opening's edit.
    expect(at({ entry: 9 })).toBe(null);
    expect(at({ document: { ...document, projectId: 'other' } })).toBe(null);
    expect(at({ document: undefined })).toBe(null);
    expect(currentSketchRefusal(null, finishing)).toBe(null);
  });
});

describe('startedSketchWork (review of #2934)', () => {
  const queue = Promise.resolve();
  const atClick: SketchWorkSnapshot = {
    tool: 'line',
    drawing: false,
    pendingConstraint: null,
    pendingEdit: null,
    keypad: null,
    drawQueue: queue,
    viewportPresses: 4
  };
  const now = (change: Partial<SketchWorkSnapshot>) =>
    startedSketchWork(atClick, { ...atClick, ...change });

  it('lets Finish close when nothing new was started', () => {
    expect(now({})).toBe(false);
  });

  it('cancels a pending Finish when the user starts work during the wait', () => {
    // Circle armed and its center placed while the rebuild settled.
    expect(now({ tool: 'circle' })).toBe(true);
    expect(now({ drawing: true })).toBe(true);
    expect(now({ pendingConstraint: { kind: 'distance', picks: [] } })).toBe(
      true
    );
    expect(now({ pendingEdit: { kind: 'fillet', picks: [] } })).toBe(true);
    expect(now({ keypad: { kind: 'sketch-dimension' } })).toBe(true);
    expect(now({ drawQueue: queue.then(() => undefined) })).toBe(true);
    // Re-check: a three-point circle underway at the click keeps its second
    // pick in the viewer; the press is what shows it.
    expect(now({ viewportPresses: 5 })).toBe(true);
    const armed = { kind: 'fillet', picks: ['line-1'] };
    expect(
      startedSketchWork(
        { ...atClick, pendingEdit: armed },
        { ...atClick, pendingEdit: { ...armed, picks: ['line-1', 'line-2'] } }
      )
    ).toBe(true);
  });

  it('does not count what a settling edit puts down on its own', () => {
    // A placed text or a re-picked projection returns to Select; a modify
    // tool re-arms empty; a value entry closes.
    expect(now({ tool: 'select' })).toBe(false);
    const armed = { kind: 'fillet', picks: ['line-1', 'line-2'] };
    expect(
      startedSketchWork(
        { ...atClick, pendingEdit: armed, keypad: { kind: 'value' } },
        { ...atClick, pendingEdit: { kind: 'fillet', picks: [] } }
      )
    ).toBe(false);
    expect(startedSketchWork({ ...atClick, pendingEdit: armed }, atClick)).toBe(
      false
    );
  });
});

describe('sketchEditOpening (re-check of #2934)', () => {
  it('is the current opening when nothing is solving', () => {
    expect(sketchEditOpening(7, null)).toBe(7);
  });

  it('is the opening a running solve began in, not one entered since', () => {
    // A edited (opening 3, solving), B opened (4), A reopened (5): the
    // refusal reaching the commit belongs to opening 3.
    expect(sketchEditOpening(5, 3)).toBe(3);
    expect(sketchEditOpening(5, 5)).toBe(5);
  });
});

describe('Finish Sketch wiring (#2471)', () => {
  const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');
  const between = (from: string, to: string) =>
    app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
  const finish = between(
    'async function finishSketchSession(',
    'function startLineLengthDimension('
  );

  it('waits for sketch edits still solving or rebuilding before it decides', () => {
    const wait = finish.indexOf('await settleSketchEdits();');
    expect(wait).toBeGreaterThan(-1);
    expect(wait).toBeLessThan(finish.indexOf('const starting ='));
    // Commits, the fillet's solve and a History Apply are tracked; a solve
    // before the commit holds Finish through the solving flag (re-check of
    // #2934).
    expect(
      between(
        'function commitSketchEdit(',
        'async function runSketchEditCommit('
      )
    ).toMatch(/trackSketchEdit\(\s*runSketchEditCommit\(/);
    const settle = between(
      'async function settleSketchEdits(',
      'async function runSketchEditCommit('
    );
    expect(settle).toMatch(
      /sketchEditsInFlightRef\.current\.size > 0 \|\|\s*sketchSolvingCountRef\.current > 0/
    );
    // No deadline: a long solve's refusal still reaches Finish (re-check of
    // #2934), and the wait is said on the status line.
    expect(settle).not.toMatch(/Date\.now\(\)|deadline/i);
    expect(finish).toMatch(
      /setStatus\('Finishing the sketch once its last edit settles…'/
    );
    // Counted, so an older solve ending does not clear a newer one; the
    // leave-sketch reset clears only what the bar shows (re-check of #2934).
    expect(app).toMatch(
      /sketchSolvingCountRef\.current = Math\.max\(\s*0,\s*sketchSolvingCountRef\.current \+ \(solving \? 1 : -1\)\s*\);/
    );
    expect(app).not.toMatch(/sketchSolvingCountRef\.current = 0/);
    expect(app).toMatch(
      /setSketchSolveStatus\(null\);\s*(?:\/\/[^\n]*\n\s*)+setSketchSolvingState\(false\);/
    );
    expect(app).toMatch(
      /trackSketchEdit\(geometry\.solveSketch\(\.\.\.args\)\)/
    );
  });

  it('closes only the opening it was asked for after the drawing queue too', () => {
    // Re-check of #2934: B opened and A reopened while inferred relations
    // settle must not let the earlier Finish close the reopened A.
    const queue = finish.indexOf('await queued;');
    expect(queue).toBeGreaterThan(-1);
    expect(finish.slice(queue)).toMatch(
      /sketchSessionGenerationRef\.current !== generation \|\|\s*(?:\/\/[^\n]*\n\s*)*sketchEntryRef\.current !== asked\.entry \|\|/
    );
  });

  it('closes only the sketch it was asked for once the wait ends', () => {
    // Another sketch opened from History during the wait stays open.
    const before = finish.indexOf('const asked = openSketchIdentity();');
    expect(before).toBeGreaterThan(-1);
    expect(before).toBeLessThan(finish.indexOf('await settleSketchEdits();'));
    expect(finish).toMatch(
      /settled\.generation !== asked\.generation \|\|\s*settled\.entry !== asked\.entry \|\|\s*settled\.plane !== asked\.plane \|\|\s*\(asked\.sketchId !== null && settled\.sketchId !== asked\.sketchId\)\s*\)\s*return;/
    );
  });

  it('lets only one Finish close an opening and publish its status', () => {
    // Review of #2934: two clicks while an edit rebuilds both resume before
    // the exit renders; the second must not overwrite the refusal.
    const claim = finish.indexOf(
      'if (sketchFinishClaimRef.current === asked.entry) return;'
    );
    expect(claim).toBeGreaterThan(finish.indexOf('await queued;'));
    expect(finish.slice(claim)).toMatch(
      /return;\s*sketchFinishClaimRef\.current = asked\.entry;/
    );
    expect(claim).toBeLessThan(
      finish.indexOf("dispatchInteraction({ type: 'exit-sketch' });")
    );
  });

  it('dates a solving edit to the opening its solve began in', () => {
    // Re-check of #2934: the spell's opening is noted when solving starts
    // and dropped once the last solve ends.
    expect(app).toMatch(
      /if \(solving && sketchSolvingCountRef\.current === 0\) \{\s*solvingSinceEntryRef\.current = sketchEntryRef\.current;\s*\}/
    );
    expect(app).toMatch(
      /if \(sketchSolvingCountRef\.current === 0\) \{\s*solvingSinceEntryRef\.current = null;\s*\}/
    );
    // Viewport presses are counted for the pending Finish.
    expect(app).toMatch(
      /event\.button === 0 && event\.target instanceof HTMLCanvasElement\) \{\s*viewportPressesRef\.current \+= 1;/
    );
    // Re-check: a press during the drawing-queue wait counts too.
    const queue = finish.indexOf('await queued;');
    const queuedPress = finish.indexOf(
      'viewportPressesRef.current !== afterWait.viewportPresses'
    );
    expect(queuedPress).toBeGreaterThan(queue);
    expect(queuedPress).toBeLessThan(
      finish.indexOf("dispatchInteraction({ type: 'exit-sketch' });")
    );
    expect(app).toMatch(/viewportPresses: viewportPressesRef\.current/);
  });

  it('notes the user’s work at the click and yields to work started in the wait', () => {
    // Review of #2934: a Circle center placed while the rebuild settles
    // keeps the sketch open.
    const snapshot = finish.indexOf('const atClick = sketchWorkSnapshot();');
    expect(snapshot).toBeGreaterThan(-1);
    expect(snapshot).toBeLessThan(finish.indexOf('await settleSketchEdits();'));
    const yieldTo = finish.indexOf(
      'if (!afterWait || startedSketchWork(atClick, afterWait)) return;'
    );
    expect(yieldTo).toBeGreaterThan(
      finish.indexOf('await settleSketchEdits();')
    );
    expect(yieldTo).toBeLessThan(finish.indexOf('await queued;'));
  });

  it('takes its status from the refused edit to the sketch being finished', () => {
    expect(finish).toMatch(/sketchFinishStatus\(/);
    expect(finish).toMatch(
      /currentSketchRefusal\(\s*sketchId\s*\?\s*\(sketchEditRefusalsRef\.current\.get\(sketchId\) \?\? null\)\s*:\s*null,\s*\{\s*generation,\s*entry: asked\.entry,\s*sketchId,/
    );
    expect(finish).toMatch(/sketchEditRefusalsRef\.current\.clear\(\);/);
    expect(finish).toMatch(/finished\.refusal \? \{ refusal: true \}/);
    expect(finish).not.toMatch(/\$\{sketch\.name\} finished\./);
  });

  it('records only a sketch edit’s own rebuild refusal, not every History failure', () => {
    const commit = between(
      'async function runSketchEditCommit(',
      'function applySketchHistoryEdit('
    );
    const captured = commit.indexOf(
      'const generation = sketchSessionGenerationRef.current;'
    );
    expect(captured).toBeGreaterThan(-1);
    expect(captured).toBeLessThan(commit.indexOf('await import('));
    // The opening, too, before any await (review of #2934).
    const entry = commit.search(
      /const entry = sketchEditOpening\(\s*sketchEntryRef\.current,\s*solvingSinceEntryRef\.current\s*\);/
    );
    expect(entry).toBeGreaterThan(-1);
    expect(entry).toBeLessThan(commit.indexOf('await import('));
    // An abandoned edit (a fillet cancelled mid-rebuild) is not reported.
    expect(commit).toMatch(
      /error instanceof FeatureBuildError &&\s*\(!validation \|\| validation\.isCurrent\(\)\)\s*\) \{\s*sketchEditRefusalsRef\.current\.set\(sketchId, \{\s*generation,\s*entry,\s*sketchId,\s*projectId: base\.projectId,\s*version: base\.version,\s*message: error\.message/
    );
    // The same sketch's History Apply, refused by its rebuild, is recorded
    // and still reaches the feature form (re-check of #2934).
    const historyEdit = between(
      'function applySketchHistoryEdit(',
      'async function handleUpdateSketchEntity('
    );
    expect(historyEdit).toMatch(
      /onFailure: \(message\) => \{\s*if \(base && sketchId\) \{\s*sketchEditRefusalsRef\.current\.set\(sketchId, \{\s*generation,\s*entry,\s*sketchId,/
    );
    expect(historyEdit).toMatch(/setFeatureFormError\(message\);/);
    expect(historyEdit).toMatch(
      /void trackSketchEdit\(\s*validatedFeature\.runTransaction\(/
    );
    // A History reorder or other feature edit refused while a sketch is
    // open is not this sketch's edit (review of #2934).
    expect(
      between('function recordHistoryFailure(', 'const validatedFeature =')
    ).not.toMatch(/sketchEditRefusals/);
    // Kept per sketch, so another sketch's refused Apply cannot replace the
    // open one's record (re-check of #2934).
    expect(
      app.match(/sketchEditRefusalsRef\.current\.set\(sketchId, /g)
    ).toHaveLength(2);
    // Every sketch opening counts, even straight from another sketch.
    expect(app).toMatch(
      /if \(event\.type === 'enter-sketch'\) sketchEntryRef\.current \+= 1;/
    );
  });
});
