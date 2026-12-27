import { describe, expect, it } from 'vitest';
import { SETTINGS_SECTION_IDS } from './settingsSectionIds';
import { CONTROL_REFERENCE_SEARCH_TERMS } from './controlReference';
import {
  FIXED_REFERENCE_SEARCH_TERMS,
  REMAPPABLE_REFERENCE_SEARCH_TERMS,
  SETTINGS_SECTIONS,
  compactSettingMatches,
  settingsFoldForQuery,
  settingsSearchMatches,
  visibleSettingsSections,
  type SettingRowContext
} from './settingsSections';

function matches(query: string): string[] {
  return visibleSettingsSections({ query }).map((section) => section.id);
}

describe('find a setting', () => {
  /**
   * Each of these came back "No settings match" although the page has the
   * setting: the start screen's own Sign in button opens Account, and the
   * assistant's preferences field is labelled "CAD assistant preferences".
   */
  it('finds sign-in by the words people search for', () => {
    for (const query of ['sign in', 'login', 'log in', 'password']) {
      expect(matches(query)).toContain('account');
    }
  });

  // Review of #3312: in the iPhone and iPad app, About has no Plans, so a
  // search for pricing must not lead there.
  it('finds About by pricing only where the app presents plans', () => {
    const ids = (query: string, plansPresented?: boolean) =>
      visibleSettingsSections({
        query,
        ...(plansPresented !== undefined && { plansPresented })
      }).map((section) => section.id);
    for (const query of ['pricing', 'premium', 'plans', 'free plan']) {
      expect(ids(query)).toContain('advanced');
      expect(ids(query, false)).not.toContain('advanced');
    }
    expect(ids('about', false)).toContain('advanced');
  });

  it('finds the library card size by thumbnail', () => {
    for (const query of ['thumbnail', 'card size']) {
      expect(matches(query)).toContain('appearance');
    }
  });

  it('finds the touch layouts by device name', () => {
    for (const query of ['Tablet', 'iPad', 'iPhone', 'tablet layout']) {
      expect(matches(query)).toContain('appearance');
    }
  });

  it('finds the orbit mode by turntable and upside down', () => {
    for (const query of ['turntable', 'orbit mode', 'upside down']) {
      expect(matches(query)).toContain('controls');
    }
  });

  it('finds the 3D mouse by its maker and model', () => {
    for (const query of [
      '3d mouse',
      'spacemouse',
      'SpaceMouse Pro',
      '3Dconnexion'
    ]) {
      expect(matches(query)).toContain('controls');
    }
  });

  it('finds the theme by dark and light', () => {
    for (const query of ['dark', 'light mode']) {
      expect(matches(query)).toContain('appearance');
    }
  });

  it('finds the assistant credential and preferences', () => {
    expect(matches('api key')).toContain('assistant');
    expect(matches('preferences')).toEqual(
      expect.arrayContaining(['assistant', 'account'])
    );
  });

  it('still finds exports by format after the row was renamed', () => {
    for (const query of ['STEP', 'stl', 'exports']) {
      expect(matches(query)).toContain('advanced');
    }
  });

  it('finds sections by the names they had before the regroup', () => {
    expect(matches('shortcuts')).toContain('controls');
    expect(matches('autosave')).toContain('saving');
    expect(matches('files')).toContain('saving');
    expect(matches('scroll wheel')).toEqual(['controls']);
    expect(matches('reset')).toContain('advanced');
  });

  it('finds the offline switch while cloud features are off', () => {
    expect(
      visibleSettingsSections({
        cloudFunctionsEnabled: false,
        query: 'offline'
      }).map((section) => section.id)
    ).toEqual(['account']);
  });

  it('finds the optional analytics withdrawal control', () => {
    expect(matches('analytics')).toContain('privacy');
    expect(
      visibleSettingsSections({
        cloudFunctionsEnabled: false,
        query: 'analytics'
      }).map((s) => s.id)
    ).toContain('privacy');
  });

  it('keeps cloud-only sections out of offline searches', () => {
    for (const query of ['sign in', 'api key']) {
      const ids = visibleSettingsSections({
        cloudFunctionsEnabled: false,
        query
      }).map((section) => section.id);
      expect(ids).not.toContain('account');
      expect(ids).not.toContain('assistant');
    }
  });
});

describe('sidebar groups', () => {
  it('runs each group as one unbroken block, Advanced last and ungrouped', () => {
    const groups = SETTINGS_SECTIONS.map((section) => section.group);
    const runs = groups.filter((group, index) => group !== groups[index - 1]);
    expect(runs).toEqual(['Workspace', 'Cloud and data', undefined]);
    expect(SETTINGS_SECTIONS.at(-1)?.id).toBe('advanced');
  });
});

describe('section ids', () => {
  it('lists exactly the sections the index renders', () => {
    // The startup id list stands apart so the entry chunk does not carry the
    // search index; a section added to one and not the other would make a
    // restored Settings view fall back to General, or restore a dead id.
    expect([...SETTINGS_SECTION_IDS].sort()).toEqual(
      SETTINGS_SECTIONS.map((section) => section.id).sort()
    );
  });
});

describe('closed groups in the search index', () => {
  const section = (id: string) =>
    SETTINGS_SECTIONS.find((candidate) => candidate.id === id)!;
  const context: SettingRowContext = {
    signedIn: false,
    profileShown: false,
    assistant: {
      credentialSource: 'deployment' as const,
      provider: 'openrouter' as const
    }
  };

  it('holds only rows its section lists', () => {
    for (const meta of SETTINGS_SECTIONS) {
      for (const fold of meta.folds ?? []) {
        for (const title of fold.settings) {
          expect(meta.settings, `${meta.id} › ${fold.title}`).toContain(title);
        }
      }
    }
  });

  it('splits the control reference without losing a word', () => {
    expect(
      new Set([
        ...REMAPPABLE_REFERENCE_SEARCH_TERMS,
        ...FIXED_REFERENCE_SEARCH_TERMS
      ])
    ).toEqual(new Set(CONTROL_REFERENCE_SEARCH_TERMS));
  });

  it('opens the key editor for its words only where it is folded', () => {
    const controls = section('controls');
    expect(settingsFoldForQuery(controls, 'fillet', context)).toBeNull();
    expect(
      settingsFoldForQuery(controls, 'fillet', {
        ...context,
        keyboardFolded: true
      })
    ).toEqual({ fold: 'Keyboard shortcuts', title: null });
  });

  it('finds each drawn fold by its own title', () => {
    const ids = (query: string, rowContext = context) =>
      visibleSettingsSections({ query, rowContext }).map((meta) => meta.id);
    expect(ids('3D mouse and key reference')).toEqual(['controls']);
    expect(
      settingsFoldForQuery(
        section('controls'),
        '3D mouse and key reference',
        context
      )
    ).toEqual({ fold: '3D mouse and key reference', title: null });
    const personal = {
      ...context,
      assistant: {
        credentialSource: 'personal' as const,
        provider: 'openrouter' as const
      }
    };
    expect(ids('Limits', personal)).toContain('assistant');
    expect(
      settingsFoldForQuery(section('assistant'), 'Limits', personal)
    ).toEqual({ fold: 'Limits', title: null });
    // The built-in assistant draws no Limits, so neither its title nor its
    // rows find the assistant.
    expect(ids('Limits')).not.toContain('assistant');
    expect(ids('Output budget')).toEqual([]);
    expect(
      settingsFoldForQuery(section('assistant'), 'Limits', context)
    ).toBeNull();
  });

  it('matches only drawn rows when given the row context, as compact does', () => {
    // Without a context every indexed row still matches.
    expect(
      visibleSettingsSections({ query: 'Output budget' }).map((meta) => meta.id)
    ).toEqual(['assistant']);
    expect(
      visibleSettingsSections({ query: 'Membership', rowContext: context })
    ).toEqual([]);
    expect(
      visibleSettingsSections({
        query: 'Membership',
        rowContext: { ...context, signedIn: true, profileShown: true }
      }).map((meta) => meta.id)
    ).toEqual(['account']);
    // Re-check on #2716: the Mac and iPhone apps draw no cloud statistics
    // consent, so signed in there it finds nothing.
    const signedIn = { ...context, signedIn: true, profileShown: true };
    const find = (rowContext: typeof signedIn) =>
      visibleSettingsSections({
        query: 'Cloud account statistics',
        rowContext
      }).map((meta) => meta.id);
    expect(find(signedIn)).toEqual(['privacy']);
    expect(find({ ...signedIn, nativeApp: true })).toEqual([]);
  });

  it('lands inside a fold only when the first match is there', () => {
    const controls = section('controls');
    expect(settingsFoldForQuery(controls, 'dead zone', context)).toEqual({
      fold: '3D mouse and key reference',
      title: 'Dead zone'
    });
    expect(settingsFoldForQuery(controls, 'space mouse', context)).toEqual({
      fold: '3D mouse and key reference',
      title: null
    });
    // A row in plain view, the section's own words, or a remappable command.
    for (const query of ['scroll wheel', 'controls', 'fillet', 'keyboard']) {
      expect(settingsFoldForQuery(controls, query, context), query).toBeNull();
    }
    // A row the section does not draw now opens nothing.
    const assistant = section('assistant');
    expect(
      settingsFoldForQuery(assistant, 'output budget', context)
    ).toBeNull();
    expect(
      settingsFoldForQuery(assistant, 'output budget', {
        ...context,
        assistant: { credentialSource: 'personal', provider: 'openrouter' }
      })
    ).toEqual({ fold: 'Limits', title: 'Output budget' });
  });
});

describe('compact search results (iPhone audit #9)', () => {
  const context: SettingRowContext = {
    signedIn: false,
    profileShown: false,
    assistant: { credentialSource: 'deployment', provider: 'openrouter' }
  };
  const results = (query: string, rowContext = context) =>
    compactSettingMatches(
      visibleSettingsSections({ query, rowContext }),
      query,
      rowContext
    ).map(({ section, title }) => `${section.id}:${title ?? ''}`);

  it('lists only rows by name when any row matches', () => {
    // Controls holds "grid" only in its key reference.
    expect(
      visibleSettingsSections({ query: 'grid' }).map((s) => s.id)
    ).toContain('controls');
    expect(results('Grid')).toEqual([
      'viewport:Show construction grid',
      'sketching:Show sketch grid',
      'sketching:Snap to sketch grid'
    ]);
  });

  it('still finds a section by its own name beside matching rows', () => {
    expect(results('Controls')).toContain('controls:');
    expect(results('Sketching')).toEqual(['sketching:']);
  });

  it('finds a section by its other words when no row is named', () => {
    expect(results('dark mode')).toEqual(['appearance:']);
    expect(results('turntable')).toEqual(['controls:']);
  });

  it('draws no Pencil row where no Pencil can be used', () => {
    expect(results('Pencil')).toEqual(['controls:Only Apple Pencil draws']);
    expect(results('Pencil', { ...context, pencilAvailable: false })).toEqual(
      []
    );
  });
});

describe('desktop search results', () => {
  const context: SettingRowContext = {
    signedIn: false,
    profileShown: false,
    assistant: { credentialSource: 'deployment', provider: 'openrouter' }
  };
  const found = (query: string) =>
    settingsSearchMatches(visibleSettingsSections({ query }), query, context);
  const best = (query: string) =>
    [...found(query)].sort((left, right) => right.rank - left.rank)[0]?.id;

  it('ranks the section that has the setting over one whose keys say it', () => {
    expect(best('snap')).toBe('sketching');
    expect(found('snap').find((match) => match.id === 'controls')?.rank).toBe(
      0
    );
  });

  it('lists the rows it found, plain ones before those in a closed group', () => {
    const sketching = found('snap').find((match) => match.id === 'sketching');
    expect(sketching?.titles.length).toBeGreaterThan(1);
    expect(sketching?.titles.every((title) => /snap/i.test(title))).toBe(true);
    // Never more than the column can hold.
    for (const query of ['a', 'e', 'view'])
      for (const match of found(query))
        expect(match.titles.length).toBeLessThanOrEqual(5);
  });

  it('names the commands when only their keys match in Controls', () => {
    expect(
      found('toggle the grid').find((match) => match.id === 'controls')?.titles
    ).toEqual(['Toggle the grid']);
  });

  it('finds nothing for an empty search', () => {
    expect(
      settingsSearchMatches(
        visibleSettingsSections({ query: '' }),
        ' ',
        context
      )
    ).toEqual([]);
  });
});
