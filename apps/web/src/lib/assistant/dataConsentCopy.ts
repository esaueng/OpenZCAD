/**
 * What the account-wide opt-in to the built-in assistant says, before the
 * first request sends anything off this device. Plain data: the panel's
 * card and Settings › AI Assistant both read it, and a test pins it to
 * `BUILT_IN_ASSISTANT_CONSENT_VERSION`. An encrypted project still asks for
 * its own consent as well (ADR-024; `consentCopy.ts`).
 */
import { BUILT_IN_ASSISTANT_CONSENT_VERSION } from '@openzcad/shared';

export { BUILT_IN_ASSISTANT_CONSENT_VERSION };

export const ASSISTANT_OPT_IN_TITLE = 'Use the built-in AI assistant?';

/** What a request carries, the same on every deployment. */
export const ASSISTANT_OPT_IN_SENT =
  'Each time you ask, OpenZCAD sends your request, a summary of the open model (its parameters, features, bodies and selection), this project’s recent assistant conversation and any drawings you attach to an AI model.';

/**
 * Who receives it on a zero-data-retention route: OpenZCAD's own servers,
 * for Free and Premium alike.
 */
export const ASSISTANT_OPT_IN_ZERO_DATA_RETENTION =
  'It goes through OpenRouter, which processes it in transit, to a model host under zero data retention: the host doesn’t store your request or the reply, or train on them.';

/** Who receives it on any other deployment (a self-hosted one). */
export function assistantOptInProvider(provider: string, model: string) {
  const name = provider === 'openrouter' ? 'OpenRouter' : provider;
  return `It goes to this deployment’s AI provider (${name}${model ? `, model ${model}` : ''}). That provider’s data policy decides what it keeps and whether it trains on it; this deployment’s operator can tell you which applies.`;
}

export const ASSISTANT_OPT_IN_CHOICE =
  'Nothing is sent until you choose. You can change this at any time in Settings › AI Assistant.';

export const ASSISTANT_OPT_IN_ALLOW = 'Use AI';
export const ASSISTANT_OPT_IN_DECLINE = 'Don’t use AI';

/** The notice a question typed while the opt-in is unanswered gets. */
export const ASSISTANT_OPT_IN_PENDING =
  'Choose whether to use the built-in AI first.';

/** While the account's answer is being read. */
export const ASSISTANT_OPT_IN_CHECKING =
  'Checking whether this account uses the built-in AI…';

/** While a "Don't use AI" is being saved: AI is already off here. */
export const ASSISTANT_OPT_IN_DECLINE_SAVING =
  'Saving “Don’t use AI”… Nothing is sent meanwhile.';

/** Why nothing is sent once this device was told "Don't use AI". */
export const ASSISTANT_OPT_IN_DECLINED_HERE =
  'You chose not to use the built-in AI. Nothing is sent to it.';

/**
 * While a switch to the account's own API key is not saved to its
 * settings yet: the Worker would still use the built-in AI.
 */
export const ASSISTANT_PERSONAL_KEY_SWITCH_PENDING =
  'Your switch to your own API key isn’t saved to your account yet. Nothing is sent until it is.';
