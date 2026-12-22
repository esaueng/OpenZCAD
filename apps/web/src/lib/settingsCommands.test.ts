import { describe, expect, it } from 'vitest';
import { COMMAND_ALIASES } from './commandAliases';
import { rankedCommands } from './commandSearch';
import {
  SETTINGS_COMMANDS,
  settingsCommandId,
  settingsCommandsFor
} from './settingsCommands';
import { SETTINGS_SECTIONS, visibleSettingsSections } from './settingsSections';

describe('Settings sections in the command bar', () => {
  it('lists every section under the name its page gives it', () => {
    expect(SETTINGS_COMMANDS).toEqual(
      SETTINGS_SECTIONS.map(({ id, label }) => ({ id, label }))
    );
  });

  it('lists only the sections the page would show', () => {
    for (const cloudFunctionsEnabled of [true, false])
      for (const encryptionAvailable of [true, false])
        expect(
          settingsCommandsFor({
            assistant: cloudFunctionsEnabled,
            encryption: cloudFunctionsEnabled && encryptionAvailable
          }).map(({ id }) => id)
        ).toEqual(
          visibleSettingsSections({
            cloudFunctionsEnabled,
            encryptionAvailable
          }).map(({ id }) => id)
        );
  });

  it('finds the section that holds what was typed', () => {
    const rows = [
      { id: 'app-settings', label: 'Open settings', group: 'General' },
      ...SETTINGS_COMMANDS.map(({ id, label }) => ({
        id: settingsCommandId(id),
        label: `Open settings: ${label}`,
        group: 'Settings'
      }))
    ];
    const first = (query: string) => rankedCommands(rows, query, [])[0]?.id;
    expect(first('settings')).toBe('app-settings');
    expect(first('theme')).toBe('settings-appearance');
    expect(first('dark')).toBe('settings-appearance');
    expect(first('log in')).toBe('settings-account');
    expect(first('api key')).toBe('settings-assistant');
    // Every alias is for a command there is.
    for (const id of Object.keys(COMMAND_ALIASES))
      if (id.startsWith('settings-'))
        expect(rows.map((row) => row.id)).toContain(id);
  });
});
