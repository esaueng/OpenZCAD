/**
 * A stand-in for Apple's App Attest service: a root and intermediate CA
 * shaped like Apple's (P-384, ecdsa-with-SHA384, basicConstraints CA), and
 * devices whose Secure Enclave keys it certifies with the documented nonce
 * extension, attestation object and assertion formats. Tests swap the
 * pinned root for `root.der` so the production verifier runs unchanged.
 */

type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export async function sha256(bytes: Uint8Array | string): Promise<Bytes> {
  const data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes;
  return new Uint8Array(
    await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)
  );
}

export function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// --- DER -------------------------------------------------------------------

function der(tag: number, ...contents: Uint8Array[]): Bytes {
  const body = concat(...contents);
  const length = body.length;
  const header =
    length < 0x80
      ? [tag, length]
      : length < 0x100
        ? [tag, 0x81, length]
        : [tag, 0x82, length >> 8, length & 0xff];
  return concat(new Uint8Array(header), body);
}

const seq = (...items: Uint8Array[]) => der(0x30, ...items);
const set = (...items: Uint8Array[]) => der(0x31, ...items);
const octets = (bytes: Uint8Array) => der(0x04, bytes);
const bits = (bytes: Uint8Array) => der(0x03, new Uint8Array([0]), bytes);
const explicit = (n: number, ...items: Uint8Array[]) => der(0xa0 + n, ...items);

function integer(bytes: Uint8Array): Bytes {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
  const trimmed = bytes.subarray(start);
  return der(
    0x02,
    trimmed[0]! & 0x80 ? concat(new Uint8Array([0]), trimmed) : trimmed
  );
}

function oid(dotted: string): Bytes {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [a! * 40 + b!];
  for (const part of rest) {
    const chunk = [part & 0x7f];
    for (let value = part >>> 7; value > 0; value >>>= 7) {
      chunk.unshift((value & 0x7f) | 0x80);
    }
    out.push(...chunk);
  }
  return der(0x06, new Uint8Array(out));
}

function utcTime(date: Date): Bytes {
  const pad = (n: number) => String(n).padStart(2, '0');
  const text =
    pad(date.getUTCFullYear() % 100) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return der(0x17, encoder.encode(text));
}

const name = (commonName: string) =>
  seq(set(seq(oid('2.5.4.3'), der(0x0c, encoder.encode(commonName)))));

function ecdsaRawToDer(raw: Uint8Array): Bytes {
  const half = raw.length / 2;
  return seq(integer(raw.subarray(0, half)), integer(raw.subarray(half)));
}

// --- Certificates ------------------------------------------------------------

type Curve = 'P-256' | 'P-384';
const SIGNATURE_OIDS = {
  'SHA-256': '1.2.840.10045.4.3.2',
  'SHA-384': '1.2.840.10045.4.3.3'
} as const;

interface Signer {
  name: Bytes;
  privateKey: CryptoKey;
  hash: 'SHA-256' | 'SHA-384';
}

async function ecKeyPair(curve: Curve): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: curve }, true, [
    'sign',
    'verify'
  ]);
}

async function spki(publicKey: CryptoKey): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.exportKey('spki', publicKey));
}

export async function rawPublicKey(publicKey: CryptoKey): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.exportKey('raw', publicKey));
}

async function certificate(input: {
  subject: Bytes;
  publicKey: CryptoKey;
  issuer: Signer;
  serial: number;
  notBefore?: Date;
  notAfter?: Date;
  extensions?: Bytes[];
}): Promise<Bytes> {
  const algorithm = seq(oid(SIGNATURE_OIDS[input.issuer.hash]));
  const tbs = seq(
    explicit(0, integer(new Uint8Array([2]))),
    integer(new Uint8Array([input.serial])),
    algorithm,
    input.issuer.name,
    seq(
      utcTime(input.notBefore ?? new Date('2020-01-01T00:00:00Z')),
      utcTime(input.notAfter ?? new Date('2049-01-01T00:00:00Z'))
    ),
    input.subject,
    await spki(input.publicKey),
    ...(input.extensions?.length ? [explicit(3, seq(...input.extensions))] : [])
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: input.issuer.hash },
      input.issuer.privateKey,
      tbs
    )
  );
  return seq(tbs, algorithm, bits(ecdsaRawToDer(signature)));
}

const basicConstraintsCa = seq(
  oid('2.5.29.19'),
  der(0x01, new Uint8Array([0xff])),
  octets(seq(der(0x01, new Uint8Array([0xff]))))
);

const nonceExtension = (nonce: Uint8Array) =>
  seq(oid('1.2.840.113635.100.8.2'), octets(seq(explicit(1, octets(nonce)))));

// --- CBOR ----------------------------------------------------------------------

type CborInput =
  string | Uint8Array | CborInput[] | { map: [string, CborInput][] };

function cborHead(major: number, length: number): Bytes {
  if (length < 24) return new Uint8Array([(major << 5) | length]);
  if (length < 0x100) return new Uint8Array([(major << 5) | 24, length]);
  return new Uint8Array([(major << 5) | 25, length >> 8, length & 0xff]);
}

/** Text, bytes, arrays, and maps written as `{ map: [[key, value], ...] }`. */
export function cbor(value: CborInput): Bytes {
  if (typeof value === 'string') {
    const text = encoder.encode(value);
    return concat(cborHead(3, text.length), text);
  }
  if (value instanceof Uint8Array) {
    return concat(cborHead(2, value.length), value);
  }
  if (Array.isArray(value)) {
    return concat(
      cborHead(4, value.length),
      ...value.map((item) => cbor(item))
    );
  }
  return concat(
    cborHead(5, value.map.length),
    ...value.map.flatMap(([key, item]) => [cbor(key), cbor(item)])
  );
}

// --- Service and devices ------------------------------------------------------

export const PRODUCTION_AAGUID = concat(
  encoder.encode('appattest'),
  new Uint8Array(7)
);
export const DEVELOPMENT_AAGUID = encoder.encode('appattestdevelop');

export interface AppAttestService {
  root: Bytes;
  intermediate: Bytes;
  intermediateSigner: Signer;
  device(appId: string): Promise<AppAttestDevice>;
}

export async function appAttestService(): Promise<AppAttestService> {
  const rootKeys = await ecKeyPair('P-384');
  const rootName = name('Test App Attestation Root CA');
  const rootSigner: Signer = {
    name: rootName,
    privateKey: rootKeys.privateKey,
    hash: 'SHA-384'
  };
  const root = await certificate({
    subject: rootName,
    publicKey: rootKeys.publicKey,
    issuer: rootSigner,
    serial: 1,
    extensions: [basicConstraintsCa]
  });
  const intermediateKeys = await ecKeyPair('P-384');
  const intermediateName = name('Test App Attestation CA 1');
  const intermediate = await certificate({
    subject: intermediateName,
    publicKey: intermediateKeys.publicKey,
    issuer: rootSigner,
    serial: 2,
    extensions: [basicConstraintsCa]
  });
  const intermediateSigner: Signer = {
    name: intermediateName,
    privateKey: intermediateKeys.privateKey,
    hash: 'SHA-256'
  };
  const service: AppAttestService = {
    root,
    intermediate,
    intermediateSigner,
    device: (appId) => appAttestDevice(service, appId)
  };
  return service;
}

export interface AppAttestDevice {
  appId: string;
  /** base64 SHA-256 of the key, as `DCAppAttestService.generateKey` gives. */
  keyId: string;
  keyIdBytes: Bytes;
  counter: number;
  attest(
    clientDataHash: Uint8Array,
    overrides?: {
      appId?: string;
      aaguid?: Uint8Array;
      counter?: number;
      chain?: Uint8Array[];
      nonce?: Uint8Array;
    }
  ): Promise<Bytes>;
  assert(
    clientDataHash: Uint8Array,
    overrides?: { appId?: string; counter?: number }
  ): Promise<Bytes>;
}

async function appAttestDevice(
  service: AppAttestService,
  appId: string
): Promise<AppAttestDevice> {
  const keys = await ecKeyPair('P-256');
  const keyIdBytes = await sha256(await rawPublicKey(keys.publicKey));
  const device: AppAttestDevice = {
    appId,
    keyId: base64(keyIdBytes),
    keyIdBytes,
    counter: 0,
    async attest(clientDataHash, overrides = {}) {
      const authData = concat(
        await sha256(overrides.appId ?? appId),
        new Uint8Array([0x40]),
        new Uint8Array([0, 0, 0, overrides.counter ?? 0]),
        overrides.aaguid ?? PRODUCTION_AAGUID,
        new Uint8Array([0, keyIdBytes.length]),
        keyIdBytes
      );
      const nonce =
        overrides.nonce ?? (await sha256(concat(authData, clientDataHash)));
      const credential = await certificate({
        subject: name(base64(keyIdBytes)),
        publicKey: keys.publicKey,
        issuer: service.intermediateSigner,
        serial: 3,
        extensions: [nonceExtension(nonce)]
      });
      return cbor({
        map: [
          ['fmt', 'apple-appattest'],
          [
            'attStmt',
            {
              map: [
                ['x5c', overrides.chain ?? [credential, service.intermediate]],
                ['receipt', encoder.encode('receipt')]
              ]
            }
          ],
          ['authData', authData]
        ]
      });
    },
    async assert(clientDataHash, overrides = {}) {
      device.counter = overrides.counter ?? device.counter + 1;
      const counter = device.counter;
      const authenticatorData = concat(
        await sha256(overrides.appId ?? appId),
        new Uint8Array([0x40]),
        new Uint8Array([
          (counter >>> 24) & 0xff,
          (counter >>> 16) & 0xff,
          (counter >>> 8) & 0xff,
          counter & 0xff
        ])
      );
      const nonce = await sha256(concat(authenticatorData, clientDataHash));
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          keys.privateKey,
          nonce
        )
      );
      return cbor({
        map: [
          ['signature', ecdsaRawToDer(signature)],
          ['authenticatorData', authenticatorData]
        ]
      });
    }
  };
  return device;
}
