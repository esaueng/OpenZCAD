/** Fixed, monotone pending-floor fence. A prefix is placed in one of 64
 * buckets at each of 32 levels. Hash collisions can only refuse a grant.
 * Two reusable banks bound retained markers to 4096 keys per scope, including
 * interrupted renewals. Stale publishers only ever write 1, so they can
 * conservatively pollute a reused bank but cannot erase a live floor.
 * Every marker is immutable until the generation is authentically retired.
 * A collision or quota failure asks for authenticated renewal, never clearing
 * a floor. The committed scalar state remains exact and transactional.
 */
import { CONSENT_SEQUENCE_CEILING } from '@openzcad/shared';
import type { GrantStorage } from './assistantConsentGrants';
export const CONSENT_MARKER_BUDGET = 32 * 64;
export const consentMarkerBank = (generation: string) =>
  Number.parseInt(generation[0]!, 16) % 2;
const prefix = (scope: string, generation: string) =>
  `openzcad:consent-floor:v2:${scope}:bank${consentMarkerBank(generation)}:`;
const bucket = (bits: string) =>
  `${bits.length}:${Number.parseInt(bits, 2) % 64}`;
export function initializeConsentMarkers(
  storage: GrantStorage,
  scope: string,
  generation: string
): void {
  const key = prefix(scope, generation);
  // Called under the scope lock, only for the bank whose generation was
  // already authentically retired. The other bank retains every live floor.
  storage.removeItem(key + 'ready');
  for (let level = 1; level <= 32; level++)
    for (let slot = 0; slot < 64; slot++)
      storage.removeItem(key + level + ':' + slot);
  storage.setItem(key + 'ready', generation);
}
export function consentMarkersHealthy(
  storage: GrantStorage,
  scope: string,
  generation: string
): boolean {
  try {
    return storage.getItem(prefix(scope, generation) + 'ready') === generation;
  } catch {
    return false;
  }
}
export function publishConsentMinimum(
  storage: GrantStorage,
  scope: string,
  generation: string,
  minimum: number
): void {
  if (
    !Number.isSafeInteger(minimum) ||
    minimum < 1 ||
    minimum > CONSENT_SEQUENCE_CEILING + 1
  )
    throw new Error('Invalid permission minimum.');
  const key = prefix(scope, generation);
  try {
    if (storage.getItem(key + 'ready') !== generation) throw new Error();
    const bits = minimum.toString(2).padStart(32, '0');
    for (let i = 0; i < 32; i++) {
      if (bits[i] === '1') {
        const marker = key + bucket(bits.slice(0, i + 1));
        if (storage.getItem(key + 'ready') !== generation) throw new Error();
        storage.setItem(marker, '1');
        if (storage.getItem(marker) !== '1') throw new Error();
      }
    }
  } catch (error) {
    let health: string | null = null;
    try {
      health = storage.getItem(key + 'ready');
    } catch {
      /* Missing health refuses every grant. */
    }
    if (health === generation || health === null) {
      try {
        storage.setItem(key + 'ready', 'blocked'.padEnd(32, '!'));
      } catch {
        storage.removeItem(key + 'ready');
      }
    }
    throw error;
  }
}
export function consentMinimumPermits(
  storage: GrantStorage,
  scope: string,
  generation: string,
  sequence: number
): boolean {
  if (
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    sequence > CONSENT_SEQUENCE_CEILING
  )
    return false;
  const key = prefix(scope, generation);
  try {
    if (storage.getItem(key + 'ready') !== generation) return false;
    const bits = sequence.toString(2).padStart(32, '0');
    for (let i = 0; i < 32; i++) {
      if (
        bits[i] === '0' &&
        storage.getItem(key + bucket(bits.slice(0, i) + '1')) !== null
      )
        return false;
    }
    return storage.getItem(key + 'ready') === generation;
  } catch {
    return false;
  }
}

/** Only after authenticated retirement committed. No live floor is pruned. */
export function removeRetiredConsentMarkers(
  storage: GrantStorage,
  scope: string,
  generation: string
): void {
  if (!/^[a-f0-9]{32}$/.test(generation)) return;
  const key = prefix(scope, generation);
  try {
    if (storage.getItem(key + 'ready') !== generation) return;
    storage.removeItem(key + 'ready');
    for (let level = 1; level <= 32; level++) {
      for (let value = 0; value < 64; value++)
        storage.removeItem(key + level + ':' + value);
    }
  } catch {
    /* Retired keys never authorize. Cleanup may be retried. */
  }
}
