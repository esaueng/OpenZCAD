import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  E2EE_PQ_ENCRYPTION_REQUIRED_CODE,
  ENCRYPTED_PROJECTS_REQUIRED_CODE,
  PROJECT_FORMAT_UNSUPPORTED_CODE,
  toProjectId,
  type CreateProjectRequest,
  type ProjectDocument
} from '@openzcad/shared';
import {
  api,
  ApiError,
  E2EE_LOCAL_ONLY_CODE,
  encryptsAccountLibrary,
  encryptsNewProjects,
  isEncryptedProject,
  isProjectFormatUnsupportedError
} from './api';
import { createProjectDocument } from '@openzcad/document-core';
import { desktopFetch } from './desktopBridge';
import {
  localStoragePqFloorMarkers,
  setPqFloorMarkersForTesting
} from './e2ee/pqFloorMarker';
import { projectMeasurementCloudApi } from './measurementCloudSync';
import { workspaceSessionApi } from './workspaceResume';

vi.mock('./desktopBridge', () => ({
  desktopFetch: vi.fn(),
  isDesktopApp: () => false
}));

const { store, encryptedModule, measurementsClient, viewStatesClient } =
  vi.hoisted(() => {
    const store = {
      createProject: vi.fn(),
      saveProjectDocument: vi.fn(),
      saveRevision: vi.fn(),
      loadProject: vi.fn(),
      loadRevision: vi.fn(),
      listRevisions: vi.fn(),
      projectName: vi.fn()
    };
    const measurementsClient = {
      loadProjectMeasurements: vi.fn(async () => ({
        revision: 0,
        record: null
      })),
      saveProjectMeasurements: vi.fn(async () => ({
        revision: 1,
        record: null
      }))
    };
    const viewStatesClient = {
      load: vi.fn(async () => []),
      save: vi.fn(async () => undefined)
    };
    return {
      store,
      measurementsClient,
      viewStatesClient,
      encryptedModule: {
        encryptedProjectStore: vi.fn(async () => store),
        createEncryptedProject: vi.fn(),
        copyEncryptedProject: vi.fn(),
        encryptedProjectShelf: vi.fn(
          async () =>
            new Map<string, { name: string; thumbnailBlobId?: string }>()
        ),
        encryptedMeasurements: vi.fn(async () => measurementsClient),
        encryptedViewStates: vi.fn(async () => viewStatesClient),
        listEncryptedArtifacts: vi.fn(async () => [])
      }
    };
  });
vi.mock('./e2ee/encryptedProjects', () => encryptedModule);

// This device's pinned opt-in and this page's account key (D2 decisions).
const { pinned, unlocked, preferences } = vi.hoisted(() => ({
  pinned: { optedIn: false },
  unlocked: { account: undefined as { accountKey: Uint8Array } | undefined },
  preferences: {
    loadProjectPreference: vi.fn(),
    createProjectPreferenceApi: vi.fn(() => ({})),
    refreshAccountAfterFloor: vi.fn(async () => undefined)
  }
}));
vi.mock('./e2ee/preferencePins', () => ({
  localStoragePreferencePins: () => ({
    read: async () => null,
    write: async () => undefined,
    optedIn: async () => pinned.optedIn
  })
}));
vi.mock('./e2ee/unlockedKeys', () => ({
  unlockedAccount: () => unlocked.account
}));
vi.mock('./e2ee/projectPreferences', () => preferences);

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  pinned.optedIn = false;
  unlocked.account = undefined;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });

const unsupported = () =>
  json(
    { error: 'Some older wording.', code: PROJECT_FORMAT_UNSUPPORTED_CODE },
    409
  );

const documentOf = (projectId: string) =>
  ({ projectId, name: 'Secret', version: 3 }) as unknown as ProjectDocument;

function sentPlaintextTo(path: string): boolean {
  return vi
    .mocked(desktopFetch)
    .mock.calls.some(
      ([input, init]) =>
        typeof input === 'string' &&
        input.startsWith(path) &&
        !['GET', undefined].includes(init?.method)
    );
}

/**
 * The signed-in session, the Worker's config and the account's stored
 * opt-in; anything else via `rest`. Not opted in is an account that never
 * stored a record: a stored "off" this locked device cannot verify sends
 * no new project (audit csf_015639e7).
 */
function optIn(encrypt: boolean, rest: () => Response = () => json({}, 404)) {
  vi.mocked(desktopFetch).mockImplementation(async (input) => {
    if (input === '/api/session') return json({ userId: 'user_1' });
    if (input === '/api/e2ee/config') {
      return json({ enabled: true, projectsEnabled: true });
    }
    if (input === '/api/e2ee/project-preferences') {
      return json({
        preference: encrypt ? { encryptNewProjects: true } : null
      });
    }
    return rest();
  });
}

function listEncrypted(projectId: string, info?: unknown) {
  vi.mocked(desktopFetch).mockResolvedValue(
    json({
      projects: [
        {
          projectId,
          name: 'Encrypted project',
          revisionCount: 0,
          updatedAt: '2026-10-24T00:00:00.000Z',
          storageFormat: 2
        }
      ],
      ...(info ? { encryptedProjectInfo: [info] } : {})
    })
  );
  return api.listProjects();
}

/**
 * ADR-024 Phase 4, slice 4-5: this build opens encrypted (format 2)
 * projects through the encrypted store. A plaintext route that refuses a
 * project as encrypted moves a read there; writes go there only for
 * projects already known to be encrypted, so a document is never sent to
 * a plaintext route that would refuse it after receiving it.
 */
describe('dispatch on the storage format', () => {
  it.each(['project', 'revision'] as const)(
    'moves a %s read the plaintext route refuses to the encrypted store',
    async (kind) => {
      const projectId = `proj_read_${kind}`;
      vi.mocked(desktopFetch).mockResolvedValue(unsupported());
      store.loadProject.mockResolvedValue(documentOf(projectId));
      store.loadRevision.mockResolvedValue(documentOf(projectId));
      const read = () =>
        kind === 'project'
          ? api.loadProject(projectId)
          : api.loadRevision(projectId, 'rev_1');
      await expect(read()).resolves.toMatchObject({ name: 'Secret' });
      expect(isEncryptedProject(projectId)).toBe(true);
      // Known now: the next read skips the plaintext route.
      vi.mocked(desktopFetch).mockClear();
      await read();
      expect(desktopFetch).not.toHaveBeenCalled();
    }
  );

  it('keeps the update wording when the encrypted store refuses too', async () => {
    vi.mocked(desktopFetch).mockResolvedValue(unsupported());
    store.loadProject.mockRejectedValue(
      new ApiError(409, 'x', PROJECT_FORMAT_UNSUPPORTED_CODE)
    );
    const error = await api.loadProject('proj_unknown_format').then(
      () => null,
      (caught: unknown) => caught
    );
    expect(isProjectFormatUnsupportedError(error)).toBe(true);
    expect((error as Error).message).toBe(
      'This project is end-to-end encrypted. Update OpenZCAD to open it.'
    );
  });

  it('leaves other refusals as they were', async () => {
    vi.mocked(desktopFetch).mockResolvedValue(
      json({ error: 'Conflict', code: 'OTHER' }, 409)
    );
    const error = await api.loadProject('proj_x').then(
      () => null,
      (caught: unknown) => caught
    );
    expect(isProjectFormatUnsupportedError(error)).toBe(false);
    expect((error as Error).message).toBe('Conflict');
    expect(encryptedModule.encryptedProjectStore).not.toHaveBeenCalled();
  });

  it('lists encrypted projects with their decrypted names and thumbnails and saves them through the store', async () => {
    const projectId = 'proj_listed';
    const record = { projectId, sequence: 1 };
    const thumbnailBlobId = 'b'.repeat(32);
    encryptedModule.encryptedProjectShelf.mockResolvedValue(
      new Map([[projectId, { name: 'Gearbox', thumbnailBlobId }]])
    );
    const listing = await listEncrypted(projectId, record);
    expect(listing.projects[0]).toMatchObject({
      name: 'Gearbox',
      thumbnailArtifactId: thumbnailBlobId
    });
    expect(listing).not.toHaveProperty('encryptedProjectInfo');
    expect(encryptedModule.encryptedProjectShelf).toHaveBeenCalledWith([
      record
    ]);

    vi.mocked(desktopFetch).mockClear();
    store.saveProjectDocument.mockResolvedValue({
      projectId,
      version: 4,
      updatedAt: 'now'
    });
    store.saveRevision.mockResolvedValue(documentOf(projectId));
    await api.saveProjectDocument({
      projectId: toProjectId(projectId),
      expectedVersion: 3,
      document: documentOf(projectId)
    });
    await api.saveRevision({
      projectId: toProjectId(projectId),
      reason: 'Named',
      expectedVersion: 4,
      document: documentOf(projectId)
    });
    expect(store.saveProjectDocument).toHaveBeenCalledOnce();
    expect(store.saveRevision).toHaveBeenCalledOnce();
    expect(desktopFetch).not.toHaveBeenCalled();
  });

  it('keeps the placeholder name when the names cannot be decrypted', async () => {
    encryptedModule.encryptedProjectShelf.mockRejectedValue(
      new ApiError(403, 'locked', 'E2EE_KEYS_LOCKED')
    );
    const listing = await listEncrypted('proj_locked', {
      projectId: 'proj_locked'
    });
    expect(listing.projects[0]).toMatchObject({ name: 'Encrypted project' });
  });

  // Regression: a listing stopped by the account's read limit came back
  // looking like any other, so a background refresh replaced the shelf and
  // kept polling at full rate.
  it('marks a listing whose names stopped at a rate limit, keeping its rows', async () => {
    encryptedModule.encryptedProjectShelf.mockRejectedValue(
      new ApiError(
        429,
        'API request limit reached.',
        undefined,
        undefined,
        30_000
      )
    );
    const listing = await listEncrypted('proj_limited', {
      projectId: 'proj_limited'
    });
    expect(listing.projects[0]).toMatchObject({ projectId: 'proj_limited' });
    expect(listing).toMatchObject({ rateLimited: { retryAfterMs: 30_000 } });
  });

  it('does not call any other refusal a rate limit', async () => {
    encryptedModule.encryptedProjectShelf.mockRejectedValue(
      new ApiError(403, 'locked', 'E2EE_KEYS_LOCKED')
    );
    const listing = await listEncrypted('proj_locked_too', {
      projectId: 'proj_locked_too'
    });
    expect(listing).not.toHaveProperty('rateLimited');
  });

  it('keeps an encrypted project’s files off the plaintext routes', async () => {
    const projectId = 'proj_local_only';
    await listEncrypted(projectId);
    vi.mocked(desktopFetch).mockClear();
    await expect(
      api.createUploadSession({
        projectId: toProjectId(projectId),
        fileName: 'thumb.webp',
        contentType: 'image/webp',
        kind: 'thumbnail'
      })
    ).rejects.toMatchObject({ code: E2EE_LOCAL_ONLY_CODE });
    expect(desktopFetch).not.toHaveBeenCalled();
  });

  it('copies and branches an encrypted project through the encrypted store (4-8)', async () => {
    const projectId = 'proj_copied';
    await listEncrypted(projectId);
    vi.mocked(desktopFetch).mockClear();
    const copy = {
      ...createProjectDocument('Encrypted project (copy)', 'user_1' as never),
      projectId: toProjectId('proj_the_copy')
    };
    const created = {
      project: {
        projectId: 'proj_the_copy',
        name: 'Encrypted project (copy)',
        revisionCount: 0,
        updatedAt: 'now',
        storageFormat: 2
      },
      document: copy
    };
    encryptedModule.copyEncryptedProject.mockResolvedValue(created);
    await expect(
      api.duplicateProject(projectId, { document: copy })
    ).resolves.toBe(created);
    await api.duplicateProject(projectId, {
      document: copy,
      revisionId: 'rev_1' as never
    });
    const copies = encryptedModule.copyEncryptedProject.mock
      .calls as unknown as [
      {
        sourceProjectId: string;
        document: ProjectDocument;
        revisionId?: string;
      }
    ][];
    expect(
      copies.map(([request]) => [
        request.sourceProjectId,
        request.document.projectId,
        request.revisionId
      ])
    ).toEqual([
      [projectId, 'proj_the_copy', undefined],
      [projectId, 'proj_the_copy', 'rev_1']
    ]);
    expect(isEncryptedProject('proj_the_copy')).toBe(true);
    // The account cannot build an encrypted copy itself.
    await expect(api.duplicateProject(projectId)).rejects.toMatchObject({
      status: 400
    });
    // Nothing went to a plaintext route.
    expect(desktopFetch).not.toHaveBeenCalled();
  });

  it('sends an encrypted project’s measurements, view state and stored files through the encrypted clients (4-7)', async () => {
    const projectId = 'proj_envelopes';
    await listEncrypted(projectId);
    vi.mocked(desktopFetch).mockClear();
    const record = { projectId } as never;
    await projectMeasurementCloudApi.loadProjectMeasurements(projectId);
    await projectMeasurementCloudApi.saveProjectMeasurements({
      projectId,
      expectedRevision: 0,
      record
    });
    await workspaceSessionApi.load(projectId);
    await workspaceSessionApi.save({ projectId } as never);
    await api.listArtifacts(projectId);
    expect(measurementsClient.loadProjectMeasurements).toHaveBeenCalledWith(
      projectId
    );
    expect(measurementsClient.saveProjectMeasurements).toHaveBeenCalledWith({
      projectId,
      expectedRevision: 0,
      record
    });
    expect(viewStatesClient.load).toHaveBeenCalledWith(projectId);
    expect(viewStatesClient.save).toHaveBeenCalledWith({ projectId });
    expect(encryptedModule.listEncryptedArtifacts).toHaveBeenCalledWith(
      projectId
    );
    // Nothing went to a plaintext route.
    expect(desktopFetch).not.toHaveBeenCalled();
  });

  it('creates through the encrypted store when the account encrypts new projects (D2)', async () => {
    const created = {
      project: {
        projectId: 'proj_new',
        name: 'Secret',
        revisionCount: 0,
        updatedAt: 'now',
        storageFormat: 2
      },
      document: documentOf('proj_new')
    };
    encryptedModule.createEncryptedProject.mockResolvedValue(created);
    optIn(true);
    await expect(
      api.createProject({
        name: 'Secret',
        initialDocument: createProjectDocument('Secret', 'user_1' as never)
      })
    ).resolves.toBe(created);
    expect(sentPlaintextTo('/api/projects')).toBe(false);
    expect(isEncryptedProject('proj_new')).toBe(true);

    // A Worker that refuses a plaintext create for that reason moves it too.
    optIn(false, () =>
      json({ error: 'Required', code: ENCRYPTED_PROJECTS_REQUIRED_CODE }, 409)
    );
    await expect(
      api.createProject({
        name: 'Secret',
        initialDocument: createProjectDocument('Secret', 'user_1' as never)
      })
    ).resolves.toBe(created);
    expect(encryptedModule.createEncryptedProject).toHaveBeenCalledTimes(2);
  });

  it('saves a device project encrypted to an account that encrypts new projects (D2, 4-8)', async () => {
    const device = createProjectDocument('Device', 'user_1' as never);
    encryptedModule.createEncryptedProject.mockImplementation(
      async (request: { document: ProjectDocument }) => ({
        project: {
          projectId: request.document.projectId,
          name: 'Device',
          revisionCount: 0,
          updatedAt: 'now',
          storageFormat: 2
        },
        document: request.document
      })
    );
    optIn(true);
    const adopted = await api.adoptProject(device, 'user_1' as never);
    expect(sentPlaintextTo('/api/projects')).toBe(false);
    const [[request]] = encryptedModule.createEncryptedProject.mock
      .calls as unknown as [[CreateProjectRequest]];
    expect(request).toMatchObject({
      name: 'Device',
      adoptionProtocolVersion: 2,
      localProjectId: device.projectId
    });
    expect(request.document?.ownerUserId).toBe('user_1');
    expect(adopted.document.projectId).not.toBe(device.projectId);
    expect(isEncryptedProject(adopted.document.projectId)).toBe(true);

    // A Worker that refuses a plaintext adoption for that reason moves it.
    optIn(false, () =>
      json({ error: 'Required', code: ENCRYPTED_PROJECTS_REQUIRED_CODE }, 409)
    );
    await api.adoptProject(device, 'user_1' as never);
    expect(encryptedModule.createEncryptedProject).toHaveBeenCalledTimes(2);
  });
});

describe('an account that holds encrypted projects without the opt-in', () => {
  /** Not opted in; the Worker reports whether the library is encrypted. */
  function holds(libraryEncrypted: boolean | undefined) {
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config') {
        return json({ enabled: true, projectsEnabled: true });
      }
      if (input === '/api/e2ee/project-preferences') {
        return json({
          preference: null,
          ...(libraryEncrypted === undefined ? {} : { libraryEncrypted })
        });
      }
      return json(
        {
          project: {
            projectId: 'proj_plain',
            name: 'Device',
            revisionCount: 0,
            updatedAt: 'now'
          },
          document: documentOf('proj_plain')
        },
        201
      );
    });
  }
  const created = {
    project: {
      projectId: 'proj_sealed',
      name: 'Device',
      revisionCount: 0,
      updatedAt: 'now',
      storageFormat: 2
    },
    document: documentOf('proj_sealed')
  };

  it('saves a device project encrypted: it may be a copy of an encrypted one', async () => {
    holds(true);
    encryptedModule.createEncryptedProject.mockResolvedValue(created);
    const device = createProjectDocument('Device', 'user_1' as never);
    await expect(api.adoptProject(device, 'user_1' as never)).resolves.toBe(
      created
    );
    expect(sentPlaintextTo('/api/projects')).toBe(false);
    await expect(encryptsAccountLibrary()).resolves.toBe(true);
    // New blank projects still follow the opt-in.
    await expect(encryptsNewProjects()).resolves.toBe(false);
  });

  it.each([false, undefined])(
    'adopts as before when the Worker answers %s',
    async (libraryEncrypted) => {
      holds(libraryEncrypted);
      const device = createProjectDocument('Device', 'user_1' as never);
      await api.adoptProject(device, 'user_1' as never);
      expect(sentPlaintextTo('/api/projects')).toBe(true);
      expect(encryptedModule.createEncryptedProject).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['503s', () => json({ error: 'down' }, 503)],
    ['network failures', () => Promise.reject(new TypeError('offline'))]
  ] as const)(
    'sends no device project when the encryption routes answer %s',
    async (_, failure) => {
      // A device with no pinned opt-in, whose encryption routes fail while
      // the project route still answers: never read as "not encrypted".
      vi.mocked(desktopFetch).mockImplementation(async (input) => {
        if (input === '/api/session') return json({ userId: 'user_1' });
        if (
          input === '/api/e2ee/config' ||
          input === '/api/e2ee/project-preferences'
        ) {
          return failure();
        }
        return json({ project: { projectId: 'proj_plain' } }, 201);
      });
      await expect(
        api.adoptProject(
          createProjectDocument('Device', 'user_1' as never),
          'user_1' as never
        )
      ).rejects.toMatchObject({ code: 'E2EE_PREFERENCE_UNVERIFIED' });
      expect(sentPlaintextTo('/api/projects')).toBe(false);
    }
  );

  it.each([
    ['404s', () => json({ error: 'Not found' }, 404)],
    [
      'a static host’s HTML page',
      () =>
        new Response('<!doctype html>', {
          headers: { 'content-type': 'text/html' }
        })
    ]
  ] as const)(
    'reads as not encrypted only where nothing serves the encryption routes: %s',
    async (_, answer) => {
      vi.mocked(desktopFetch).mockImplementation(async (input) =>
        input === '/api/session' ? json({ userId: 'user_1' }) : answer()
      );
      await expect(encryptsAccountLibrary()).resolves.toBe(false);
    }
  );

  it('refuses rather than guessing when the answer cannot be read', async () => {
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config') {
        return json({ enabled: true, projectsEnabled: true });
      }
      return json({ error: 'down' }, 503);
    });
    await expect(encryptsAccountLibrary()).rejects.toMatchObject({
      code: 'E2EE_PREFERENCE_UNVERIFIED'
    });
  });

  it.each([
    ['encryption is closed', { enabled: false, projectsEnabled: false }],
    [
      'encrypted projects are closed',
      { enabled: true, projectsEnabled: false }
    ],
    ['config is empty', {}]
  ] as const)(
    'keeps the library encrypted when the preferences route says so and %s',
    async (_, config) => {
      // #1524 review: the general config never overrides a yes from the
      // preferences route.
      vi.mocked(desktopFetch).mockImplementation(async (input) => {
        if (input === '/api/session') return json({ userId: 'user_1' });
        if (input === '/api/e2ee/config') return json(config);
        if (input === '/api/e2ee/project-preferences') {
          return json({ preference: null, libraryEncrypted: true });
        }
        return json({}, 404);
      });
      await expect(encryptsAccountLibrary()).resolves.toBe(true);
    }
  );

  it('reads as not encrypted from the preferences route while projects are closed', async () => {
    // The Worker answers it with the library rule rather than 501, so no
    // failed request is logged.
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config') {
        return json({ enabled: true, projectsEnabled: false });
      }
      if (input === '/api/e2ee/project-preferences') {
        return json({ preference: null, libraryEncrypted: false });
      }
      return json({}, 404);
    });
    await expect(encryptsAccountLibrary()).resolves.toBe(false);
  });
});

describe('a switched account without its keys (ADR-024 stage (b))', () => {
  afterEach(() => {
    setPqFloorMarkersForTesting(null);
    preferences.refreshAccountAfterFloor.mockReset();
    preferences.refreshAccountAfterFloor.mockResolvedValue(undefined);
  });

  /** This browser has seen the account's post-quantum floor. */
  function floorKnown() {
    const markers = localStoragePqFloorMarkers(null);
    markers.save({
      userId: 'user_1',
      floorSequence: 5,
      floorEntryHash: 'ab'.repeat(32),
      identityKeyHash: 'ab'.repeat(32),
      identityMlDsaKeyHash: 'ab'.repeat(32)
    });
    setPqFloorMarkersForTesting(markers);
  }

  it.each([
    ['cannot be read', () => new Response('down', { status: 503 })],
    [
      'reports projects disabled',
      () => json({ enabled: true, projectsEnabled: false })
    ],
    ['reports encryption off', () => json({ enabled: false })]
  ])(
    'refuses, never sends plaintext, when the config %s',
    async (_label, config) => {
      floorKnown();
      vi.mocked(desktopFetch).mockImplementation(async (input) => {
        if (input === '/api/session') return json({ userId: 'user_1' });
        if (input === '/api/e2ee/config') return config();
        if (input === '/api/e2ee/project-preferences')
          return json({ preference: { encryptNewProjects: false } });
        return json({ project: { projectId: 'proj_plain' } }, 201);
      });
      await expect(encryptsNewProjects()).rejects.toMatchObject({
        code: 'E2EE_PREFERENCE_UNVERIFIED'
      });
      await expect(
        api.createProject({
          name: 'Secret',
          initialDocument: createProjectDocument('Device', 'user_1' as never)
        })
      ).rejects.toMatchObject({ code: 'E2EE_PREFERENCE_UNVERIFIED' });
      expect(sentPlaintextTo('/api/projects')).toBe(false);
    }
  );

  it('reloads the account before trusting a key this tab cached before another tab’s switch', async () => {
    floorKnown();
    // This tab still caches K₁; another tab recorded the floor. A K₁ "off"
    // verifies under it as if current.
    unlocked.account = { accountKey: new Uint8Array(32).fill(1) };
    preferences.loadProjectPreference.mockResolvedValue({
      kind: 'verified',
      encryptNewProjects: false,
      sequence: 3
    });
    // The reload drops K₁: the verified list names K₂, which this device
    // cannot open here.
    preferences.refreshAccountAfterFloor.mockImplementation(async () => {
      unlocked.account = undefined;
    });
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config')
        return json({ enabled: true, projectsEnabled: true });
      return json({ preference: { encryptNewProjects: false } });
    });
    await expect(encryptsNewProjects()).resolves.toBe(true);
    expect(preferences.refreshAccountAfterFloor).toHaveBeenCalledWith('user_1');
    expect(preferences.loadProjectPreference).not.toHaveBeenCalled();
  });

  it.each([
    ['no record (unset)', { kind: 'unset', pinned: null }, true],
    [
      'a verified "off" naming the current key',
      {
        kind: 'verified',
        encryptNewProjects: false,
        sequence: 4,
        accountKey: { generation: 1, keySequence: 5 }
      },
      false
    ],
    // #2618: the Worker stores a plaintext project after the floor only for
    // an "off" naming the current key, so nothing else sends plaintext.
    [
      'a verified "off" naming no key (version 1)',
      { kind: 'verified', encryptNewProjects: false, sequence: 4 },
      true
    ],
    [
      'a verified "off" only an older key verified',
      {
        kind: 'verified',
        encryptNewProjects: false,
        sequence: 4,
        accountKey: { generation: 1, keySequence: 5 },
        olderKey: true
      },
      true
    ],
    [
      'a verified "on"',
      { kind: 'verified', encryptNewProjects: true, sequence: 4 },
      true
    ]
  ])(
    'with the current key after the floor, encrypts unless %s says off',
    async (_label, state, expected) => {
      floorKnown();
      unlocked.account = { accountKey: new Uint8Array(32).fill(2) };
      preferences.loadProjectPreference.mockResolvedValue(state);
      vi.mocked(desktopFetch).mockImplementation(async (input) => {
        if (input === '/api/session') return json({ userId: 'user_1' });
        if (input === '/api/e2ee/config')
          return json({ enabled: true, projectsEnabled: true });
        if (input === '/api/e2ee/project-preferences')
          return json({ preference: null });
        return json({ project: { projectId: 'proj_plain' } }, 201);
      });
      await expect(encryptsNewProjects()).resolves.toBe(expected);
    }
  );

  it('refuses when the account cannot be reloaded after the floor', async () => {
    floorKnown();
    unlocked.account = { accountKey: new Uint8Array(32).fill(1) };
    preferences.refreshAccountAfterFloor.mockRejectedValue(
      new TypeError('Failed to fetch')
    );
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config')
        return json({ enabled: true, projectsEnabled: true });
      return json({ preference: { encryptNewProjects: false } });
    });
    await expect(encryptsNewProjects()).rejects.toMatchObject({
      code: 'E2EE_PREFERENCE_UNVERIFIED'
    });
  });

  it('never reads a stored "off" as an answer once this browser knows the floor', async () => {
    // A fresh browser that saw the floor (a historical passkey unlock, say)
    // holds no account key and no pinned opt-in. The account's record is a
    // K₁-signed "off" the switch never carried over to K₂.
    const markers = localStoragePqFloorMarkers(null);
    markers.save({
      userId: 'user_1',
      floorSequence: 5,
      floorEntryHash: 'ab'.repeat(32),
      identityKeyHash: 'ab'.repeat(32),
      identityMlDsaKeyHash: 'ab'.repeat(32)
    });
    setPqFloorMarkersForTesting(markers);
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config')
        return json({ enabled: true, projectsEnabled: true });
      if (input === '/api/e2ee/project-preferences')
        return json({ preference: { encryptNewProjects: false } });
      return json({ project: { projectId: 'proj_plain' } }, 201);
    });
    await expect(encryptsNewProjects()).resolves.toBe(true);
  });

  it.each([
    ['answers 503', () => new Response('down', { status: 503 })],
    [
      'cannot be reached',
      () => Promise.reject(new TypeError('Failed to fetch'))
    ]
  ])(
    'refuses create, adopt and copy when the session %s, floor or not',
    async (_label, session) => {
      // The cookie still works, so a plaintext write would land; without
      // the session the decision cannot find the account or its floor.
      floorKnown();
      vi.mocked(desktopFetch).mockImplementation(async (input) => {
        if (input === '/api/session') return session();
        if (input === '/api/e2ee/config')
          return json({ enabled: true, projectsEnabled: true });
        if (input === '/api/e2ee/project-preferences')
          return json({ preference: null });
        return json({ project: { projectId: 'proj_plain' } }, 201);
      });
      const refused = { code: 'E2EE_PREFERENCE_UNVERIFIED' };
      await expect(encryptsNewProjects()).rejects.toMatchObject(refused);
      await expect(
        api.createProject({
          name: 'Secret',
          initialDocument: createProjectDocument('Device', 'user_1' as never)
        })
      ).rejects.toMatchObject(refused);
      await expect(
        api.adoptProject(
          createProjectDocument('Device', 'user_1' as never),
          'user_1' as never
        )
      ).rejects.toMatchObject(refused);
      await expect(
        api.duplicateProject('proj_source', {
          document: createProjectDocument('Copy', 'user_1' as never)
        })
      ).rejects.toMatchObject(refused);
      expect(sentPlaintextTo('/api/projects')).toBe(false);
    }
  );

  it.each([
    ['answer 503', () => new Response('down', { status: 503 })],
    [
      'cannot be reached',
      () => Promise.reject(new TypeError('Failed to fetch'))
    ]
  ])(
    'refuses create, adopt and copy when the session and the config both %s (#2618)',
    async (_label, failed) => {
      // The cookie still works, so a plaintext write would land. Neither
      // read names the account, but this browser has seen it switch.
      floorKnown();
      vi.mocked(desktopFetch).mockImplementation(async (input) => {
        if (input === '/api/session' || input === '/api/e2ee/config') {
          return failed();
        }
        if (input === '/api/e2ee/project-preferences') return failed();
        return json({ project: { projectId: 'proj_plain' } }, 201);
      });
      // The send gate refuses each one: nothing names the account (#2622
      // keeps a settings save, which asks the same question, working).
      const refused = { code: 'E2EE_PREFERENCE_UNVERIFIED' };
      await expect(
        api.createProject({
          name: 'Secret',
          initialDocument: createProjectDocument('Device', 'user_1' as never)
        })
      ).rejects.toMatchObject(refused);
      await expect(api.createProject({ name: 'Secret' })).rejects.toMatchObject(
        refused
      );
      await expect(
        api.adoptProject(
          createProjectDocument('Device', 'user_1' as never),
          'user_1' as never
        )
      ).rejects.toMatchObject(refused);
      await expect(
        api.duplicateProject('proj_source', {
          document: createProjectDocument('Copy', 'user_1' as never)
        })
      ).rejects.toMatchObject(refused);
      expect(sentPlaintextTo('/api/projects')).toBe(false);
    }
  );

  it('refuses a classical browser’s create too when both reads fail', async () => {
    // Deliberate (review finding 3): without the session nothing names the
    // account, so nothing says whether it switched. No browser-held state
    // can stand in: a fresh browser holds none for a switched account, and
    // another account's floor says nothing about this one.
    setPqFloorMarkersForTesting(localStoragePqFloorMarkers(null));
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session' || input === '/api/e2ee/config') {
        return new Response('down', { status: 503 });
      }
      return json({ project: { projectId: 'proj_plain' } }, 201);
    });
    // The send gate refuses it (a settings save, which asks the same
    // question, still goes out: #2622).
    const refused = { code: 'E2EE_PREFERENCE_UNVERIFIED' };
    await expect(
      api.createProject({
        name: 'Plain',
        initialDocument: createProjectDocument('Plain', 'user_1' as never)
      })
    ).rejects.toMatchObject(refused);
    expect(sentPlaintextTo('/api/projects')).toBe(false);
  });

  it('keeps a classical account’s plaintext create when its session reads', async () => {
    // Another account on this browser has switched; this one has not.
    const markers = localStoragePqFloorMarkers(null);
    markers.save({
      userId: 'user_switched_elsewhere',
      floorSequence: 5,
      floorEntryHash: 'ab'.repeat(32),
      identityKeyHash: 'ab'.repeat(32),
      identityMlDsaKeyHash: 'ab'.repeat(32)
    });
    setPqFloorMarkersForTesting(markers);
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config') return json({ enabled: false });
      return json({ project: { projectId: 'proj_plain' } }, 201);
    });
    await expect(encryptsNewProjects()).resolves.toBe(false);
    await api.createProject({
      name: 'Plain',
      initialDocument: createProjectDocument('Plain', 'user_1' as never)
    });
    expect(sentPlaintextTo('/api/projects')).toBe(true);
  });

  it('moves a create the Worker refuses after the floor to the encrypted route', async () => {
    // A fresh browser: no marker, and an account that stored no opt-in,
    // so it decides "plaintext"; the Worker knows the floor and refuses
    // (#2618).
    setPqFloorMarkersForTesting(localStoragePqFloorMarkers(null));
    const refusal = () =>
      json(
        {
          error: 'This account uses post-quantum end-to-end encryption.',
          code: E2EE_PQ_ENCRYPTION_REQUIRED_CODE
        },
        409
      );
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config')
        return json({ enabled: true, projectsEnabled: true });
      if (input === '/api/e2ee/project-preferences')
        return json({ preference: null });
      return refusal();
    });
    const locked = new ApiError(409, 'Unlock encryption first.', 'E2EE_LOCKED');
    encryptedModule.createEncryptedProject
      .mockRejectedValueOnce(locked)
      .mockRejectedValueOnce(locked);
    await expect(
      api.createProject({
        name: 'Secret',
        initialDocument: createProjectDocument('Device', 'user_1' as never)
      })
    ).rejects.toMatchObject({ code: 'E2EE_LOCKED' });
    await expect(
      api.adoptProject(
        createProjectDocument('Device', 'user_1' as never),
        'user_1' as never
      )
    ).rejects.toMatchObject({ code: 'E2EE_LOCKED' });
    expect(encryptedModule.createEncryptedProject).toHaveBeenCalledTimes(2);
    // A plaintext source is copied only in plaintext: the refusal says how.
    const copy = api.duplicateProject('proj_source', {
      document: createProjectDocument('Copy', 'user_1' as never)
    });
    await expect(copy).rejects.toMatchObject({
      code: E2EE_PQ_ENCRYPTION_REQUIRED_CODE
    });
    await expect(copy).rejects.toThrow(/Encrypt the source project first/);
  });

  it('reads the floor after the preference read, not before it', async () => {
    // No floor when the decision starts; another tab records it while the
    // account's stored copy is still on its way.
    setPqFloorMarkersForTesting(localStoragePqFloorMarkers(null));
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config')
        return json({ enabled: true, projectsEnabled: true });
      if (input === '/api/e2ee/project-preferences') {
        floorKnown();
        return json({ preference: null });
      }
      return json({ project: { projectId: 'proj_plain' } }, 201);
    });
    await expect(encryptsNewProjects()).resolves.toBe(true);
  });

  it('still follows the stored copy for a classical account', async () => {
    setPqFloorMarkersForTesting(localStoragePqFloorMarkers(null));
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config')
        return json({ enabled: true, projectsEnabled: true });
      return json({ preference: { encryptNewProjects: false } });
    });
    await expect(encryptsNewProjects()).resolves.toBe(false);
  });
});

describe('the encrypt-new-projects decision fails closed (D2)', () => {
  const device = () => createProjectDocument('Device', 'user_1' as never);
  const created = {
    project: {
      projectId: 'proj_closed',
      name: 'Secret',
      revisionCount: 0,
      updatedAt: 'now',
      storageFormat: 2
    },
    document: documentOf('proj_closed')
  };

  /** The signed-in session, the Worker's config and the stored opt-in. */
  function account({
    open = true,
    defaultOn = false,
    preference = () => json({ preference: null }),
    config = () => json({ enabled: open, projectsEnabled: open, defaultOn })
  }: {
    open?: boolean;
    defaultOn?: boolean;
    preference?: () => Response;
    config?: () => Response | Promise<Response>;
  } = {}) {
    vi.mocked(desktopFetch).mockImplementation(async (input) => {
      if (input === '/api/session') return json({ userId: 'user_1' });
      if (input === '/api/e2ee/config') return config();
      if (input === '/api/e2ee/project-preferences') return preference();
      return json({ project: created.project }, 201);
    });
  }

  async function sendsNothing(code: string) {
    await expect(
      api.createProject({ name: 'Secret', initialDocument: device() })
    ).rejects.toMatchObject({ code });
    await expect(
      api.adoptProject(device(), 'user_1' as never)
    ).rejects.toMatchObject({ code });
    expect(sentPlaintextTo('/api/projects')).toBe(false);
  }

  it.each([
    ['404', () => json({ enabled: false }, 404)],
    [
      'HTML',
      () =>
        new Response('<html></html>', {
          headers: { 'content-type': 'text/html' }
        })
    ],
    ['JSON without enabled', () => json({ defaultOn: true })],
    ['JSON with a non-boolean enabled', () => json({ enabled: 'false' })]
  ] as const)(
    'requires positive config in an official build when the service returns %s, and retries after recovery',
    async (_, config) => {
      vi.stubEnv('OZ_REQUIRE_E2EE_CONFIG', '1');
      account({ config });
      await sendsNothing('E2EE_CONFIG_UNAVAILABLE');
      await expect(
        api.duplicateProject('proj_source', { document: device() })
      ).rejects.toMatchObject({ code: 'E2EE_CONFIG_UNAVAILABLE' });
      const folders = { expectedRevision: 0, format: 1, record: '{}' } as const;
      for (const format of [1, 2] as const) {
        await expect(
          api.saveLibraryFolders({ ...folders, format })
        ).rejects.toMatchObject({
          code: 'E2EE_CONFIG_UNAVAILABLE',
          message:
            'Can’t reach the encryption service. Nothing was sent. Try again.'
        });
      }
      expect(sentPlaintextTo('/api/library-folders')).toBe(false);
      expect(encryptedModule.createEncryptedProject).not.toHaveBeenCalled();

      account({ open: false });
      await api.createProject({ name: 'Plain', initialDocument: device() });
      await api.saveLibraryFolders(folders);
      expect(sentPlaintextTo('/api/projects')).toBe(true);
      expect(sentPlaintextTo('/api/library-folders')).toBe(true);
    }
  );

  it('preserves a pinned opt-in in an official build', async () => {
    vi.stubEnv('OZ_REQUIRE_E2EE_CONFIG', '1');
    pinned.optedIn = true;
    account({ config: () => json({}, 404) });
    await sendsNothing('E2EE_PREFERENCE_UNVERIFIED');
    account();
    encryptedModule.createEncryptedProject.mockResolvedValue(created);
    await expect(
      api.createProject({ name: 'Secret', initialDocument: device() })
    ).resolves.toBe(created);
    expect(sentPlaintextTo('/api/projects')).toBe(false);
  });

  it('does not treat an official library config recheck as closed when the route disappears', async () => {
    vi.stubEnv('OZ_REQUIRE_E2EE_CONFIG', '1');
    const config = vi
      .fn(() => json({}, 404))
      .mockImplementationOnce(() =>
        json({ enabled: true, projectsEnabled: true })
      );
    const preference = vi
      .fn(() => json({}, 404))
      .mockImplementationOnce(() => json({ preference: null }));
    account({ config, preference });
    await expect(
      api.adoptProject(device(), 'user_1' as never)
    ).rejects.toMatchObject({ code: 'E2EE_CONFIG_UNAVAILABLE' });
    expect(sentPlaintextTo('/api/projects')).toBe(false);
    expect(encryptedModule.createEncryptedProject).not.toHaveBeenCalled();
  });

  it('keeps plaintext projects and library writes on a self-host without the config route', async () => {
    vi.stubEnv('OZ_REQUIRE_E2EE_CONFIG', '');
    account({
      config: () => json({}, 404),
      preference: () => json({}, 404)
    });
    await expect(encryptsAccountLibrary()).resolves.toBe(false);
    await api.createProject({ name: 'Plain', initialDocument: device() });
    await api.saveLibraryFolders({
      expectedRevision: 0,
      format: 1,
      record: '{}'
    });
    expect(sentPlaintextTo('/api/projects')).toBe(true);
    expect(sentPlaintextTo('/api/library-folders')).toBe(true);
  });

  it.each(['unset', 'off', 'unreachable'] as const)(
    'routes default-on creates and adoptions to encryption with an %s beta preference',
    async (preference) => {
      account({
        defaultOn: true,
        preference: () =>
          preference === 'unreachable'
            ? json({ error: 'down' }, 503)
            : json({
                preference:
                  preference === 'unset' ? null : { encryptNewProjects: false }
              })
      });
      encryptedModule.createEncryptedProject.mockResolvedValue(created);
      await expect(
        api.createProject({ name: 'Secret', initialDocument: device() })
      ).resolves.toBe(created);
      await expect(api.adoptProject(device(), 'user_1' as never)).resolves.toBe(
        created
      );
      expect(sentPlaintextTo('/api/projects')).toBe(false);
      expect(encryptedModule.createEncryptedProject).toHaveBeenCalledTimes(2);
      expect(
        vi
          .mocked(desktopFetch)
          .mock.calls.some(([path]) => path === '/api/e2ee/project-preferences')
      ).toBe(false);
    }
  );

  it('sends no new project on a stored “off” this locked device cannot verify (audit csf_015639e7)', async () => {
    // Any session can store an "off" with an arbitrary MAC, at the highest
    // sequence; this device holds no account key and pinned no opt-in.
    account({
      preference: () =>
        json({
          preference: {
            encryptNewProjects: false,
            sequence: 0xffffffff,
            record: 'AAAA',
            recordMac: 'A'.repeat(43)
          }
        })
    });
    await sendsNothing('E2EE_PREFERENCE_UNVERIFIED');
    await expect(
      api.duplicateProject('proj_source', { document: device() })
    ).rejects.toMatchObject({ code: 'E2EE_PREFERENCE_UNVERIFIED' });
    expect(sentPlaintextTo('/api/projects')).toBe(false);
    expect(encryptedModule.createEncryptedProject).not.toHaveBeenCalled();
    // Not a new project: the answer still reads as "off" (a settings save).
    await expect(encryptsNewProjects()).resolves.toBe(false);

    // An account that never stored a record still creates in plaintext.
    vi.mocked(desktopFetch).mockClear();
    account();
    await api.createProject({ name: 'Plain', initialDocument: device() });
    expect(sentPlaintextTo('/api/projects')).toBe(true);
  });

  it.each([
    ['answers 503', () => json({ error: 'down' }, 503)],
    ['cannot be reached', () => Promise.reject(new TypeError('offline'))],
    ['answers JSON that is not an object', () => json(null)],
    ['answers an object without its fields', () => json({})],
    [
      'answers an object without `enabled`',
      () => json({ projectsEnabled: true })
    ]
  ] as const)(
    'sends no new project when the encryption config %s and the project route works (review of audit csf_015639e7)',
    async (_, config) => {
      // The config might have said encryption is required, or this
      // account's "on" might be waiting for an unlock: a failed read is
      // not "closed".
      account({ config });
      await sendsNothing('E2EE_PREFERENCE_UNVERIFIED');
      await expect(
        api.duplicateProject('proj_source', { document: device() })
      ).rejects.toMatchObject({ code: 'E2EE_PREFERENCE_UNVERIFIED' });
      expect(sentPlaintextTo('/api/projects')).toBe(false);
      expect(encryptedModule.createEncryptedProject).not.toHaveBeenCalled();
      // Not a new project: a settings save still reads plaintext (#2622).
      await expect(encryptsNewProjects()).resolves.toBe(false);

      // A Worker without the route still creates in plaintext.
      vi.mocked(desktopFetch).mockClear();
      account({ config: () => json({ error: 'Not found' }, 404) });
      await api.createProject({ name: 'Plain', initialDocument: device() });
      expect(sentPlaintextTo('/api/projects')).toBe(true);
    }
  );

  it('never falls back to plaintext when default-on encryption cannot open', async () => {
    account({ open: false, defaultOn: true });
    encryptedModule.createEncryptedProject.mockRejectedValue(
      new ApiError(403, 'Unlock encryption.', 'E2EE_KEYS_LOCKED')
    );
    await sendsNothing('E2EE_KEYS_LOCKED');
  });

  it('refuses a plaintext duplicate or branch before sending its document when encryption is required', async () => {
    account({ defaultOn: true });
    for (const revisionId of [undefined, 'rev_saved']) {
      await expect(
        api.duplicateProject('proj_plain_default', {
          document: device(),
          ...(revisionId ? { revisionId: revisionId as never } : {})
        })
      ).rejects.toMatchObject({ code: ENCRYPTED_PROJECTS_REQUIRED_CODE });
    }
    expect(sentPlaintextTo('/api/projects/proj_plain_default/duplicate')).toBe(
      false
    );
    account();
    await expect(
      api.duplicateProject('proj_plain_default', { document: device() })
    ).resolves.toMatchObject({ project: created.project });
    expect(sentPlaintextTo('/api/projects/proj_plain_default/duplicate')).toBe(
      true
    );
  });

  it('keeps an opt-in this device verified when the account omits it', async () => {
    pinned.optedIn = true;
    encryptedModule.createEncryptedProject.mockResolvedValue(created);
    account({
      preference: () => json({ preference: { encryptNewProjects: false } })
    });
    await expect(
      api.createProject({ name: 'Secret', initialDocument: device() })
    ).resolves.toBe(created);
    // A device project is saved encrypted too (4-8).
    await expect(api.adoptProject(device(), 'user_1' as never)).resolves.toBe(
      created
    );
    expect(encryptedModule.createEncryptedProject).toHaveBeenCalledTimes(2);
    expect(sentPlaintextTo('/api/projects')).toBe(false);

    // Reporting encrypted projects closed does not withdraw it either.
    account({ open: false });
    await sendsNothing('E2EE_PREFERENCE_UNVERIFIED');
  });

  it('refuses rather than sending plaintext when the opt-in cannot be read', async () => {
    account({ preference: () => json({ error: 'down' }, 503) });
    await sendsNothing('E2EE_PREFERENCE_UNVERIFIED');
  });

  it('trusts only the verified record on a page holding the account key', async () => {
    unlocked.account = { accountKey: new Uint8Array(32) };
    // The account's copy says no; the verified record says yes.
    account({
      preference: () => json({ preference: { encryptNewProjects: false } })
    });
    preferences.loadProjectPreference.mockResolvedValue({
      kind: 'verified',
      encryptNewProjects: true,
      sequence: 3
    });
    encryptedModule.createEncryptedProject.mockResolvedValue(created);
    await expect(
      api.createProject({ name: 'Secret', initialDocument: device() })
    ).resolves.toBe(created);
    expect(sentPlaintextTo('/api/projects')).toBe(false);

    // A record that does not verify, or a rollback, is not an answer.
    preferences.loadProjectPreference.mockResolvedValue({
      kind: 'refused',
      reason: 'rollback',
      message: 'older',
      floor: 3
    });
    await sendsNothing('E2EE_PREFERENCE_UNVERIFIED');
    preferences.loadProjectPreference.mockRejectedValue(new Error('offline'));
    await sendsNothing('E2EE_PREFERENCE_UNVERIFIED');

    // A verified no is a no.
    preferences.loadProjectPreference.mockResolvedValue({
      kind: 'verified',
      encryptNewProjects: false,
      sequence: 4
    });
    await expect(
      api.createProject({ name: 'Plain', initialDocument: device() })
    ).resolves.toMatchObject({ project: created.project });
    expect(sentPlaintextTo('/api/projects')).toBe(true);
  });
});
