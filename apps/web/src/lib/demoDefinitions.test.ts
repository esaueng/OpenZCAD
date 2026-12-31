import { describe, expect, it } from 'vitest';
import { copyBaseName, DEMO_DEFINITIONS } from './demoDefinitions';
import scissors from './demoModels/scissors.json';

describe('copyBaseName', () => {
  it('drops the sample prefix from a copy of a sample', () => {
    const bracket = DEMO_DEFINITIONS[0]!;
    expect(copyBaseName(bracket.projectId, bracket.name)).toBe(
      'Mounting Bracket'
    );
  });

  it('keeps a user project’s name as typed, prefix and all', () => {
    expect(copyBaseName('project_mine', 'Demo · My part')).toBe(
      'Demo · My part'
    );
  });
});

describe('demo cards', () => {
  it('gives every card three lines: its steps, or what it is assembled from', () => {
    for (const demo of DEMO_DEFINITIONS) {
      expect(demo.components ?? demo.revisions, demo.name).toHaveLength(3);
    }
  });

  it('names the parts the Scissors model holds', () => {
    const card = DEMO_DEFINITIONS.find((demo) => demo.components)!;
    const parts = scissors.assembly.components.map(({ name }) => name);
    expect(parts).toHaveLength(card.components!.length);
    card.components!.forEach((name, index) =>
      expect(parts[index]).toContain(name)
    );
  });
});
