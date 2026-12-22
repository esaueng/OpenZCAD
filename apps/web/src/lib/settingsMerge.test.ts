import { describe, expect, it } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@openzcad/shared';
import {
  mergeSettingsOntoAccount,
  sameSettings,
  settleWithAccount
} from './settingsMerge';

describe('mergeSettingsOntoAccount', () => {
  it('keeps what this device changed and takes the account’s for the rest', () => {
    const base = structuredClone(DEFAULT_APP_SETTINGS);
    const ours = structuredClone(base);
    ours.general.defaultUnits = 'cm';
    ours.sketching.hiddenRelationGlyphs = ['coincident'];
    const theirs = structuredClone(base);
    theirs.appearance.theme = 'light';
    theirs.assistant.customInstructions = 'Use M3.';
    theirs.sketching.hiddenRelationGlyphs = ['parallel', 'tangent'];
    const merged = mergeSettingsOntoAccount(base, ours, theirs);
    expect(merged.general.defaultUnits).toBe('cm');
    expect(merged.appearance.theme).toBe('light');
    expect(merged.assistant.customInstructions).toBe('Use M3.');
    // A list is one value: this device's change wins whole.
    expect(merged.sketching.hiddenRelationGlyphs).toEqual(['coincident']);
  });

  it('gives exactly the account’s settings when nothing changed here', () => {
    const base = structuredClone(DEFAULT_APP_SETTINGS);
    const theirs = structuredClone(base);
    theirs.appearance.theme = 'dark';
    expect(
      sameSettings(mergeSettingsOntoAccount(base, base, theirs), theirs)
    ).toBe(true);
  });

  it('compares regardless of key order', () => {
    const settings = structuredClone(DEFAULT_APP_SETTINGS);
    const reordered = Object.fromEntries(
      Object.entries(settings).reverse()
    ) as typeof settings;
    expect(sameSettings(settings, reordered)).toBe(true);
  });
});

describe('settleWithAccount', () => {
  const defaults = structuredClone(DEFAULT_APP_SETTINGS);
  const account = structuredClone(DEFAULT_APP_SETTINGS);
  account.general.defaultUnits = 'inch';
  account.collaboration.enabled = false;
  const edited = structuredClone(DEFAULT_APP_SETTINGS);
  edited.appearance.theme = 'light';

  it('takes the account’s settings on a device never signed in and untouched', () => {
    expect(
      settleWithAccount(
        { settings: defaults, syncedRevision: null, base: defaults },
        account
      )
    ).toEqual({ settings: account, unsaved: false });
  });

  it('merges a device never signed in that changed a setting', () => {
    expect(
      settleWithAccount(
        { settings: edited, syncedRevision: null, base: defaults },
        account
      )
    ).toEqual({
      settings: { ...account, appearance: edited.appearance },
      unsaved: true
    });
  });

  it('merges on the defaults the device started from, not the current ones', () => {
    const older = structuredClone(defaults);
    older.assistant.model = 'older-default';
    const settings = { ...edited, assistant: older.assistant };
    const settled = settleWithAccount(
      { settings, syncedRevision: null, base: older },
      account
    );
    expect(settled.settings.assistant.model).toBe(account.assistant.model);
    expect(settled.settings.appearance.theme).toBe('light');
  });

  it('still saves a change that already matches what the account shows', () => {
    // With locked keys the account's copy shows this device's own values.
    expect(
      settleWithAccount(
        { settings: edited, syncedRevision: null, base: defaults },
        edited
      ).unsaved
    ).toBe(true);
  });

  it('keeps the whole copy of a device edited since it was in step', () => {
    // Back at the defaults on purpose: the kill switch, switched off.
    expect(
      settleWithAccount(
        { settings: defaults, syncedRevision: null, base: null },
        account
      )
    ).toEqual({ settings: defaults, unsaved: true });
  });

  it('takes the account’s settings on a device in step with one', () => {
    expect(
      settleWithAccount(
        { settings: edited, syncedRevision: 7, base: null },
        account
      )
    ).toEqual({ settings: account, unsaved: false });
  });
});
