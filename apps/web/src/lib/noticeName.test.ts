import { describe, expect, it } from 'vitest';
import { DEMO_DEFINITIONS, shownProjectName } from './demoDefinitions';
import { noticeName } from './noticeName';

describe('noticeName', () => {
  it('shortens a long name in the middle, keeping both ends', () => {
    const short = noticeName(
      'A very long project name for the assembly line fixture'
    );
    expect(short.length).toBeLessThanOrEqual(29);
    expect(short).toMatch(/^A very long.*…/);
    expect(short).toMatch(/fixture$/);
  });

  it('leaves an ordinary name alone and drops an example’s prefix', () => {
    expect(noticeName('Hinge')).toBe('Hinge');
    for (const { name } of DEMO_DEFINITIONS)
      expect(shownProjectName(name)).not.toContain('Demo ·');
    // A project of the user's own keeps the words they gave it.
    expect(shownProjectName('Demo · My part')).toBe('Demo · My part');
  });
});
