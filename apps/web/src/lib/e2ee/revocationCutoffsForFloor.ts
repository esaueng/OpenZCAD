import {
  verifyRevocationCutoffs,
  type RevocationCutoffs,
  type SignedStatement,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import type { VerifiedPqDeviceList } from '@openzcad/crypto/post-quantum';

/**
 * Verifies a removal's cutoffs against `list` under the floor rule once the
 * list has a PQ floor (ADR-024, Hybrid signatures:
 * `verifyRevocationCutoffsForFloor` takes a hybrid signature, or version 1
 * only for a revoking entry before the floor); classically otherwise,
 * without loading the post-quantum code.
 */
export async function verifyCutoffsForList(
  signed: SignedStatement,
  list: VerifiedDeviceList,
  expected: { readonly generation: number }
): Promise<RevocationCutoffs> {
  if ((list as Partial<VerifiedPqDeviceList>).floor) {
    const { verifyRevocationCutoffsForFloor } =
      await import('@openzcad/crypto/post-quantum');
    return verifyRevocationCutoffsForFloor(
      signed,
      list as VerifiedPqDeviceList,
      expected
    );
  }
  return verifyRevocationCutoffs(signed, list, expected);
}
