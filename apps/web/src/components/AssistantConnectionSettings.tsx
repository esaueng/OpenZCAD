import { useEffect, useState } from 'react';
import type { AppSettings, AppSettingsResponse } from '@openzcad/shared';
import {
  loadAssistantStatus,
  type AssistantStatus
} from '../lib/assistantStream';
import { assistantPersonalRowsShown } from '../lib/settingsSections';
import { builtInAssistantAllowed } from '@openzcad/shared';
import {
  ASSISTANT_OPT_IN_CHOICE,
  ASSISTANT_OPT_IN_SENT,
  assistantDataConsentPatch
} from '../lib/assistant/dataConsentCopy';
import { ExternalAnchor } from './ExternalAnchor';
import {
  Group,
  Notice,
  Segmented,
  SettingRow,
  Status,
  Toggle,
  type SegmentOption
} from './settingsControls';

const CREDENTIAL_OPTIONS: readonly SegmentOption<
  AppSettings['assistant']['credentialSource']
>[] = [
  { value: 'deployment', label: 'Built-in' },
  { value: 'personal', label: 'Personal token' }
];

const SENT = 'Your prompts, conversation, model context and attachments go to';
const FREE_MODEL_NOTICE = 'Free to use, with usage limits.';
const CONFIDENTIAL = 'Don’t send anything confidential.';
/**
 * The built-in assistant on a zero-data-retention route: every plan on
 * OpenZCAD's own servers. Says what ZDR covers and who still handles the
 * request, and no more.
 */
export const ZERO_DATA_RETENTION_POLICY = `${SENT} the model’s host through OpenRouter, under zero data retention: the host doesn’t store them or the replies, or train on them. OpenRouter processes each request in transit to pass it on.`;

/** The AI section owns its fallback read, independently of account discovery. */
export function AssistantConnectionSettings({
  assistant,
  accountState,
  sessionUserId,
  encryptedProjectOpen,
  onChange
}: {
  assistant: AppSettings['assistant'];
  accountState: AppSettingsResponse | null;
  sessionUserId: string | undefined;
  encryptedProjectOpen: boolean;
  onChange(next: Partial<AppSettings['assistant']>): void;
}) {
  const effective = accountState?.effectiveAssistant;
  // The test Settings search uses for which rows are drawn.
  const personal = assistantPersonalRowsShown(assistant);
  const [read, setRead] = useState<{
    userId: string | undefined;
    result: AssistantStatus | null;
  } | null>(null);

  useEffect(() => {
    setRead(null);
    if (effective || personal) return;
    const controller = new AbortController();
    void loadAssistantStatus(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          setRead({ userId: sessionUserId, result });
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setRead({ userId: sessionUserId, result: null });
        }
      }
    );
    return () => controller.abort();
  }, [effective, personal, sessionUserId]);

  const currentRead = read?.userId === sessionUserId ? read : null;
  const status = effective ?? currentRead?.result;
  const loading = !effective && currentRead === null;
  const encryptedProjectUnsupported =
    encryptedProjectOpen && status?.encryptedProjectUnsupported === true;
  const badge = loading
    ? 'Loading…'
    : !status
      ? 'Unavailable'
      : !assistant.enabled
        ? 'Off'
        : !status.configured
          ? 'Unavailable'
          : encryptedProjectUnsupported
            ? 'Unavailable for encrypted projects'
            : 'Configured';
  const zeroDataRetention = status?.zeroDataRetention === true;
  const builtInAllowed = builtInAssistantAllowed(assistant);
  const policy = zeroDataRetention
    ? {
        text: ZERO_DATA_RETENTION_POLICY,
        href: 'https://openrouter.ai/docs/guides/privacy/provider-logging',
        label: 'OpenRouter data policies'
      }
    : status?.provider === 'openrouter'
      ? {
          text: `${SENT} OpenRouter and the model provider this deployment’s operator chose. That provider’s data policy decides whether it keeps them or uses them for training.`,
          href: 'https://openrouter.ai/docs/guides/privacy/provider-logging',
          label: 'OpenRouter data policies'
        }
      : status?.provider === 'openai'
        ? {
            text: `${SENT} OpenAI, which may keep them for safety but does not train on them unless this deployment’s operator opts in.`,
            href: 'https://developers.openai.com/api/docs/guides/your-data',
            label: 'OpenAI API data policies'
          }
        : {
            text: `${SENT} this deployment’s AI provider, which may keep them or use them for training. Ask its operator which policies apply.`,
            href: null,
            label: ''
          };
  const free =
    status?.configured === true &&
    status.provider === 'openrouter' &&
    status.model.endsWith(':free');

  return (
    <>
      <Group>
        <SettingRow
          title="AI assistant"
          hint="Off removes it from the workspace."
        >
          <Toggle
            checked={assistant.enabled}
            label="AI assistant"
            onChange={(enabled) => onChange({ enabled })}
          />
        </SettingRow>
        <SettingRow
          title="Credential source"
          hint="Use the built-in model, or your own API key and model."
        >
          <Segmented
            label="AI credential source"
            value={assistant.credentialSource}
            options={CREDENTIAL_OPTIONS}
            onChange={(credentialSource) => onChange({ credentialSource })}
          />
        </SettingRow>
        {!personal && (
          <SettingRow
            title="Built-in assistant"
            hint={
              loading ? (
                <span
                  className="settings-assistant-model-loading"
                  aria-hidden="true"
                >
                  Loading model…
                </span>
              ) : status ? (
                <span
                  className="settings-assistant-model"
                  title={`${status.provider} · ${status.model} · ${status.reasoningEffort} reasoning`}
                >
                  {status.provider} · {status.model} · {status.reasoningEffort}{' '}
                  reasoning
                </span>
              ) : (
                'Status appears when the server is reachable.'
              )
            }
          >
            <Status
              tone={
                loading || !assistant.enabled
                  ? undefined
                  : status?.configured && !encryptedProjectUnsupported
                    ? 'good'
                    : 'warning'
              }
            >
              {badge}
            </Status>
          </SettingRow>
        )}
      </Group>
      {personal ? (
        <Notice>
          Requests use your selected provider and model. That provider’s data
          retention, training policies, usage limits, and charges apply to
          prompts, model context, and attachments.
        </Notice>
      ) : (
        <Group title="Data use">
          <div className="settings-assistant-data" aria-busy={loading}>
            {loading ? (
              <div
                className="settings-assistant-data-loading"
                role="status"
                aria-label="Loading assistant data policies"
              />
            ) : (
              <Notice>
                {free ? `${FREE_MODEL_NOTICE} ` : null}
                {policy.text}
                {zeroDataRetention ? ' ' : ` ${CONFIDENTIAL} `}
                {policy.href ? (
                  <ExternalAnchor href={policy.href}>
                    {policy.label}
                  </ExternalAnchor>
                ) : null}
              </Notice>
            )}
          </div>
          <SettingRow
            title="Send requests to the built-in AI"
            hint={
              builtInAllowed
                ? `Allowed. ${ASSISTANT_OPT_IN_CHOICE}`
                : assistant.dataConsent === 'declined'
                  ? 'Not allowed: nothing is sent to the built-in AI.'
                  : 'Not asked yet: the assistant asks before its first request.'
            }
            details={{
              summary: 'What is sent',
              body: ASSISTANT_OPT_IN_SENT
            }}
          >
            <Toggle
              checked={builtInAllowed}
              label="Send requests to the built-in AI"
              onChange={(allowed) =>
                onChange(assistantDataConsentPatch(allowed))
              }
            />
          </SettingRow>
        </Group>
      )}
    </>
  );
}
