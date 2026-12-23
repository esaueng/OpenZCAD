import { useSyncExternalStore } from 'react';
import { liveAgentConnections } from '../../lib/agent/liveAgentConnections';
import { Group, SettingRow } from '../settingsControls';

const SCOPE_WORDS = { read: 'Read', preflight: 'Preflight', edit: 'Edit' };

/**
 * How to connect one, as far as this visit can: the command is in the list
 * only signed in with a project open, and a search for it anywhere else
 * found nothing.
 */
function howToConnect({
  signedIn,
  signInAvailable,
  workspaceOpen
}: LiveAgentSessionListProps): string {
  if (signedIn)
    return workspaceOpen
      ? 'Search commands for “Connect an agent” to link your own agent to this tab with a code.'
      : 'Open a project, then search commands for “Connect an agent”.';
  return signInAvailable
    ? 'Sign in and open a project to connect your own agent.'
    : 'Connecting your own agent needs an account, which this server does not offer.';
}

export interface LiveAgentSessionListProps {
  signedIn: boolean;
  /** False once the server has said it has no sign-in (`signInOffered`). */
  signInAvailable: boolean;
  workspaceOpen: boolean;
}

/**
 * Settings › AI › Connect an AI agent (L21 slice B5): the agents connected to this
 * tab, each with its scope, project and Disconnect.
 */
export function LiveAgentSessionList(props: LiveAgentSessionListProps) {
  const connections = useSyncExternalStore(
    liveAgentConnections.subscribe,
    liveAgentConnections.list
  );
  const live = connections.filter(
    (view) => view.phase === 'connected' || view.phase === 'paused'
  );
  return (
    <Group title="Connect an AI agent">
      {live.length === 0 ? (
        <SettingRow title="No agent connected" hint={howToConnect(props)} />
      ) : (
        live.map((view) => (
          <SettingRow
            key={view.id}
            title={`${view.clientName ?? 'An unnamed agent'} · ${view.scope ? SCOPE_WORDS[view.scope] : ''}`}
            hint={
              view.phase === 'paused'
                ? `Paused: ${view.projectName ?? 'its project'} is no longer open.`
                : `Connected to ${view.projectName ?? 'the open project'}. Its name is not verified.`
            }
          >
            <button
              type="button"
              className="secondary"
              aria-label={`Disconnect ${view.clientName ?? 'the agent'}`}
              onClick={() => liveAgentConnections.disconnect(view.id)}
            >
              Disconnect
            </button>
          </SettingRow>
        ))
      )}
    </Group>
  );
}
