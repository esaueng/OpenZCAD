import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountDeletionPreview } from '@openzcad/shared';
import { api, ApiError } from '../lib/api';
import {
  CloudDataDeletionDialog,
  deletionFailureMessage
} from './CloudDataDeletionDialog';
import { setPersonalInfoVisible, usePersonalInfoVisible } from './PersonalInfo';

/** What the rest of the app reads from the shared switch. */
function ElsewhereInTheApp() {
  return (
    <output aria-label="Personal info elsewhere">
      {usePersonalInfoVisible() ? 'shown' : 'hidden'}
    </output>
  );
}

const preview: AccountDeletionPreview = {
  confirmationKind: 'phrase',
  confirmationText: 'DELETE PROJECTS',
  projectCount: 2,
  documentBytes: 1_024,
  revisionBytes: 2_048,
  revisionCount: 5,
  collaboratorCount: 0,
  plaintextProjectCount: 2
};

describe('CloudDataDeletionDialog', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * The field mounts with the preview, after opening had already focused
   * Cancel, so the `initialFocusRef` the dialog asks for never applied.
   */
  it('focuses the confirmation field once the preview arrives', async () => {
    let arrive!: (value: AccountDeletionPreview) => void;
    vi.spyOn(api, 'accountDeletionPreview').mockReturnValue(
      new Promise((resolve) => {
        arrive = resolve;
      })
    );
    render(
      <CloudDataDeletionDialog
        scope="projects"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await act(async () => arrive(preview));

    expect(screen.getByLabelText('Deletion confirmation')).toHaveFocus();
    expect(
      screen.getByText(/at least 3 KiB of document and revision data/)
    ).toBeVisible();
  });

  // Design review I84: nothing said what deleting the profile does to
  // encryption keys.
  it.each([
    ['profile', true],
    ['all', true],
    ['projects', false]
  ] as const)(
    'for %s, says whether the encryption keys go too',
    async (scope, shown) => {
      vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue(preview);
      render(
        <CloudDataDeletionDialog
          scope={scope}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      );
      await screen.findByLabelText('Deletion confirmation');
      const sentence = screen.queryByText(
        /Your recovery key will no longer unlock anything\./
      );
      if (shown) expect(sentence).toBeVisible();
      else expect(sentence).toBeNull();
    }
  );

  it('explains which retained projects lose or keep collaborator access', async () => {
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
      ...preview,
      projectCount: 2,
      collaboratorCount: 2,
      plaintextProjectCount: 1,
      encryptedProjectCount: 1
    });
    render(
      <CloudDataDeletionDialog
        scope="profile"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(
      await screen.findByText(
        /Sharing for 1 retained unencrypted project will be revoked\. Any collaborators will lose access, and share links and invitations for that project will stop working\./
      )
    ).toBeVisible();
    expect(
      screen.getByText(
        /Account-linked assistant usage will be deleted.*secret-keyed monthly marker/
      )
    ).toBeVisible();
    expect(
      screen.getByText(/Your projects will stay anonymously owned/)
    ).toBeVisible();
    expect(
      screen.getByText(
        /Profile deletion does not revoke collaborator access to 1 retained end-to-end encrypted project\./
      )
    ).toBeVisible();
  });

  it.each(['profile', 'all'] as const)(
    'discloses the monthly marker for %s deletion',
    async (scope) => {
      vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue(preview);
      render(
        <CloudDataDeletionDialog
          scope={scope}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      );
      expect(
        await screen.findByText(/credit, refund-limit and cost counters remain/)
      ).toBeVisible();
      expect(
        screen.getByText(
          /The marker contains no email, account ID, project data or request IDs/
        )
      ).toBeVisible();
    }
  );

  it('warns without an exact count when an older server omits the plaintext count', async () => {
    const { plaintextProjectCount: _omitted, ...olderPreview } = preview;
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue(olderPreview);
    render(
      <CloudDataDeletionDialog
        scope="profile"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(
      await screen.findByText(
        /Sharing on retained unencrypted projects will be revoked: collaborators lose access, and the projects’ share links and invitations stop working\./
      )
    ).toBeVisible();
    expect(
      screen.getByText(
        'Your owned cloud projects, including any in Trash, will be retained under a minimal anonymous ownership record.'
      )
    ).toBeVisible();
  });

  it('uses the all-status project total when retained projects include Trash', async () => {
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
      ...preview,
      projectCount: 2,
      plaintextProjectCount: 1,
      encryptedProjectCount: 1
    });
    render(
      <CloudDataDeletionDialog
        scope="profile"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(
      await screen.findByText(
        '2 owned cloud projects will be retained under a minimal anonymous ownership record.'
      )
    ).toBeVisible();
    expect(
      screen.getByText(/Sharing for 1 retained unencrypted project/)
    ).toBeVisible();
    expect(
      screen.getByText(
        /Profile deletion does not revoke collaborator access to 1 retained end-to-end encrypted project\./
      )
    ).toBeVisible();
  });

  it('does not claim unencrypted sharing is revoked when every retained project is encrypted', async () => {
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
      ...preview,
      collaboratorCount: 2,
      plaintextProjectCount: 0,
      encryptedProjectCount: 2
    });
    render(
      <CloudDataDeletionDialog
        scope="profile"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    await screen.findByLabelText('Deletion confirmation');
    expect(
      screen.queryByText(/Any collaborators will lose access/)
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /Profile deletion does not revoke collaborator access to 2 retained end-to-end encrypted projects\. Share links to those projects will stop working\./
      )
    ).toBeVisible();
  });

  it('omits project-sharing impact when no projects are retained', async () => {
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
      ...preview,
      projectCount: 0,
      collaboratorCount: 0,
      plaintextProjectCount: 0,
      encryptedProjectCount: 0
    });
    render(
      <CloudDataDeletionDialog
        scope="profile"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    await screen.findByLabelText('Deletion confirmation');
    expect(
      screen.queryByText(/Share links and invitations for/)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Profile deletion does not revoke collaborator access/)
    ).not.toBeInTheDocument();
  });

  // Issue #1704: a profile deletion keeps encrypted projects but erases
  // the keys that open them; the dialog says so and acknowledges the count
  // it showed, which the server checks.
  it.each([
    ['profile', 2, true, 2],
    ['profile', 0, false, 0],
    ['all', 2, false, undefined]
  ] as const)(
    'for %s with %i encrypted projects, warns (%s) and acknowledges %s',
    async (scope, encryptedProjectCount, warned, acknowledged) => {
      const user = userEvent.setup();
      vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
        ...preview,
        encryptedProjectCount
      });
      const onConfirm = vi.fn(async () => {});
      render(
        <CloudDataDeletionDialog
          scope={scope}
          onConfirm={onConfirm}
          onClose={vi.fn()}
        />
      );
      await user.type(
        await screen.findByLabelText('Deletion confirmation'),
        'DELETE PROJECTS'
      );
      const warning = screen.queryByText(
        /kept projects are end-to-end encrypted with those keys\. Your account will not be able to open their cloud copies again/
      );
      if (warned) expect(warning).toBeVisible();
      else expect(warning).toBeNull();
      await user.click(
        screen.getByRole('button', {
          name:
            scope === 'profile'
              ? 'Delete cloud profile'
              : 'Delete all cloud data'
        })
      );
      expect(onConfirm).toHaveBeenCalledWith(
        scope,
        'DELETE PROJECTS',
        acknowledged
      );
    }
  );

  it('keeps focus on the delete button while it runs and after it fails', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue(preview);
    let fail!: (error: Error) => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        })
    );
    const onClose = vi.fn();
    render(
      <CloudDataDeletionDialog
        scope="projects"
        onConfirm={onConfirm}
        onClose={onClose}
      />
    );
    await user.type(
      await screen.findByLabelText('Deletion confirmation'),
      'DELETE PROJECTS'
    );
    const confirm = screen.getByRole('button', {
      name: 'Delete cloud projects'
    });
    await user.click(confirm);

    const deleting = screen.getByRole('button', { name: 'Deleting…' });
    expect(deleting).toBe(confirm);
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveFocus();
    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => fail(new Error('Deletion failed upstream.')));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Deletion failed upstream.'
    );
    expect(confirm).not.toHaveAttribute('aria-disabled');
    expect(confirm).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('blurs a stand-in for the email until it is clicked', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
      ...preview,
      confirmationKind: 'email',
      confirmationText: 'person@example.com'
    });
    render(
      <CloudDataDeletionDialog
        scope="profile"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const show = await screen.findByRole('button', {
      name: 'Show personal info'
    });
    expect(show.closest('span')).toHaveTextContent(/^Type .+ to confirm$/);
    expect(document.body.innerHTML).not.toContain('person@example.com');
    const field = screen.getByLabelText('Deletion confirmation');
    act(() => field.blur());
    expect(field).toHaveAttribute('type', 'password');
    // Not inside a label: a label with no target takes its first labelable
    // descendant, which would make the reveal button the label's control.
    expect(show.closest('label')).toBeNull();
    await user.click(show);
    expect(
      screen.getByRole('button', { name: 'person@example.com' })
    ).toBeVisible();
    // Clicking the text inside the label reveals it without moving focus to
    // the field, which would also unmask it for another reason.
    expect(field).not.toHaveFocus();
    expect(field).toHaveAttribute('type', 'text');
  });

  // One switch for the whole app: the dialog used to keep its own, so an
  // email shown in Settings was hidden again here, and showing it here did
  // not reach Settings or project sharing.
  it('follows the shared personal info switch both ways', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
      ...preview,
      confirmationKind: 'email',
      confirmationText: 'person@example.com'
    });
    act(() => setPersonalInfoVisible(true));
    render(
      <>
        <ElsewhereInTheApp />
        <CloudDataDeletionDialog
          scope="profile"
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />
      </>
    );

    // Shown elsewhere, it opens shown.
    const shown = await screen.findByRole('button', {
      name: 'person@example.com'
    });
    const field = screen.getByLabelText('Deletion confirmation');
    act(() => field.blur());
    expect(field).toHaveAttribute('type', 'text');

    // Hidden here, it is hidden everywhere.
    await user.click(shown);
    expect(document.body.innerHTML).not.toContain('person@example.com');
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Personal info elsewhere')).toHaveTextContent(
      'hidden'
    );

    // And shown here, everywhere.
    await user.click(
      screen.getByRole('button', { name: 'Show personal info' })
    );
    expect(screen.getByLabelText('Personal info elsewhere')).toHaveTextContent(
      'shown'
    );
  });

  // Design review I78: the masked email field hid typos, and a mismatch only
  // left the button disabled.
  it('unmasks the email while typing and says when it does not match', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
      ...preview,
      confirmationKind: 'email',
      confirmationText: 'person@example.com'
    });
    render(
      <CloudDataDeletionDialog
        scope="profile"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const field = await screen.findByLabelText('Deletion confirmation');
    // The field commits before the effect that moves focus onto it runs, so
    // a slow runner can find it while Cancel still has focus (#2848).
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute('type', 'text');
    // A prefix of the address is not yet a mismatch.
    await user.type(field, 'person@');
    expect(screen.queryByText(/doesn’t match/)).toBeNull();
    await user.type(field, 'exmaple.com');
    expect(
      screen.getByText('That doesn’t match your account’s email address.')
    ).toBeVisible();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await user.tab();
    expect(field).toHaveAttribute('type', 'password');
    expect(
      screen.getByText('That doesn’t match your account’s email address.')
    ).toBeVisible();
  });

  // Design review I84.
  it('offers to download the data first', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue(preview);
    const onDownloadFirst = vi.fn();
    render(
      <CloudDataDeletionDialog
        scope="projects"
        onConfirm={vi.fn()}
        onClose={vi.fn()}
        onDownloadFirst={onDownloadFirst}
      />
    );
    await user.click(
      await screen.findByRole('button', { name: 'Download your data first' })
    );
    expect(onDownloadFirst).toHaveBeenCalledOnce();
  });

  it('says a server failure may have stopped partway, and a refusal did nothing', () => {
    expect(
      deletionFailureMessage(new ApiError(500, 'Internal error.'))
    ).toMatch(
      /Internal error\. Deletion may have stopped partway.*Nothing on this device was deleted\. Try again to finish\./
    );
    expect(
      deletionFailureMessage(
        new ApiError(400, 'Type your email address exactly to continue.')
      )
    ).toBe('Type your email address exactly to continue.');
  });

  it('does not say deletion stopped partway when its module never loaded', () => {
    const message = deletionFailureMessage(
      new TypeError(
        'Failed to fetch dynamically imported module: /assets/cloudDataDeletionRun-x.js'
      )
    );
    expect(message).not.toMatch(/stopped partway/);
    expect(message).not.toMatch(/cloudDataDeletionRun/);
  });
});
