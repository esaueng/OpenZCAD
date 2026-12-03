import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Mls } from './client';
import legacy from './fixtures/mls-rs-0.56.0.json';
import { scenarioSuites } from './scenarios';
import { inProcessMls, protocolMls } from './test-support';

const bytes = (base64: string) =>
  Uint8Array.from(Buffer.from(base64, 'base64'));

const transports: [string, () => Mls][] = [
  ['in-process', inProcessMls],
  ['worker protocol', protocolMls]
];

describe.each(transports)('MLS scenarios (%s)', (_, make) => {
  const mls = make();
  afterAll(() => mls.close());

  it('reports the pinned build', async () => {
    expect(await mls.buildInfo()).toEqual({
      crate: 'openzcad-mls 0.1.0',
      mls: 'mls-rs 0.58.0',
      crypto: 'mls-rs-crypto-rustcrypto 0.22.1',
      cipherSuite: 2
    });
  });

  it('restores a 0.56.0 session and processes a 0.56.0 Commit', async () => {
    // Synthetic state from the main scenario on the committed 0.56.0 WASM
    // (d6c5439e3), sealed with a public, all-zero fixture key. The sender
    // generated the Commit after the receiver persisted its session.
    const key = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(32),
      'AES-GCM',
      false,
      ['encrypt', 'decrypt']
    );
    const session = await mls.open(
      bytes(legacy.receiver),
      key,
      legacy.projectId
    );
    try {
      await session.setDirectory({
        users: legacy.directory.users.map((user) => ({
          ...user,
          devices: user.devices.map((device) => ({
            ...device,
            status: 'active',
            leafKeys: device.leafKeys.map((leaf) => ({
              ...leaf,
              key: bytes(leaf.key)
            }))
          }))
        }))
      });
      expect((await session.status()).epoch).toBe(legacy.epoch);
      expect(await session.projectKey()).toEqual(bytes(legacy.projectKey));
      expect(await session.epochAuthenticator()).toEqual(
        bytes(legacy.authenticator)
      );

      expect(await session.process(bytes(legacy.commit))).toMatchObject({
        kind: 'commit',
        change: { epoch: legacy.epoch + 1, removedSelf: false }
      });
      expect(await session.projectKey()).toEqual(bytes(legacy.nextProjectKey));
      expect(await session.epochAuthenticator()).toEqual(
        bytes(legacy.nextAuthenticator)
      );

      await session.commit({});
      expect((await session.confirmCommit()).epoch).toBe(legacy.epoch + 2);
    } finally {
      await session.free();
    }
  });

  for (const suite of scenarioSuites) {
    describe(suite.name, () => {
      let context: unknown;
      beforeAll(async () => {
        context = await suite.setup(mls);
      });
      for (const step of suite.steps) {
        it(step.name, async () => {
          const detail = await step.run(context);
          expect(typeof detail).toBe('string');
        });
      }
    });
  }
});
