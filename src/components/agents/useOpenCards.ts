/**
 * Every visible agent's open cards (and those closed unanswered in the last
 * week), read from the Mac wherever they are in its chat
 * (`agents_open_cards`), merged into the lines already loaded. Needs you lists
 * from this, so a card further up a long chat than its loaded page is still
 * there, and the chat itself never has to read back to it.
 *
 * Read again for an agent when its count of open cards changes (an answer, a
 * new card, one expiring), not on every line it writes.
 *
 * @module components/agents/useOpenCards
 */

import { useEffect, useMemo, useState } from 'react';
import { getOpenCards, type Agent, type AgentMessage } from '../../lib/agents';

export function useOpenCards(
  agents: Agent[],
  lines: Record<string, AgentMessage[] | undefined>
): Record<string, AgentMessage[]> {
  const [read, setRead] = useState<Record<string, { key: number; cards: AgentMessage[] }>>({});
  const wanted = agents
    .filter((a) => !a.hidden)
    .map((a) => ({ id: a.id, key: a.pendingApprovals }));
  const signature = wanted.map((w) => `${w.id}@${w.key}`).join(' ');

  useEffect(() => {
    let live = true;
    for (const w of wanted) {
      if (read[w.id]?.key === w.key) continue;
      getOpenCards(w.id)
        .then((cards) => {
          if (live) setRead((current) => ({ ...current, [w.id]: { key: w.key, cards } }));
        })
        .catch(() => {
          /* that agent's older cards just aren't listed; its loaded lines still are */
        });
    }
    return () => {
      live = false;
    };
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  return useMemo(() => {
    const out: Record<string, AgentMessage[]> = {};
    const ids = new Set([...Object.keys(lines), ...Object.keys(read)]);
    for (const id of ids) {
      const loaded = lines[id] ?? [];
      const cards = read[id]?.cards ?? [];
      if (cards.length === 0) {
        out[id] = loaded;
        continue;
      }
      // A loaded line is the live copy (answered here, it changes there first).
      const have = new Set(loaded.map((m) => m.id));
      const extra = cards.filter((m) => !have.has(m.id));
      out[id] = extra.length === 0 ? loaded : [...extra, ...loaded].sort((a, b) => a.ts - b.ts);
    }
    return out;
  }, [lines, read]);
}
