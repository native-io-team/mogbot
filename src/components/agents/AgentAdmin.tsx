/**
 * What is left of admins on the desk (admins were removed, 17 Dec 2026: no
 * agent answers another's cards any more):
 *
 * - **Settings → Independence → Recently deleted**: an agent the Chief of
 *   Staff removed waits 30 days with Restore.
 * - **In the chat**: a "things only you can decide" message an admin left
 *   before the removal, each card answered in place for the agent that
 *   asked (`DecideCards`).
 *
 * @module components/agents/AgentAdmin
 */

import { useEffect, useRef, useState } from 'react';
import { Button } from '../primitives/Button';
import { ApprovalCard } from './AgentChatItems';
import { Row } from './AgentSettingsRows';
import { answerApproval, type AgentMessage } from '../../lib/agents';
import {
  recentlyDeleted,
  restorableLine,
  restoreAgent,
  type DeletedAgent,
} from '../../lib/agentAdmin';
import { loadMessages, refreshAgents, useAgentsSelector } from '../../lib/agentsStore';
import { takeSettingsSectionRequest } from '../../lib/settings';
import { useOptionalToast } from '../../contexts/ToastContext';
import { asCommandError, formatCommandError } from '../../lib/errors';

export function AgentAdminSettings() {
  const agents = useAgentsSelector((s) => s.agents);
  const loaded = useAgentsSelector((s) => s.loaded);
  const { showToast } = useOptionalToast();
  const [deleted, setDeleted] = useState<DeletedAgent[] | null>(null);
  const ref = useRef<HTMLElement>(null);

  // Re-read whenever the team changes (the Chief deleted someone, a restore).
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    recentlyDeleted()
      .then((d) => {
        if (live) setDeleted(d);
      })
      .catch((e: unknown) => showToast(formatCommandError(asCommandError(e)), 'error'));
    return () => {
      live = false;
    };
  }, [loaded, agents, showToast]);
  useEffect(() => {
    if (loaded && takeSettingsSectionRequest('agent-admins')) {
      ref.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [loaded]);
  if (!loaded || !deleted || deleted.length === 0) return null;

  const restore = async (d: DeletedAgent) => {
    try {
      await restoreAgent(d.id);
      showToast(`${d.name} is back`, 'success');
      await refreshAgents();
    } catch (e) {
      showToast(formatCommandError(asCommandError(e)), 'error');
    }
  };

  return (
    <section
      className="settings-group agent-admin-settings"
      aria-labelledby="agents-settings-admins"
      ref={ref}
    >
      <h3 className="settings-group__title" id="agents-settings-admins">
        Recently deleted
      </h3>
      <div className="settings-section agent-admin-deleted">
        {deleted.map((d) => (
          <Row
            key={d.id}
            label={d.name}
            description={`${d.deletedBy ? `Deleted by ${d.deletedBy.name} · ` : ''}${restorableLine(d.restorableUntil)}`}
          >
            <Button variant="secondary" onClick={() => void restore(d)}>
              Restore
            </Button>
          </Row>
        ))}
      </div>
    </section>
  );
}

/**
 * An admin's batch: each card answered for the agent that asked, read live
 * from that agent's chat once it has loaded.
 */
export function DecideCards({ message }: { message: AgentMessage }) {
  const items = message.decide ?? [];
  const { showToast } = useOptionalToast();
  const lines = useAgentsSelector((s) => s.messages);
  const loadedIds = items.map((d) => d.agentId).filter((id) => lines[id] !== undefined);
  const missing = [...new Set(items.map((d) => d.agentId))].filter((id) => !loadedIds.includes(id));
  useEffect(() => {
    for (const id of missing) void loadMessages(id);
    // Each asking agent's chat is read once, so its card is live here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing.join(',')]);
  if (items.length === 0) return null;
  return (
    <div className="agent-decide" role="group" aria-label="Only you can decide">
      {items.map((item) => {
        const live = lines[item.agentId]?.find(
          (m) => m.approval?.requestId === item.approval.requestId
        );
        const card: AgentMessage = live ?? {
          ...message,
          id: `${message.id}:${item.approval.requestId}`,
          agentId: item.agentId,
          kind: 'approval',
          text: '',
          approval: item.approval,
          decide: undefined,
        };
        return (
          <div key={item.approval.requestId} className="agent-decide__item">
            <span className="agent-decide__who">{item.agentName}</span>
            <ApprovalCard
              message={card}
              agentName={item.agentName}
              paused={false}
              compact
              onAnswer={async (requestId, allow, always, note, choice) => {
                try {
                  await answerApproval(item.agentId, requestId, allow, always, note, choice);
                  void loadMessages(item.agentId);
                } catch (e) {
                  showToast(formatCommandError(asCommandError(e)), 'error');
                }
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
