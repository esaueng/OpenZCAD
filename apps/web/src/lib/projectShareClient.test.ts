import { describe, expect, it, vi } from 'vitest';
import {
  buildShareLinkUrl,
  createProjectShareLinkClient,
  sharedAssetPath,
  sharedImportSourcePath,
  shareTokenHeaders
} from './projectShareClient';
import { ProjectSharingApiError } from './projectSharing';
import {
  createProjectDocument,
  frozenShareDocument
} from '@openzcad/document-core';
import { sharedProjectSnapshotDocument } from '@openzcad/persistence';
import { toUserId } from '@openzcad/shared';

const sharedDocument = sharedProjectSnapshotDocument(
  createProjectDocument('One', toUserId('owner'))
);

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

describe('project share link client', () => {
  it('calls every share-link route with encoded identifiers and typed bodies', async () => {
    const shareLink = {
      shareLinkId: 'share_1',
      projectId: 'project/one',
      mode: 'tweak',
      createdAt: 1,
      revokedAt: null
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ shareLink, token: 'secret' }, 201))
      .mockResolvedValueOnce(jsonResponse({ shareLinks: [shareLink] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        jsonResponse({
          project: {
            projectId: sharedDocument.projectId,
            name: 'One',
            mode: 'tweak'
          },
          document: sharedDocument
        })
      );
    const client = createProjectShareLinkClient(fetcher);

    await expect(
      client.createProjectShareLink('project/one', 'tweak')
    ).resolves.toMatchObject({ token: 'secret' });
    await expect(client.listProjectShareLinks('project/one')).resolves.toEqual([
      shareLink
    ]);
    await client.revokeProjectShareLink('project/one', 'share/1');
    await expect(
      client.fetchSharedProject('token_value')
    ).resolves.toMatchObject({ project: { name: 'One' } });

    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/projects/project%2Fone/share-links',
      '/api/projects/project%2Fone/share-links',
      '/api/projects/project%2Fone/share-links/share%2F1',
      '/api/share'
    ]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      body: JSON.stringify({ mode: 'tweak' })
    });
    // The anonymous route must never carry an authenticated session, and
    // its token goes in a header, never the URL that request logs record.
    expect(fetcher.mock.calls[3]![1]).toMatchObject({
      credentials: 'omit',
      headers: { 'x-openzcad-share-token': 'token_value' }
    });
  });

  it('names a link at creation and renames it with PATCH', async () => {
    const shareLink = {
      shareLinkId: 'share_1',
      projectId: 'project/one',
      mode: 'tweak',
      createdAt: 1,
      revokedAt: null,
      label: 'Forum post'
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ shareLink, token: 'secret' }, 201))
      .mockResolvedValueOnce(jsonResponse({ shareLink }))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: 'Too long.', code: 'SHARE_LINK_LABEL_INVALID' },
          400
        )
      );
    const client = createProjectShareLinkClient(fetcher);

    await client.createProjectShareLink('project/one', 'tweak', 'Forum post');
    await expect(
      client.renameProjectShareLink('project/one', 'share/1', 'Forum post')
    ).resolves.toEqual(shareLink);
    await expect(
      client.renameProjectShareLink('project/one', 'share/1', 'x'.repeat(61))
    ).rejects.toMatchObject({ status: 400, code: 'SHARE_LINK_LABEL_INVALID' });

    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      body: JSON.stringify({ mode: 'tweak', label: 'Forum post' })
    });
    expect(fetcher.mock.calls[1]![0]).toBe(
      '/api/projects/project%2Fone/share-links/share%2F1'
    );
    expect(fetcher.mock.calls[1]![1]).toMatchObject({
      method: 'PATCH',
      credentials: 'same-origin',
      body: JSON.stringify({ label: 'Forum post' })
    });
  });

  it('resolves null for unknown or revoked share tokens and throws otherwise', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ error: 'Share link not found.' }, 404)
      )
      .mockResolvedValueOnce(jsonResponse({ error: 'Internal error' }, 500));
    const client = createProjectShareLinkClient(fetcher);

    await expect(client.fetchSharedProject('gone_token')).resolves.toBeNull();
    await expect(client.fetchSharedProject('bad_token')).rejects.toMatchObject({
      name: 'ProjectSharingApiError',
      status: 500
    });
  });

  it('opens only a shared model this browser can open', async () => {
    // The account serves the shared model unread (ADR-024 Phase 1).
    const project = {
      projectId: sharedDocument.projectId,
      name: 'One',
      mode: 'tweak'
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          project,
          document: { ...sharedDocument, objectFolders: 'folders' }
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          project: { ...project, projectId: 'project/other' },
          document: sharedDocument
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({ project, document: sharedDocument })
      );
    const client = createProjectShareLinkClient(fetcher);
    await expect(client.fetchSharedProject('bad_model')).rejects.toThrow(
      /objectFolders/
    );
    // A valid model that claims another project is not this link's model.
    await expect(client.fetchSharedProject('other_model')).rejects.toThrow(
      /different project/
    );
    await expect(
      client.fetchSharedProject('good_model')
    ).resolves.toMatchObject({
      document: { projectId: sharedDocument.projectId }
    });
  });

  it('surfaces route error payloads as typed errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          error: 'Project sharing is disabled for this account.',
          code: 'FEATURE_DISABLED'
        },
        501
      )
    );
    const client = createProjectShareLinkClient(fetcher);
    const failure = await client
      .createProjectShareLink('project_x', 'tweak')
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProjectSharingApiError);
    expect(failure).toMatchObject({
      status: 501,
      code: 'FEATURE_DISABLED',
      message: 'Project sharing is disabled for this account.'
    });
  });

  it('builds fragment share URLs, token-free asset paths and the token header', () => {
    const token = 'a'.repeat(43);
    expect(buildShareLinkUrl(token)).toBe(`${location.origin}/#share=${token}`);
    expect(sharedAssetPath('asset/1')).toBe('/api/share/assets/asset%2F1');
    expect(sharedImportSourcePath('artifact/1')).toBe(
      '/api/share/sources/artifact%2F1'
    );
    expect(shareTokenHeaders(token)).toEqual({
      'x-openzcad-share-token': token
    });
    expect(() => shareTokenHeaders('  ')).toThrow('Share token is required.');
  });

  it('builds share URLs on the hosted service from the iPhone and iPad and desktop apps', () => {
    const token = 'a'.repeat(43);
    type TauriWindow = Window & { __TAURI_INTERNALS__?: unknown };
    try {
      vi.stubGlobal('location', {
        protocol: 'zcad-ipad:',
        hostname: 'app',
        href: 'zcad-ipad://app/',
        origin: 'zcad-ipad://app'
      });
      expect(buildShareLinkUrl(token)).toBe(`https://zcad.app/#share=${token}`);
      vi.stubGlobal('location', {
        protocol: 'tauri:',
        hostname: 'localhost',
        href: 'tauri://localhost/',
        origin: 'tauri://localhost'
      });
      (window as TauriWindow).__TAURI_INTERNALS__ = {};
      expect(buildShareLinkUrl(token)).toBe(`https://zcad.app/#share=${token}`);
    } finally {
      vi.unstubAllGlobals();
      delete (window as TauriWindow).__TAURI_INTERNALS__;
    }
    // A browser page, self-hosted or not, keeps its own origin.
    expect(buildShareLinkUrl(token)).toBe(`${location.origin}/#share=${token}`);
  });
});

describe('share links without history (L08)', () => {
  const frozen = frozenShareDocument(sharedDocument, [
    { name: 'Plate', stepText: 'ISO-10303-21;', color: null, opacity: null }
  ]);
  const frozenLink = {
    shareLinkId: 'share_1',
    projectId: 'project_1',
    mode: 'view',
    createdAt: 1,
    revokedAt: null,
    label: null,
    history: false,
    frozenAt: 1
  };

  it('sends the frozen model with the link and no history flag otherwise', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ shareLink: frozenLink, token: 'secret' }, 201)
      );
    const client = createProjectShareLinkClient(fetcher);
    await expect(
      client.createProjectShareLink('project_1', 'view', null, false, frozen)
    ).resolves.toMatchObject({ shareLink: { history: false } });
    expect(fetcher.mock.calls[0]![1]!.body).toBe(
      JSON.stringify({ mode: 'view', history: false, document: frozen })
    );
  });

  it('revokes and refuses a link the server made with history', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            shareLink: { ...frozenLink, history: undefined },
            token: 'secret'
          },
          201
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createProjectShareLinkClient(fetcher);
    await expect(
      client.createProjectShareLink('project_1', 'view', null, false, frozen)
    ).rejects.toThrow(/without history is not available/);
    expect(fetcher.mock.calls[1]).toMatchObject([
      '/api/projects/project_1/share-links/share_1',
      { method: 'DELETE' }
    ]);
  });

  it('updates the frozen model with PATCH on the same link', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ shareLink: { ...frozenLink, frozenAt: 9 } })
      );
    const client = createProjectShareLinkClient(fetcher);
    await expect(
      client.updateProjectShareLinkSnapshot('project_1', 'share/1', frozen)
    ).resolves.toMatchObject({ history: false, frozenAt: 9 });
    expect(fetcher.mock.calls[0]![0]).toBe(
      '/api/projects/project_1/share-links/share%2F1'
    );
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'PATCH' });
    expect(fetcher.mock.calls[0]![1]!.body).toBe(
      JSON.stringify({ document: frozen })
    );
  });
});
