import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { useCallback, useEffect, useState, type ComponentProps } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthSession } from '@openzcad/shared';
import type { WorkspaceSaveState } from '../lib/cloudProjectAutosave';
import { TopBar, preloadEncryptionIndicator } from './TopBar';
import { controlOwnsEnter } from '../lib/exactEntryShortcut';
import type { EncryptionIndicatorProps } from './EncryptionIndicator';
import { WORKSPACE_MODE_OPTIONS } from '../lib/topBarPresentation';
import {
  AUTHORITY_WITHDRAWN_PROBLEM,
  IDENTITY_DISCONTINUED_PROBLEM
} from '../lib/e2ee/encryptionStatus';
import { CAD_IMPORT_ACCEPT } from '../lib/appleTouch';
import { SAVE_PREVIEW_EXPORT_REASON } from '../lib/saveStatePreview';
import {
  EXACT_EXPORT_CHECKING,
  type ExactExportControls
} from '../lib/exactExportScope';

function renderTopBar(
  options: {
    saveState?: WorkspaceSaveState;
    signedIn?: boolean;
    saveToAccount?: boolean;
    knownDeviceOnly?: boolean;
    collaborationStatus?: 'offline' | 'rejected' | 'connecting' | 'conflict';
    collaborationFailure?: string;
    readOnlySeat?: boolean;
    geometryPending?: boolean;
    geometryFailed?: boolean;
    editPending?: boolean;
    editRefusal?: string;
    editRefusalReopens?: boolean;
    canExport?: boolean;
    exportWithheld?: string | null;
    exportUnavailableReason?: string | null;
    exactExport?: ExactExportControls | null;
    exactExportDisabledReason?: string | null;
    cadImportDisabledReason?: string | null;
    onExactExportShown?: () => () => void;
    /**
     * Props the TopBar's parent derives from its own state, as App derives
     * STEP's Checking… from the hold `onExactExportShown` takes.
     */
    useParentProps?: () => Partial<ComponentProps<typeof TopBar>>;
    projectName?: string;
    encryption?: EncryptionIndicatorProps | null;
    shareSession?: {
      mode: 'view' | 'tweak';
      onMakeCopy(): void;
      onOpenOwnProject?: () => void;
    } | null;
    buildModeDisabledReason?: string;
    tweakModeDisabledReason?: string;
    drawingModeDisabledReason?: string;
    assembleModeDisabledReason?: string;
    reloadPrompt?: 'update' | 'interrupted' | null;
    conflictDeferred?: boolean;
    localOnlySourceCount?: number;
    accountState?: 'checking' | 'signed-in' | 'signed-out' | 'unavailable';
  } = {}
) {
  const handlers = {
    onSave: vi.fn(),
    onSaveToAccount: vi.fn(),
    onSaveAs: vi.fn(),
    onOpenSharing: vi.fn(),
    onSignIn: vi.fn(),
    onImportFiles: vi.fn(),
    onOpenMeshExport: vi.fn(),
    onExportStep: vi.fn(),
    onExportIges: vi.fn(),
    onRenameProject: vi.fn(),
    onReviewEditFailure: vi.fn(),
    onWorkspaceMode: vi.fn(),
    onWorkspaceModeIntent: vi.fn(),
    onReviewConflict: vi.fn()
  };
  const { onReviewConflict, ...rest } = handlers;
  const useParentProps = options.useParentProps ?? (() => ({}));
  function Parent() {
    const parentProps = useParentProps();
    return (
      <TopBar
        projectName={options.projectName ?? 'Plate'}
        units="mm"
        canExport={options.canExport ?? false}
        exportScope={null}
        exportWithheld={options.exportWithheld ?? null}
        exportUnavailableReason={options.exportUnavailableReason ?? null}
        exactExport={options.exactExport ?? null}
        {...(options.onExactExportShown
          ? { onExactExportShown: options.onExactExportShown }
          : {})}
        {...('exactExportDisabledReason' in options
          ? { exactExportDisabledReason: options.exactExportDisabledReason }
          : {})}
        {...('cadImportDisabledReason' in options
          ? { cadImportDisabledReason: options.cadImportDisabledReason }
          : {})}
        saveState={options.saveState ?? 'local'}
        geometryPending={options.geometryPending}
        geometryFailed={options.geometryFailed}
        editPending={options.editPending}
        editRefusal={options.editRefusal}
        editRefusalReopens={options.editRefusalReopens}
        reloadPrompt={options.reloadPrompt ?? null}
        saveToAccount={options.saveToAccount ?? false}
        knownDeviceOnly={options.knownDeviceOnly ?? false}
        localOnlySourceCount={options.localOnlySourceCount ?? 0}
        artifacts={[]}
        session={
          options.signedIn
            ? ({ userId: 'user-1', email: 'a@example.com' } as AuthSession)
            : null
        }
        accountState={
          options.accountState ??
          (options.signedIn ? 'signed-in' : 'signed-out')
        }
        collaborationStatus={options.collaborationStatus ?? 'offline'}
        collaborationFailure={options.collaborationFailure}
        readOnlySeat={options.readOnlySeat}
        collaboratorCount={0}
        shareSession={options.shareSession ?? null}
        projectSharingEnabled
        workspaceMode="build"
        canRenameProject
        buildModeDisabledReason={options.buildModeDisabledReason ?? null}
        tweakModeDisabledReason={options.tweakModeDisabledReason ?? null}
        drawingModeDisabledReason={options.drawingModeDisabledReason ?? null}
        assembleModeDisabledReason={options.assembleModeDisabledReason ?? null}
        onArchiveLocalSources={vi.fn()}
        onGoHome={vi.fn()}
        onOpenSettings={vi.fn()}
        encryption={options.encryption ?? null}
        {...rest}
        {...(options.conflictDeferred ? { onReviewConflict } : {})}
        {...parentProps}
      />
    );
  }
  render(<Parent />);
  return handlers;
}

/** The help a chip opens on keyboard focus (and hover, and long-press). */
function tooltipFor(element: HTMLElement): HTMLElement {
  fireEvent.focus(element);
  return screen.getByRole('tooltip');
}

describe('TopBar workspace mode help', () => {
  it.each(WORKSPACE_MODE_OPTIONS)(
    'explains $label on keyboard focus without changing mode',
    ({ label, hint, mode }) => {
      const { onWorkspaceMode } = renderTopBar();
      const button = screen.getByRole('button', { name: label });
      expect(button).not.toHaveAttribute('title');
      expect(button).toHaveAttribute('aria-label', label);
      expect(button).toHaveAttribute('aria-pressed', String(mode === 'build'));

      fireEvent.focus(button);
      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveTextContent(hint);
      expect(button).toHaveAttribute('aria-describedby', tooltip.id);
      expect(onWorkspaceMode).not.toHaveBeenCalled();

      fireEvent.keyDown(button, { key: 'Escape' });
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.click(button);
      expect(onWorkspaceMode).toHaveBeenCalledWith(mode);
    }
  );

  it('reports intent to switch mode on pointer enter and focus, before any click', () => {
    const { onWorkspaceMode, onWorkspaceModeIntent } = renderTopBar();
    const assemble = screen.getByRole('button', { name: 'Assemble' });
    fireEvent.pointerEnter(assemble);
    expect(onWorkspaceModeIntent).toHaveBeenLastCalledWith('assemble');
    fireEvent.focus(screen.getByRole('button', { name: 'Draw' }));
    expect(onWorkspaceModeIntent).toHaveBeenLastCalledWith('drawing');
    expect(onWorkspaceMode).not.toHaveBeenCalled();
  });

  it("leaves the model's warnings to the Diagnostics rail button", () => {
    // The top bar once repeated the rail's warning count beside the save
    // status; the owner asked for it in one place only (2026-12).
    renderTopBar();
    expect(
      screen.queryByRole('button', { name: /warnings?|Diagnostics/ })
    ).toBeNull();
    expect(document.querySelector('.topbar-warnings')).toBeNull();
  });

  it('explains a mode on hover and hides the help when the pointer leaves', async () => {
    renderTopBar();
    const button = screen.getByRole('button', { name: 'Draw' });
    fireEvent.pointerEnter(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Drawing sheets and PDF or SVG export.'
    );
    fireEvent.pointerLeave(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('keeps unavailable modes disabled with their reason', () => {
    renderTopBar({
      buildModeDisabledReason: 'This shared model is read-only.'
    });
    const button = screen.getByRole('button', { name: 'Build' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'This shared model is read-only.');
  });
});

describe('TopBar save chip', () => {
  it('follows the project name instead of leading the action row', () => {
    renderTopBar({ saveState: 'synced', signedIn: true });
    const chip = screen.getByRole('status', { name: 'Saved' });
    expect(chip.closest('.topbar-identity')).not.toBeNull();
    expect(
      screen.getByRole('group', { name: 'Workspace actions' })
    ).not.toContainElement(chip);
  });
  it.each(['synced', 'local'] as const)(
    'shows an uncommitted edit being checked instead of %s',
    (saveState) => {
      renderTopBar({ saveState, editPending: true });
      const chip = screen.getByRole('status', { name: 'Saving' });
      expect(chip).toHaveTextContent('Saving');
      expect(chip).toHaveAttribute('data-phase', 'checking');
      expect(chip.querySelector('.spin')).not.toBeNull();
      expect(tooltipFor(chip)).toHaveTextContent(
        'Checking the edit before saving.'
      );
    }
  );

  // Beta recording, 2026-12-12: one edit read Checking, Saving, Syncing,
  // Saved in two seconds, and the chip kept room for "Checking" after
  // "Saved". The busy steps now share one label and one reservation.
  it.each([
    [{ saveState: 'synced' as const, editPending: true }, 'checking'],
    [{ saveState: 'saving' as const }, 'saving'],
    [{ saveState: 'syncing' as const }, 'syncing']
  ])('reads Saving for every step of an edit (%o)', (props, phase) => {
    renderTopBar({ ...props, signedIn: true });
    const chip = screen.getByRole('status', { name: 'Saving' });
    expect(chip).toHaveAttribute('data-phase', phase);
    expect(chip.querySelector('.spin')).not.toBeNull();
  });

  it('reserves no wider label than Saving beside Saved', () => {
    renderTopBar({ saveState: 'synced', signedIn: true });
    const chip = screen.getByRole('status', { name: 'Saved' });
    expect(chip.querySelector('.stable-label')).toHaveAttribute(
      'data-reserve',
      'Saving'
    );
  });

  it('keeps Local only’s width while a signed-out edit saves', () => {
    renderTopBar({ saveState: 'saving' });
    const chip = screen.getByRole('status', { name: 'Saving' });
    expect(chip.querySelector('.stable-label')).toHaveAttribute(
      'data-reserve',
      'Local only'
    );
  });

  it('keeps a save failure actionable while an edit is being checked', () => {
    renderTopBar({ saveState: 'repair', editPending: true });
    expect(screen.getByRole('button', { name: 'Repair needed' })).toBeVisible();
  });
  it('distinguishes stored work from exact geometry readiness', () => {
    renderTopBar({
      saveState: 'synced',
      signedIn: true,
      geometryPending: true
    });
    const chip = screen.getByRole('status', {
      name: 'Saved · preparing model'
    });
    const help = tooltipFor(chip);
    expect(help).toHaveTextContent('Saved on this device and in your account.');
    expect(help).toHaveTextContent('Face and edge edits wait for it.');
  });
  it('does not describe a failed rebuild as ongoing preparation', () => {
    renderTopBar({
      saveState: 'synced',
      signedIn: true,
      geometryPending: true,
      geometryFailed: true
    });
    expect(
      tooltipFor(
        screen.getByRole('status', { name: 'Saved · model unavailable' })
      )
    ).toHaveTextContent('activity log');
  });
  it('shows no preparing cube once the model has failed', () => {
    renderTopBar({
      saveState: 'synced',
      signedIn: true,
      geometryPending: true,
      geometryFailed: true
    });
    const chip = screen.getByRole('status', {
      name: 'Saved · model unavailable'
    });
    expect(chip.querySelector('.save-model-glyph')).toBeNull();
  });
  it('keeps its width to the short labels while the model prepares', () => {
    renderTopBar({
      saveState: 'synced',
      signedIn: true,
      geometryPending: true
    });
    const chip = screen.getByRole('status', {
      name: 'Saved · preparing model'
    });
    const slot = chip.querySelector('.stable-label');
    expect(slot).toHaveTextContent(/^Saved$/);
    expect(slot?.getAttribute('data-reserve')).not.toContain('model');
    // Announced through the live region's content, not only its name.
    expect(chip).toHaveTextContent('Saved · preparing model');
    // Saved, so no spinner: a cube stands in for the check while the
    // model is built.
    expect(chip.querySelector('.spin')).toBeNull();
    expect(chip.querySelector('.save-model-glyph')).not.toBeNull();
    // Shown by the cube; the words are for assistive technology only.
    expect(chip.querySelector('.save-model-readiness')).toHaveClass(
      'visually-hidden'
    );
  });
  it('is a readout that saves nothing when clicked', () => {
    const { onSave } = renderTopBar({ saveState: 'local' });
    expect(
      screen.queryByRole('button', { name: 'Local only' })
    ).not.toBeInTheDocument();
    const chip = screen.getByRole('status', { name: 'Local only' });
    fireEvent.click(chip);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('shows a new validation instead of an earlier refusal', () => {
    renderTopBar({
      saveState: 'synced',
      editPending: true,
      editRefusal: 'The previous proposal was refused.'
    });
    expect(screen.getByRole('status', { name: 'Saving' })).toHaveAttribute(
      'data-phase',
      'checking'
    );
    expect(
      screen.queryByRole('button', { name: 'Edit not applied' })
    ).not.toBeInTheDocument();
  });

  it('opens the refusal log without saving the old model again', () => {
    const handlers = renderTopBar({
      saveState: 'synced',
      editRefusal: 'The proposed edit would remove the body.'
    });
    const chip = screen.getByRole('button', { name: 'Edit not applied' });
    // Enter on it is its own, never Done on a running command.
    expect(controlOwnsEnter(chip)).toBe(true);
    fireEvent.click(chip);
    expect(handlers.onReviewEditFailure).toHaveBeenCalledOnce();
    expect(handlers.onSave).not.toHaveBeenCalled();
  });

  // Recording review: after a click on empty space cleared a refused
  // push/pull, "Edit not applied" led only to the log. With the failed edit
  // set aside, the chip says it reopens it.
  it('reopens a failed edit the selection left from the chip', () => {
    const handlers = renderTopBar({
      saveState: 'synced',
      editRefusal: 'Choose how the chamfered rim moves.',
      editRefusalReopens: true
    });
    const chip = screen.getByRole('button', { name: 'Edit not applied' });
    expect(chip).toHaveAttribute(
      'title',
      'Choose how the chamfered rim moves. Reopen the edit to see why.'
    );
    // Review: Enter on it with a Box command running created the Box. It
    // asks for the refused edit instead, which is refused over the command.
    expect(controlOwnsEnter(chip)).toBe(true);
    fireEvent.click(chip);
    expect(handlers.onReviewEditFailure).toHaveBeenCalledOnce();
    expect(handlers.onSave).not.toHaveBeenCalled();
  });

  // Design review I74: after "Decide later" the Conflict chip was a readout,
  // so nothing led back to the question.
  it('reopens a deferred conflict from the Conflict chip without saving', () => {
    const handlers = renderTopBar({
      saveState: 'conflict',
      conflictDeferred: true
    });
    fireEvent.click(
      screen.getByRole('button', { name: /Conflict: choose a version/ })
    );
    expect(handlers.onReviewConflict).toHaveBeenCalledOnce();
    expect(handlers.onSave).not.toHaveBeenCalled();
  });

  it('keeps the Conflict chip a readout while the question is on screen', () => {
    renderTopBar({ saveState: 'conflict' });
    expect(
      screen.queryByRole('button', { name: /choose a version/ })
    ).not.toBeInTheDocument();
  });

  it('keeps a device write failure ahead of a refused proposal', () => {
    renderTopBar({
      saveState: 'device-failed',
      editRefusal: 'The proposed edit was refused.'
    });
    expect(
      screen.queryByRole('button', { name: 'Edit not applied' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Not saved' })).toHaveTextContent(
      'Not saved'
    );
  });

  it('stays a button where its label names an action', () => {
    const repair = renderTopBar({ saveState: 'repair', signedIn: true });
    fireEvent.click(screen.getByRole('button', { name: 'Repair needed' }));
    expect(repair.onSave).toHaveBeenCalledOnce();
  });

  it('stays a button to save a local project to the account', () => {
    const { onSave, onSaveToAccount } = renderTopBar({
      signedIn: true,
      saveToAccount: true
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save to my account' }));
    expect(onSaveToAccount).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });

  // #2084: only the labelled action sends a device-only project to the
  // account; File › Save revision is a save on this device.
  it('keeps File › Save revision a device save beside Save to my account', () => {
    const { onSave, onSaveToAccount } = renderTopBar({
      signedIn: true,
      saveToAccount: true
    });
    fireEvent.click(screen.getByText('File'));
    fireEvent.click(
      screen.getByRole('button', { name: /^Save revision(?! as)/ })
    );
    expect(onSave).toHaveBeenCalledOnce();
    expect(onSaveToAccount).not.toHaveBeenCalled();
  });

  it('moves saving to the File menu', () => {
    const { onSave, onSaveAs } = renderTopBar();
    fireEvent.click(screen.getByText('File'));
    fireEvent.click(
      screen.getByRole('button', { name: /^Save revision(?! as)/ })
    );
    expect(onSave).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('File'));
    fireEvent.click(screen.getByRole('button', { name: /^Save revision as…/ }));
    expect(onSaveAs).toHaveBeenCalledOnce();
  });
});

/**
 * happy-dom lays nothing out, so the name's overflow is stubbed. At a 1000px
 * window "Save to my account" kept its words in a 270px island and printed
 * over the units and past the island's edge.
 */
describe('TopBar reload chip', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows nothing until there is something to reload for', () => {
    renderTopBar();
    expect(screen.queryByRole('button', { name: /^(Update|Reload)/ })).toBe(
      null
    );
  });

  it('offers a newer version as an optional, quiet reload', () => {
    const reload = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      reload
    });
    renderTopBar({ reloadPrompt: 'update' });
    const chip = screen.getByRole('button', { name: 'Update' });
    expect(chip).toHaveAttribute('title', expect.stringMatching(/newer/i));
    expect(chip).toHaveAccessibleDescription(/newer/i);
    // Announced politely by a region that exists before the chip does.
    expect(
      screen
        .getAllByRole('status')
        .some((region) => /newer/i.test(region.textContent ?? ''))
    ).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(chip);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not claim an update for a failed download', () => {
    renderTopBar({ reloadPrompt: 'interrupted' });
    const chip = screen.getByRole('button', { name: 'Reload' });
    expect(chip).toHaveAttribute(
      'title',
      expect.stringMatching(/check your connection/i)
    );
    expect(chip).not.toHaveTextContent(/newer|update/i);
  });
});

describe('TopBar identity room', () => {
  function stubNameOverflow(overflowing: (topbar: HTMLElement) => boolean) {
    const isName = (element: HTMLElement) =>
      element.matches('.topbar-identity .breadcrumb strong');
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(
      function (this: HTMLElement) {
        const topbar = this.closest<HTMLElement>('.topbar');
        return isName(this) && topbar && overflowing(topbar) ? 101 : 100;
      }
    );
  }

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function topbar() {
    return document.querySelector<HTMLElement>('.topbar')!;
  }

  it('leaves the identity whole where the name fits', () => {
    stubNameOverflow(() => false);
    renderTopBar({ signedIn: true, saveToAccount: true });
    expect(topbar().dataset.nameRoom).toBeUndefined();
    expect(topbar().dataset.saveRoom).toBeUndefined();
    expect(topbar().dataset.labelRoom).toBeUndefined();
  });

  it('drops the wordmark first and keeps the action in words', () => {
    // Cut only while the wordmark is shown.
    stubNameOverflow((bar) => bar.dataset.nameRoom !== 'tight');
    renderTopBar({ signedIn: true, saveToAccount: true });
    expect(topbar().dataset.nameRoom).toBe('tight');
    expect(topbar().dataset.saveRoom).toBeUndefined();
  });

  it('keeps the mode and action labels while the folded status frees enough room', () => {
    // Cut until the actionable status folds.
    stubNameOverflow((bar) => bar.dataset.saveRoom !== 'glyph');
    renderTopBar({ signedIn: true, saveToAccount: true });
    expect(topbar().dataset.saveRoom).toBe('glyph');
    expect(topbar().dataset.actionRoom).toBeUndefined();
    expect(topbar().dataset.labelRoom).toBeUndefined();
  });

  it('folds File and Settings, and lets the switch off the centre, before the mode names', () => {
    // 13 November audit: a laptop's window took the words off the switch,
    // the way around the app, while File and Settings kept theirs.
    stubNameOverflow((bar) => bar.dataset.actionRoom !== 'glyph');
    renderTopBar({ signedIn: true, saveToAccount: true });
    expect(topbar().dataset.actionRoom).toBe('glyph');
    expect(topbar().dataset.modePlace).toBe('free');
    expect(topbar().dataset.labelRoom).toBeUndefined();
  });

  it('gives nothing up for a name longer than the bar ever shows', () => {
    stubNameOverflow(() => true);
    const real = globalThis.getComputedStyle;
    vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el instanceof HTMLElement &&
      el.matches('.topbar-identity .breadcrumb strong')
        ? ({ maxWidth: '100px' } as CSSStyleDeclaration)
        : real(el, pseudo)
    );
    renderTopBar({ signedIn: true, saveToAccount: true });
    expect(topbar().dataset.nameRoom).toBeUndefined();
    expect(topbar().dataset.labelRoom).toBeUndefined();
  });

  it('folds an actionable status to its glyph where the name is still cut', () => {
    stubNameOverflow(() => true);
    renderTopBar({ signedIn: true, saveToAccount: true });
    expect(topbar().dataset.nameRoom).toBe('tight');
    expect(topbar().dataset.saveRoom).toBe('glyph');
    expect(topbar().dataset.labelRoom).toBe('glyph');
    // The words stay in its name and it still saves.
    expect(
      screen.getByRole('button', { name: 'Save to my account' })
    ).toBeVisible();
  });
});

describe('TopBar sharing chip', () => {
  it.each([
    [{ collaborationStatus: 'connecting' as const }, 'Joining…', 'is-joining'],
    [{ collaborationStatus: 'offline' as const }, 'Offline', 'is-offline']
  ])('draws a distinct presence glyph for %o', (options, label, modifier) => {
    renderTopBar({ signedIn: true, ...options });
    const chip = screen.getByRole('button', {
      name: `Open project sharing · ${label}`
    });
    expect(chip.querySelector('.presence-glyph')).toHaveClass(modifier);
  });
  it('draws an invitation glyph for a project that is not shared', () => {
    renderTopBar({
      signedIn: true,
      saveToAccount: true,
      knownDeviceOnly: true
    });
    const chip = screen.getByRole('button', {
      name: 'Open project sharing · Not shared'
    });
    expect(chip.querySelector('.presence-glyph')).toBeNull();
    expect(chip.querySelector('.lucide-user-plus')).not.toBeNull();
  });
  it('describes a room refusal without claiming the project is unshared', () => {
    renderTopBar({
      signedIn: true,
      collaborationStatus: 'rejected',
      collaborationFailure: 'The room could not confirm this edit.'
    });
    // Design review I77: the reason opens on focus or long-press, not
    // only in a hover-only title.
    const chip = screen.getByRole('button', {
      name: 'Open project sharing · Unavailable'
    });
    expect(chip).not.toHaveAttribute('title');
    expect(tooltipFor(chip)).toHaveTextContent(
      'Connection refused: The room could not confirm this edit.'
    );
    expect(screen.queryByText('Not shared')).toBeNull();
  });
  it('names a read-only seat in words on the sharing chip', () => {
    renderTopBar({
      signedIn: true,
      collaborationStatus: 'connecting',
      readOnlySeat: true
    });
    const chip = screen.getByRole('button', {
      name: 'Open project sharing · Read-only'
    });
    expect(chip).toHaveTextContent('Read-only');
    // The class the wide bar keys its visible label on (topbar.css).
    expect(chip).toHaveClass('is-read-only');
    expect(tooltipFor(chip)).toHaveTextContent('not edit it');
  });
  it('lets a conflict or a lost connection outrank a read-only seat', () => {
    // A viewer whose copy conflicts must still see "Conflict" on the chip
    // (collaboration-lease-recovery.spec.ts reads it there).
    for (const [status, label] of [
      ['conflict', 'Conflict'],
      ['offline', 'Offline']
    ] as const) {
      renderTopBar({
        signedIn: true,
        collaborationStatus: status,
        readOnlySeat: true
      });
      const chip = screen.getByRole('button', { name: /Open project sharing/ });
      expect(chip).toHaveTextContent(label);
      expect(chip).not.toHaveTextContent('Read-only');
      // Its label stays a glyph on the wide bar, like any other room state.
      expect(chip).not.toHaveClass('is-read-only');
      cleanup();
    }
  });
  it('says to sign in, and goes to sign-in, when signed out', () => {
    // #2094: a signed-out local project has no room, so the chip says it is
    // not shared rather than reporting a connection problem.
    const { onOpenSharing, onSignIn } = renderTopBar({ knownDeviceOnly: true });
    // Its name starts with the label it shows (WCAG 2.5.3).
    const chip = screen.getByRole('button', {
      name: 'Not shared · Sign in to share'
    });
    expect(chip).toHaveTextContent('Not shared');
    expect(chip).not.toHaveTextContent('Offline');
    expect(tooltipFor(chip)).toHaveTextContent('Sign in to share');
    // A live control now, not an aria-disabled one that did nothing.
    expect(chip).not.toHaveAttribute('aria-disabled');
    expect(chip).not.toBeDisabled();
    fireEvent.click(chip);
    expect(onOpenSharing).not.toHaveBeenCalled();
    expect(onSignIn).toHaveBeenCalledOnce();
  });

  it('opens sharing when signed in', () => {
    const { onOpenSharing } = renderTopBar({ signedIn: true });
    fireEvent.click(
      screen.getByRole('button', { name: 'Open project sharing · Offline' })
    );
    expect(onOpenSharing).toHaveBeenCalledOnce();
  });

  it('says a device-only project is not shared, not that it is offline', () => {
    renderTopBar({
      signedIn: true,
      saveToAccount: true,
      knownDeviceOnly: true
    });
    expect(
      screen.getByRole('button', { name: 'Open project sharing · Not shared' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Offline/ })
    ).not.toBeInTheDocument();
  });

  it('keeps Offline while the account is unreachable', () => {
    // The project list never arrived, so nothing proves this project is not
    // in the account; the open path has just called the account unreachable.
    renderTopBar({ signedIn: true, saveToAccount: true });
    expect(
      screen.getByRole('button', { name: 'Open project sharing · Offline' })
    ).toBeInTheDocument();
  });
});

/**
 * STEP and IGES off: in the Tab order (aria-disabled, not disabled), with
 * the reason as their accessible description and their tooltip.
 */
function expectExactExportOff(button: HTMLElement, reason: string) {
  expect(button).not.toHaveAttribute('disabled');
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveAccessibleDescription(reason);
  expect(button).toHaveAttribute('title', reason);
}

/** On; described by the mesh references it leaves out, when it does. */
function expectExactExportOn(button: HTMLElement, note?: string) {
  expect(button).toBeEnabled();
  expect(button).not.toHaveAttribute('aria-disabled');
  if (note === undefined)
    expect(button).not.toHaveAttribute('aria-describedby');
  else expect(button).toHaveAccessibleDescription(note);
}

/** #2460: the line under STEP and IGES a phone or touch screen reads. */
function exactExportReasonLine(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.topbar-menu-reason');
}

describe('TopBar File menu', () => {
  function fileMenu(): HTMLDetailsElement {
    return document.querySelector<HTMLDetailsElement>('details.file-menu')!;
  }

  it('is named by what it shows', () => {
    renderTopBar();
    const summary = fileMenu().querySelector('summary')!;
    expect(summary).toHaveAccessibleName('File');
    expect(summary).toHaveAttribute('title', 'File: save, import and export');
  });

  it('moves through its items with the arrow keys (I24)', () => {
    renderTopBar({ canExport: true });
    const menu = fileMenu();
    const summary = menu.querySelector('summary')!;
    summary.focus();
    fireEvent.keyDown(summary, { key: 'ArrowDown' });
    expect(menu.open).toBe(true);
    const items = Array.from(
      menu.querySelectorAll<HTMLElement>(
        '.topbar-menu-panel :is(button, a[href]):not([disabled])'
      )
    );
    expect(items.length).toBeGreaterThan(2);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: 'End' });
    expect(document.activeElement).toBe(items.at(-1));
    // Wraps round, both ways.
    fireEvent.keyDown(items.at(-1)!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items.at(-1));
    fireEvent.keyDown(items.at(-1)!, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('opens the project’s properties, where it is offered', () => {
    const onOpenProperties = vi.fn();
    renderTopBar();
    fileMenu();
    expect(screen.queryByText('Project properties…')).toBeNull();
    cleanup();
    renderTopBar({ useParentProps: () => ({ onOpenProperties }) });
    const menu = fileMenu();
    fireEvent.click(
      within(menu).getByRole('button', { name: 'Project properties…' })
    );
    expect(onOpenProperties).toHaveBeenCalledTimes(1);
    expect(menu).not.toHaveAttribute('open');
  });

  it('walks past Units without changing them', () => {
    const onChange = vi.fn();
    renderTopBar({
      useParentProps: () => ({
        displayUnits: { shown: 'mm', stored: 'mm', onChange }
      })
    });
    const menu = fileMenu();
    const summary = menu.querySelector('summary')!;
    summary.focus();
    fireEvent.keyDown(summary, { key: 'ArrowDown' });
    const stops = new Set<Element | null>();
    for (let press = 0; press < 40; press += 1) {
      stops.add(document.activeElement);
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    }
    // The chosen unit is one stop on the way, and only that one.
    expect(
      [...stops].filter((stop) => stop?.getAttribute('role') === 'radio')
    ).toEqual([menu.querySelector('[data-unit="mm"]')]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reaches Import CAD files from the keyboard', () => {
    const { onImportFiles } = renderTopBar();
    fileMenu().open = true;
    const item = screen.getByRole('button', { name: /^Import CAD files…/ });
    // A focusable button now, not a label around a display:none input.
    expect(item.tabIndex).toBe(0);
    const input = screen.getByLabelText<HTMLInputElement>(
      'Import STEP or a mesh file…'
    );
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('accept', CAD_IMPORT_ACCEPT);
    const pick = vi.spyOn(input, 'click');
    fireEvent.click(item);
    expect(pick).toHaveBeenCalledOnce();

    const part = new File(['solid'], 'part.stl');
    fireEvent.change(input, { target: { files: [part] } });
    expect(onImportFiles).toHaveBeenCalledWith([part]);
  });

  // #2233: Draw opened the picker, then refused the file once chosen.
  it('says why Import CAD files is off before its picker opens', () => {
    const reason =
      'Draw mode edits drawing sheets only — switch to Build to model';
    const { onImportFiles } = renderTopBar({ cadImportDisabledReason: reason });
    fileMenu().open = true;
    const item = screen.getByRole('button', { name: 'Import CAD files…' });
    // Off but focusable, as STEP is, so the keyboard reaches its reason.
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item.tabIndex).toBe(0);
    expect(item).toHaveAttribute('title', reason);
    expect(item).toHaveAccessibleDescription(reason);
    const pick = vi.spyOn(
      screen.getByLabelText<HTMLInputElement>('Import STEP or a mesh file…'),
      'click'
    );
    fireEvent.click(item);
    expect(pick).not.toHaveBeenCalled();
    expect(onImportFiles).not.toHaveBeenCalled();
  });

  it('opens the import picker where the import is allowed', () => {
    renderTopBar({ cadImportDisabledReason: null });
    fileMenu().open = true;
    const item = screen.getByRole('button', { name: 'Import CAD files…' });
    expect(item).not.toHaveAttribute('aria-disabled');
    expect(item).not.toHaveAttribute('aria-describedby');
    const pick = vi.spyOn(
      screen.getByLabelText<HTMLInputElement>('Import STEP or a mesh file…'),
      'click'
    );
    fireEvent.click(item);
    expect(pick).toHaveBeenCalledOnce();
  });

  it('keeps the import format list out of the import name', () => {
    renderTopBar({ canExport: true });
    fileMenu().open = true;
    expect(
      screen.getByRole('button', { name: 'Import CAD files…' })
    ).toHaveAttribute('title', expect.stringContaining('STEP'));
    // Only Export STEP answers to the format's name.
    expect(screen.getAllByRole('button', { name: /STEP/ })).toHaveLength(1);
  });

  // #2381: the picker took .igs and .iges while the line and tooltip
  // named neither. The line has room for the common ones; the tooltip has
  // them all.
  it('names every format the import picker accepts, IGES included', () => {
    renderTopBar({ canExport: true });
    fileMenu().open = true;
    const item = screen.getByRole('button', { name: 'Import CAD files…' });
    const line = item.querySelector('small')?.textContent ?? '';
    expect(line).toBe('STEP · IGES · STL · 3MF · more');
    const title = item.getAttribute('title') ?? '';
    expect(title).toContain('IGES (exact B-rep solids)');
    const accepted = screen
      .getByLabelText<HTMLInputElement>('Import STEP or a mesh file…')
      .accept.split(',');
    expect(accepted).toEqual(expect.arrayContaining(['.igs', '.iges']));
    for (const extension of accepted.filter((ext) => ext !== '.shapr')) {
      expect(title.toLowerCase()).toContain(
        extension === '.stp'
          ? 'step'
          : extension === '.igs'
            ? 'iges'
            : extension.slice(1)
      );
    }
  });

  it('offers IGES as an export of its own, not as an option of STEP', () => {
    const { onExportIges, onExportStep } = renderTopBar({ canExport: true });
    fileMenu().open = true;
    const iges = screen.getByRole('button', { name: 'Export IGES' });
    expect(iges).toHaveAttribute('title', 'Export all bodies as IGES');
    const step = screen.getByRole('button', { name: /^Export STEP/ });
    expect(step.nextElementSibling).toBe(iges);
    fireEvent.click(iges);
    expect(onExportIges).toHaveBeenCalledTimes(1);
    expect(onExportStep).not.toHaveBeenCalled();
  });

  it('says which body a failed feature holds out of the export', () => {
    const reason =
      'Duct 1 not exported: “Duct wall” failed to rebuild, so it does not match the design. Fix or suppress the failed feature in History to export it.';
    renderTopBar({ canExport: false, exportWithheld: reason });
    fileMenu().open = true;
    expect(screen.getByRole('note')).toHaveTextContent(reason);
    const exportStep = screen.getByRole('button', { name: /Export STEP/ });
    expectExactExportOff(exportStep, reason);
  });

  it('says why CNC DXF is off in its tooltip, as Export mesh does (#2431)', () => {
    // A previewed version refuses the project's outputs; the palette said
    // so, while the menu's CNC DXF only described the export.
    renderTopBar({
      exportUnavailableReason: SAVE_PREVIEW_EXPORT_REASON,
      useParentProps: () => ({ onExportCncLayout: vi.fn() })
    });
    fileMenu().open = true;
    const cnc = screen.getByRole('button', {
      name: 'Export CNC cut layout (DXF)'
    });
    expect(cnc).toBeDisabled();
    expect(cnc).toHaveAttribute('title', SAVE_PREVIEW_EXPORT_REASON);
    expect(
      screen.getByRole('button', { name: /^Export mesh/ })
    ).toHaveAttribute('title', SAVE_PREVIEW_EXPORT_REASON);
    expectExactExportOff(
      screen.getByRole('button', { name: /^Export STEP/ }),
      SAVE_PREVIEW_EXPORT_REASON
    );
  });

  it('describes the CNC cut layout while it can be exported', () => {
    renderTopBar({
      canExport: true,
      useParentProps: () => ({ onExportCncLayout: vi.fn() })
    });
    fileMenu().open = true;
    const cnc = screen.getByRole('button', {
      name: 'Export CNC cut layout (DXF)'
    });
    expect(cnc).toBeEnabled();
    expect(cnc).toHaveAttribute(
      'title',
      'Bodies laid flat as DXF outlines, one layer per height'
    );
  });

  it('tells users to show a hidden body before exporting', () => {
    renderTopBar({ exportUnavailableReason: 'Show a body before exporting.' });
    fileMenu().open = true;
    expectExactExportOff(
      screen.getByRole('button', { name: /Export STEP/ }),
      'Show a body before exporting.'
    );
    const mesh = screen.getByRole('button', { name: /Export mesh/ });
    expect(mesh).toBeDisabled();
    expect(mesh).toHaveAttribute('title', 'Show a body before exporting.');
  });

  it('keeps a partial export available and says what it leaves out', () => {
    const reason = 'Duct 1 not exported: “Duct wall” failed to rebuild.';
    renderTopBar({ canExport: true, exportWithheld: reason });
    fileMenu().open = true;
    const exportStep = screen.getByRole('button', { name: /Export STEP/ });
    expect(exportStep).toBeEnabled();
    expect(exportStep).toHaveAttribute(
      'title',
      `Export all bodies as STEP. ${reason}`
    );
  });

  it('disables STEP and IGES, not the mesh export, for mesh references alone (#2097)', () => {
    const reason =
      'STEP and IGES need an exact solid, and every body in scope is a mesh reference (“Scan A”, “Scan B”). Export them as STL from Export mesh… instead.';
    renderTopBar({
      canExport: true,
      exactExport: { unavailableReason: reason, note: null, scopeLabel: null }
    });
    fileMenu().open = true;
    for (const name of [/^Export STEP/, /^Export IGES$/])
      expectExactExportOff(screen.getByRole('button', { name }), reason);
    expect(screen.getByRole('button', { name: /^Export mesh/ })).toBeEnabled();
  });

  it('says in the menu why STEP and IGES are off for mesh references alone, and counts them (#2460)', () => {
    const reason =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    renderTopBar({
      canExport: true,
      exactExport: {
        unavailableReason: reason,
        note: null,
        scopeLabel: 'exact bodies (0, 1 mesh reference left out)'
      }
    });
    fileMenu().open = true;
    const step = screen.getByRole('button', { name: /^Export STEP/ });
    expectExactExportOff(step, reason);
    expectExactExportOff(
      screen.getByRole('button', { name: 'Export IGES' }),
      reason
    );
    // One line under the row says it, in the menu rather than a tooltip a
    // finger cannot reach, and the row counts what it holds.
    expect(exactExportReasonLine()).toHaveTextContent(reason);
    expect(document.querySelectorAll('.topbar-menu-reason')).toHaveLength(1);
    expect(step).toHaveTextContent(
      'exact bodies (0, 1 mesh reference left out)'
    );
    expect(step).not.toHaveTextContent('all bodies');
  });

  it('keeps the rebuild warning in the description of STEP and IGES beside the mesh note (#2460)', () => {
    const withheld = 'Duct 1 not exported: “Duct wall” failed to rebuild.';
    const note =
      'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';
    renderTopBar({
      canExport: true,
      exportWithheld: withheld,
      exactExport: {
        unavailableReason: null,
        note,
        scopeLabel: 'exact bodies (1, 1 mesh reference left out)'
      }
    });
    fileMenu().open = true;
    for (const name of [/^Export STEP/, /^Export IGES$/])
      expectExactExportOn(
        screen.getByRole('button', { name }),
        `${withheld} ${note}`
      );
  });

  it('adds no line under STEP and IGES when they write the scope as it is (#2460)', () => {
    renderTopBar({ canExport: true });
    fileMenu().open = true;
    expect(exactExportReasonLine()).toBeNull();
    expectExactExportOn(screen.getByRole('button', { name: /^Export STEP/ }));
  });

  it("gates STEP and IGES by the row they export, not the active row's bodies (F06)", () => {
    // The active row hides every body; View shows a row with an exact one.
    renderTopBar({
      canExport: false,
      exportUnavailableReason: 'Every body is hidden',
      exactExportDisabledReason: null
    });
    fileMenu().open = true;
    for (const name of [/^Export STEP/, /^Export IGES$/])
      expectExactExportOn(screen.getByRole('button', { name }));
    expect(screen.getByRole('button', { name: /^Export mesh/ })).toBeDisabled();
  });

  it('reads the STEP and IGES plan while the File menu is open, and only then (#2097, #2102)', async () => {
    const released = vi.fn();
    const shown = vi.fn(() => released);
    renderTopBar({ canExport: true, onExactExportShown: shown });
    expect(shown).not.toHaveBeenCalled();
    fileMenu().open = true;
    await waitFor(() => expect(shown).toHaveBeenCalledTimes(1));
    expect(released).not.toHaveBeenCalled();
    fileMenu().open = false;
    await waitFor(() => expect(released).toHaveBeenCalledTimes(1));
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it('says Checking… in the task that opens the File menu, not a task later (#2913)', async () => {
    // As App does: the hold the open menu takes starts the plan's check,
    // and STEP and IGES say Checking… until it is read.
    renderTopBar({
      canExport: true,
      useParentProps: () => {
        const [held, setHeld] = useState(0);
        const onExactExportShown = useCallback(() => {
          setHeld((count) => count + 1);
          return () => setHeld((count) => count - 1);
        }, []);
        return {
          onExactExportShown,
          exactExportDisabledReason: held > 0 ? EXACT_EXPORT_CHECKING : null
        };
      }
    });
    const step = screen.getByRole('button', { name: /^Export STEP/ });
    expectExactExportOn(step);
    // Outside act(), so React schedules its work as in a browser: the toggle
    // is a discrete event, rendered in a microtask of its own task. Anything
    // left to a later task (a passive effect's update) has not run when the
    // microtasks below have.
    const actEnvironment = (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT;
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false;
    try {
      const toggled = new Promise<void>((resolve) =>
        fileMenu().addEventListener('toggle', () => resolve(), { once: true })
      );
      fileMenu().open = true;
      await toggled;
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expectExactExportOff(step, EXACT_EXPORT_CHECKING);
    } finally {
      (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
    // The closed menu lets the hold go, and STEP says its scope again.
    fileMenu().open = false;
    await waitFor(() => expectExactExportOn(step));
  });

  it('never opens on STEP on while the plan of a mesh-only row View just switched to is unread (#2942)', async () => {
    const meshOnly =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    // As App does for the row View shows: switching to it closed the menu
    // (the press outside), so nothing has read its plan. The opening's
    // hold starts the check; the plan lands a little later, refused.
    renderTopBar({
      canExport: true,
      useParentProps: () => {
        const [held, setHeld] = useState(0);
        const [read, setRead] = useState(false);
        const onExactExportShown = useCallback(() => {
          setHeld((count) => count + 1);
          return () => setHeld((count) => count - 1);
        }, []);
        useEffect(() => {
          if (held === 0 || read) return;
          const timer = setTimeout(() => setRead(true), 20);
          return () => clearTimeout(timer);
        }, [held, read]);
        return {
          onExactExportShown,
          exactExportUnread: held === 0 && !read,
          exactExportDisabledReason: read
            ? meshOnly
            : held > 0
              ? EXACT_EXPORT_CHECKING
              : null
        };
      }
    });
    const step = screen.getByRole('button', { name: /^Export STEP/ });
    const iges = screen.getByRole('button', { name: 'Export IGES' });
    const actEnvironment = (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT;
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false;
    // Every state STEP and IGES pass through from the opening to the plan.
    const seen: { step: string | null; iges: string | null }[] = [];
    const record = () =>
      seen.push({
        step: step.getAttribute('aria-disabled') && step.getAttribute('title'),
        iges: iges.getAttribute('aria-disabled') && iges.getAttribute('title')
      });
    const observer = new MutationObserver(record);
    observer.observe(fileMenu(), {
      subtree: true,
      attributes: true,
      childList: true,
      characterData: true
    });
    try {
      // The browser shows the menu open now; `toggle`, which takes the
      // hold, comes a task later.
      fileMenu().open = true;
      record();
      expectExactExportOff(step, EXACT_EXPORT_CHECKING);
      expectExactExportOff(iges, EXACT_EXPORT_CHECKING);
      await waitFor(() => expect(step).toHaveAttribute('title', meshOnly));
      record();
    } finally {
      observer.disconnect();
      (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
    // Off throughout: Checking… until the plan, then its refusal.
    expect(seen.length).toBeGreaterThan(1);
    for (const state of seen)
      expect([EXACT_EXPORT_CHECKING, meshOnly]).toContain(state.step);
    for (const state of seen) expect(state.iges).toBe(state.step);
    expect(seen.map((state) => state.step)).toContain(EXACT_EXPORT_CHECKING);
  });

  it('says Checking… in a closed menu only for an unread plan, never over a known reason (#2942)', () => {
    renderTopBar({
      canExport: true,
      useParentProps: () => ({
        exactExportUnread: false,
        exactExportDisabledReason: null
      })
    });
    expectExactExportOn(screen.getByRole('button', { name: /^Export STEP/ }));
    cleanup();
    const reason = 'Close the saved version preview to export.';
    renderTopBar({
      canExport: true,
      useParentProps: () => ({
        exactExportUnread: true,
        exactExportDisabledReason: reason
      })
    });
    expectExactExportOff(
      screen.getByRole('button', { name: /^Export STEP/ }),
      reason
    );
  });

  it('says why STEP and IGES of the row on screen cannot start (F06)', () => {
    const reason =
      'Configuration "Wide": Parameter "width": Unknown identifier "nosuch" in expression.';
    renderTopBar({ canExport: true, exactExportDisabledReason: reason });
    fileMenu().open = true;
    for (const name of [/^Export STEP/, /^Export IGES$/])
      expectExactExportOff(screen.getByRole('button', { name }), reason);
    expect(screen.getByRole('button', { name: /^Export mesh/ })).toBeEnabled();
  });

  it('names the mesh references STEP and IGES leave out of a mixed scope (#2102)', () => {
    const note =
      'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';
    renderTopBar({
      canExport: true,
      exactExport: {
        unavailableReason: null,
        note,
        scopeLabel: 'exact bodies (3, 1 mesh reference left out)'
      }
    });
    fileMenu().open = true;
    const step = screen.getByRole('button', { name: /^Export STEP/ });
    expectExactExportOn(step, note);
    // #2460: in the menu, not only in the tooltip, for a finger.
    expect(exactExportReasonLine()).toHaveTextContent(note);
    expect(step).toHaveTextContent(
      'exact bodies (3, 1 mesh reference left out)'
    );
    expect(step).toHaveAttribute(
      'title',
      `Export exact bodies (3, 1 mesh reference left out) as STEP. ${note}`
    );
    const iges = screen.getByRole('button', { name: 'Export IGES' });
    expectExactExportOn(iges, note);
    expect(iges.getAttribute('title')).toContain(note);
    // The mesh export writes every body, the reference included.
    expect(
      screen.getByRole('button', { name: /^Export mesh/ })
    ).toHaveAttribute(
      'title',
      'Export all bodies as 3MF, STL, OBJ, glTF or PLY'
    );
  });

  it('separates Export from Import with a rule', () => {
    renderTopBar();
    const exportLabel = [
      ...fileMenu().querySelectorAll('.topbar-menu-label')
    ].find((label) => label.textContent === 'Export')!;
    expect(exportLabel.previousElementSibling).toHaveClass('topbar-menu-sep');
  });

  it('hands focus to the File button before a menu item opens a dialog', () => {
    // The dialog restores focus to its opener; a menu item hidden inside the
    // closed menu could not take it, and focus fell to <body>.
    const { onSaveAs, onOpenMeshExport } = renderTopBar({ canExport: true });
    const summary = fileMenu().querySelector('summary')!;

    fileMenu().open = true;
    const saveAs = screen.getByRole('button', { name: /^Save revision as…/ });
    saveAs.focus();
    fireEvent.click(saveAs);
    expect(onSaveAs).toHaveBeenCalledOnce();
    expect(fileMenu().open).toBe(false);
    expect(summary).toHaveFocus();

    fileMenu().open = true;
    const mesh = screen.getByRole('button', { name: /^Export mesh…/ });
    mesh.focus();
    fireEvent.click(mesh);
    expect(onOpenMeshExport).toHaveBeenCalledOnce();
    expect(fileMenu().open).toBe(false);
    expect(summary).toHaveFocus();
  });

  it('closes before a STEP export so its progress is not hidden behind it', () => {
    const { onExportStep } = renderTopBar({ canExport: true });
    const summary = fileMenu().querySelector('summary')!;
    fileMenu().open = true;
    const step = screen.getByRole('button', { name: /^Export STEP/ });
    step.focus();
    fireEvent.click(step);
    expect(onExportStep).toHaveBeenCalledOnce();
    expect(fileMenu().open).toBe(false);
    expect(summary).toHaveFocus();
  });

  it('closes before a project export so its notice is not hidden behind it (#2430)', () => {
    const onExportProject = vi.fn();
    renderTopBar({ useParentProps: () => ({ onExportProject }) });
    const summary = fileMenu().querySelector('summary')!;
    fileMenu().open = true;
    const exportProject = screen.getByRole('button', {
      name: /^Export project/
    });
    exportProject.focus();
    fireEvent.click(exportProject);
    expect(onExportProject).toHaveBeenCalledOnce();
    expect(fileMenu().open).toBe(false);
    expect(summary).toHaveFocus();
  });

  it('closes when focus tabs out of it', () => {
    renderTopBar();
    fileMenu().open = true;
    const last = screen.getByRole('button', { name: /^Export mesh…/ });
    const settings = screen.getByRole('button', { name: 'Open settings' });
    last.focus();
    // Moving between its own items keeps it open.
    fireEvent.blur(last, {
      relatedTarget: screen.getByRole('button', { name: /^Export STEP/ })
    });
    expect(fileMenu().open).toBe(true);
    fireEvent.blur(last, { relatedTarget: settings });
    expect(fileMenu().open).toBe(false);
  });

  it('leaves the support exports to Settings and the palette', () => {
    // Export diagnostics and Export interaction log closed the menu as a
    // Troubleshooting group; they are support tools, not file work.
    renderTopBar({ canExport: true });
    fileMenu().open = true;
    expect(screen.queryByText('Troubleshooting')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /diagnostics|interaction log/i })
    ).not.toBeInTheDocument();
  });
});

describe('TopBar project title', () => {
  function titleButton() {
    return screen.getByRole('button', { name: 'Rename project Plate' });
  }

  it('carries the name it shows in its accessible name', () => {
    renderTopBar();
    expect(titleButton()).toHaveTextContent('Plate');
  });

  it('does not answer to a command named like the project', () => {
    renderTopBar({ projectName: 'Fillet retarget' });
    expect(screen.queryByRole('button', { name: /^Fillet/ })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Rename project Fillet retarget' })
    ).toBeInTheDocument();
  });

  it('heads the page with the project’s name', () => {
    renderTopBar();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Plate' })
    ).toContainElement(
      screen.getByRole('button', { name: 'Rename project Plate' })
    );
  });

  it('returns focus to the title after a rename is committed', () => {
    const { onRenameProject } = renderTopBar();
    fireEvent.click(titleButton());
    const input = screen.getByRole('textbox', { name: 'Project name' });
    fireEvent.change(input, { target: { value: 'Bracket' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRenameProject).toHaveBeenCalledWith('Bracket');
    expect(titleButton()).toHaveFocus();
  });

  it('returns focus to the title after a rename is abandoned', () => {
    const { onRenameProject } = renderTopBar();
    fireEvent.click(titleButton());
    const input = screen.getByRole('textbox', { name: 'Project name' });
    fireEvent.change(input, { target: { value: 'Bracket' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onRenameProject).not.toHaveBeenCalled();
    expect(titleButton()).toHaveFocus();
  });

  it('leaves focus where it went when a click elsewhere commits', () => {
    renderTopBar();
    fireEvent.click(titleButton());
    const input = screen.getByRole('textbox', { name: 'Project name' });
    const settings = screen.getByRole('button', { name: 'Open settings' });
    settings.focus();
    fireEvent.blur(input, { relatedTarget: settings });
    expect(settings).toHaveFocus();
  });
});

describe('TopBar encryption indicator', () => {
  // The lock loads on demand, out of the entry chunk.
  beforeAll(() => preloadEncryptionIndicator());

  const indicator = (
    status: EncryptionIndicatorProps['status'],
    extra: Partial<EncryptionIndicatorProps> = {}
  ): EncryptionIndicatorProps => ({
    status,
    onOpenEncryptionSettings: vi.fn(),
    ...extra
  });

  it('shows nothing new for a plaintext project', () => {
    renderTopBar({ signedIn: true, saveState: 'synced' });
    expect(screen.queryByText('End-to-end encrypted')).toBeNull();
    expect(screen.queryByLabelText(/End-to-end encrypted/)).toBeNull();
    expect(document.querySelector('.encryption-menu')).toBeNull();
  });

  it('names a verified project by the shelf badge’s words', () => {
    renderTopBar({ encryption: indicator({ state: 'verified' }) });
    const lock = screen.getByLabelText('End-to-end encrypted');
    expect(lock.tagName).toBe('SUMMARY');
    expect(lock).toHaveAttribute('title', 'End-to-end encrypted');
    expect(lock.closest('details')).toHaveAttribute(
      'data-encryption-state',
      'verified'
    );
    fireEvent.click(lock);
    expect(lock.closest('details')).toHaveAttribute('open');
    expect(screen.getByText('Verified')).toBeVisible();
    expect(screen.getByText(/signed by one of your devices/)).toBeVisible();
    // No claim the account cannot fork or roll back (ADR-024).
    expect(
      document.querySelector('.encryption-menu-panel')
    ).not.toHaveTextContent(/cannot (fork|roll back)|zero.knowledge|military/i);
  });

  it('shows a warning-styled lock while a verification warning is active', () => {
    renderTopBar({
      encryption: indicator({
        state: 'warning',
        warning: {
          kind: 'stale-head',
          signedAt: Date.UTC(2026, 9, 1, 9),
          updatedAt: Date.UTC(2026, 9, 2, 9)
        }
      })
    });
    const lock = screen.getByLabelText(
      'End-to-end encrypted · verification warning'
    );
    expect(lock.closest('details')).toHaveClass('is-warning');
    fireEvent.click(lock);
    expect(screen.getByText('Verification warning')).toBeVisible();
    expect(
      screen.getByText(/cannot tell whether a newer version was left out/)
    ).toBeVisible();
    expect(screen.getByText(/^Signed .* · last activity .*$/)).toBeVisible();
  });

  it('prompts to unlock in Settings › Encryption when keys are locked', () => {
    const onOpenEncryptionSettings = vi.fn();
    renderTopBar({
      encryption: indicator({ state: 'locked' }, { onOpenEncryptionSettings })
    });
    const lock = screen.getByLabelText(
      'End-to-end encrypted · encryption locked'
    );
    fireEvent.click(lock);
    expect(screen.getByText('Locked on this device')).toBeVisible();
    expect(
      screen.getByText(
        'Unlock encryption on this device (Settings › Encryption) to open or save encrypted projects.'
      )
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: 'Encryption settings' })
    );
    expect(onOpenEncryptionSettings).toHaveBeenCalledTimes(1);
    expect(lock.closest('details')).not.toHaveAttribute('open');
  });

  it('reports a failed verification in its own words', () => {
    renderTopBar({
      encryption: indicator({
        state: 'problem',
        problem:
          'The head was written under an older key epoch than this browser already accepted.'
      })
    });
    const lock = screen.getByLabelText(
      'End-to-end encrypted · verification failed'
    );
    expect(lock.closest('details')).toHaveClass('is-problem');
    fireEvent.click(lock);
    expect(screen.getByText('Verification failed')).toBeVisible();
    expect(
      screen.getByText(/older key epoch than this browser already accepted/)
    ).toBeVisible();
    expect(screen.queryByText(/needs repair/)).toBeNull();
  });

  it('shows a problem while the account copy needs repair and autosave waits', () => {
    renderTopBar({
      saveState: 'repair',
      encryption: indicator({ state: 'verified' }, { needsRepair: true })
    });
    const lock = screen.getByLabelText('End-to-end encrypted · repair needed');
    expect(lock.closest('details')).toHaveAttribute(
      'data-encryption-state',
      'problem'
    );
    fireEvent.click(lock);
    expect(
      screen.getByText(
        'The account copy needs repair. Your work remains saved on this device; click Repair needed to retry.'
      )
    ).toBeVisible();
  });

  // Issue #1704: retrying cannot verify a copy secured by keys the account
  // no longer has, so the problem's own next step replaces "retry".
  it('gives a discontinued owner identity its own next step, not a retry', () => {
    renderTopBar({
      saveState: 'repair',
      encryption: indicator(
        { state: 'problem', problem: IDENTITY_DISCONTINUED_PROBLEM },
        { needsRepair: true }
      )
    });
    fireEvent.click(
      screen.getByLabelText('End-to-end encrypted · verification failed')
    );
    expect(screen.getByText(IDENTITY_DISCONTINUED_PROBLEM)).toBeVisible();
    expect(screen.queryByText(/click Repair needed to retry/)).toBeNull();
  });

  // Issue #1704: a record the account dropped does not come back on a
  // retry; the problem names where the owner restores it.
  it('sends a withdrawn verification record to its recovery, not a retry', () => {
    renderTopBar({
      saveState: 'repair',
      encryption: indicator(
        { state: 'problem', problem: AUTHORITY_WITHDRAWN_PROBLEM },
        { needsRepair: true }
      )
    });
    fireEvent.click(
      screen.getByLabelText('End-to-end encrypted · verification failed')
    );
    expect(screen.getByText(AUTHORITY_WITHDRAWN_PROBLEM)).toBeVisible();
    expect(AUTHORITY_WITHDRAWN_PROBLEM).toMatch(
      /Settings › Encryption › Advanced encryption settings › Encrypted project recovery/
    );
    expect(screen.queryByText(/click Repair needed to retry/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Encryption settings' })
    ).toBeVisible();
  });

  it('says nothing is verified before this page opens or saves a version', () => {
    renderTopBar({ encryption: indicator({ state: 'unverified' }) });
    const lock = screen.getByLabelText(
      'End-to-end encrypted · not verified yet'
    );
    fireEvent.click(lock);
    expect(screen.getByText('Not verified yet')).toBeVisible();
  });

  it('shows the project state code in full only when one is given', () => {
    renderTopBar({ encryption: indicator({ state: 'verified' }) });
    fireEvent.click(screen.getByLabelText('End-to-end encrypted'));
    expect(screen.queryByText('Project state code')).toBeNull();
  });

  it('carries a slot for the project state code', () => {
    const code = '0123 4567 89ab cdef 0123 4567 89ab cdef';
    renderTopBar({
      encryption: indicator({ state: 'verified' }, { projectStateCode: code })
    });
    fireEvent.click(screen.getByLabelText('End-to-end encrypted'));
    expect(screen.getByText('Project state code')).toBeVisible();
    expect(screen.getByText(code).tagName).toBe('CODE');
  });

  it('copies the project state code', async () => {
    const code = '0123 4567 89ab cdef 0123 4567 89ab cdef';
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });
    renderTopBar({
      encryption: indicator({ state: 'verified' }, { projectStateCode: code })
    });
    fireEvent.click(screen.getByLabelText('End-to-end encrypted'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Copy project state code' })
    );
    expect(writeText).toHaveBeenCalledWith(code);
    expect(
      await screen.findByRole('button', { name: 'Copied project state code' })
    ).toBeVisible();
  });

  it('shuts the padlock only once a version is verified', () => {
    const shackle = (status: EncryptionIndicatorProps['status']) => {
      renderTopBar({ encryption: indicator(status) });
      const lock = document.querySelector('.encryption-indicator');
      const value =
        lock?.querySelector('[data-shackle]')?.getAttribute('data-shackle') ??
        null;
      cleanup();
      return value;
    };
    expect(shackle({ state: 'verified' })).toBe('closed');
    expect(shackle({ state: 'unverified' })).toBe('open');
    expect(shackle({ state: 'warning' })).toBe('open');
    expect(shackle({ state: 'locked' })).toBe('keyhole');
    expect(shackle({ state: 'problem', problem: 'Bad head.' })).toBeNull();
  });

  it('closes on Escape and hands focus back to the lock', () => {
    renderTopBar({ encryption: indicator({ state: 'verified' }) });
    const lock = screen.getByLabelText('End-to-end encrypted');
    fireEvent.click(lock);
    const settings = screen.getByRole('button', {
      name: 'Encryption settings'
    });
    settings.focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(lock.closest('details')).not.toHaveAttribute('open');
    expect(lock).toHaveFocus();
  });
});

// Design review I73: a share-link visitor saw "Local only", "Signed out" and
// "Offline", none of them true of the session, and an unlabelled Make a copy.
describe('TopBar share-link session', () => {
  it.each([
    ['tweak', 'Shared model · Tweak only'],
    ['view', 'Shared model · View only']
  ] as const)(
    'names a %s session and offers a labelled Make a copy',
    (mode, label) => {
      const onMakeCopy = vi.fn();
      renderTopBar({ saveState: 'local', shareSession: { mode, onMakeCopy } });
      const chip = screen.getByRole('status', { name: label });
      expect(chip).toBeVisible();
      // One word on the bar; the access is in the name and tooltip.
      expect(chip.textContent).toBe('Shared');
      expect(screen.queryByText('Local only')).toBeNull();
      expect(screen.queryByText('Signed out')).toBeNull();
      expect(
        screen.queryByRole('button', { name: /Sign in to share/ })
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Make a copy' }));
      expect(onMakeCopy).toHaveBeenCalledOnce();
    }
  );

  it('offers the owner of the shared project their project, not a copy of it', () => {
    const onMakeCopy = vi.fn();
    const onOpenOwnProject = vi.fn();
    renderTopBar({
      saveState: 'local',
      shareSession: { mode: 'tweak', onMakeCopy, onOpenOwnProject }
    });
    expect(screen.queryByRole('button', { name: 'Make a copy' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open your project' }));
    expect(onOpenOwnProject).toHaveBeenCalledOnce();
    expect(onMakeCopy).not.toHaveBeenCalled();
  });
});

// A shared link's visitor sees only the modes the link opens, not greyed
// tabs that each said "Make a copy".
describe('TopBar share-link modes', () => {
  const locked = {
    buildModeDisabledReason: 'This is a shared link',
    assembleModeDisabledReason: 'Not on a shared link',
    drawingModeDisabledReason: 'This link shares no drawings'
  };

  it('offers only View and Tweak on a tweak link', () => {
    renderTopBar({
      ...locked,
      shareSession: { mode: 'tweak', onMakeCopy: vi.fn() }
    });
    const modes = screen.getByRole('group', { name: 'Workspace mode' });
    expect(
      within(modes)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['View', 'Tweak']);
  });

  it('draws no mode switch when View is all a link opens', () => {
    renderTopBar({
      ...locked,
      tweakModeDisabledReason: 'This link is view only',
      shareSession: { mode: 'view', onMakeCopy: vi.fn() }
    });
    expect(
      screen.queryByRole('group', { name: 'Workspace mode' })
    ).not.toBeInTheDocument();
  });

  it('keeps locked modes visible, with their reason, outside a share link', () => {
    renderTopBar(locked);
    const modes = screen.getByRole('group', { name: 'Workspace mode' });
    expect(within(modes).getByRole('button', { name: 'Build' })).toBeDisabled();
  });
});

// Design review I8: one name for the unreachable cloud, and no call to an
// archive that can only fail while signed out.
describe('TopBar signed out', () => {
  it('names an unreachable cloud as the start screen and Settings do', () => {
    renderTopBar({ accountState: 'unavailable' });
    const chip = screen.getByRole('status', {
      name: /^Cloud unavailable\. Projects still save on this device/
    });
    expect(chip).toHaveTextContent('Cloud unavailable');
  });

  it('disables Archive local sources with its reason and raises no dot', () => {
    renderTopBar({ localOnlySourceCount: 1 });
    expect(document.querySelector('.file-menu-attention')).toBeNull();
    const archive = screen.getByRole('button', {
      name: /Archive local sources/,
      hidden: true
    });
    expect(archive).toBeDisabled();
    expect(archive).toHaveTextContent('Sign in to archive imports');
  });

  it('keeps the archive and its dot for a signed-in project', () => {
    renderTopBar({ localOnlySourceCount: 1, signedIn: true });
    expect(document.querySelector('.file-menu-attention')).not.toBeNull();
    expect(
      screen.getByRole('button', {
        name: /Archive local sources/,
        hidden: true
      })
    ).toBeEnabled();
  });
});

describe('TopBar File menu STEP and IGES while off (P3)', () => {
  const fileMenu = () =>
    document.querySelector<HTMLDetailsElement>('details.file-menu')!;

  it('keeps them in the Tab order, says why to assistive tech, and does nothing when pressed', () => {
    const { onExportStep, onExportIges } = renderTopBar({
      canExport: true,
      exactExport: {
        unavailableReason: 'Checking…',
        note: null,
        scopeLabel: null
      }
    });
    fileMenu().open = true;
    const step = screen.getByRole('button', { name: /^Export STEP/ });
    const iges = screen.getByRole('button', { name: /^Export IGES$/ });
    for (const button of [step, iges]) {
      expectExactExportOff(button, 'Checking…');
      // Focusable: Tab reaches it.
      button.focus();
      expect(button).toHaveFocus();
      fireEvent.click(button);
      fireEvent.keyDown(button, { key: 'Enter' });
    }
    expect(onExportStep).not.toHaveBeenCalled();
    expect(onExportIges).not.toHaveBeenCalled();
    // The menu stays open: the press was a no-op.
    expect(fileMenu().open).toBe(true);
  });
});
