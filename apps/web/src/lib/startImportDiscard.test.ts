import type { ProjectDocument } from '@openzcad/shared';
import { describe, expect, it } from 'vitest';
import { startImportFate } from './startImportDiscard';

const made = {
  projectId: 'p',
  name: 'part',
  featureOrder: [] as unknown[],
  derived: {}
} as unknown as ProjectDocument;
const failed = {
  projectId: 'p',
  outcome: { tone: 'error', message: 'too small' }
} as never;

describe('startImportFate', () => {
  it('discards the project only when its import failed and it is untouched', () => {
    expect(startImportFate(made, made, failed)).toBe('discard');
    // A rebuild of the empty model is not an edit.
    expect(
      startImportFate(made, { ...made, derived: {} as never }, failed)
    ).toBe('discard');
  });

  it('waits for the run', () => {
    expect(startImportFate(made, made, null)).toBe('wait');
    expect(startImportFate(made, made, { projectId: 'p' } as never)).toBe(
      'wait'
    );
  });

  it('keeps anything the user or the import put in it', () => {
    expect(startImportFate(made, { ...made, name: 'Bolt' }, failed)).toBe(
      'keep'
    );
    expect(
      startImportFate(made, { ...made, featureOrder: ['f'] as never }, failed)
    ).toBe('keep');
    expect(startImportFate(made, null, failed)).toBe('keep');
    for (const tone of ['ok', 'cancelled', 'warning'])
      expect(
        startImportFate(made, made, {
          projectId: 'p',
          outcome: { tone, message: '' }
        } as never)
      ).toBe('keep');
  });
});
