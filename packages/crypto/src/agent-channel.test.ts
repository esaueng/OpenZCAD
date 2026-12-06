import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { describe, expect, it } from 'vitest';
import {
  AGENT_CHANNEL_MAX_FRAME_BYTES,
  AGENT_CHANNEL_MAX_PAYLOAD_BYTES,
  AGENT_CHANNEL_MESSAGE_BYTES,
  AgentChannelError,
  acceptAgentChannelTab,
  acceptAgentChannelTabWith,
  deriveAgentChannelFallbackPairing,
  formatAgentChannelFragment,
  generateAgentChannelPairing,
  isAgentChannelError,
  parseAgentChannelFragment,
  startAgentChannelShim,
  startAgentChannelShimWith,
  type AgentChannelPairing,
  type AgentChannelRefusal,
  type AgentChannelSession
} from './agent-channel';
import { concatBytes, toBase64Url, toHex, utf8, type Bytes } from './bytes';
import { formatComparisonCode } from './codes';
import { E2eeError } from './errors';
import { exportPublicKey } from './keys';
import {
  TEST_EPHEMERAL_JWK,
  TEST_RECIPIENT_JWK,
  importFixedPair,
  patternBytes,
  queuedRandom
} from './test-support';

const PAIRING: AgentChannelPairing = {
  slotId: patternBytes(16, 0xa0),
  secret: patternBytes(32, 0x40)
};

async function refusedWith(
  promise: Promise<unknown> | (() => unknown),
  refusal: AgentChannelRefusal
): Promise<AgentChannelError> {
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (error) {
    expect(error).toBeInstanceOf(AgentChannelError);
    expect((error as AgentChannelError).refusal).toBe(refusal);
    return error as AgentChannelError;
  }
  throw new Error(`Expected a ${refusal} refusal`);
}

interface Paired {
  readonly shim: AgentChannelSession;
  readonly tab: AgentChannelSession;
  readonly hello: Bytes;
  readonly reply: Bytes;
  readonly finish: Bytes;
}

async function pair(
  shimPairing: AgentChannelPairing = PAIRING,
  tabPairing: AgentChannelPairing = PAIRING
): Promise<Paired> {
  const { hello, handshake: shimSide } =
    await startAgentChannelShim(shimPairing);
  const { reply, handshake: tabSide } = await acceptAgentChannelTab(
    tabPairing,
    hello
  );
  const { finish, session: shim } = await shimSide.finish(reply);
  const tab = await tabSide.confirm(finish);
  return { shim, tab, hello, reply, finish };
}

const text = (value: string) => utf8(value);

/**
 * Holds the next `subtle.encrypt` open until `release`, so a test can act
 * while a seal is mid-encryption. `started` resolves once it is called.
 */
function holdNextEncryption(): {
  started: Promise<void>;
  release: () => void;
  restore: () => void;
} {
  const subtle = globalThis.crypto.subtle;
  const original = subtle.encrypt;
  let markStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  const restore = () => {
    subtle.encrypt = original;
  };
  subtle.encrypt = async function (
    ...args: Parameters<SubtleCrypto['encrypt']>
  ) {
    restore();
    markStarted();
    const result = await original.apply(subtle, args);
    await gate;
    return result;
  };
  return { started, release, restore };
}

describe('agent channel handshake', () => {
  it('pairs, agrees on a comparison code and carries frames both ways', async () => {
    const { shim, tab } = await pair();
    expect(shim.role).toBe('shim');
    expect(tab.role).toBe('tab');
    expect(shim.comparisonCode).toBe(tab.comparisonCode);
    expect(shim.comparisonCode).toMatch(/^(\d{5} ){7}\d{5}$/);
    expect(shim.comparisonCode).toBe(
      formatComparisonCode(shim.comparisonHash())
    );

    const request = await shim.seal(text('{"method":"tools/list"}'));
    expect(await tab.open(request)).toEqual({
      kind: 'data',
      payload: text('{"method":"tools/list"}')
    });
    const response = await tab.seal(text('{"result":{}}'));
    expect(await shim.open(response)).toEqual({
      kind: 'data',
      payload: text('{"result":{}}')
    });
    const empty = await tab.seal(new Uint8Array(0));
    expect(await shim.open(empty)).toEqual({
      kind: 'data',
      payload: new Uint8Array(0)
    });

    expect(await tab.open(await shim.close())).toEqual({ kind: 'close' });
    // The shim can still receive until the tab closes too.
    expect(await shim.open(await tab.seal(text('last')))).toEqual({
      kind: 'data',
      payload: text('last')
    });
    expect(shim.ended).toBe(false);
    expect(await shim.open(await tab.close())).toEqual({ kind: 'close' });
    expect(shim.ended).toBe(true);
    expect(tab.ended).toBe(true);
    // An orderly end is not a truncation.
    await expect(shim.transportEnded()).resolves.toBeUndefined();
    await refusedWith(shim.seal(text('more')), 'closed');
  });

  it('matches the specification byte for byte (known-answer vectors)', async () => {
    const shimPair = await importFixedPair(TEST_EPHEMERAL_JWK, 'ECDH');
    const tabPair = await importFixedPair(TEST_RECIPIENT_JWK, 'ECDH');
    const seed = patternBytes(64, 1);
    const randomness = patternBytes(32, 0x80);
    const { hello, handshake: shimSide } = await startAgentChannelShimWith(
      PAIRING,
      shimPair,
      queuedRandom(seed)
    );
    const { reply, handshake: tabSide } = await acceptAgentChannelTabWith(
      PAIRING,
      hello,
      tabPair,
      queuedRandom(randomness)
    );
    const { finish, session: shim } = await shimSide.finish(reply);
    const tab = await tabSide.confirm(finish);
    const frame = await shim.seal(text('hello tab'));
    const back = await tab.seal(text('hello shim'));
    const close = await shim.close();

    // Message layouts (protocol specification, Messages).
    expect(AGENT_CHANNEL_MESSAGE_BYTES).toEqual({
      hello: 1252,
      reply: 1188,
      finish: 35,
      frameHeader: 11
    });
    expect(AGENT_CHANNEL_MAX_FRAME_BYTES).toBe(11 + 4 * 1024 * 1024 + 16);
    expect(hello.byteLength).toBe(1252);
    expect(reply.byteLength).toBe(1188);
    expect(finish.byteLength).toBe(35);
    expect(toHex(hello.subarray(0, 3))).toBe('010101');
    expect(toHex(reply.subarray(0, 3))).toBe('010202');
    expect(toHex(finish.subarray(0, 3))).toBe('010301');
    expect(toHex(frame.subarray(0, 11))).toBe('011001' + '0000000000000000');
    expect(toHex(back.subarray(0, 11))).toBe('011002' + '0000000000000000');
    expect(toHex(close.subarray(0, 11))).toBe('011101' + '0000000000000001');
    expect(frame.byteLength).toBe(11 + 9 + 16);
    expect(close.byteLength).toBe(11 + 16);

    // An independent derivation from the specification, with raw
    // WebCrypto and the ML-KEM library, must reproduce every message.
    const shimEcdhRaw = await exportPublicKey(shimPair.publicKey);
    const tabEcdhRaw = await exportPublicKey(tabPair.publicKey);
    const kem = ml_kem768.keygen(seed);
    expect(toHex(hello)).toBe(
      '010101' + toHex(shimEcdhRaw) + toHex(kem.publicKey)
    );
    const encapsulated = ml_kem768.encapsulate(kem.publicKey, randomness);
    const replyBody = concatBytes(
      new Uint8Array([1, 2, 2]),
      tabEcdhRaw,
      encapsulated.cipherText
    );
    expect(toHex(reply.subarray(0, 1156))).toBe(toHex(replyBody));
    const ecdh = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'ECDH', public: tabPair.publicKey },
        shimPair.privateKey,
        256
      )
    );
    const transcript = new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        concatBytes(
          utf8('OpenZCAD E2EE v1 agent channel transcript'),
          PAIRING.slotId,
          hello,
          replyBody
        )
      )
    );
    const base = await crypto.subtle.importKey(
      'raw',
      concatBytes(ecdh, encapsulated.sharedSecret, PAIRING.secret),
      'HKDF',
      false,
      ['deriveBits']
    );
    const expand = async (info: string, bytes: number) =>
      new Uint8Array(
        await crypto.subtle.deriveBits(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: transcript,
            info: concatBytes(
              utf8(`OpenZCAD E2EE v1 agent channel ${info}`),
              transcript
            )
          },
          base,
          bytes * 8
        )
      );
    expect(toHex(reply.subarray(1156))).toBe(
      toHex(await expand('tab confirm', 32))
    );
    expect(toHex(finish)).toBe(
      '010301' + toHex(await expand('shim confirm', 32))
    );
    const shimToTab = await crypto.subtle.importKey(
      'raw',
      await expand('shim to tab key', 32),
      'AES-GCM',
      false,
      ['decrypt']
    );
    const iv = await expand('shim to tab iv', 12);
    const header = frame.subarray(0, 11);
    expect(
      new Uint8Array(
        await crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv,
            additionalData: concatBytes(
              utf8('OpenZCAD E2EE v1 agent channel frame'),
              header
            )
          },
          shimToTab,
          frame.subarray(11)
        )
      )
    ).toEqual(text('hello tab'));
    // The close frame is sequence 1: the IV's last byte flips.
    const closeIv = iv.slice();
    closeIv[11]! ^= 1;
    expect(
      new Uint8Array(
        await crypto.subtle.decrypt(
          {
            name: 'AES-GCM',
            iv: closeIv,
            additionalData: concatBytes(
              utf8('OpenZCAD E2EE v1 agent channel frame'),
              close.subarray(0, 11)
            )
          },
          shimToTab,
          close.subarray(11)
        )
      ).byteLength
    ).toBe(0);
    const comparison = new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        concatBytes(
          utf8('OpenZCAD E2EE v1 agent channel comparison'),
          transcript
        )
      )
    );
    expect(shim.comparisonHash()).toEqual(comparison);
    expect(tab.comparisonHash()).toEqual(comparison);

    // Pinned outputs: any change to the format or schedule shows here.
    const digest = async (bytes: Bytes) =>
      toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    expect({
      hello: await digest(hello),
      reply: await digest(reply),
      finish: toHex(finish),
      frame: toHex(frame),
      back: toHex(back),
      close: toHex(close),
      code: shim.comparisonCode
    }).toEqual({
      back: '01100200000000000000001614c99a48da44f6611036c3cb905d2d79cc79d2af26aff9ab98',
      close: '0111010000000000000001cddf922c92ddf6521b0baff66b912c83',
      code: '13440 47792 06692 44829 80478 14188 45380 80414',
      finish:
        '010301b077132512a64c4392a2de52c45aef2e6e1b08f44eaddbd6a77644d63e964264',
      frame:
        '01100100000000000000006b3e474db9b3b75e02b440000f70a5b821eeb5427859689ac3',
      hello: 'dbd853016cd58c1be096e8fc92dc05d5c0e8f5d55d4a047c884dd93c067c8383',
      reply: 'aa07c4584d2b861c2b829d07d54f08c59eba84b04ebf689b2ea9537bcbdb42bd'
    });
  });

  it('refuses a wrong pairing secret or slot on both sides', async () => {
    const otherSecret = { ...PAIRING, secret: patternBytes(32, 0x41) };
    await refusedWith(pair(PAIRING, otherSecret), 'pairing-failed');
    const otherSlot = { ...PAIRING, slotId: patternBytes(16, 0xa1) };
    await refusedWith(pair(PAIRING, otherSlot), 'pairing-failed');

    // The tab checks the shim's confirmation too: a finish from another
    // handshake (here one the tab never saw) does not confirm this one.
    const a = await startAgentChannelShim(PAIRING);
    const tabA = await acceptAgentChannelTab(PAIRING, a.hello);
    const b = await startAgentChannelShim(PAIRING);
    const tabB = await acceptAgentChannelTab(PAIRING, b.hello);
    const { finish: finishB } = await b.handshake.finish(tabB.reply);
    await refusedWith(tabA.handshake.confirm(finishB), 'pairing-failed');
    // And a handshake is single use, refused or not.
    await refusedWith(tabA.handshake.confirm(finishB), 'closed');
    // The shim of that same handshake still finishes with its own tab.
    await expect(a.handshake.finish(tabA.reply)).resolves.toHaveProperty(
      'session'
    );
  });

  it('a man in the middle who knows the secret gets two different codes', async () => {
    // The fallback path: the secret passed through the agent's model, so
    // the attacker may know it. Two separate handshakes still differ.
    const shimStart = await startAgentChannelShim(PAIRING);
    const fakeTab = await acceptAgentChannelTab(PAIRING, shimStart.hello);
    const { session: shim } = await shimStart.handshake.finish(fakeTab.reply);
    const fakeShim = await startAgentChannelShim(PAIRING);
    const tabAccept = await acceptAgentChannelTab(PAIRING, fakeShim.hello);
    const { finish } = await fakeShim.handshake.finish(tabAccept.reply);
    const tab = await tabAccept.handshake.confirm(finish);
    expect(shim.comparisonCode).not.toBe(tab.comparisonCode);
  });

  it('refuses tampered, reflected and out-of-place handshake messages', async () => {
    const start = async () => startAgentChannelShim(PAIRING);

    // A bit flipped in the hello's ECDH key or ML-KEM key changes the
    // transcript (or the key is not a valid point or encapsulation key).
    for (const at of [3 + 10, 3 + 65 + 700, 1251]) {
      const s = await start();
      const hello = s.hello.slice();
      hello[at]! ^= 0x01;
      let reply: Bytes;
      try {
        reply = (await acceptAgentChannelTab(PAIRING, hello)).reply;
      } catch (error) {
        expect(isAgentChannelError(error, 'malformed')).toBe(true);
        continue;
      }
      await refusedWith(s.handshake.finish(reply), 'pairing-failed');
    }

    // The tab's ECDH key, its ML-KEM ciphertext or its confirmation.
    for (const at of [3 + 30, 3 + 65 + 500, 1187]) {
      const s = await start();
      const reply = (
        await acceptAgentChannelTab(PAIRING, s.hello)
      ).reply.slice();
      reply[at]! ^= 0x80;
      try {
        await s.handshake.finish(reply);
        throw new Error('accepted');
      } catch (error) {
        expect(
          isAgentChannelError(error, 'pairing-failed') ||
            isAgentChannelError(error, 'malformed')
        ).toBe(true);
      }
    }

    const s = await start();
    const { reply, handshake } = await acceptAgentChannelTab(PAIRING, s.hello);
    // The shim's own hello reflected back as the reply.
    await refusedWith(s.handshake.finish(s.hello), 'unexpected-message');
    const s2 = await start();
    const asShim = reply.slice();
    asShim[2] = 0x01;
    await refusedWith(s2.handshake.finish(asShim), 'wrong-role');
    const s3 = await start();
    const newer = reply.slice();
    newer[0] = 2;
    await refusedWith(s3.handshake.finish(newer), 'unsupported-version');
    const s4 = await start();
    await refusedWith(
      s4.handshake.finish(reply.subarray(0, 1000)),
      'malformed'
    );
    // A data frame before the finish.
    await refusedWith(
      handshake.confirm(new Uint8Array([1, 0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0])),
      'unexpected-message'
    );
    await refusedWith(
      acceptAgentChannelTab(PAIRING, concatBytes(s.hello, new Uint8Array(1))),
      'malformed'
    );
    await refusedWith(
      acceptAgentChannelTab(PAIRING, reply),
      'unexpected-message'
    );
  });

  it('refuses a broken pairing as the caller’s own bug', async () => {
    for (const pairing of [
      { slotId: patternBytes(15), secret: patternBytes(32) },
      { slotId: patternBytes(16), secret: patternBytes(31) },
      { slotId: patternBytes(16), secret: new Uint8Array(32) },
      { slotId: patternBytes(16) } as unknown as AgentChannelPairing
    ]) {
      await expect(startAgentChannelShim(pairing)).rejects.toMatchObject({
        code: 'invalid-argument'
      });
    }
  });
});

describe('agent channel frames', () => {
  it('refuses a replayed frame and ends the session', async () => {
    const { shim, tab } = await pair();
    const frame = await shim.seal(text('one'));
    await tab.open(frame);
    const error = await refusedWith(tab.open(frame), 'replayed');
    expect(error.code).toBe('context-mismatch');
    expect(tab.ended).toBe(true);
    // Ended both ways, with the refusal as the cause.
    const after = await refusedWith(tab.seal(text('x')), 'closed');
    expect(after.cause).toBe(error);
    await refusedWith(tab.open(await shim.seal(text('two'))), 'closed');
  });

  it('refuses a reordered or dropped frame', async () => {
    const { shim, tab } = await pair();
    await shim.seal(text('zero'));
    const one = await shim.seal(text('one'));
    await refusedWith(tab.open(one), 'reordered');
    await refusedWith(tab.open(one), 'closed');
  });

  it('refuses truncation: a cut frame, and a transport end without close', async () => {
    const { shim, tab } = await pair();
    const frame = await shim.seal(text('payload'));
    await refusedWith(
      tab.open(frame.subarray(0, frame.byteLength - 1)),
      'tampered'
    );
    const b = await pair();
    await refusedWith(
      b.tab.open((await b.shim.seal(text('x'))).subarray(0, 20)),
      'malformed'
    );
    const c = await pair();
    await c.tab.open(await c.shim.seal(text('x')));
    await refusedWith(() => c.tab.transportEnded(), 'truncated');
    expect(c.tab.ended).toBe(true);
    // Having sent its own close is not enough: the peer's close must arrive.
    const d = await pair();
    await d.shim.close();
    await refusedWith(() => d.shim.transportEnded(), 'truncated');
  });

  it('waits for a close frame still being opened before judging truncation', async () => {
    const { shim, tab } = await pair();
    const closeFrame = await shim.close();
    // The socket's close event arrives while the close frame decrypts.
    const opening = tab.open(closeFrame);
    const ended = tab.transportEnded();
    await expect(opening).resolves.toEqual({ kind: 'close' });
    await expect(ended).resolves.toBeUndefined();
  });

  it('stops sending as soon as the transport ends', async () => {
    const { shim, tab } = await pair();
    const frame = await shim.seal(text('pending request'));
    const closeFrame = await shim.close();
    // A tool response is mid-encryption when the socket closes, while the
    // peer's frames are still being opened.
    const hold = holdNextEncryption();
    let sealing: Promise<Bytes>;
    try {
      sealing = tab.seal(text('in flight'));
      await hold.started;
    } finally {
      hold.restore();
    }
    const opening = [tab.open(frame), tab.open(closeFrame)];
    const ended = tab.transportEnded();
    hold.release();
    await refusedWith(sealing, 'closed');
    await refusedWith(tab.seal(text('after the end')), 'closed');
    await refusedWith(tab.close(), 'closed');
    // The receive side still drains and judges the end orderly.
    await expect(Promise.all(opening)).resolves.toEqual([
      { kind: 'data', payload: text('pending request') },
      { kind: 'close' }
    ]);
    await expect(ended).resolves.toBeUndefined();
    expect(tab.ended).toBe(true);
  });

  it('never releases a frame sealed while a refusal ended the session', async () => {
    const { shim } = await pair();
    const own = await shim.seal(text('reflected'));
    // The seal is mid-encryption when a reflected frame is refused.
    const hold = holdNextEncryption();
    let sealing: Promise<Bytes>;
    try {
      sealing = shim.seal(text('in flight'));
      await hold.started;
    } finally {
      hold.restore();
    }
    await refusedWith(shim.open(own), 'wrong-role');
    hold.release();
    await refusedWith(sealing, 'closed');
  });

  it('ends both directions on a frame after the peer closed', async () => {
    const { shim, tab } = await pair();
    const closeFrame = await shim.close();
    await tab.open(closeFrame);
    expect(tab.ended).toBe(false);
    await refusedWith(tab.open(closeFrame), 'closed');
    expect(tab.ended).toBe(true);
    await refusedWith(tab.seal(text('after')), 'closed');
  });

  it('refuses a frame reflected back to its sender or relabelled', async () => {
    const { shim, tab } = await pair();
    const frame = await shim.seal(text('to the tab'));
    await refusedWith(shim.open(frame), 'wrong-role');
    const b = await pair();
    const relabelled = (await b.shim.seal(text('x'))).slice();
    relabelled[2] = 0x02;
    // Claims the tab sent it to the shim: wrong key and wrong AAD.
    await refusedWith(b.shim.open(relabelled), 'tampered');
    await refusedWith(
      tab.open(await tab.seal(text('to itself'))),
      'wrong-role'
    );
  });

  it('refuses every single-bit change to a frame', async () => {
    // Every header bit, then one bit in each ciphertext and tag byte.
    const length = 11 + 7 + 16;
    const bits = [
      ...Array.from({ length: 88 }, (_, bit) => bit),
      ...Array.from({ length: length - 11 }, (_, i) => (11 + i) * 8 + (i % 8))
    ];
    const seen = new Set<AgentChannelRefusal>();
    for (const bit of bits) {
      // Each attempt uses a session that has not refused anything yet.
      const fresh = await pair();
      const target = (await fresh.shim.seal(text('flip me'))).slice();
      expect(target.byteLength).toBe(length);
      target[bit >> 3]! ^= 1 << (bit & 7);
      const error = await fresh.tab.open(target).then(
        () => new Error(`bit ${bit} accepted`),
        (refusal: unknown) => refusal
      );
      expect(error).toBeInstanceOf(AgentChannelError);
      seen.add((error as AgentChannelError).refusal);
      expect(fresh.tab.ended).toBe(true);
    }
    expect([...seen].sort()).toEqual(
      [
        'reordered',
        'tampered',
        'unexpected-message',
        'unsupported-version',
        'wrong-role'
      ].sort()
    );
  }, 60_000);

  it('caps payloads at 4 MiB on both ends', async () => {
    const { shim, tab } = await pair();
    const largest = patternBytes(AGENT_CHANNEL_MAX_PAYLOAD_BYTES, 3);
    const frame = await shim.seal(largest);
    expect(frame.byteLength).toBe(AGENT_CHANNEL_MAX_FRAME_BYTES);
    const opened = await tab.open(frame);
    expect(opened.kind === 'data' && opened.payload.byteLength).toBe(
      AGENT_CHANNEL_MAX_PAYLOAD_BYTES
    );
    // Sending too much is refused locally and leaves the session open.
    await refusedWith(
      shim.seal(new Uint8Array(AGENT_CHANNEL_MAX_PAYLOAD_BYTES + 1)),
      'oversized'
    );
    expect(shim.ended).toBe(false);
    // Receiving too much ends the session before any decryption.
    const error = await refusedWith(
      tab.open(new Uint8Array(AGENT_CHANNEL_MAX_FRAME_BYTES + 1)),
      'oversized'
    );
    expect(error.code).toBe('limit-exceeded');
    expect(tab.ended).toBe(true);
  });

  it('keeps call order under concurrent seals and opens', async () => {
    const { shim, tab } = await pair();
    const payloads = Array.from({ length: 40 }, (_, i) =>
      patternBytes(1 + ((i * 97) % 3000), i)
    );
    const frames = await Promise.all(payloads.map((p) => shim.seal(p)));
    const opened = await Promise.all(frames.map((f) => tab.open(f)));
    expect(opened.map((m) => (m.kind === 'data' ? m.payload : null))).toEqual(
      payloads
    );
  });

  it('copies a payload when sealing, so later edits change nothing', async () => {
    const { shim, tab } = await pair();
    const payload = text('original');
    const sealing = shim.seal(payload);
    payload.fill(0);
    expect(await tab.open(await sealing)).toEqual({
      kind: 'data',
      payload: text('original')
    });
  });

  it('holds no key material in anything that serializes', async () => {
    const { shim, tab, hello, reply, finish } = await pair();
    const fragment = formatAgentChannelFragment(PAIRING);
    for (const session of [shim, tab]) {
      const json = JSON.stringify(session);
      expect(json).not.toContain(toHex(PAIRING.secret));
      expect(Object.keys(session).sort()).toEqual(['comparisonCode', 'role']);
      expect(JSON.parse(json)).toEqual({
        role: session.role,
        comparisonCode: session.comparisonCode
      });
      expect({ ...structuredClone(session) }).toEqual({
        role: session.role,
        comparisonCode: session.comparisonCode
      });
    }
    // The pairing secret never appears on the wire.
    for (const message of [hello, reply, finish]) {
      expect(toHex(message)).not.toContain(toHex(PAIRING.secret));
    }
    expect(fragment).toContain(toBase64Url(PAIRING.secret));
  });
});

describe('agent connect fragment', () => {
  it('round-trips a pairing and refuses anything else', () => {
    const pairing = generateAgentChannelPairing();
    expect(pairing.slotId.byteLength).toBe(16);
    expect(pairing.secret.byteLength).toBe(32);
    const fragment = formatAgentChannelFragment(pairing);
    expect(fragment).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    for (const text of [fragment, `#${fragment}`]) {
      const parsed = parseAgentChannelFragment(text);
      expect(parsed.slotId).toEqual(pairing.slotId);
      expect(parsed.secret).toEqual(pairing.secret);
    }
    const fixed = formatAgentChannelFragment(PAIRING);
    expect(fixed).toBe(
      `${toBase64Url(PAIRING.slotId)}.${toBase64Url(PAIRING.secret)}`
    );
    // A non-canonical last character decodes to the same bytes: refused.
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    // The low padding bit of the slot's last character.
    const sibling = alphabet[alphabet.indexOf(fixed[21]!) ^ 1]!;
    const nonCanonical = `${fixed.slice(0, 21)}${sibling}${fixed.slice(22)}`;
    for (const bad of [
      '',
      fixed.slice(1),
      `${fixed}A`,
      fixed.replace('.', '!'),
      `${fixed.slice(0, 30)}+${fixed.slice(31)}`,
      nonCanonical,
      `${toBase64Url(PAIRING.slotId)}.${toBase64Url(new Uint8Array(32))}`
    ]) {
      expect(() => parseAgentChannelFragment(bad), bad).toThrow(
        AgentChannelError
      );
    }
    expect(() => parseAgentChannelFragment(42 as unknown as string)).toThrow(
      E2eeError
    );
  });
});

describe('agent channel fallback pairing', () => {
  it('derives a fixed, nonzero secret from the slot alone', async () => {
    const slot = PAIRING.slotId;
    const first = await deriveAgentChannelFallbackPairing(slot);
    const again = await deriveAgentChannelFallbackPairing(new Uint8Array(slot));
    expect(first.slotId).toEqual(slot);
    expect(first.slotId).not.toBe(slot);
    expect(first.secret.byteLength).toBe(32);
    expect(first.secret.some((byte) => byte !== 0)).toBe(true);
    expect(again.secret).toEqual(first.secret);
    // Re-derived from the protocol note: SHA-256(L(label) ‖ slot).
    const expected = new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        concatBytes(
          utf8('OpenZCAD E2EE v1 agent channel fallback secret'),
          slot
        )
      )
    );
    expect(first.secret).toEqual(expected);
    const other = new Uint8Array(slot);
    other[0]! ^= 1;
    expect((await deriveAgentChannelFallbackPairing(other)).secret).not.toEqual(
      first.secret
    );
    expect(first.secret).not.toEqual(PAIRING.secret);
  });

  it('pairs two ends that each derived it, and both show one code', async () => {
    const shimPairing = await deriveAgentChannelFallbackPairing(PAIRING.slotId);
    const tabPairing = await deriveAgentChannelFallbackPairing(PAIRING.slotId);
    const { hello, handshake } = await startAgentChannelShim(shimPairing);
    const tab = await acceptAgentChannelTab(tabPairing, hello);
    const { finish, session: shim } = await handshake.finish(tab.reply);
    const tabSession = await tab.handshake.confirm(finish);
    expect(shim.comparisonCode).toBe(tabSession.comparisonCode);
    // A connect link's handshake on the same slot does not verify.
    const link = await startAgentChannelShim(PAIRING);
    const fallbackTab = await acceptAgentChannelTab(tabPairing, link.hello);
    await expect(link.handshake.finish(fallbackTab.reply)).rejects.toSatisfy(
      (error) => isAgentChannelError(error, 'pairing-failed')
    );
  });

  it('refuses a slot id of the wrong size', async () => {
    await expect(
      deriveAgentChannelFallbackPairing(new Uint8Array(15))
    ).rejects.toThrow(E2eeError);
    await expect(
      deriveAgentChannelFallbackPairing(new Uint8Array(17))
    ).rejects.toThrow(E2eeError);
    await expect(
      deriveAgentChannelFallbackPairing('slot' as unknown as Uint8Array)
    ).rejects.toThrow(E2eeError);
  });
});
