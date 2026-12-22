/**
 * The desk's quiet corner notice: "<agent> finished" or "<agent> needs your
 * OK", bottom right, so you notice without opening the agent. One at a time (a
 * newer one replaces the older), dismissible, gone by itself after a few
 * seconds. Never while you're looking at that conversation or typing.
 *
 * The rule is `lib/agentNotice`; this reads the agents store for changes.
 */

import { useEffect, useRef, useState } from 'react';
import { getAgentsSnapshot, subscribeAgents } from '../../lib/agentsStore';
import type { Agent } from '../../lib/agents';
import { agentOnScreen, useAgentOnScreen } from '../../lib/agentOnScreen';
import { roomKey } from '../../lib/agentRooms';
import {
  noticeText,
  noticeTransition,
  shouldShowNotice,
  type NoticeKind,
} from '../../lib/agentNotice';
import { CloseIcon } from '@/components/icons';
import { IconButton } from '../primitives/IconButton';

/** How long the notice stays when nobody dismisses it. */
export const NOTICE_MS = 6000;

interface Notice {
  /** Changes with every notice, so a newer one restarts the clock. */
  id: number;
  agentId: string;
  text: string;
  kind: NoticeKind;
}

/** Whether a conversation key (an agent id, or `room:<id>`) is the one on screen for this agent's turn. */
function onScreenFor(key: string | null, prev: Agent | undefined, next: Agent): boolean {
  if (key === null) return false;
  if (key === next.id) return true;
  const room = next.status.room ?? prev?.status.room;
  return room !== undefined && key === roomKey(room);
}

/** Whether the user is typing: a text field or composer has focus. */
function isTyping(): boolean {
  const el = document.activeElement;
  if (!el || el === document.body) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement)
    return !['checkbox', 'radio', 'button', 'submit'].includes(el.type);
  return el instanceof HTMLElement && el.isContentEditable;
}

const RANK: Record<NoticeKind, number> = { waiting: 3, failed: 2, finished: 1 };

export function AgentCornerNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const onScreen = useAgentOnScreen();
  const seen = useRef(new Map<string, Agent>());
  const nextId = useRef(0);

  // Watch the store: compare each agent with the last time we looked.
  useEffect(() => {
    const check = () => {
      const agents = getAgentsSnapshot().agents;
      let best: Notice | null = null;
      for (const agent of agents) {
        const prev = seen.current.get(agent.id);
        const kind = noticeTransition(prev, agent);
        if (!kind) continue;
        const show = shouldShowNotice(kind, {
          onScreen: onScreenFor(agentOnScreen(), prev, agent),
          typing: isTyping(),
        });
        if (!show) continue;
        if (!best || RANK[kind] > RANK[best.kind]) {
          best = {
            id: ++nextId.current,
            agentId: agent.id,
            kind,
            text: noticeText(kind, agent.name),
          };
        }
      }
      seen.current = new Map(agents.map((a) => [a.id, a]));
      if (best) setNotice(best);
    };
    check();
    return subscribeAgents(check);
  }, []);

  // Gone by itself after a few seconds.
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Looking at that agent's conversation now (you went there, or it is shown): it is no longer news.
  if (!notice || notice.agentId === onScreen) return null;
  return (
    <div className="agent-corner-notice" role="status" data-kind={notice.kind}>
      <span className="agent-corner-notice__text">{notice.text}</span>
      <IconButton
        variant="ghost"
        size="compact"
        icon={<CloseIcon size={14} />}
        aria-label="Dismiss"
        onClick={() => setNotice(null)}
      />
    </div>
  );
}
