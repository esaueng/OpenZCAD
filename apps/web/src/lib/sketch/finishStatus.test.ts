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

  it('holds while the document is the one the refusal left, in its session', () => {
    expect(currentSketchRefusal(refused, 3, document)).toBe(refused);
  });

  it('drops a refusal a later saved edit, another session or project replaced', () => {
    expect(currentSketchRefusal(refused, 3, { ...document, version: 13 })).toBe(
      null
    );
    expect(currentSketchRefusal(refused, 4, document)).toBe(null);
    expect(
      currentSketchRefusal(refused, 3, { ...document, projectId: 'other' })
    ).toBe(null);
    expect(currentSketchRefusal(refused, 3, undefined)).toBe(null);
    expect(currentSketchRefusal(null, 3, document)).toBe(null);
  });
});

describe('Finish Sketch wiring (#2471)', () => {
  const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');
  const finish = app.slice(
    app.indexOf('async function finishSketchSession('),
    app.indexOf('function startLineLengthDimension(')
  );

  it('takes its status from the session’s refused edit', () => {
    expect(finish).toMatch(/sketchFinishStatus\(/);
    expect(finish).toMatch(
      /currentSketchRefusal\(\s*sketchEditRefusalRef\.current,\s*generation,/
    );
    expect(finish).toMatch(/finished\.refusal \? \{ refusal: true \}/);
    expect(finish).not.toMatch(/\$\{sketch\.name\} finished\./);
  });

  it('records a refused edit filed in History while a sketch is open', () => {
    const record = app.slice(
      app.indexOf('function recordHistoryFailure('),
      app.indexOf('const validatedFeature = useValidatedFeatureCommit(')
    );
    expect(record).toMatch(
      /interactionRef\.current\.mode === 'sketch'\) \{\s*sketchEditRefusalRef\.current = \{\s*generation: sketchSessionGenerationRef\.current,/
    );
    expect(record).toMatch(/message: error\.message/);
  });
});
