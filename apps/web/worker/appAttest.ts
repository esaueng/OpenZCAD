/**
 * Apple App Attest verification for the iPhone and iPad app's sign-in.
 *
 * The app's client id (`openzcad-ios`) is public, so any iOS app can claim
 * it. App Attest is what tells the genuine, Apple-signed OpenZCAD app apart:
 * its Secure Enclave key is certified by Apple for one App ID (team ID and
 * bundle ID), and every later assertion signed with that key covers the
 * App ID, a server challenge and the request it authorizes.
 *
 * Everything here is WebCrypto plus a small CBOR and DER reader for exactly
 * the structures Apple documents ("Validating apps that connect to your
 * server"); there is no third-party dependency. The receipt that comes with
 * an attestation is returned but not checked: it only feeds Apple's fraud
 * metric, which this server does not use yet.
 */
import { appleAppAttestRootCertificate } from './appAttestRoot';

export class AppAttestError extends Error {
  constructor(readonly reason: string) {
    super(`App Attest verification failed: ${reason}`);
    this.name = 'AppAttestError';
  }
}

/** How a verified key was attested: Apple's two App Attest environments. */
export type AppAttestEnvironment = 'production' | 'development';

export interface VerifiedAppAttestKey {
  /** SubjectPublicKeyInfo DER of the attested P-256 key. */
  publicKeySpki: Uint8Array;
  environment: AppAttestEnvironment;
  /** Apple's receipt, kept for a later fraud-metric check. */
  receipt: Uint8Array;
}

const OID_EC_PUBLIC_KEY = '1.2.840.10045.2.1';
const OID_P256 = '1.2.840.10045.3.1.7';
const OID_P384 = '1.3.132.0.34';
const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const OID_ECDSA_SHA384 = '1.2.840.10045.4.3.3';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
/** Apple's credential certificate extension holding the attestation nonce. */
const OID_APPLE_NONCE = '1.2.840.113635.100.8.2';

const AAGUID_PRODUCTION = new Uint8Array([
  ...new TextEncoder().encode('appattest'),
  0,
  0,
  0,
  0,
  0,
  0,
  0
]);
const AAGUID_DEVELOPMENT = new TextEncoder().encode('appattestdevelop');

// ---------------------------------------------------------------------------
// Byte helpers

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0)
  );
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  );
}

/** SHA-256 of a UTF-8 string, as App Attest's `clientDataHash` expects. */
export async function appAttestClientDataHash(
  clientData: string
): Promise<Uint8Array> {
  return sha256Bytes(new TextEncoder().encode(clientData));
}

// ---------------------------------------------------------------------------
// CBOR (RFC 8949): definite-length maps, arrays, strings and small integers,
// which is all an attestation object or an assertion contains.

type CborValue =
  | number
  | string
  | Uint8Array
  | boolean
  | null
  | CborValue[]
  | Map<string, CborValue>;

const CBOR_MAX_DEPTH = 8;

export function decodeCbor(bytes: Uint8Array): CborValue {
  let offset = 0;
  const fail = (reason: string): never => {
    throw new AppAttestError(`malformed CBOR (${reason})`);
  };
  const take = (length: number): Uint8Array => {
    if (length < 0 || offset + length > bytes.length) fail('truncated');
    const slice = bytes.subarray(offset, offset + length);
    offset += length;
    return slice;
  };
  const readLength = (info: number): number => {
    if (info < 24) return info;
    const width = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : 0;
    if (width === 0) fail('unsupported length');
    let value = 0;
    for (const byte of take(width)) value = value * 256 + byte;
    return value;
  };
  const read = (depth: number): CborValue => {
    if (depth > CBOR_MAX_DEPTH) fail('too deep');
    const [initial] = take(1);
    const major = initial! >> 5;
    const info = initial! & 0x1f;
    switch (major) {
      case 0:
        return readLength(info);
      case 1:
        return -1 - readLength(info);
      case 2:
        return take(readLength(info)).slice();
      case 3: {
        const text = take(readLength(info));
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(text);
        } catch {
          return fail('invalid text');
        }
      }
      case 4: {
        const length = readLength(info);
        if (length > bytes.length) fail('array too long');
        const items: CborValue[] = [];
        for (let index = 0; index < length; index += 1) {
          items.push(read(depth + 1));
        }
        return items;
      }
      case 5: {
        const length = readLength(info);
        if (length > bytes.length) fail('map too long');
        const map = new Map<string, CborValue>();
        for (let index = 0; index < length; index += 1) {
          const key = read(depth + 1);
          if (typeof key !== 'string' || map.has(key)) fail('map key');
          map.set(key as string, read(depth + 1));
        }
        return map;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        return fail('unsupported simple value');
      default:
        return fail('unsupported major type');
    }
  };
  const value = read(0);
  if (offset !== bytes.length) fail('trailing bytes');
  return value;
}

function cborMap(value: CborValue, what: string): Map<string, CborValue> {
  if (!(value instanceof Map)) throw new AppAttestError(`${what} is not a map`);
  return value;
}

function cborBytes(value: CborValue | undefined, what: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new AppAttestError(`${what} is missing`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// DER and X.509: just enough to verify Apple's two-certificate chain.

interface DerNode {
  tag: number;
  /** The whole element, header included. */
  raw: Uint8Array;
  /** The contents. */
  value: Uint8Array;
}

function readDer(bytes: Uint8Array, offset = 0): DerNode & { end: number } {
  const fail = (): never => {
    throw new AppAttestError('malformed certificate');
  };
  if (offset + 2 > bytes.length) fail();
  const tag = bytes[offset]!;
  if ((tag & 0x1f) === 0x1f) fail();
  let length = bytes[offset + 1]!;
  let header = 2;
  if (length & 0x80) {
    const width = length & 0x7f;
    if (width === 0 || width > 3 || offset + 2 + width > bytes.length) fail();
    length = 0;
    for (let index = 0; index < width; index += 1) {
      length = length * 256 + bytes[offset + 2 + index]!;
    }
    header += width;
  }
  const end = offset + header + length;
  if (end > bytes.length) fail();
  return {
    tag,
    raw: bytes.subarray(offset, end),
    value: bytes.subarray(offset + header, end),
    end
  };
}

function derChildren(node: DerNode): DerNode[] {
  const children: DerNode[] = [];
  let offset = 0;
  while (offset < node.value.length) {
    const child = readDer(node.value, offset);
    children.push(child);
    offset = child.end;
  }
  return children;
}

function derOnly(bytes: Uint8Array): DerNode {
  const node = readDer(bytes);
  if (node.end !== bytes.length) {
    throw new AppAttestError('malformed certificate');
  }
  return node;
}

function expectTag(node: DerNode | undefined, tag: number): DerNode {
  if (!node || node.tag !== tag) {
    throw new AppAttestError('unexpected certificate structure');
  }
  return node;
}

function decodeOid(node: DerNode): string {
  expectTag(node, 0x06);
  const bytes = node.value;
  if (bytes.length === 0) throw new AppAttestError('malformed OID');
  const parts: number[] = [];
  let value = 0;
  for (const byte of bytes) {
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  const first = parts.shift()!;
  const head =
    first < 80 ? [Math.floor(first / 40), first % 40] : [2, first - 80];
  return [...head, ...parts].join('.');
}

function decodeTime(node: DerNode): number {
  const text = new TextDecoder().decode(node.value);
  const match =
    node.tag === 0x17
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text)
      : node.tag === 0x18
        ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text)
        : null;
  if (!match) throw new AppAttestError('malformed certificate time');
  let year = Number(match[1]);
  if (node.tag === 0x17) year += year < 50 ? 2000 : 1900;
  return (
    Date.UTC(
      year,
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6])
    ) / 1000
  );
}

interface Certificate {
  tbs: Uint8Array;
  signatureAlgorithm: string;
  signature: Uint8Array;
  issuer: Uint8Array;
  subject: Uint8Array;
  notBefore: number;
  notAfter: number;
  spki: Uint8Array;
  curve: string;
  /** The uncompressed EC point. */
  publicKey: Uint8Array;
  extensions: Map<string, Uint8Array>;
}

export function parseCertificate(der: Uint8Array): Certificate {
  const [tbsNode, algorithmNode, signatureNode, ...rest] = derChildren(
    expectTag(derOnly(der), 0x30)
  );
  if (rest.length) throw new AppAttestError('unexpected certificate structure');
  const tbs = expectTag(tbsNode, 0x30);
  const signatureAlgorithm = decodeOid(
    derChildren(expectTag(algorithmNode, 0x30))[0]!
  );
  const bitString = expectTag(signatureNode, 0x03).value;
  if (bitString[0] !== 0) throw new AppAttestError('malformed signature');

  const fields = derChildren(tbs);
  let index = fields[0]?.tag === 0xa0 ? 1 : 0;
  expectTag(fields[index++], 0x02); // serialNumber
  const innerAlgorithm = decodeOid(
    derChildren(expectTag(fields[index++], 0x30))[0]!
  );
  if (innerAlgorithm !== signatureAlgorithm) {
    throw new AppAttestError('certificate signature algorithm mismatch');
  }
  const issuer = expectTag(fields[index++], 0x30).raw;
  const [notBefore, notAfter] = derChildren(expectTag(fields[index++], 0x30));
  const subject = expectTag(fields[index++], 0x30).raw;
  const spkiNode = expectTag(fields[index++], 0x30);
  const [keyAlgorithm, keyBits] = derChildren(spkiNode);
  const [keyType, curve] = derChildren(expectTag(keyAlgorithm, 0x30));
  if (!keyType || decodeOid(keyType) !== OID_EC_PUBLIC_KEY || !curve) {
    throw new AppAttestError('certificate key is not an EC key');
  }
  const point = expectTag(keyBits, 0x03).value;
  if (point[0] !== 0) throw new AppAttestError('malformed public key');

  const extensions = new Map<string, Uint8Array>();
  for (const field of fields.slice(index)) {
    if (field.tag !== 0xa3) continue;
    for (const extension of derChildren(
      expectTag(derChildren(field)[0], 0x30)
    )) {
      const parts = derChildren(expectTag(extension, 0x30));
      const oid = decodeOid(parts[0]!);
      const value = expectTag(parts[parts.length - 1], 0x04).value;
      if (extensions.has(oid)) {
        throw new AppAttestError('duplicate certificate extension');
      }
      extensions.set(oid, value);
    }
  }
  return {
    tbs: tbs.raw,
    signatureAlgorithm,
    signature: bitString.subarray(1),
    issuer,
    subject,
    notBefore: decodeTime(notBefore!),
    notAfter: decodeTime(notAfter!),
    spki: spkiNode.raw,
    curve: decodeOid(curve),
    publicKey: point.subarray(1),
    extensions
  };
}

const CURVES: Record<string, { name: 'P-256' | 'P-384'; size: number }> = {
  [OID_P256]: { name: 'P-256', size: 32 },
  [OID_P384]: { name: 'P-384', size: 48 }
};

function curveOf(certificate: Certificate) {
  const curve = CURVES[certificate.curve];
  if (!curve) throw new AppAttestError('unsupported certificate curve');
  return curve;
}

/** ECDSA `SEQUENCE { r INTEGER, s INTEGER }` as WebCrypto's fixed `r || s`. */
export function ecdsaDerToRaw(der: Uint8Array, size: number): Uint8Array {
  const parts = derChildren(expectTag(derOnly(der), 0x30));
  if (parts.length !== 2) throw new AppAttestError('malformed signature');
  const out = new Uint8Array(size * 2);
  parts.forEach((part, index) => {
    let integer = expectTag(part, 0x02).value;
    while (integer.length > 1 && integer[0] === 0)
      integer = integer.subarray(1);
    if (integer.length > size) throw new AppAttestError('malformed signature');
    out.set(integer, index * size + size - integer.length);
  });
  return out;
}

async function importEcKey(spki: Uint8Array, curve: 'P-256' | 'P-384') {
  try {
    return await crypto.subtle.importKey(
      'spki',
      spki as Uint8Array<ArrayBuffer>,
      { name: 'ECDSA', namedCurve: curve },
      false,
      ['verify']
    );
  } catch {
    throw new AppAttestError('invalid public key');
  }
}

async function ecdsaVerify(
  spki: Uint8Array,
  curve: { name: 'P-256' | 'P-384'; size: number },
  hash: 'SHA-256' | 'SHA-384',
  signatureDer: Uint8Array,
  data: Uint8Array
): Promise<boolean> {
  const key = await importEcKey(spki, curve.name);
  return crypto.subtle.verify(
    { name: 'ECDSA', hash },
    key,
    ecdsaDerToRaw(signatureDer, curve.size) as Uint8Array<ArrayBuffer>,
    data as Uint8Array<ArrayBuffer>
  );
}

/** Verifies that `child` was signed by `issuer` and is valid at `now`. */
export async function verifyCertificateSignature(
  child: Certificate,
  issuer: Certificate,
  now: number
): Promise<void> {
  if (!bytesEqual(child.issuer, issuer.subject)) {
    throw new AppAttestError('certificate chain names do not match');
  }
  for (const certificate of [child, issuer]) {
    if (now < certificate.notBefore || now > certificate.notAfter) {
      throw new AppAttestError('certificate is outside its validity period');
    }
  }
  const hash =
    child.signatureAlgorithm === OID_ECDSA_SHA256
      ? 'SHA-256'
      : child.signatureAlgorithm === OID_ECDSA_SHA384
        ? 'SHA-384'
        : null;
  if (!hash) throw new AppAttestError('unsupported certificate signature');
  if (
    !(await ecdsaVerify(
      issuer.spki,
      curveOf(issuer),
      hash,
      child.signature,
      child.tbs
    ))
  ) {
    throw new AppAttestError('certificate signature is invalid');
  }
}

function isCertificateAuthority(certificate: Certificate): boolean {
  const value = certificate.extensions.get(OID_BASIC_CONSTRAINTS);
  if (!value) return false;
  const [cA] = derChildren(expectTag(derOnly(value), 0x30));
  return cA?.tag === 0x01 && cA.value.length === 1 && cA.value[0] !== 0;
}

/**
 * The credential certificate from `[credCert, intermediate]`, once the
 * intermediate is a CA signed by Apple's pinned root and the credential
 * certificate is signed by the intermediate.
 */
async function verifyChain(x5c: CborValue, now: number): Promise<Certificate> {
  if (
    !Array.isArray(x5c) ||
    x5c.length !== 2 ||
    !x5c.every((entry) => entry instanceof Uint8Array)
  ) {
    throw new AppAttestError('certificate chain must hold two certificates');
  }
  const root = parseCertificate(appleAppAttestRootCertificate());
  const credential = parseCertificate(x5c[0] as Uint8Array);
  const intermediate = parseCertificate(x5c[1] as Uint8Array);
  if (!isCertificateAuthority(intermediate)) {
    throw new AppAttestError('intermediate certificate is not a CA');
  }
  await verifyCertificateSignature(intermediate, root, now);
  await verifyCertificateSignature(credential, intermediate, now);
  return credential;
}

/** The 32-byte nonce in Apple's `1.2.840.113635.100.8.2` extension. */
function credentialNonce(certificate: Certificate): Uint8Array {
  const value = certificate.extensions.get(OID_APPLE_NONCE);
  if (!value) throw new AppAttestError('credential certificate has no nonce');
  const tagged = derChildren(expectTag(derOnly(value), 0x30)).find(
    (node) => node.tag === 0xa1
  );
  const nonce = expectTag(
    tagged ? derChildren(tagged)[0] : undefined,
    0x04
  ).value;
  if (nonce.length !== 32) throw new AppAttestError('malformed nonce');
  return nonce;
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! * 0x1000000 +
    ((bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!)
  );
}

/**
 * Verifies a one-time key attestation (`DCAppAttestService.attestKey`) for
 * `appId` (`<team ID>.<bundle ID>`), following Apple's nine steps. Returns
 * the key to store for later assertions.
 */
export async function verifyAppAttestation(input: {
  attestation: Uint8Array;
  keyId: Uint8Array;
  clientDataHash: Uint8Array;
  appId: string;
  allowDevelopment: boolean;
  now: number;
}): Promise<VerifiedAppAttestKey> {
  const object = cborMap(decodeCbor(input.attestation), 'attestation');
  if (object.get('fmt') !== 'apple-appattest') {
    throw new AppAttestError('attestation format is not apple-appattest');
  }
  const statement = cborMap(object.get('attStmt') ?? null, 'attStmt');
  const authData = cborBytes(object.get('authData'), 'authData');
  const receipt = cborBytes(statement.get('receipt'), 'receipt');
  // 1. The chain ends at Apple's App Attestation root.
  const credential = await verifyChain(statement.get('x5c') ?? null, input.now);
  // 2-4. The certificate's nonce covers this authData and client data.
  const nonce = await sha256Bytes(concatBytes(authData, input.clientDataHash));
  if (!bytesEqual(credentialNonce(credential), nonce)) {
    throw new AppAttestError('nonce does not match');
  }
  // 5. The key identifier is the hash of the certified public key.
  if (
    credential.curve !== OID_P256 ||
    credential.publicKey.length !== 65 ||
    credential.publicKey[0] !== 0x04
  ) {
    throw new AppAttestError('credential key is not an uncompressed P-256 key');
  }
  if (
    input.keyId.length !== 32 ||
    !bytesEqual(await sha256Bytes(credential.publicKey), input.keyId)
  ) {
    throw new AppAttestError('key identifier does not match');
  }
  // authData: rpIdHash(32) flags(1) counter(4) aaguid(16) idLength(2) id.
  if (authData.length < 55) throw new AppAttestError('authData is too short');
  // 6. Attested for this App ID.
  if (
    !bytesEqual(
      authData.subarray(0, 32),
      await appAttestClientDataHash(input.appId)
    )
  ) {
    throw new AppAttestError('attestation is for another app');
  }
  // 7. A fresh key.
  if (readUint32(authData, 33) !== 0) {
    throw new AppAttestError('attestation counter is not zero');
  }
  // 8. Apple's production environment, or development when allowed.
  const aaguid = authData.subarray(37, 53);
  const environment: AppAttestEnvironment | null = bytesEqual(
    aaguid,
    AAGUID_PRODUCTION
  )
    ? 'production'
    : bytesEqual(aaguid, AAGUID_DEVELOPMENT)
      ? 'development'
      : null;
  if (
    !environment ||
    (environment === 'development' && !input.allowDevelopment)
  ) {
    throw new AppAttestError('attestation environment is not accepted');
  }
  // 9. The credential id is the key identifier.
  const idLength = (authData[53]! << 8) | authData[54]!;
  if (
    authData.length < 55 + idLength ||
    !bytesEqual(authData.subarray(55, 55 + idLength), input.keyId)
  ) {
    throw new AppAttestError('credential id does not match');
  }
  return { publicKeySpki: credential.spki.slice(), environment, receipt };
}

/**
 * Verifies an assertion (`DCAppAttestService.generateAssertion`) by a key
 * attested earlier, for `appId` and `clientDataHash`. Returns the new
 * counter, which must exceed every counter accepted before for this key.
 */
export async function verifyAppAssertion(input: {
  assertion: Uint8Array;
  publicKeySpki: Uint8Array;
  clientDataHash: Uint8Array;
  appId: string;
  previousCounter: number;
}): Promise<{ counter: number }> {
  const object = cborMap(decodeCbor(input.assertion), 'assertion');
  const signature = cborBytes(object.get('signature'), 'signature');
  const authenticatorData = cborBytes(
    object.get('authenticatorData'),
    'authenticatorData'
  );
  if (authenticatorData.length < 37) {
    throw new AppAttestError('authenticatorData is too short');
  }
  const nonce = await sha256Bytes(
    concatBytes(authenticatorData, input.clientDataHash)
  );
  if (
    !(await ecdsaVerify(
      input.publicKeySpki,
      CURVES[OID_P256]!,
      'SHA-256',
      signature,
      nonce
    ))
  ) {
    throw new AppAttestError('assertion signature is invalid');
  }
  if (
    !bytesEqual(
      authenticatorData.subarray(0, 32),
      await appAttestClientDataHash(input.appId)
    )
  ) {
    throw new AppAttestError('assertion is for another app');
  }
  const counter = readUint32(authenticatorData, 33);
  if (counter <= input.previousCounter) {
    throw new AppAttestError('assertion counter did not increase');
  }
  return { counter };
}
