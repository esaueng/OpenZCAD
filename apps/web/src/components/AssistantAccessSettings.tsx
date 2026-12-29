import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ASSISTANT_CONSENT_FINALITY,
  ASSISTANT_CONSENT_TRANSIT
} from '../lib/assistant/consentCopy';
import {
  LIVE_AGENT_CONSENT_FINALITY,
  LIVE_AGENT_CONSENT_TRANSIT
} from '../lib/agent/liveAgentConsentCopy';
import {
  CONSENT_SEQUENCE_CEILING,
  type E2eeAssistantConsentRecord
} from '@openzcad/shared';
import {
  LiveAgentLocksUnavailableError,
  liveAgentConsentStops
} from '../lib/agent/liveAgentConsentStops';
import {
  assistantConsentContext,
  consentFloor,
  createAssistantConsentApi,
  createLiveAgentConsentApi,
  liveAgentConsentContext,
  loadAssistantConsent,
  localStorageConsentPins,
  saveAssistantConsent,
  verifyListedConsent,
  type AssistantConsentApi,
  type AssistantConsentContext,
  type AssistantConsentState,
  type ConsentPinStore,
  type ConsentRecordKind
} from '../lib/e2ee/assistantConsent';
import { liveAgentGrant } from '../lib/agent/liveAgentGrants';
import {
  assistantGrant,
  stopAssistantGrant
} from '../lib/e2ee/assistantConsentGrants';
import { E2eeApiError } from '../lib/e2ee/e2eeApi';
import { verifyShelfEntries } from '../lib/e2ee/progressiveShelf';
import { isRateLimitError } from '../lib/rateLimit';
import { Group, Notice, SettingRow, Status } from './settingsControls';

interface Listed {
  readonly projectId: string;
  readonly route: string;
  readonly state: AssistantConsentState;
}

/**
 * "v2|deployment|openrouter|model|<digest>" → "OpenZCAD’s key · openrouter ·
 * model". The readable parts may be cut short; the digest is not shown.
 */
export function routeWords(route: string): string {
  const [version, source, provider, model] = route.split('|');
  if (version !== 'v2' || !provider) return 'Unknown provider';
  return `${source === 'personal' ? 'Your key' : 'OpenZCAD’s key'} · ${provider} · ${model ?? ''}`;
}

/** What differs between the assistant's list and the live agent's. */
const KINDS = {
  assistant: {
    api: () => createAssistantConsentApi(),
    pins: () => localStorageConsentPins(),
    context: assistantConsentContext,
    // This device stops sending first, a panel's Allow in flight included,
    // then the revocation is sent.
    revoke: <T,>(userId: string, projectId: string, send: () => Promise<T>) => {
      stopAssistantGrant(userId, projectId);
      return send();
    },
    // Verifying pins the record, and MACs one under a replaced key again,
    // as always.
    verify: (
      ctx: AssistantConsentContext,
      stored: E2eeAssistantConsentRecord
    ) => verifyListedConsent(ctx, stored),
    staleCode: 'E2EE_ASSISTANT_CONSENT_STALE',
    group: 'Assistant access',
    title: 'Encrypted projects the assistant may read',
    hint: 'It asks once per project on each device. Revoke on each device you can reach. Other devices stop when they next read the choice.',
    transit: ASSISTANT_CONSENT_TRANSIT,
    finality: ASSISTANT_CONSENT_FINALITY,
    allowedHint: (route: string) => `Allowed · ${routeWords(route)}.`,
    revokeLabel: (name: string) => `Revoke assistant access to ${name}`,
    unavailable: 'Assistant access is unavailable right now.',
    failed: 'The assistant could not be stopped for this project.'
  },
  'live-agent': {
    api: () => createLiveAgentConsentApi(),
    pins: () => localStorageConsentPins(undefined, 'live-agent'),
    context: liveAgentConsentContext,
    // Ends this device's agent sessions on the project at once, in every
    // tab, then sends the revocation under the consent lock; it asks again
    // here until an Allow replaces it.
    revoke: <T,>(userId: string, projectId: string, send: () => Promise<T>) =>
      liveAgentConsentStops().revoke(userId, projectId, send),
    // The list shows what a read-only verification finds, so it (and its
    // Revoke) never waits on the consent lock or a re-MAC. The writes (the
    // pin, the remembered record, a re-MAC under a replaced key) follow
    // under the lock, once it is free, as the consent check makes them.
    verify: async (
      ctx: AssistantConsentContext,
      stored: E2eeAssistantConsentRecord
    ) => {
      const shown = await verifyListedConsent(ctx, stored, false);
      const record = () => verifyListedConsent(ctx, stored);
      void liveAgentConsentStops()
        .check(ctx.userId, stored.projectId, record)
        .catch((caught: unknown) =>
          // No Web Locks: no Allow or check can run to race it.
          caught instanceof LiveAgentLocksUnavailableError ? record() : null
        )
        // A write that fails is made by the next check or list.
        .catch(() => null);
      return shown;
    },
    staleCode: 'E2EE_LIVE_AGENT_CONSENT_STALE',
    group: 'Local agent access',
    title: 'Encrypted projects a local agent may read',
    hint: 'You approve every connection. Permission is asked once per project on each device. Revoke on each device you can reach. Other devices stop when they next read the choice.',
    transit: LIVE_AGENT_CONSENT_TRANSIT,
    finality: LIVE_AGENT_CONSENT_FINALITY,
    allowedHint: () => 'Allowed for a local agent you connect.',
    revokeLabel: (name: string) => `Revoke local agent access to ${name}`,
    unavailable: 'Local agent access is unavailable right now.',
    failed: 'Local agent access could not be revoked for this project.'
  }
} as const;

const defaultLoadProjectName = async (projectId: string) =>
  (await import('../lib/e2ee/encryptedProjects')).readEncryptedProjectName(
    projectId
  );

/**
 * Settings › Encryption › "Assistant access" (ADR-024 Phase 6, slice 6-1):
 * the encrypted projects this account lets the assistant read, each
 * verified against the account key and this device's pin, with Revoke.
 * Shown only when the Worker stores consent for this account and this
 * device holds the unlocked account key. Kept apart from EncryptionSettings
 * so it mounts there with one line. With `kind="live-agent"` it lists a
 * live local agent's consents instead (L21 B5): separate records, so
 * revoking one never touches the other.
 */
export function AssistantAccessSettings({
  userId,
  unlocked,
  kind = 'assistant',
  api: injectedApi,
  pins: injectedPins,
  loadProjectName = defaultLoadProjectName
}: {
  userId: string;
  unlocked: boolean;
  kind?: ConsentRecordKind;
  api?: AssistantConsentApi;
  pins?: ConsentPinStore;
  loadProjectName?: (projectId: string) => Promise<string | undefined>;
}) {
  const copy = KINDS[kind];
  const api = useMemo(
    () => injectedApi ?? KINDS[kind].api(),
    [injectedApi, kind]
  );
  const pins = useMemo(
    () => injectedPins ?? KINDS[kind].pins(),
    [injectedPins, kind]
  );
  const [available, setAvailable] = useState<boolean | null>(null);
  const [listed, setListed] = useState<Listed[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const context = useCallback(
    () => KINDS[kind].context(userId, api, pins),
    [api, kind, pins, userId]
  );

  const reload = useCallback(async () => {
    const ctx = context();
    if (!ctx) return;
    setError(null);
    try {
      // Closed to this account, the consent routes only answer 501: ask
      // the config first, as the encryption preference does.
      if (api.config) {
        const config = await api.config();
        if (!config.enabled || config.projectsEnabled !== true) {
          setAvailable(false);
          return;
        }
      }
      const { consents } = await api.list();
      setAvailable(true);
      const entries = await Promise.all(
        consents.map(async (stored) => ({
          projectId: stored.projectId,
          route: stored.route,
          state: await KINDS[kind].verify(ctx, stored)
        }))
      );
      setListed(entries);
      const visible = entries.filter(
        ({ state }) =>
          state.kind === 'refused' ||
          (state.kind === 'verified' && state.allowed)
      );
      const resolved = new Map<string, string>();
      // A missing or rate-limited name leaves the project ID visible.
      await verifyShelfEntries(
        visible,
        ({ projectId }) => loadProjectName(projectId),
        ({ projectId }, name) => {
          if (name !== undefined) resolved.set(projectId, name);
        },
        () => context() !== null,
        isRateLimitError
      ).catch(() => {});
      setNames(resolved);
    } catch (caught) {
      const status = (caught as { status?: unknown } | null)?.status;
      if (status === 501 || status === 503 || status === 404) {
        setAvailable(false);
        return;
      }
      setError(
        caught instanceof Error ? caught.message : KINDS[kind].unavailable
      );
    }
  }, [api, context, kind, loadProjectName]);

  useEffect(() => {
    if (unlocked) void reload();
  }, [reload, unlocked]);

  if (!unlocked || available !== true || !context()) return null;

  const revoke = async (entry: Listed) => {
    const ctx = context();
    if (!ctx) return;
    const saveRevocation = (floor: number) =>
      saveAssistantConsent(
        ctx,
        entry.projectId,
        { allowed: false, route: '' },
        floor
      );
    const send = async (): Promise<AssistantConsentState> => {
      try {
        const floor = consentFloor(entry.state);
        return await saveRevocation(
          floor >= CONSENT_SEQUENCE_CEILING
            ? consentFloor(await loadAssistantConsent(ctx, entry.projectId))
            : floor
        );
      } catch (caught) {
        if (
          !(caught instanceof E2eeApiError) ||
          caught.code !== copy.staleCode
        ) {
          throw caught;
        }
        const latest = await loadAssistantConsent(ctx, entry.projectId);
        return saveRevocation(consentFloor(latest));
      }
    };
    // This device stops first, before anything is awaited, and stays
    // stopped whatever the account answers (an Allow still in flight
    // included); then the revocation is sent.
    const revoking = copy.revoke(ctx.userId, entry.projectId, send);
    setBusy(entry.projectId);
    setError(null);
    try {
      const state = await revoking;
      setListed((entries) =>
        entries.map((candidate) =>
          candidate.projectId === entry.projectId
            ? { ...candidate, route: '', state }
            : candidate
        )
      );
    } catch (caught) {
      if (!isRateLimitError(caught)) await reload();
      setError(caught instanceof Error ? caught.message : copy.failed);
    } finally {
      setBusy(null);
    }
  };

  const permission = ({ projectId, state }: Listed) => {
    if (state.kind !== 'verified') return undefined;
    if (kind === 'live-agent') {
      return liveAgentGrant(userId, projectId, state.sequence) &&
        !liveAgentConsentStops().stopped(userId, projectId)
        ? copy.allowedHint(state.route)
        : 'Allowed on another device';
    }
    const grant = assistantGrant(userId, projectId);
    return grant &&
      grant.sequence === state.sequence &&
      grant.route === state.route &&
      grant.copyVersion === state.copyVersion
      ? copy.allowedHint(state.route)
      : 'Allowed on another device';
  };
  const allowed = listed.filter(
    (entry) => entry.state.kind === 'verified' && entry.state.allowed
  );
  const untrusted = listed.filter((entry) => entry.state.kind === 'refused');

  return (
    <Group title={copy.group}>
      {error ? (
        <Notice tone="warning" role="alert">
          {error}
        </Notice>
      ) : null}
      <SettingRow
        title={copy.title}
        hint={copy.hint}
        details={{
          summary: 'What the server sees',
          body: copy.transit
        }}
      >
        <Status tone={allowed.length ? 'warning' : undefined}>
          {allowed.length ? `${allowed.length} allowed` : 'None'}
        </Status>
      </SettingRow>
      {allowed.map((entry) => (
        <SettingRow
          key={entry.projectId}
          title={names.get(entry.projectId) ?? entry.projectId}
          hint={permission(entry)}
          details={{ summary: 'More', body: copy.finality }}
        >
          <button
            type="button"
            className="secondary"
            disabled={busy !== null}
            aria-label={copy.revokeLabel(
              names.get(entry.projectId) ?? entry.projectId
            )}
            onClick={() => void revoke(entry)}
          >
            {busy === entry.projectId ? 'Revoking…' : 'Revoke'}
          </button>
        </SettingRow>
      ))}
      {untrusted.map((entry) => (
        <SettingRow
          key={entry.projectId}
          title={names.get(entry.projectId) ?? entry.projectId}
          hint={
            entry.state.kind === 'refused'
              ? `${entry.state.message} Revoke to replace it.`
              : undefined
          }
        >
          <button
            type="button"
            className="secondary"
            disabled={busy !== null}
            aria-label={copy.revokeLabel(
              names.get(entry.projectId) ?? entry.projectId
            )}
            onClick={() => void revoke(entry)}
          >
            Revoke
          </button>
        </SettingRow>
      ))}
    </Group>
  );
}
