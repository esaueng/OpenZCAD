import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as crypto from './index';
import * as postQuantum from './post-quantum';
import * as postQuantumByName from '@openzcad/crypto/post-quantum';

it('keeps key/randomness injectors out of the public crypto entry', () => {
  expect(
    Object.keys(crypto).filter((name) =>
      /With$|ForTests$|^envelopeKeyFromBytes$/.test(name)
    )
  ).toEqual([]);
  expect(crypto.signMlsAuthorityManifest).toBeTypeOf('function');
  expect(crypto.verifyMlsAuthorityManifest).toBeTypeOf('function');
  expect(crypto.signMlsCommitSubmission).toBeTypeOf('function');
  expect(crypto.verifyMlsCommitSubmission).toBeTypeOf('function');
  // New module exports must be consciously added to the public contract.
  expect(
    readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  ).not.toMatch(/export\s+\*\s+from/);
});

it('keeps Seal 2, hybrid signatures, ML-KEM, ML-DSA and the post-quantum account records out of the index until the app adopts them', () => {
  // The web app imports the index as a namespace, so anything exported
  // there is bundled; the post-quantum entry keeps ML-KEM and ML-DSA out
  // until used.
  const seal2Names = [
    'SEAL_VERSION_2',
    'sealKeyV2',
    'openSealedKeyV2',
    'generateMlKem768KeyPair',
    'mlKem768PublicKey',
    'ML_KEM_768_PUBLIC_KEY_BYTES',
    'ML_KEM_768_CIPHERTEXT_BYTES',
    'ML_KEM_768_SHARED_SECRET_BYTES',
    'ML_KEM_768_SEED_BYTES'
  ];
  const hybridSignatureNames = [
    'HYBRID_SIGNATURE_VERSION',
    'HYBRID_SIGNATURE_BYTES',
    'signHybrid',
    'verifyHybrid',
    'generateMlDsa65KeyPair',
    'mlDsa65PublicKey',
    'ML_DSA_65_PUBLIC_KEY_BYTES',
    'ML_DSA_65_SIGNATURE_BYTES',
    'ML_DSA_65_SEED_BYTES'
  ];
  const accountRecordNames = [
    'DEVICE_APPROVAL_GRANT_VERSION_3',
    'DEVICE_LIST_VERSION_4',
    'IDENTITY_TRANSITION_VERSION_2',
    'PQ_KEY_ANNOUNCEMENT_VERSION_1',
    'PQ_PUBLIC_KEY_RECORD_VERSION_1',
    'certifiedPqDevice',
    'checkPqFloorMarker',
    'checkPqIdentityReplacement',
    'decodeHybridDeviceApprovalGrant',
    'decodeHybridIdentityTransition',
    'decodePqDeviceListEntry',
    'decodePqKeyAnnouncement',
    'deviceKeysHashV2',
    'encodeHybridDeviceApprovalGrant',
    'encodeHybridIdentityTransition',
    'encodePqDeviceListEntry',
    'encodePqKeyAnnouncement',
    'encodePqPublicKeyRecord',
    'historicalWrapHash',
    'identityFingerprintV2',
    'identityFingerprintV2FromHashes',
    'isPqDeviceListEntry',
    'pqFloorMarkerFromGrant',
    'pqPublicKeyHash',
    'signHybridDeviceApprovalGrant',
    'signHybridIdentityTransition',
    'signHybridRevocationCutoffs',
    'signPqDeviceListEntry',
    'signPqKeyAnnouncement',
    'verifyDeviceApprovalGrantForFloor',
    'verifyHistoricalWrap',
    'verifyIdentityTransitionForFloor',
    'verifyPqDeviceList',
    'verifyPqKeyAnnouncement',
    'verifyPqPublicKeyRecord',
    'verifyRevocationCutoffsForFloor'
  ];
  // Stage (b) formats on top of them (ADR-024, Per-account switch).
  const switchNames = [
    'checkHistoricalAccountKey',
    'wrapUnlockTargetKeyV2',
    'unwrapUnlockTargetKeyV2',
    'contactsFloorOf',
    'contactsFloorEntryCount',
    'signContactsEntryHybrid',
    'signSealedContactsRecordHybrid',
    'sealContactsEntriesHybrid',
    'verifyContactsListHybrid',
    'verifySealedContactsChainHybrid',
    'verifySealedContactsListHybrid',
    // Signed sealed-settings and preference writes (#2667 question 4).
    'signHybridAccountRecordWrite',
    'verifyHybridAccountRecordWrite'
  ];
  // The live agent bridge's channel (L21), which runs ML-KEM-768.
  const agentChannelNames = [
    'AGENT_CHANNEL_MAX_FRAME_BYTES',
    'AGENT_CHANNEL_MAX_PAYLOAD_BYTES',
    'AGENT_CHANNEL_SECRET_BYTES',
    'AGENT_CHANNEL_SLOT_ID_BYTES',
    'AGENT_CHANNEL_VERSION',
    'AgentChannelError',
    'acceptAgentChannelTab',
    'deriveAgentChannelFallbackPairing',
    'formatAgentChannelFragment',
    'generateAgentChannelPairing',
    'isAgentChannelError',
    'parseAgentChannelFragment',
    'startAgentChannelShim'
  ];
  const postQuantumNames = [
    ...agentChannelNames,
    ...seal2Names,
    ...hybridSignatureNames,
    ...accountRecordNames,
    ...switchNames
  ];
  expect(Object.keys(postQuantum).sort()).toEqual(postQuantumNames.sort());
  for (const name of postQuantumNames)
    expect(Object.keys(crypto)).not.toContain(name);
  // The randomness injectors stay internal here too.
  expect(Object.keys(postQuantum)).not.toContain('signHybridWith');
  expect(
    Object.keys(postQuantum).filter((name) => /With$|ForTests$/.test(name))
  ).toEqual([]);
  expect(postQuantum.AGENT_CHANNEL_VERSION).toBe(1);
  expect(postQuantum.AGENT_CHANNEL_SECRET_BYTES).toBe(32);
  expect(postQuantum.AGENT_CHANNEL_SLOT_ID_BYTES).toBe(16);
  expect(postQuantum.AGENT_CHANNEL_MAX_PAYLOAD_BYTES).toBe(4 * 1024 * 1024);
  expect(postQuantum.AGENT_CHANNEL_MAX_FRAME_BYTES).toBe(
    11 + 4 * 1024 * 1024 + 16
  );
  expect(postQuantum.HYBRID_SIGNATURE_VERSION).toBe(2);
  expect(postQuantum.HYBRID_SIGNATURE_BYTES).toBe(1 + 64 + 3309);
  expect(postQuantum.ML_DSA_65_PUBLIC_KEY_BYTES).toBe(1952);
  expect(postQuantum.ML_DSA_65_SIGNATURE_BYTES).toBe(3309);
  expect(postQuantum.ML_DSA_65_SEED_BYTES).toBe(32);
  expect(postQuantum.SEAL_VERSION_2).toBe(2);
  expect(postQuantum.ML_KEM_768_PUBLIC_KEY_BYTES).toBe(1184);
  expect(postQuantum.ML_KEM_768_CIPHERTEXT_BYTES).toBe(1088);
  expect(postQuantum.ML_KEM_768_SHARED_SECRET_BYTES).toBe(32);
  expect(postQuantum.ML_KEM_768_SEED_BYTES).toBe(64);
  // The package declares the entry, and the index never imports ML-KEM.
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  ) as { exports: Record<string, string> };
  expect(manifest.exports['./post-quantum']).toBe('./src/post-quantum.ts');
  expect(
    readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  ).not.toMatch(
    /ml-kem|ml-dsa|hybrid-signature|post-quantum|sealKeyV2|contacts-hybrid|pq-account|devices-pq|agent-channel/
  );
  // devices.ts is in the index, so it must not reach ML-DSA either: the
  // version 4 formats live in devices-pq.ts.
  expect(
    readFileSync(new URL('./devices.ts', import.meta.url), 'utf8')
  ).not.toMatch(
    /from '\.\/(ml-kem|ml-dsa|hybrid-signature|devices-pq|seal-v2)'/
  );
});

it('never reaches ML-KEM or ML-DSA from the index, through any module', () => {
  // The index's modules (contacts, wrap and the rest) gained stage (b)
  // hooks; the hybrid code itself must stay behind the post-quantum entry.
  const seen = new Set<string>();
  const queue = ['index'];
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const source = readFileSync(
      new URL(`./${name}.ts`, import.meta.url),
      'utf8'
    );
    for (const [, target] of source.matchAll(/from '\.\/([^']+)'/g)) {
      queue.push(target!);
    }
  }
  for (const excluded of [
    'ml-kem',
    'ml-dsa',
    'hybrid-signature',
    'seal-v2',
    'contacts-hybrid',
    'pq-account',
    'devices-pq',
    'post-quantum',
    'agent-channel'
  ]) {
    expect(seen, excluded).not.toContain(excluded);
  }
  expect(seen).toContain('contacts');
  expect(seen).toContain('wrap');
  expect(seen).toContain('devices');
});

it('resolves the post-quantum entry by package name everywhere', () => {
  // A package alias matches its subpaths as a prefix, so without its own
  // entry `@openzcad/crypto/post-quantum` became `src/index.ts/post-quantum`.
  expect(postQuantumByName.sealKeyV2).toBe(postQuantum.sealKeyV2);
  const read = (path: string): string =>
    readFileSync(new URL(path, import.meta.url), 'utf8');
  const entry = "'@openzcad/crypto/post-quantum'";
  // Each config lists it before the spread that adds the package itself,
  // which would otherwise match first.
  for (const [config, packageAliases] of [
    ['../../../apps/web/vite.config.ts', '...Object.fromEntries('],
    ['../../../vitest.config.ts', '...workspaceAliases,']
  ] as const) {
    const text = read(config);
    expect(text, config).toContain(entry);
    expect(text.indexOf(packageAliases), config).toBeGreaterThan(-1);
    expect(text.indexOf(entry), config).toBeLessThan(
      text.indexOf(packageAliases)
    );
  }
  const tsconfig = JSON.parse(read('../../../tsconfig.base.json')) as {
    compilerOptions: { paths: Record<string, string[]> };
  };
  expect(
    tsconfig.compilerOptions.paths['@openzcad/crypto/post-quantum']
  ).toEqual(['./packages/crypto/src/post-quantum.ts']);
});
