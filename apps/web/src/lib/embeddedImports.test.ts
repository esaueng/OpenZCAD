/**
 * An encrypted account refuses a document with a file embedded in it, which
 * is how the public library builds the Gridfinity bin and every Printables
 * design: "Save to my account" could never work for one. These run the real
 * conversion, device store, adoption and restore; only the encrypted store's
 * network half is replaced, and it refuses what the real one refuses.
 */
import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  adoptProjectDocument,
  createCheckpoint,
  createProjectDocument,
  reidentifyProjectDocument
} from '@openzcad/document-core';
import { hasEmbeddedImportPayloads } from '@openzcad/persistence';
import {
  createId,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  PROJECT_FORMAT_UNSUPPORTED_CODE,
  toProjectId,
  toUserId,
  type CreateProjectRequest,
  type ProjectDocument
} from '@openzcad/shared';
import { ApiError, rememberEncryptedProject } from './api';
import { referenceEmbeddedImports } from './embeddedImports';
import { importSourceChecksums } from './importArchival';
import {
  loadLocalProject,
  loadLocalSaveState,
  loadSourceBlob,
  saveLocalProject
} from './localProjectStore';
import {
  adoptLocalProject,
  type LocalProjectAdoptionState
} from './projectIdentityTransfer';
import { trackProjectStorage } from './projectTabOwnership';
import { prepareSaveStateRestore } from './saveStateRestore';
import { withLockManager } from '../test/fakeLockManager';
import { workspaceStorageClaim } from '../test/workspaceStorageClaim';

const { store, encryptedModule } = vi.hoisted(() => {
  const store = { loadProject: vi.fn(), saveProjectDocument: vi.fn() };
  return {
    store,
    encryptedModule: {
      encryptedProjectStore: vi.fn(async () => store),
      encryptedProjectShelf: vi.fn(async () => new Map()),
      createEncryptedProject:
        vi.fn<(request: CreateProjectRequest) => Promise<unknown>>()
    }
  };
});
vi.mock('./e2ee/encryptedProjects', () => encryptedModule);

const ACCOUNT = toUserId('user_embedded');
const STEP = 'ISO-10303-21;\nDATA;\n/* ø */\nENDSEC;\nEND-ISO-10303-21;\n';
const VERTICES = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const INDICES = [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];

/** What the plaintext create sent, as the account stored it. */
const plaintextCreates: CreateProjectRequest[] = [];
/** The account's answers; `adoptedAs` is an encrypted project it holds. */
const account: {
  encryptsNew: boolean;
  adoptedAs: string | null;
  beforeAnswer: (() => Promise<void>) | null;
} = { encryptsNew: false, adoptedAs: null, beforeAnswer: null };
const refusal = (code: string, projectId: string) =>
  Response.json({ error: code, code, projectId }, { status: 409 });
const network = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  if (init?.method === 'POST') {
    const request = JSON.parse(init.body as string) as CreateProjectRequest;
    plaintextCreates.push(request);
    if (account.adoptedAs) return refusal('ALREADY_ADOPTED', account.adoptedAs);
    const document = request.document!;
    return Response.json({ project: summary(document), document });
  }
  if (
    account.adoptedAs &&
    (input as string).endsWith(`/api/projects/${account.adoptedAs}`)
  )
    return refusal(PROJECT_FORMAT_UNSUPPORTED_CODE, account.adoptedAs);
  await account.beforeAnswer?.();
  return Response.json({
    enabled: false,
    userId: ACCOUNT,
    libraryEncrypted: account.encryptsNew
  });
});

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('fetch', network);
});

afterEach(() => {
  plaintextCreates.length = 0;
  account.encryptsNew = false;
  account.adoptedAs = null;
  account.beforeAnswer = null;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const summary = (document: ProjectDocument) => ({
  projectId: document.projectId,
  name: document.name,
  revisionCount: 0,
  updatedAt: '2026-12-30T00:00:00.000Z',
  documentVersion: document.version
});

/** The import a library model's "Open in editor" leaves on this device. */
function libraryPart(label: string): CommandManager {
  const manager = new CommandManager({
    ...createProjectDocument(label, toUserId('device')),
    projectId: toProjectId(createId('proj'))
  });
  manager.execute(importStep(label));
  return manager;
}

const importStep = (name: string, stepText = STEP) =>
  commandFactories.importStep({
    name,
    sourceName: 'gridfinity-bin.step',
    artifactId: createId('artifact'),
    stepText
  });

function adoptionState(
  overrides: Partial<LocalProjectAdoptionState> = {}
): LocalProjectAdoptionState {
  return {
    localUserId: toUserId('device'),
    manager: () => null,
    setDoc: () => undefined,
    remoteVersions: new Map(),
    setProjects: () => undefined,
    setArtifacts: () => undefined,
    accountUserId: ACCOUNT,
    setCloudProjectIds: () => undefined,
    cloudProjectIds: new Set(),
    setStatus: () => undefined,
    summarize: summary,
    acceptAccountDocument: async (remote) => remote,
    ...overrides
  };
}

/** `document` after a rename, as another tab of this device saves it. */
function renamed(document: ProjectDocument, name: string): ProjectDocument {
  const other = new CommandManager(document);
  other.execute(
    commandFactories.renameNode({ nodeId: document.rootNodeId, name })
  );
  return other.document;
}

/** Runs `work` while the next embedded file is being hashed. */
function whileReferencing(work: () => Promise<void>): void {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const spy = vi
    .spyOn(crypto.subtle, 'digest')
    .mockImplementationOnce(async (algorithm, data) => {
      spy.mockRestore();
      await work();
      return digest(algorithm, data);
    });
}

/** The encrypted create: refuses embedded files, and echoes what it stored. */
function encryptedAccount(): ProjectDocument[] {
  const stored: ProjectDocument[] = [];
  encryptedModule.createEncryptedProject.mockImplementation(
    async ({ document }) => {
      if (await hasEmbeddedImportPayloads(document!)) {
        throw new Error('An embedded file reached the encrypted account.');
      }
      stored.push(document!);
      return { project: summary(document!), document: document! };
    }
  );
  store.saveProjectDocument.mockImplementation(
    async ({ expectedVersion }: { expectedVersion: number }) => ({
      version: expectedVersion + 1,
      updatedAt: '2026-12-30T00:00:01.000Z'
    })
  );
  return stored;
}

describe('referencing embedded imports', () => {
  it('stores the bytes of every import, in the model and its undo history, and changes nothing else', async () => {
    const manager = libraryPart('Bin');
    // The same file again, under another archive id.
    manager.execute(importStep('Same file'));
    manager.execute(
      commandFactories.importMesh({
        name: 'Scan',
        sourceName: 'scan.stl',
        artifactId: createId('artifact'),
        triangleCount: 4,
        vertices: VERTICES,
        indices: INDICES
      })
    );
    manager.execute(importStep('Undone', `${STEP}\n`));
    manager.undo();
    const before = structuredClone(manager.document);

    const converted = await referenceEmbeddedImports(manager.document);

    expect(manager.document).toEqual(before);
    expect(await hasEmbeddedImportPayloads(before)).toBe(true);
    expect(await hasEmbeddedImportPayloads(converted)).toBe(false);
    expect(JSON.stringify(converted)).not.toContain('ISO-10303-21');
    expect(converted.version).toBe(before.version);
    expect(converted.revisions).toEqual(before.revisions);
    expect(converted.derived).toBe(manager.document.derived);
    // Every import names its own bytes, held on this device.
    const checksums = importSourceChecksums(converted);
    expect(checksums.size).toBe(3);
    const texts = [];
    for (const checksum of checksums) {
      const bytes = await loadSourceBlob(checksum);
      texts.push(new TextDecoder().decode(bytes!));
      expect(JSON.stringify(converted)).toContain(`artifact_local_${checksum}`);
    }
    expect(texts).toContain(STEP);
    expect(texts).toContain(`${STEP}\n`);
    expect(JSON.stringify(converted)).not.toMatch(
      /"artifactId":"artifact_(?!local_)/
    );
    // Undo and redo still step through the imports.
    const reopened = new CommandManager(converted);
    reopened.redo();
    expect(reopened.document.featureOrder).toHaveLength(4);
    reopened.undo();
    reopened.undo();
    expect(reopened.document.featureOrder).toHaveLength(2);
    expect(await hasEmbeddedImportPayloads(reopened.document)).toBe(false);
  });

  it('converts a logged import whose feature and undo entries are gone', async () => {
    const { document } = libraryPart('Bin');
    const pruned: ProjectDocument = {
      ...createProjectDocument('Emptied', toUserId('device')),
      commandLog: document.commandLog
    };
    expect(await hasEmbeddedImportPayloads(pruned)).toBe(true);
    const converted = await referenceEmbeddedImports(pruned);
    expect(await hasEmbeddedImportPayloads(converted)).toBe(false);
    expect(converted.commandLog).toHaveLength(document.commandLog.length);
  });

  it('gives the same document each time, and returns an unembedded one as it is', async () => {
    const { document } = libraryPart('Bin');
    const first = await referenceEmbeddedImports(document);
    expect(await referenceEmbeddedImports(document)).toEqual(first);
    expect(await referenceEmbeddedImports(first)).toBe(first);
  });

  it('migrates an older document before stamping the current schema', async () => {
    const { document } = libraryPart('Bin');
    const older = {
      ...document,
      schemaVersion: PROJECT_DOCUMENT_SCHEMA_VERSION - 1,
      checkpoints: undefined
    } as unknown as ProjectDocument;
    const converted = await referenceEmbeddedImports(older);
    expect(converted.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    expect(Array.isArray(converted.checkpoints)).toBe(true);
  });
});

describe('saving a library model to an encrypted account', () => {
  it('stores it referenced, and the open editor and its later edits follow', async () => {
    const stored = encryptedAccount();
    const manager = libraryPart('Bin');
    await saveLocalProject(manager.document);
    rememberEncryptedProject(manager.document.projectId);
    const deviceId = manager.document.projectId;
    const shown: ProjectDocument[] = [];
    let edited = false;
    const { createEncryptedProject } = encryptedModule;
    const create = createEncryptedProject.getMockImplementation()!;
    createEncryptedProject.mockImplementation(async (request) => {
      // The user keeps working while the account answers.
      manager.execute(
        commandFactories.renameNode({
          nodeId: manager.document.rootNodeId,
          name: 'Renamed meanwhile'
        })
      );
      edited = true;
      return create(request);
    });

    const outcome = await adoptLocalProject(
      deviceId,
      adoptionState({
        manager: () => manager,
        setDoc: (document) => shown.push(document)
      })
    );

    expect(edited).toBe(true);
    expect(outcome.state).toBe('adopted');
    expect(stored).toHaveLength(1);
    const accountId = stored[0]!.projectId;
    expect(manager.document.projectId).toBe(accountId);
    expect(manager.document.name).toBe('Renamed meanwhile');
    expect(shown.length).toBeGreaterThan(0);
    for (const document of [
      manager.document,
      (await loadLocalProject(accountId))!,
      ...shown
    ]) {
      expect(await hasEmbeddedImportPayloads(document)).toBe(false);
      expect(importSourceChecksums(document).size).toBe(1);
    }
    manager.undo();
    manager.undo();
    manager.redo();
    expect(manager.document.featureOrder).toHaveLength(1);
    expect(await hasEmbeddedImportPayloads(manager.document)).toBe(false);
  });

  it('recognises its own save when the first answer was lost', async () => {
    const stored = encryptedAccount();
    const { document: part } = libraryPart('Bin');
    await saveLocalProject(part);
    rememberEncryptedProject(part.projectId);
    const create =
      encryptedModule.createEncryptedProject.getMockImplementation()!;
    encryptedModule.createEncryptedProject.mockImplementationOnce(
      async (request) => {
        await create(request);
        throw new TypeError('Failed to fetch');
      }
    );
    await expect(
      adoptLocalProject(part.projectId, adoptionState())
    ).rejects.toThrow('Failed to fetch');
    // Nothing moved: the device copy is as it was, and can be saved again.
    expect(await loadLocalProject(part.projectId)).toEqual(part);

    const account = stored[0]!;
    encryptedModule.createEncryptedProject.mockRejectedValue(
      new ApiError(409, 'Already saved to your account.', 'ALREADY_ADOPTED', {
        projectId: account.projectId
      })
    );
    store.loadProject.mockResolvedValue(account);
    const retried = await adoptLocalProject(part.projectId, adoptionState());
    expect(retried.state).toBe('already-adopted');
  });

  it('recognises an earlier save the account stored with the file embedded', async () => {
    encryptedAccount();
    const { document: part } = libraryPart('Bin');
    await saveLocalProject(part);
    rememberEncryptedProject(part.projectId);
    const account = adoptProjectDocument(
      reidentifyProjectDocument(part, toProjectId(createId('proj'))),
      ACCOUNT
    );
    encryptedModule.createEncryptedProject.mockRejectedValue(
      new ApiError(409, 'Already saved to your account.', 'ALREADY_ADOPTED', {
        projectId: account.projectId
      })
    );
    store.loadProject.mockResolvedValue(account);
    const outcome = await adoptLocalProject(part.projectId, adoptionState());
    expect(outcome.state).toBe('already-adopted');
  });

  it('recognises its own save once the account stopped encrypting new projects', async () => {
    const stored = encryptedAccount();
    account.encryptsNew = true;
    const { document: part } = libraryPart('Bin');
    await saveLocalProject(part);
    const create =
      encryptedModule.createEncryptedProject.getMockImplementation()!;
    encryptedModule.createEncryptedProject.mockImplementationOnce(
      async (request) => {
        await create(request);
        throw new TypeError('Failed to fetch');
      }
    );
    await expect(
      adoptLocalProject(part.projectId, adoptionState())
    ).rejects.toThrow('Failed to fetch');

    account.encryptsNew = false;
    account.adoptedAs = stored[0]!.projectId;
    store.loadProject.mockResolvedValue(stored[0]!);
    const retried = await adoptLocalProject(part.projectId, adoptionState());
    expect(retried.state).toBe('already-adopted');
    const moved = await loadLocalProject(account.adoptedAs);
    expect(await hasEmbeddedImportPayloads(moved!)).toBe(false);
  });

  it('references what another tab saved while the account answered', async () => {
    const stored = encryptedAccount();
    const { document: part } = libraryPart('Bin');
    await saveLocalProject(part);
    rememberEncryptedProject(part.projectId);
    const { createEncryptedProject } = encryptedModule;
    const create = createEncryptedProject.getMockImplementation()!;
    createEncryptedProject.mockImplementation(async (request) => {
      await saveLocalProject(renamed(part, 'Renamed in another tab'));
      return create(request);
    });

    const outcome = await adoptLocalProject(part.projectId, adoptionState());

    expect(outcome.state).toBe('adopted');
    const moved = (await loadLocalProject(stored[0]!.projectId))!;
    expect(moved.name).toBe('Renamed in another tab');
    expect(moved.ownerUserId).toBe(ACCOUNT);
    expect(moved.editHistory?.actorUserId).toBe(ACCOUNT);
    expect(await hasEmbeddedImportPayloads(moved)).toBe(false);
    expect(importSourceChecksums(moved).size).toBe(1);
    const reopened = new CommandManager(moved, ACCOUNT);
    reopened.undo();
    expect(reopened.document.name).toBe('Bin');
  });

  /**
   * A device project whose imports are referenced, with a save state from
   * before they were, and the editor's own restore of it. The account
   * encrypts new projects, so nothing marks this one until it is sent.
   */
  async function withEmbeddedSaveState() {
    const stored = encryptedAccount();
    const saved = createCheckpoint(libraryPart('Bin').document, 'Bin');
    await saveLocalProject(saved);
    const manager = new CommandManager(await referenceEmbeddedImports(saved));
    await saveLocalProject(manager.document);
    const snapshot = (await loadLocalSaveState(
      saved.projectId,
      saved.checkpoints.at(-1)!.checkpointId
    ))!;
    expect(await hasEmbeddedImportPayloads(snapshot)).toBe(true);
    withLockManager();
    const { ownership } = await workspaceStorageClaim(saved.projectId);
    account.encryptsNew = true;
    return {
      manager,
      /** `settled` holds the restore at its device write. */
      restore: async (settled: Promise<unknown> = Promise.resolve()) => {
        const current = manager.document;
        const next = await prepareSaveStateRestore(
          current,
          snapshot,
          'Restored',
          {
            claim: () => Object.assign(ownership, { settled }),
            isCurrent: () => manager.document === current
          }
        );
        if (!next || manager.document !== current) return false;
        manager.applyDocumentEdit(next, 'Restored');
        return true;
      },
      /** Saves to the account; `sending` runs as the project is sent. */
      saveToAccount: async (sending: () => Promise<void>) => {
        const { createEncryptedProject } = encryptedModule;
        const create = createEncryptedProject.getMockImplementation()!;
        createEncryptedProject.mockImplementation(async (request) => {
          await sending();
          // Referenced where it was restored, not only when it moves.
          expect(await hasEmbeddedImportPayloads(manager.document)).toBe(false);
          return create(request);
        });
        const outcome = await adoptLocalProject(
          saved.projectId,
          adoptionState({ manager: () => manager })
        );
        expect(outcome.state).toBe('adopted');
        const accountId = stored[0]!.projectId;
        expect(manager.document.projectId).toBe(accountId);
        expect(manager.document.checkpoints.at(-1)?.reason).toBe('Restored');
        for (const document of [
          manager.document,
          (await loadLocalProject(accountId))!
        ]) {
          expect(await hasEmbeddedImportPayloads(document)).toBe(false);
          expect(importSourceChecksums(document).size).toBe(1);
        }
        manager.undo();
        expect(await hasEmbeddedImportPayloads(manager.document)).toBe(false);
      }
    };
  }

  it('references a save state restored while the account answers', async () => {
    const { restore, saveToAccount } = await withEmbeddedSaveState();
    await saveToAccount(async () => expect(await restore()).toBe(true));
  });

  it('references a save state whose restore began before the save did', async () => {
    const { restore, saveToAccount } = await withEmbeddedSaveState();
    let write = () => {};
    const restoring = restore(new Promise<void>((done) => (write = done)));
    await saveToAccount(async () => {
      write();
      expect(await restoring).toBe(true);
    });
  });

  it('references a save state restored before the account said it encrypts', async () => {
    const { manager, restore, saveToAccount } = await withEmbeddedSaveState();
    account.beforeAnswer = async () => {
      account.beforeAnswer = null;
      expect(await restore()).toBe(true);
      expect(await hasEmbeddedImportPayloads(manager.document)).toBe(true);
    };
    await saveToAccount(async () => undefined);
  });

  it.each([
    { opened: 'while the account answers', editedMoving: false },
    { opened: 'while the account answers', editedMoving: true },
    { opened: 'as it moves', editedMoving: true }
  ])(
    'references a device copy opened $opened (edited as it moves: $editedMoving)',
    async ({ opened, editedMoving }) => {
      const stored = encryptedAccount();
      const part = libraryPart('Bin').document;
      await saveLocalProject(part);
      account.encryptsNew = true;
      // Saved from the shelf: nothing is open when the save begins.
      let manager: CommandManager | null = null;
      const rename = (name: string) =>
        manager!.execute(
          commandFactories.renameNode({ nodeId: part.rootNodeId, name })
        );
      const { createEncryptedProject } = encryptedModule;
      const create = createEncryptedProject.getMockImplementation()!;
      createEncryptedProject.mockImplementation(async (request) => {
        if (opened === 'while the account answers')
          manager = new CommandManager(
            (await loadLocalProject(part.projectId))!
          );
        return create(request);
      });
      // The move deletes the device id's record; the copy read before that
      // can open, and an edit land, right then.
      const remove = IDBObjectStore.prototype.delete;
      const deletes = vi
        .spyOn(IDBObjectStore.prototype, 'delete')
        .mockImplementation(function (this: IDBObjectStore, key) {
          if (key === part.projectId) {
            manager ??= new CommandManager(part);
            if (editedMoving && manager.document.name === 'Bin')
              rename('Renamed as it moved');
          }
          return remove.call(this, key);
        });

      const outcome = await adoptLocalProject(
        part.projectId,
        adoptionState({ manager: () => manager })
      );
      deletes.mockRestore();

      expect(outcome.state).toBe('adopted');
      const accountId = stored[0]!.projectId;
      const editor = manager as unknown as CommandManager;
      expect(editor.document.projectId).toBe(accountId);
      expect(editor.document.name).toBe(
        editedMoving ? 'Renamed as it moved' : 'Bin'
      );
      for (const document of [
        editor.document,
        (await loadLocalProject(accountId))!
      ]) {
        expect(await hasEmbeddedImportPayloads(document)).toBe(false);
        expect(importSourceChecksums(document).size).toBe(1);
      }
    }
  );

  it('keeps a save point another tab added when an older copy opens during the move', async () => {
    const stored = encryptedAccount();
    const part = libraryPart('Bin').document;
    await saveLocalProject(part);
    account.encryptsNew = true;
    // Another tab saves an edit, then marks it: the version stays the same.
    const edited = renamed(part, 'Renamed in another tab');
    const marked = createCheckpoint(edited, 'Marked in another tab');
    expect(marked.version).toBe(edited.version);
    const { createEncryptedProject } = encryptedModule;
    const create = createEncryptedProject.getMockImplementation()!;
    let sent = false;
    createEncryptedProject.mockImplementation(async (request) => {
      await saveLocalProject(marked);
      sent = true;
      return create(request);
    });
    // The copy read before the save point opens once the move has begun.
    let looks = 0;
    let manager: CommandManager | null = null;
    const outcome = await adoptLocalProject(
      part.projectId,
      adoptionState({
        manager: () => {
          if (sent && ++looks > 1) manager ??= new CommandManager(edited);
          return manager;
        }
      })
    );

    expect(outcome.state).toBe('adopted');
    const accountId = stored[0]!.projectId;
    const editor = manager as unknown as CommandManager;
    expect(editor.document.projectId).toBe(accountId);
    for (const document of [
      editor.document,
      (await loadLocalProject(accountId))!
    ]) {
      expect(document.name).toBe('Renamed in another tab');
      expect(document.checkpoints.at(-1)?.reason).toBe('Marked in another tab');
      expect(await hasEmbeddedImportPayloads(document)).toBe(false);
    }
  });

  it('keeps a save point another tab added while its copy was referenced', async () => {
    const stored = encryptedAccount();
    const part = libraryPart('Bin').document;
    await saveLocalProject(part);
    account.encryptsNew = true;
    const edited = renamed(part, 'Renamed in another tab');
    const marked = createCheckpoint(edited, 'Marked in another tab');
    const { createEncryptedProject } = encryptedModule;
    const create = createEncryptedProject.getMockImplementation()!;
    createEncryptedProject.mockImplementation(async (request) => {
      await saveLocalProject(edited);
      whileReferencing(() => saveLocalProject(marked));
      return create(request);
    });

    const outcome = await adoptLocalProject(part.projectId, adoptionState());

    expect(outcome.state).toBe('adopted');
    const moved = (await loadLocalProject(stored[0]!.projectId))!;
    expect(moved.checkpoints.at(-1)?.reason).toBe('Marked in another tab');
    expect(await hasEmbeddedImportPayloads(moved)).toBe(false);
  });

  it('restores as before once a save to the account has failed', async () => {
    const { manager, restore } = await withEmbeddedSaveState();
    encryptedModule.createEncryptedProject.mockRejectedValue(
      new TypeError('Failed to fetch')
    );
    await expect(
      adoptLocalProject(
        manager.document.projectId,
        adoptionState({ manager: () => manager })
      )
    ).rejects.toThrow('Failed to fetch');
    // Still a device project: a restore needs no separate file storage.
    expect(await restore()).toBe(true);
    expect(await hasEmbeddedImportPayloads(manager.document)).toBe(true);
  });

  it('leaves a plaintext save to split the file out by itself', async () => {
    const { document: part } = libraryPart('Bin');
    await saveLocalProject(part);
    const outcome = await adoptLocalProject(part.projectId, adoptionState());
    expect(outcome.state).toBe('adopted');
    expect(encryptedModule.createEncryptedProject).not.toHaveBeenCalled();
    expect(plaintextCreates).toHaveLength(1);
    expect(plaintextCreates[0]!.storageAssets).toHaveLength(1);
  });
});

describe('restoring a save state that embeds a file', () => {
  /** A project open here, with a save state from before it was encrypted. */
  async function opened(encrypted: boolean) {
    withLockManager();
    const saved = createCheckpoint(libraryPart('Bin').document, 'Bin');
    await saveLocalProject(saved);
    const current = await referenceEmbeddedImports(saved);
    await saveLocalProject(current);
    if (encrypted) rememberEncryptedProject(current.projectId);
    const snapshot = await loadLocalSaveState(
      saved.projectId,
      saved.checkpoints.at(-1)!.checkpointId
    );
    expect(await hasEmbeddedImportPayloads(snapshot!)).toBe(true);
    const claim = await workspaceStorageClaim(current.projectId);
    const editor = new CommandManager(current);
    return {
      current,
      editor,
      restore: () =>
        prepareSaveStateRestore(current, snapshot!, 'Restored', {
          claim: claim.read,
          isCurrent: () => editor.document === current
        })
    };
  }

  it('references it in an encrypted project, through undo and redo', async () => {
    const { editor, restore } = await opened(true);
    editor.applyDocumentEdit((await restore())!, 'Restored');
    expect(editor.document.featureOrder).toHaveLength(1);
    expect(await hasEmbeddedImportPayloads(editor.document)).toBe(false);
    editor.undo();
    editor.redo();
    expect(await hasEmbeddedImportPayloads(editor.document)).toBe(false);
  });

  it('restores it as saved in a plaintext project', async () => {
    const { editor, restore } = await opened(false);
    editor.applyDocumentEdit((await restore())!, 'Restored');
    expect(await hasEmbeddedImportPayloads(editor.document)).toBe(true);
  });

  it('writes nothing over what another tab saved while the file was referenced', async () => {
    const { current, restore } = await opened(true);
    const theirs = renamed(current, 'Renamed in another tab');
    whileReferencing(async () => {
      const other = trackProjectStorage(current.projectId, {
        onAnswered: () => undefined,
        onPromoted: () => undefined
      });
      await other.ownership.settled;
      expect(await other.takeOver()).toBe(true);
      await saveLocalProject(theirs);
    });

    expect(await restore()).toBeNull();
    expect(await loadLocalProject(current.projectId)).toEqual(theirs);
  });

  it('writes nothing over an edit made here while the file was referenced', async () => {
    const { current, editor, restore } = await opened(true);
    whileReferencing(async () => {
      editor.execute(
        commandFactories.renameNode({
          nodeId: current.rootNodeId,
          name: 'Renamed meanwhile'
        })
      );
      await saveLocalProject(editor.document);
    });

    expect(await restore()).toBeNull();
    expect(await loadLocalProject(current.projectId)).toEqual(editor.document);
  });
});
