import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { pageTitle, usePageTitle } from './usePageTitle';

const library = {
  projectName: null,
  privateName: false,
  share: null,
  settingsOpen: false
};

describe('the page title', () => {
  it('names the open project, and Settings when it stands alone', () => {
    expect(pageTitle(library)).toBe('OpenZCAD');
    expect(pageTitle({ ...library, settingsOpen: true })).toBe(
      'Settings · OpenZCAD'
    );
    const open = { ...library, projectName: 'Bracket' };
    expect(pageTitle(open)).toBe('Bracket · OpenZCAD');
    // Settings lies over the project; the tab is still that project's.
    expect(pageTitle({ ...open, settingsOpen: true })).toBe(
      'Bracket · OpenZCAD'
    );
    expect(pageTitle({ ...open, projectName: '' })).toBe('OpenZCAD');
  });

  it('never puts an encrypted project’s name in the browser’s history', () => {
    expect(
      pageTitle({ ...library, projectName: 'Secret', privateName: true })
    ).toBe('OpenZCAD');
  });

  it('never puts an encrypted link’s project there either', () => {
    // The visitor's device holds no pin and lists no project: only the link
    // says so.
    const shared = { ...library, projectName: 'Secret' };
    for (const encryptedMode of ['view', 'tweak'] as const)
      for (const settingsOpen of [false, true])
        expect(
          pageTitle({ ...shared, share: { encryptedMode }, settingsOpen })
        ).toBe('OpenZCAD');
    expect(pageTitle({ ...shared, share: {} })).toBe('Secret · OpenZCAD');
  });

  it('leaves a page that names itself alone', () => {
    const initialProps: { title: string | null } = {
      title: 'Bracket · OpenZCAD'
    };
    const { rerender } = renderHook(({ title }) => usePageTitle(title), {
      initialProps
    });
    expect(document.title).toBe('Bracket · OpenZCAD');
    document.title = 'Shared model · OpenZCAD';
    rerender({ title: null });
    expect(document.title).toBe('Shared model · OpenZCAD');
    rerender({ title: 'Bracket · OpenZCAD' });
    expect(document.title).toBe('Bracket · OpenZCAD');
  });
});
