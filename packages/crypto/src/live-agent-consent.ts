import { consentRecordFunctions } from './assistant-consent';

/**
 * Per-project consent for a live local agent (roadmap L21 slice B5, owner
 * decision D3, split from the assistant's on 2026-12-05). The record has
 * the assistant consent's format (`assistant-consent.ts`) with its own
 * `kind` and its own HKDF info label, so a MAC for one never verifies as
 * the other and the Worker cannot replay an assistant record as an agent
 * one, or the reverse. Each kind has its own row, sequence and pin: allowing
 * or revoking one never touches the other.
 */

/** HKDF info for the live-agent-consent MAC key. A storage-format constant. */
export const LIVE_AGENT_CONSENT_MAC_INFO =
  'OpenZCAD E2EE v1 live agent consent mac';

const liveAgent = consentRecordFunctions({
  kind: 'live-agent-consent',
  macInfo: LIVE_AGENT_CONSENT_MAC_INFO,
  noun: 'A live agent consent record',
  mismatch: 'Not a live agent consent record',
  failure:
    'The live agent consent record failed authentication: wrong key or altered bytes',
  keyless: 'A live agent consent needs an account key'
});

/** The canonical bytes: fixed key order, no whitespace. */
export const encodeLiveAgentConsent = liveAgent.encode;
/** Parses canonical bytes; anything not canonical, or another kind, is refused. */
export const decodeLiveAgentConsent = liveAgent.decode;
/** HMAC-SHA-256 of the canonical record under its own account-key MAC key. */
export const macLiveAgentConsent = liveAgent.mac;
/**
 * The record, once its MAC verifies under this account key and it decodes.
 * Throws `authentication-failed` for a wrong key or altered bytes.
 */
export const openLiveAgentConsent = liveAgent.open;
