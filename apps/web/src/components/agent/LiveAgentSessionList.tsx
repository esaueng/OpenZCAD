import { useSyncExternalStore } from 'react';
import { liveAgentConnections } from '../../lib/agent/liveAgentConnections';
import { Group, SettingRow } from '../settingsControls';

const SCOPE_WORDS = { read: 'Read', preflight: 'Preflight', edit: 'Edit' };

/**
 * Settings › AI › Connect an AI agent (L21 slice B5): the agents connected to this
 * tab, each with its scope, project and Disconnect.
 */
export function LiveAgentSessionList() {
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
        <SettingRow
          title="No agent connected"
          hint="Search commands for “Connect an agent” to link your own agent to this tab with a code."
        />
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
