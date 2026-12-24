import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FeatureId } from '@openzcad/shared';
import { FeatureBuildError } from '../featureValidation';
import {
  commitSolvedSketchEdit,
  currentSketchRefusal,
  SketchRebuildError,
  sketchEditFailureBadge,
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

describe('sketchEditFailureBadge (#2160)', () => {
  it('marks a solver failure as Solve failed', () => {
    expect(
      sketchEditFailureBadge(new Error('Constraint solver did not converge.'))
    ).toEqual({ label: 'Solve failed', tone: 'warn' });
    expect(sketchEditFailureBadge('worker crashed')).toEqual({
      label: 'Solve failed',
      tone: 'warn'
    });
  });

  it('keeps the committed badge when a dependent feature rejects the solved edit', () => {
    // The capsule's R3 -> R4 edit solves, then the concentric bore cut
    // refuses the rebuild: the sketch's constraint status is unchanged.
    const refusal = new FeatureBuildError(
      'Mounting bore through cut: the cut no longer meets the pad. The sketch edit was not saved.',
      'feat_cut' as FeatureId,
      'Mounting bore through cut'
    );
    expect(sketchEditFailureBadge(refusal)).toBeUndefined();
  });
});

describe('commitSolvedSketchEdit (#3193)', () => {
  it('keeps the badge and reports a rebuild failure when the commit rejects after a converged solve', async () => {
    const failure = await commitSolvedSketchEdit(
      Promise.reject(new Error('Geometry worker crashed.'))
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SketchRebuildError);
    expect(sketchEditFailureBadge(failure)).toBeUndefined();
    expect((failure as Error).message).toBe(
      'The sketch solved, but the model could not rebuild, so the edit was not saved: Geometry worker crashed.'
    );
    expect((failure as Error).message).not.toMatch(/solve failed/i);
    expect((failure as Error).cause).toBeInstanceOf(Error);
  });

  it('reports a non-Error rejection as a rebuild failure too', async () => {
    const failure = await commitSolvedSketchEdit(
      // A worker can post a bare string; the wrapper must still classify it.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      Promise.reject('worker gone')
    ).catch((error: unknown) => error);
    expect(sketchEditFailureBadge(failure)).toBeUndefined();
    expect((failure as Error).message).toMatch(/could not rebuild/);
  });

  it('passes a dependent feature refusal through unchanged (#2160)', async () => {
    const refusal = new FeatureBuildError(
      'Mounting bore through cut: the cut no longer meets the pad. The sketch edit was not saved.',
      'feat_cut' as FeatureId,
      'Mounting bore through cut'
    );
    await expect(commitSolvedSketchEdit(Promise.reject(refusal))).rejects.toBe(
      refusal
    );
  });

  it('resolves with the commit result', async () => {
    await expect(commitSolvedSketchEdit(Promise.resolve(true))).resolves.toBe(
      true
    );
  });

  it('still marks a solver failure as Solve failed', () => {
    expect(
      sketchEditFailureBadge(new Error('Constraint solver did not converge.'))
    ).toEqual({ label: 'Solve failed', tone: 'warn' });
  });
});

describe('Finish sketch wiring (#2471)', () => {
  const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');
  const between = (from: string, to: string) =>
    app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
  const finish = between(
    'async function finishSketchSession(',
    'function startLineLengthDimension('
  );

  it('waits for sketch edits still solving or rebuilding before it decides', () => {
    const wait = finish.indexOf('await sketchOpeningWork.settle(asked.entry);');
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
    // #2998: the wait, and the status line saying so, are this opening's
    // alone; `openingWork.test.ts` covers the wait itself (no deadline,
    // counted solves, other openings ignored).
    expect(finish).toMatch(
      /if \(sketchOpeningWork\.busy\(asked\.entry\)\) \{\s*setStatus\('Finishing the sketch once its last edit settles…'/
    );
    expect(app).not.toMatch(/sketchSolvingCountRef|sketchEditsInFlightRef/);
    // The leave-sketch reset clears only what the bar shows (re-check of
    // #2934).
    expect(app).toMatch(
      /setSketchSolveStatus\(null\);\s*(?:\/\/[^\n]*\n\s*)+setSketchSolvingState\(false\);/
    );
    expect(app).toMatch(
      /trackSketchEdit\(geometry\.solveSketch\(\.\.\.args\), opening\)/
    );
  });

  it('counts each solve in the opening it started in (#2998)', () => {
    // Every solve notes its opening before it starts and ends in the same
    // one, so another sketch's Finish neither waits for it nor clears it.
    const starts = app.match(
      /const \[opening, openingStatus\] = beginSketchSolve\(\);/g
    );
    expect(starts).toHaveLength(11);
    expect(between('function beginSketchSolve(', 'as const;')).toMatch(
      /const opening = sketchEntryRef\.current;\s*setSketchSolving\(true, opening\);\s*return \[opening, sketchOpeningStatus\(opening\)\]/
    );
    expect(app.match(/setSketchSolving\(true, /g)).toHaveLength(1);
    expect(app.match(/setSketchSolving\(false, opening\)/g)).toHaveLength(11);
    expect(app).not.toMatch(/setSketchSolving\((?:true|false)\)/);
    // The modify-tool host and the fillet carry the opening they began in.
    expect(app).toMatch(
      /setBusy: \(busy\) => setSketchSolving\(busy, opening\)/
    );
    expect(app).toMatch(
      /sketchEditHost\(doc, sketchEntryRef\.current, clickPoint\)/
    );
    expect(app).toMatch(
      /commit: \(\.\.\.args\) => commitSketchEdit\(opening, \.\.\.args\)/
    );
    // A commit is tracked under, and its refusal dated to, its caller's
    // opening.
    expect(
      between(
        'function commitSketchEdit(',
        'async function runSketchEditCommit('
      )
    ).toMatch(/\),\s*opening\s*\);/);
  });

  it('lets a result from an opening the user left neither save nor speak', () => {
    // Review of #2998: Finish no longer waits for another opening's work,
    // so its late result must not land in a later opening (this sketch
    // opened again) or replace that opening's Finish status.
    const commit = between(
      'async function runSketchEditCommit(',
      'function applySketchHistoryEdit('
    );
    const left = /if \(sketchEntryRef\.current !== opening\) return false;/g;
    const checks = [...commit.matchAll(left)].map((match) => match.index);
    expect(checks).toHaveLength(2);
    expect(checks[0]).toBeLessThan(commit.indexOf('await import('));
    expect(checks[1]).toBeGreaterThan(commit.indexOf('await checkSketchEdit('));
    expect(checks[1]).toBeLessThan(commit.indexOf('sketchEditRaceRefusal('));
    expect(app).toMatch(
      /openingScoped\(\(\) => sketchEntryRef\.current, opening, setStatus\)/
    );
    // Every solving handler speaks through its opening's status line.
    const handlers = [
      ...app.matchAll(
        /const \[opening, openingStatus\] = beginSketchSolve\(\);/g
      )
    ].map((match) => match.index);
    expect(handlers).toHaveLength(11);
    for (const start of handlers) {
      const body = app.slice(
        start,
        app.indexOf('setSketchSolving(false, opening)', start)
      );
      expect(body).not.toMatch(/\bsetStatus\(/);
    }
    expect(app).toMatch(/setStatus: sketchOpeningStatus\(opening\),/);
    // Re-check of #2998: a relation's or dimension's result for an earlier
    // opening is dropped before it can report a refusal, a rejected solve
    // paints no badge on a sketch opened since, and a clipboard key acts
    // only in the opening it was pressed in.
    for (const from of [
      'async function applySketchRelation(',
      'async function handleCommitSketchDimension('
    ]) {
      expect(between(from, 'reportSketchConstraintRefusal(')).toMatch(
        /liveSession\.session\.sketchId !== sketchId \|\|\s*(?:\/\/[^\n]*\n\s*)*sketchEntryRef\.current !== opening\s*\) \{/
      );
    }
    for (const from of [
      'async function handleCommitSketchDimension(',
      'async function handleSolveSketch('
    ]) {
      const handler = between(from, 'finally {');
      const failure = handler.slice(handler.lastIndexOf('catch (error) {'));
      expect(failure).toMatch(
        /^catch \(error\) \{[^}]*\}?\s*(?:\/\/[^\n]*\n\s*)*(?:const badge = sketchEditFailureBadge\(error\);\s*)?if \(sketchEntryRef\.current === opening\) \{\s*(?:const badge = sketchEditFailureBadge\(error\);\s*)?if \(badge\) setSketchSolveStatus\(badge\);/
      );
      // #2160: a dependent feature's refusal is not a solve failure.
      expect(failure).not.toMatch(/Solve failed/);
      // #3193: neither is any other failure of the solved edit's commit.
      const body = handler.slice(0, handler.lastIndexOf('catch (error) {'));
      expect(body.match(/commitSketchEdit\(/g)).toHaveLength(1);
      expect(body).toMatch(
        /await commitSolvedSketchEdit\(\s*commitSketchEdit\(/
      );
      expect(failure).not.toMatch(
        /[^&] error instanceof Error\s*\? `Sketch solve failed/
      );
    }
    expect(app).not.toMatch(/setSketchSolveStatus\(\{ label: 'Solve failed'/);
    // Review of #2160: Solve paints its result only where the sketch keeps
    // it. Before the commit, only the unsolved and already-solved exits set
    // the badge, so a refused commit leaves the committed badge showing.
    const solve = between('async function handleSolveSketch(', 'catch (error)');
    const beforeCommit = solve.slice(
      0,
      solve.indexOf('await commitSolvedSketchEdit(')
    );
    expect(
      [...beforeCommit.matchAll(/setSketchSolveStatus\(([^)]*)\)/g)].map(
        (match) => match[1]
      )
    ).toEqual(['solved', 'solved']);
    expect(beforeCommit).toMatch(
      /if \(!outcome\.converged \|\| outcome\.rolledBack\) \{\s*setSketchSolveStatus\(solved\);/
    );
    expect(beforeCommit).toMatch(
      /if \(commands\.length === 0\) \{\s*setSketchSolveStatus\(solved\);/
    );
    expect(app).not.toMatch(
      /recordHistoryFailure\(error, base\);\s*setSketchSolveStatus\(\{ label: 'Solve failed'/
    );
    expect(
      between(
        'async function handleSketchClipboardKey(',
        'function handleDeleteSketchEntity('
      )
    ).toMatch(
      /const pressedIn = sketchEntryRef\.current;\s*const clipboard = await import\('\.\/lib\/sketch\/clipboard'\);\s*if \(sketchEntryRef\.current !== pressedIn\) return;/
    );
    // Solve's own guard drops a result for an earlier opening.
    expect(
      between('async function handleSolveSketch(', 'catch (error)')
    ).toMatch(
      /session\.session\.sketchId !== startedSketchId \|\|\s*(?:\/\/[^\n]*\n\s*)*sketchEntryRef\.current !== opening\s*\) \{/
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
    expect(before).toBeLessThan(
      finish.indexOf('await sketchOpeningWork.settle(asked.entry);')
    );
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

  it('counts the user’s presses in the viewport for a pending Finish', () => {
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
    expect(snapshot).toBeLessThan(
      finish.indexOf('await sketchOpeningWork.settle(asked.entry);')
    );
    const yieldTo = finish.indexOf(
      'if (!afterWait || startedSketchWork(atClick, afterWait)) return;'
    );
    expect(yieldTo).toBeGreaterThan(
      finish.indexOf('await sketchOpeningWork.settle(asked.entry);')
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
    // The opening, too, before any await (review of #2934): the one its
    // caller started in, never one entered since (#2998).
    const entry = commit.search(/const entry = opening;/);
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
    // Every sketch opening counts, even straight from another sketch,
    // and captures the history boundary before dispatching the event.
    const dispatch = between(
      'const dispatchInteraction = useCallback(',
      'const interactionRef = useRef(interaction);'
    );
    const opened = dispatch.search(
      /^\s*if \(event\.type === 'enter-sketch'\) \{\s*sketchEntryRef\.current \+= 1;\s*sketchHistoryBoundaryRef\.current = sketchHistoryBoundary\(\s*managerRef\.current\s*\);\s*\}$/m
    );
    expect(opened).toBeGreaterThan(-1);
    // The one dispatch, unconditional and after the capture.
    expect(dispatch.match(/dispatchInteractionEvent\(event\);/g)).toHaveLength(
      1
    );
    expect(
      dispatch.search(/^ {6}dispatchInteractionEvent\(event\);/m)
    ).toBeGreaterThan(opened);
  });
});
