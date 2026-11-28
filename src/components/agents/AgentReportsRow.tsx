/**
 * The Chief's chat keeps agent traffic out of the way: every line between
 * agents since your last message is one centred row, "5 agents reported",
 * with their keys stacked and a chevron. Opened, it lists each agent on one
 * line, its name and a few words on what it reported; a line opens that
 * agent's chat. The decisions and the finished work reach you as cards.
 *
 * @module components/agents/AgentReportsRow
 */

import { memo, useRef, useState } from 'react';
import { ChevronRightIcon } from '@/components/icons';
import { reportLines, reportsLabel, type AgentMessage } from '../../lib/agents';
import { agentIn, useAgentsSelector } from '../../lib/agentsStore';
import { AgentKey } from './AgentKey';
import { AgentPeerStatus } from './AgentPeerStatus';
import { useHeightReveal } from './useAgentMotion';

/** Keys shown stacked on the closed row; more agents still count. */
const STACK = 5;

interface ReportsRowProps {
  messages: AgentMessage[];
  onOpenPeer: (agentId: string) => void;
  arrived?: boolean;
  /** A search jumped to a line inside: open the list to show it. */
  reveal?: boolean;
}

export const ReportsRow = memo(function ReportsRow({
  messages,
  onOpenPeer,
  arrived,
  reveal,
}: ReportsRowProps) {
  const lines = reportLines(messages);
  const [open, setOpen] = useState(Boolean(reveal));
  const [revealed, setRevealed] = useState(reveal);
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (reveal) setOpen(true);
  }
  const listRef = useRef<HTMLUListElement>(null);
  const listShown = useHeightReveal(listRef, open);
  const label = reportsLabel(lines);
  return (
    <div
      className="agent-reports"
      data-arrived={arrived || undefined}
      data-message-ids={messages.map((m) => m.id).join(' ')}
    >
      <button
        type="button"
        className="agent-reports__toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="agent-reports__keys" aria-hidden>
          {lines.slice(0, STACK).map((l) => (
            <AgentKey key={l.peer.id} id={l.peer.id} name={l.peer.name} size="xs" />
          ))}
        </span>
        <span className="agent-reports__label">{label}</span>
        <ChevronRightIcon size={12} className="agent-reports__chevron" />
      </button>
      {listShown && (
        <ul ref={listRef} className="agent-reports__list" aria-label={label}>
          {lines.map((l) => (
            <ReportLineRow key={l.peer.id} line={l} onOpenPeer={onOpenPeer} />
          ))}
        </ul>
      )}
    </div>
  );
});

function ReportLineRow({
  line,
  onOpenPeer,
}: {
  line: ReturnType<typeof reportLines>[number];
  onOpenPeer: (agentId: string) => void;
}) {
  // The agent as it is now; absent once deleted, and then the line can't open it.
  const peer = useAgentsSelector((s) => agentIn(s.agents, line.peer.id), Object.is);
  const exists = Boolean(peer);
  return (
    <li>
      <button
        type="button"
        className="agent-reports__line"
        disabled={!exists}
        title={exists ? `Open ${line.peer.name}` : `${line.peer.name} was deleted`}
        onClick={() => onOpenPeer(line.peer.id)}
      >
        <AgentKey id={line.peer.id} name={line.peer.name} size="xs" />
        <span className="agent-reports__name">{line.peer.name}</span>
        <span className="agent-reports__summary">{line.summary}</span>
        {/* A delegation that needs a look says so ("needs your OK", "didn't
            finish"); an idle agent says nothing more. */}
        {peer && <AgentPeerStatus agent={peer} quietWhenIdle />}
      </button>
    </li>
  );
}
