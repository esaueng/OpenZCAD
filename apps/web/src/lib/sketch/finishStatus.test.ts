import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  currentSketchRefusal,
  sketchFinishStatus,
  type SketchEditRefusalRecord
} from './finishStatus';

const REASON =
  'Sweep: the 15 mm round no longer fits the shorter 28 mm path segment.';

const refused: SketchEditRefusalRecord = {
  generation: 3,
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
    expect(at({ document: { ...document, projectId: 'other' } })).toBe(null);
    expect(at({ document: undefined })).toBe(null);
    expect(currentSketchRefusal(null, finishing)).toBe(null);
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

  it('waits for sketch edits still rebuilding before it decides', () => {
    const wait = finish.indexOf('sketchEditsInFlightRef.current.size > 0');
    expect(wait).toBeGreaterThan(-1);
    expect(wait).toBeLessThan(finish.indexOf('const starting ='));
    expect(
      between(
        'function commitSketchEdit(',
        'async function runSketchEditCommit('
      )
    ).toMatch(/inFlight\.add\(settled\)/);
  });

  it('takes its status from the refused edit to the sketch being finished', () => {
    expect(finish).toMatch(/sketchFinishStatus\(/);
    expect(finish).toMatch(
      /currentSketchRefusal\(sketchEditRefusalRef\.current, \{\s*generation,\s*sketchId,/
    );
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
    expect(commit).toMatch(
      /error instanceof FeatureBuildError\) \{\s*sketchEditRefusalRef\.current = \{\s*generation,\s*sketchId,\s*projectId: base\.projectId,\s*version: base\.version,\s*message: error\.message/
    );
    // A History reorder or feature edit refused while a sketch is open is
    // not this sketch's edit (review of #2934).
    expect(
      between('function recordHistoryFailure(', 'const validatedFeature =')
    ).not.toMatch(/sketchEditRefusalRef/);
    expect(app.match(/sketchEditRefusalRef\.current = \{/g)).toHaveLength(1);
  });
});
