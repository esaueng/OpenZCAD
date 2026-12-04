import type {
  Bytes,
  DeviceListPin,
  SignedDeviceListEntry
} from '@openzcad/crypto';
import type {
  HybridSigningKey,
  PqKeyAlgorithm,
  VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import type { AccountView, UnlockAuthorization } from './accountKeys';

/**
 * What a version 3 device approval needs from a switched account (ADR-024,
 * Per-account switch and the PQ floor, After the floor). `E2eeContext`
 * may supply one; otherwise the approval loads the page's own
 * (`pqApprovalPage.ts`, over the real Worker). Types only: nothing here
 * loads ML-KEM or ML-DSA.
 *
 * The approval flow never reads a version 4 list or opens the identity's
 * ML-DSA half itself; it asks for them here, so the floor rule, the marker
 * check and the PQ key-record fetches live in one place.
 */
export interface PqApprovalAccess {
  /**
   * The account's device list as the server holds it now, verified under
   * the floor rule (`verifyPqDeviceList`) from this device's pin and with
   * its floor marker (the marker is kept; the pin is the caller's to
   * persist). A list that has not switched
   * comes back with `floor: null`.
   */
  verifiedList(options?: {
    /**
     * Verify without this browser's pin: only after the pin refused the
     * list as another identity, and only for a comparison whose six digits
     * authenticated the approver (the grant then authorizes the
     * replacement, as a classical approval's does).
     */
    readonly withoutPin?: boolean;
    /**
     * With `withoutPin`: this browser's pin of the identity its floor
     * marker names. A device-signed identity transition is accepted only
     * through it (`verifyAccountDeviceListPq`); it is a check input only,
     * and the caller persists nothing until the grant verifies.
     */
    readonly markedIdentityPin?: DeviceListPin;
  }): Promise<VerifiedPqDeviceList>;
  /** A certified post-quantum public key: fetched and checked by hash. */
  publicKey(algorithm: PqKeyAlgorithm, keyHash: Uint8Array): Promise<Bytes>;
  /**
   * Opens the identity pair (ECDSA `identity-key` and the ML-DSA seed of
   * `identity-pq-key`) and the current account key K₂, through a migrated
   * credential. The caller zeroes `accountKey` and the seed when done.
   */
  openHybridIdentity(
    account: AccountView,
    authorization: UnlockAuthorization,
    /**
     * The approval's guard: throws to stop. Checked before each key the
     * credential opens; the returned pair carries it into every signature.
     */
    assertActive?: () => void
  ): Promise<{
    /** An account identity's ML-DSA key is always an opened seed. */
    readonly identity: HybridSigningKey & { readonly mlDsaSeed: Bytes };
    readonly accountKey: Bytes;
  }>;
  /**
   * Appends a hybrid-signed version 4 entry with its Seal 2 wraps and the
   * `encodePqPublicKeyRecord` records it certifies, then returns the list
   * re-verified from the server.
   */
  appendHybrid(request: {
    readonly generation: number;
    readonly signed: SignedDeviceListEntry;
    readonly wraps: readonly {
      readonly purpose: 'account-key';
      readonly targetId: string;
      readonly wrapped: Bytes;
    }[];
    readonly records: readonly Bytes[];
  }): Promise<VerifiedPqDeviceList>;
}
