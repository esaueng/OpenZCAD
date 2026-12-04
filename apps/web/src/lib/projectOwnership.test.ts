import { describe, expect, it } from 'vitest';
import { commentPanelRole, ownsProject } from './projectOwnership';

const OWNER = 'user_owner';
const EDITOR = 'user_editor';

describe('commentPanelRole (L08, #2618)', () => {
  it('takes an encrypted project’s owner from the verified roles, not the document', () => {
    // An editor saved a version naming themselves the owner.
    const claimed = {
      encrypted: true,
      verifiedOwnerUserId: OWNER,
      collaborationRole: 'editor' as const,
      documentOwnerUserId: EDITOR
    };
    expect(commentPanelRole({ ...claimed, sessionUserId: EDITOR })).toBe(
      'viewer'
    );
    expect(commentPanelRole({ ...claimed, sessionUserId: OWNER })).toBe(
      'owner'
    );
  });

  it('makes nobody an encrypted project’s owner until the roles are read', () => {
    for (const verifiedOwnerUserId of [undefined, null])
      expect(
        commentPanelRole({
          encrypted: true,
          sessionUserId: OWNER,
          verifiedOwnerUserId,
          collaborationRole: 'owner',
          documentOwnerUserId: OWNER
        })
      ).toBe('viewer');
    expect(
      commentPanelRole({
        encrypted: true,
        sessionUserId: null,
        verifiedOwnerUserId: null,
        collaborationRole: null,
        documentOwnerUserId: null
      })
    ).toBe('viewer');
  });

  it('keeps a plaintext project’s role as before', () => {
    const plain = {
      encrypted: false,
      verifiedOwnerUserId: undefined,
      documentOwnerUserId: OWNER
    };
    expect(
      commentPanelRole({
        ...plain,
        sessionUserId: EDITOR,
        collaborationRole: 'editor'
      })
    ).toBe('editor');
    expect(
      commentPanelRole({
        ...plain,
        sessionUserId: OWNER,
        collaborationRole: null
      })
    ).toBe('owner');
    expect(
      commentPanelRole({
        ...plain,
        sessionUserId: EDITOR,
        collaborationRole: null
      })
    ).toBe('viewer');
  });
});

describe('ownsProject (#2618)', () => {
  it('takes an encrypted project’s owner from the verified role, not the document', () => {
    // A cached document an editor wrote, naming themselves the owner.
    const forged = { encrypted: true, documentOwnerUserId: EDITOR };
    expect(
      ownsProject({ ...forged, sessionUserId: EDITOR, encryptedRole: 'editor' })
    ).toBe(false);
    expect(
      ownsProject({ ...forged, sessionUserId: EDITOR, encryptedRole: 'viewer' })
    ).toBe(false);
    expect(
      ownsProject({ ...forged, sessionUserId: OWNER, encryptedRole: 'owner' })
    ).toBe(true);
  });

  it('makes nobody an encrypted project’s owner until the role is read', () => {
    expect(
      ownsProject({
        encrypted: true,
        sessionUserId: OWNER,
        encryptedRole: null,
        documentOwnerUserId: OWNER
      })
    ).toBe(false);
  });

  it('keeps a plaintext project’s owner as the document’s', () => {
    const plain = {
      encrypted: false,
      encryptedRole: null,
      documentOwnerUserId: OWNER
    };
    expect(ownsProject({ ...plain, sessionUserId: OWNER })).toBe(true);
    expect(ownsProject({ ...plain, sessionUserId: EDITOR })).toBe(false);
    expect(ownsProject({ ...plain, sessionUserId: null })).toBe(false);
  });
});
