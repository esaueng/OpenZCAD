import type { AppSettings, AppSettingsResponse } from '@openzcad/shared';

type AssistantSettings = AppSettings['assistant'];

/** An endpoint as the Worker stores it; the text itself when unparsable. */
function endpoint(value: string): string {
  try {
    const url = new URL(value.trim());
    url.hash = '';
    return url.toString();
  } catch {
    return value;
  }
}

/** The fields the Worker's assistant status is worked out from. */
function sameRoute(saved: AssistantSettings, shown: AssistantSettings) {
  if (
    saved.enabled !== shown.enabled ||
    saved.credentialSource !== shown.credentialSource
  ) {
    return false;
  }
  // The built-in assistant's model is the deployment's, whatever the
  // personal-token fields hold.
  if (shown.credentialSource === 'deployment') return true;
  return (
    saved.provider === shown.provider &&
    // Only a Responses-compatible provider keeps an endpoint, and the
    // Worker stores it as a URL (lowercased host, no fragment).
    (shown.provider !== 'responses-compatible' ||
      endpoint(saved.baseUrl) === endpoint(shown.baseUrl)) &&
    saved.model === shown.model &&
    saved.reasoningEffort === shown.reasoningEffort
  );
}

/**
 * The account's assistant status, when it describes the assistant settings
 * the page shows. Between an edit and the save that answers it, the status
 * still describes the earlier settings: choosing Built-in from a personal
 * token showed the personal model, "Unavailable", under Built-in, and
 * switching the assistant on flashed "Unavailable" until the save returned.
 *
 * `pending` says a status exists but is for other settings, so the page
 * shows it as still loading rather than as an answer.
 */
export function currentAssistantStatus(
  accountState:
    | Pick<AppSettingsResponse, 'settings' | 'effectiveAssistant'>
    | null
    | undefined,
  assistant: AssistantSettings
): {
  effective: AppSettingsResponse['effectiveAssistant'] | undefined;
  pending: boolean;
} {
  const effective = accountState?.effectiveAssistant;
  if (!accountState || !effective) {
    return { effective: undefined, pending: false };
  }
  return sameRoute(accountState.settings.assistant, assistant)
    ? { effective, pending: false }
    : { effective: undefined, pending: true };
}
