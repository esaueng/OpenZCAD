import { describe, expect, it } from 'vitest';
import { commentPanelRole } from './commentRole';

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
