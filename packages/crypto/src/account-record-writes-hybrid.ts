import { equalBytes, copyBytes } from './bytes';
import {
  decodeAccountRecordWrite,
  encodeAccountRecordWrite,
  type AccountRecordWrite
} from './account-record-writes';
import { publicKeyHash } from './codes';
import { isRawPublicKey, type SignedStatement } from './devices';
import { E2eeError } from './errors';
import {
  signHybrid,
  verifyHybrid,
  type HybridSigningKey
} from './hybrid-signature';

/**
 * The hybrid form of an account record write (`account-record-writes.ts`),
 * required once the account has switched to post-quantum keys: an
 * account-scoped kind, signed by a device the post-floor list certifies
 * with its ML-DSA-65 key as well as its P-256 key.
 */
export async function signHybridAccountRecordWrite(
  signer: HybridSigningKey,
  value: AccountRecordWrite
): Promise<SignedStatement> {
  const statement = encodeAccountRecordWrite(value);
  return {
    statement,
    signature: await signHybrid('account record write', statement, signer)
  };
}

/**
 * Checks a hybrid write statement against the device keys it names:
 * `signingKey` (the certified device's raw P-256 key) must hash to
 * `signerKeyHash`, and both halves must verify, the ML-DSA half under
 * `mlDsaPublicKey` (the device's certified ML-DSA-65 key). Returns the
 * decoded statement; throws `E2eeError` otherwise.
 */
export async function verifyHybridAccountRecordWrite(
  signed: SignedStatement,
  signingKey: Uint8Array,
  mlDsaPublicKey: Uint8Array
): Promise<AccountRecordWrite> {
  if (
    signed === null ||
    typeof signed !== 'object' ||
    !(signed.statement instanceof Uint8Array) ||
    !(signed.signature instanceof Uint8Array)
  ) {
    throw new E2eeError(
      'invalid-argument',
      'Not a signed account record write'
    );
  }
  const statement = copyBytes(signed.statement);
  const signature = copyBytes(signed.signature);
  const value = decodeAccountRecordWrite(statement);
  if (!isRawPublicKey(signingKey)) {
    throw new E2eeError('invalid-argument', 'Expected a raw P-256 key');
  }
  if (!equalBytes(await publicKeyHash(signingKey), value.signerKeyHash)) {
    throw new E2eeError('context-mismatch', 'Signed by another device');
  }
  if (
    !(await verifyHybrid('account record write', statement, signature, {
      ecdsaPublicKey: signingKey,
      mlDsaPublicKey
    }))
  ) {
    throw new E2eeError(
      'context-mismatch',
      'The account record write signature is not valid'
    );
  }
  return value;
}
