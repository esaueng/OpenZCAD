/** Signed out where the server has no sign-in: nothing here can ask it. */
export const ASSISTANT_NOT_ON_SERVER =
  'The assistant is not available on this server. Verified recipes still work.';

/**
 * What the assistant says when no model provider is configured.
 *
 * A production user can neither set a shell variable nor restart the Worker,
 * so the developer instruction is a dev-server message only; everyone else is
 * told the step they can take themselves — a personal token in Settings.
 */
export function unconfiguredAssistantMessage({
  provider,
  signedIn,
  signInOffered = true,
  dev
}: {
  provider: string;
  signedIn: boolean;
  /** False once the server has said nobody can sign in to it from here. */
  signInOffered?: boolean;
  dev: boolean;
}): string {
  if (dev) {
    return provider === 'openrouter'
      ? 'Set OPENROUTER_API_KEY in your shell or apps/web/.dev.vars (or as a beta Worker secret), then restart the app.'
      : 'Add AI_API_KEY to apps/web/.dev.vars (or a beta Worker secret), then restart the app.';
  }
  return signedIn
    ? 'The assistant is not configured for this deployment. Add a token in Settings → AI Assistant.'
    : !signInOffered
      ? ASSISTANT_NOT_ON_SERVER
      : 'Sign in and add a personal token in Settings → AI Assistant to use the assistant.';
}
