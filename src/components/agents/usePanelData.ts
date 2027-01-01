/**
 * What the panel beside a chat reads, for its scope: the agents in it, their
 * recent lines, and what waits on the user there.
 *
 * Nothing polls. A chat that is open is already in the store; any other is
 * read once when its agent starts a turn and once when it ends one (its
 * registry row says so), which is where a result card or a finished turn
 * comes from. Open cards are read as Needs you reads them (`useOpenCards`),
 * when an agent's count of them changes. So thirty agents cost thirty rows,
 * not thirty loops.
 *
 * @module components/agents/usePanelData
 */

import { useEffect, useMemo, useState } from 'react';
import { getAgentMessages, summarizeTeam, type Agent, type AgentMessage } from '../../lib/agents';
import { useAgentsSelector } from '../../lib/agentsStore';
import { queueJobs, withRoomCards } from '../../lib/needsYouQueue';
import { needsItems, type PanelItem } from '../../lib/teamPanel';
import { useResumableTeamSetup } from '../../lib/teamSetup';
import { useNow } from '../../hooks/useNow';
import { useRoomCards } from './AgentsTeamView';
import { useOpenCards } from './useOpenCards';

/** Enough of a chat to hold today's last turns and a result nobody answered. */
const PANEL_LINES = 60;
/** Ages and "today" move by the minute, not the second. */
const AGE_TICK_MS = 30_000;

/** The recent lines of each agent in scope: the store's when loaded, else read on a turn's start and end. */
export function usePanelLines(agents: Agent[], loaded: Record<string, AgentMessage[]>) {
  const [fetched, setFetched] = useState<Record<string, { key: string; lines: AgentMessage[] }>>(
    {}
  );
  const wanted = agents
    .filter((a) => !a.hidden && !loaded[a.id])
    .map((a) => ({
      id: a.id,
      // Mid-turn its lines aren't re-read: what the panel shows of a running
      // turn is the registry's own status.
      key: a.status.state === 'idle' ? `${a.lastActivityAt}:${a.failure?.kind ?? ''}` : 'busy',
    }));
  const signature = wanted.map((w) => `${w.id}@${w.key}`).join(' ');

  useEffect(() => {
    let live = true;
    for (const w of wanted) {
      if (fetched[w.id]?.key === w.key) continue;
      getAgentMessages(w.id, PANEL_LINES)
        .then((lines) => {
          if (live) setFetched((current) => ({ ...current, [w.id]: { key: w.key, lines } }));
        })
        .catch(() => {
          /* that chat just doesn't contribute; its row still opens it */
        });
    }
    return () => {
      live = false;
    };
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(() => {
    const merged: Record<string, AgentMessage[]> = {};
    for (const a of agents) {
      const lines = loaded[a.id] ?? fetched[a.id]?.lines;
      if (lines) merged[a.id] = lines;
    }
    return merged;
  }, [agents, fetched, loaded]);
}

export interface PanelData {
  /** The agents in scope, hidden ones left out. */
  agents: Agent[];
  lines: Record<string, AgentMessage[]>;
  /** What waits on the user in scope, oldest first. */
  needs: PanelItem[];
  now: number;
}

/**
 * The panel's data for `scope`: an agent's id, or null for the whole team.
 * `own` is the open chat's lines for that agent, when the chat has them.
 * `gone` is what was just answered in the panel.
 */
export function usePanelData(
  scope: string | null,
  own: readonly AgentMessage[] | undefined,
  gone: ReadonlySet<string>
): PanelData {
  const all = useAgentsSelector((s) => s.agents);
  const messages = useAgentsSelector((s) => s.messages);
  const rooms = useAgentsSelector((s) => s.rooms);
  const agents = useMemo(
    () => all.filter((a) => !a.hidden && (scope === null || a.id === scope)),
    [all, scope]
  );
  const read = usePanelLines(agents, messages);
  const recent = useMemo(
    () => (scope !== null && own && own.length > 0 ? { ...read, [scope]: [...own] } : read),
    [read, scope, own]
  );
  // Cards further up a long chat than what's loaded wait too.
  const lines = useOpenCards(agents, recent);
  const roomCards = useRoomCards(agents, rooms, messages);
  // The setup checklist answers its own logins: they aren't asked twice.
  const setup = useResumableTeamSetup();
  const held = useMemo(
    () => new Set((setup?.steps ?? []).flatMap((s) => (s.logins ?? []).map((l) => l.requestId))),
    [setup]
  );
  const now = useNow(true, AGE_TICK_MS);
  const needs = useMemo(() => {
    const team = summarizeTeam(agents, lines);
    const jobs = queueJobs(withRoomCards(team.needsYou, roomCards), lines, held);
    return needsItems(agents, jobs, lines, now, gone);
  }, [agents, lines, roomCards, held, now, gone]);
  return { agents, lines, needs, now };
}
