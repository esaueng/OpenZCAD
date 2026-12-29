/** Test setup for a profile which already completed authenticated renewal.
 * Protocol/signature admission is exercised against SQLite in root tests.
 */
import type { GrantStorage } from '../lib/e2ee/assistantConsentGrants';
import {
  consentScope,
  invalidateConsentGeneration,
  storeConsentGeneration,
  type ConsentKind
} from '../lib/e2ee/consentGenerationState';
import {
  initializeConsentMarkers,
  publishConsentMinimum
} from '../lib/e2ee/consentFloorMarkers';
export const TEST_CONSENT_GENERATION = '1'.repeat(32);
export function seedConsentGeneration(
  kind: ConsentKind,
  userId: string,
  projectId: string,
  sequence: number,
  record = 'test-record',
  allowed = true,
  storage: GrantStorage = localStorage
) {
  const minimum = sequence + (allowed ? 0 : 1);
  const fence = invalidateConsentGeneration(kind, userId, projectId, storage);
  initializeConsentMarkers(
    storage,
    consentScope(kind, userId, projectId),
    TEST_CONSENT_GENERATION
  );
  publishConsentMinimum(
    storage,
    consentScope(kind, userId, projectId),
    TEST_CONSENT_GENERATION,
    minimum
  );
  storeConsentGeneration(
    kind,
    userId,
    projectId,
    {
      consentGeneration: TEST_CONSENT_GENERATION,
      previousConsentGeneration: 'legacy',
      sequence,
      minimum,
      record,
      conflict: false,
      fence
    },
    storage
  );
}
