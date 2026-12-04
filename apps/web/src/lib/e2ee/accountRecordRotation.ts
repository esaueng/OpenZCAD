/**
 * Account records sealed or MAC'd under the account key, carried across a
 * rotation of that key (ADR-024, Account-key rotation; #2618). A device or
 * passkey removal, a recovery-key replacement and the post-quantum switch
 * each replace the key. Readers then refuse a record under a replaced key
 * unless it is the very record they last accepted (a removed device, or a
 * K₁ recovered from a Seal 1 copy, could otherwise write one every device
 * adopts), so this page reseals them under the new key at once: the
 * account's settings, its link names, its cancelled invitations and its
 * assistant consents. The project preference has its own path
 * (`projectPreferences.ts`). Library folders are not carried: a device
 * rebuilds them from its own copy.
 *
 * It runs when this page's cached key is replaced by another of the same
 * account (`onAccountKeyReplaced`), with the key the page held until then:
 * what this browser opened under it a moment ago stays as trusted as it
 * was, so a record under it opens at or above this device's pin.
 */
import { onAccountKeyReplaced, unlockedAccount } from './unlockedKeys';

/** Each record kind, best effort: one that fails leaves the others. */
export async function resealAccountRecordsAfterRotation(
  userId: string,
  previousKey: Uint8Array
): Promise<void> {
  const kinds: (() => Promise<void>)[] = [
    async () => {
      const { resealAccountSettingsAfterRotation } = await import('../api');
      await resealAccountSettingsAfterRotation(previousKey);
    },
    async () => {
      const { resealPageShareLinkNamesAfterRotation } =
        await import('./sealedShareLinkNames');
      await resealPageShareLinkNamesAfterRotation(userId, previousKey);
    },
    async () => {
      const [
        { sealedInvitationTombstones },
        { createE2eeInvitationsApi },
        { desktopFetch },
        { invitationStore },
        { accountKeyByCommitment }
      ] = await Promise.all([
        import('./invitationTombstones'),
        import('@openzcad/shared'),
        import('../desktopBridge'),
        import('./invitationStore'),
        import('./sealedSettings')
      ]);
      await sealedInvitationTombstones({
        userId,
        api: createE2eeInvitationsApi(desktopFetch),
        local: invitationStore(),
        currentKey: () => unlockedAccount(userId)?.accountKey.slice() ?? null,
        keyFor: (commitment) => accountKeyByCommitment(userId, commitment),
        previousKey
      }).cancelled();
    },
    async () => {
      const consent = await import('./assistantConsent');
      const ctx = consent.assistantConsentContext(userId);
      if (ctx) await consent.resealConsentsAfterRotation(ctx, previousKey);
    }
  ];
  // One after another: each reads and writes the account, and a rotation
  // is rare enough that the time does not matter.
  for (const kind of kinds) await kind().catch(() => undefined);
}

let installed: (() => void) | null = null;

/**
 * Listens for this page's account key being replaced. The page installs it
 * once; the replaced key is zeroed once every record kind has run.
 */
export function installAccountRecordRotation(): () => void {
  installed?.();
  const remove = onAccountKeyReplaced((userId, previous, next) => {
    void (async () => {
      try {
        // Only while the key that replaced it is still this page's.
        if (unlockedAccount(userId) !== next) return;
        await resealAccountRecordsAfterRotation(userId, previous.accountKey);
      } finally {
        previous.accountKey.fill(0);
      }
    })().catch(() => undefined);
  });
  installed = remove;
  return () => {
    remove();
    if (installed === remove) installed = null;
  };
}
