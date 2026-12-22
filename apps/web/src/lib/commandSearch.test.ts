import { describe, expect, it } from 'vitest';
import {
  MAX_RECENT_COMMANDS,
  RECENT_COMMANDS_STORAGE_KEY,
  browseCommands,
  loadRecentCommands,
  rankedCommands,
  recordRecentCommand,
  tokenScore,
  type SearchableCommand
} from './commandSearch';

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value)
  };
}

const cmd = (
  id: string,
  label: string,
  extra: Partial<SearchableCommand> = {}
): SearchableCommand => ({ id, label, group: 'Tool', ...extra });

describe('command search', () => {
  it('discovers other workspaces only when searched, including recent tools', () => {
    const tool = cmd('fillet', 'Fillet', { modeHint: 'Switch to Build' });
    expect(browseCommands([tool], ['fillet'])).toEqual([]);
    expect(rankedCommands([tool], 'fillet')).toEqual([tool]);
  });
  it('scores a name prefix, a word start or initials, a substring, then a group', () => {
    const pattern = cmd('lp', 'Linear pattern');
    expect(tokenScore(pattern, 'lin')).toBe(4);
    expect(tokenScore(pattern, 'pat')).toBe(3);
    expect(tokenScore(pattern, 'lp')).toBe(3);
    expect(tokenScore(pattern, 'ear')).toBe(2);
    expect(tokenScore(pattern, 'to')).toBe(1);
    expect(tokenScore(pattern, 'x')).toBe(0);
    // One letter is never read as initials, nor a one-word name.
    expect(tokenScore(cmd('l', 'Linear pattern'), 'l')).toBe(4);
    expect(tokenScore(cmd('b', 'Box'), 'bo')).toBe(4);
    expect(tokenScore(cmd('b', 'Box'), 'bx')).toBe(0);
  });

  it('breaks score ties by the pick, then recency, then source order', () => {
    const commands = [
      cmd('a', 'Alpha one', { offPick: true }),
      cmd('b', 'Alpha two'),
      cmd('c', 'Alpha three')
    ];
    expect(rankedCommands(commands, 'alpha').map((c) => c.id)).toEqual([
      'b',
      'c',
      'a'
    ]);
    expect(rankedCommands(commands, 'alpha', ['c']).map((c) => c.id)).toEqual([
      'c',
      'b',
      'a'
    ]);
    // Score still wins over recency.
    expect(
      rankedCommands(commands, 'alpha tw', ['c']).map((c) => c.id)
    ).toEqual(['b']);
  });

  it('browses recent, then the commands that can run on the pick', () => {
    const commands = [
      cmd('box', 'Box', { offPick: true }),
      cmd('fillet', 'Fillet'),
      cmd('extrude', 'Extrude', { disabledReason: 'Select a region first' }),
      cmd('front', 'Front view')
    ];
    expect(
      browseCommands(commands, ['front', 'box', 'gone']).map((entry) => [
        entry.command.id,
        entry.recent
      ])
    ).toEqual([
      ['front', true],
      ['fillet', false]
    ]);
  });

  it('keeps the newest few recent ids on the device, without repeats', () => {
    const storage = memoryStorage();
    for (const id of ['a', 'b', 'c', 'a', 'd', 'e', 'f']) {
      recordRecentCommand(id, storage);
    }
    expect(loadRecentCommands(storage)).toEqual(['f', 'e', 'd', 'a', 'c']);
    expect(loadRecentCommands(storage)).toHaveLength(MAX_RECENT_COMMANDS);
  });

  it('reads damaged storage as no recent commands', () => {
    expect(
      loadRecentCommands(
        memoryStorage({ [RECENT_COMMANDS_STORAGE_KEY]: '{not json' })
      )
    ).toEqual([]);
    expect(
      loadRecentCommands(
        memoryStorage({ [RECENT_COMMANDS_STORAGE_KEY]: '[1,"box",""]' })
      )
    ).toEqual(['box']);
    expect(loadRecentCommands(null)).toEqual([]);
  });
});

describe('a name typed whole', () => {
  it('comes before the longer names that begin with it', () => {
    const rows = [
      cmd('project-history-text', 'History as text', { group: 'File' }),
      cmd('panel-history', 'History', { group: 'Panel' })
    ];
    expect(rankedCommands(rows, 'History')[0]?.id).toBe('panel-history');
    expect(rankedCommands(rows, 'histor')[0]?.id).toBe('project-history-text');
  });
});

describe('other names and slips', () => {
  const commands = [
    cmd('tool-extrude', 'Extrude', { description: 'Raise a sketch region' }),
    cmd('tool-fillet', 'Fillet', { description: 'Pick edges to soften' }),
    cmd('tool-hole', 'Hole'),
    cmd('tool-box', 'Box'),
    cmd('view-fit', 'Fit view', { group: 'View' })
  ];
  const found = (query: string) =>
    rankedCommands(commands, query).map((command) => command.id);

  it.each([
    ['round', 'tool-fillet'],
    ['radius', 'tool-fillet'],
    ['drill', 'tool-hole'],
    ['cube', 'tool-box'],
    ['zoom', 'view-fit']
  ])('%s finds what else it is called', (query, id) => {
    expect(found(query)).toEqual([id]);
  });

  it.each([
    ['filet', 'tool-fillet'],
    ['fillett', 'tool-fillet'],
    ['fillte', 'tool-fillet'],
    ['extrde', 'tool-extrude'],
    ['wxtrude', 'tool-extrude'],
    ['exrtu', 'tool-extrude']
  ])('%s finds the name it is one slip from', (query, id) => {
    expect(found(query)).toEqual([id]);
  });

  it('looks for a slip only when nothing matches as typed, and never in short words', () => {
    expect(
      rankedCommands([cmd('a', 'Shell'), cmd('b', 'Shelf')], 'shell').map(
        (command) => command.id
      )
    ).toEqual(['a']);
    expect(found('bax')).toEqual([]);
    expect(found('zzqx')).toEqual([]);
  });

  it('ranks a name over what a command says of itself', () => {
    const edge = [
      cmd('a', 'Fillet', { description: 'Pick edges to soften' }),
      cmd('b', 'Edge break')
    ];
    expect(rankedCommands(edge, 'edge').map((c) => c.id)).toEqual(['b']);
    expect(rankedCommands([edge[0]!], 'edge').map((c) => c.id)).toEqual(['a']);
    // Only at the start of a word: "dges" is no search.
    expect(rankedCommands([edge[0]!], 'dges')).toEqual([]);
  });
});
