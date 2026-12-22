import type { SettingsSectionId } from './settingsSectionIds';

/**
 * The Settings sections as the command bar lists them, in the page's order.
 * Written out rather than read from `settingsSections.ts`, whose search index
 * stays out of the entry chunk; `settingsCommands.test.ts` keeps the names in
 * step. Everyday words for each ("dark", "log in") are its aliases
 * (`commandAliases.ts`), under `settingsCommandId`.
 */
export const SETTINGS_COMMANDS: readonly {
  id: SettingsSectionId;
  label: string;
}[] = [
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'viewport', label: 'Viewport' },
  { id: 'controls', label: 'Controls' },
  { id: 'sketching', label: 'Sketching' },
  { id: 'saving', label: 'Saving' },
  { id: 'account', label: 'Account' },
  { id: 'encryption', label: 'Encryption' },
  { id: 'assistant', label: 'AI Assistant' },
  { id: 'privacy', label: 'Privacy & data' },
  { id: 'activity', label: 'Activity log' },
  { id: 'advanced', label: 'Advanced' }
];

export function settingsCommandId(section: SettingsSectionId): string {
  return `settings-${section}`;
}
