import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import {
  decodeFrozenShareDocument,
  encodeFrozenShareDocument,
  MAX_FROZEN_SHARE_DOCUMENT_BYTES
} from '../packages/cloudflare-adapters/src/frozen-share-storage';

it('round trips a compressed document within the UTF-8 limit', async () => {
  const document = createProjectDocument('Example', toUserId('user_owner'));
  document.name = 'é'.repeat((MAX_FROZEN_SHARE_DOCUMENT_BYTES - 4096) / 2);
  const stored = await encodeFrozenShareDocument(document);
  expect(await decodeFrozenShareDocument(stored)).toEqual(document);
});

it('enforces the UTF-8 limit at storage admission and on legacy reads', async () => {
  const document = createProjectDocument('Example', toUserId('user_owner'));
  document.name = 'é'.repeat(MAX_FROZEN_SHARE_DOCUMENT_BYTES / 2);
  const error = { code: 'SHARE_LINK_SNAPSHOT_TOO_LARGE' };
  await expect(encodeFrozenShareDocument(document)).rejects.toMatchObject(
    error
  );
  const legacy = gzipSync(JSON.stringify(document)).toString('base64');
  await expect(decodeFrozenShareDocument(legacy)).rejects.toMatchObject(error);
});
