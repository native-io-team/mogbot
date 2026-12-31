/**
 * A chat's two pages, Chat and Activity (`components/ChatPages.tsx`), and
 * when Activity opens by itself: once, when a turn starts in the chat on
 * screen, as the desk's panel does (`useActivityPanel`). It is the user's
 * page: going back to Chat while that turn runs keeps it from opening itself
 * again, on this phone, until they open Activity themselves. It never opens
 * over words being typed. The rule is pure, so it's tested.
 */

import { useCallback, useState } from 'react';
import type { Agent } from '@shipstudio/companion-protocol';
import { runningWork } from './activity';
import { setPref } from './prefs';
import { useApp } from './store';

export type ChatPage = 'chat' | 'activity';

/** A turn the pane is opened on: whose, and when it began. */
export interface PaneTurn {
  agentId: string;
  startedAt: number;
}

/**
 * Whether Activity opens by itself now. `turn` is the running turn (when it
 * began), `seen` the one already answered for: a turn running when the chat
 * opened was never "started here".
 */
export function autoOpens(o: {
  turn: number | null;
  seen: number | null;
  auto: boolean;
  typing: boolean;
  page: ChatPage;
}): boolean {
  if (o.turn === null || o.turn === o.seen) return false;
  return o.auto && !o.typing && o.page === 'chat';
}

/** What choosing a page does to "opens by itself"; null leaves it alone. */
export function autoAfter(next: ChatPage, from: ChatPage, running: boolean): boolean | null {
  if (next === from) return null;
  if (next === 'activity') return true;
  // Back to Chat while it works: it's theirs to open from now on.
  return running ? false : null;
}

export function useChatPages(agent: Agent | undefined, enabled = true) {
  const [page, setPage] = useState<ChatPage>('chat');
  const [turn, setTurn] = useState<PaneTurn | null>(null);
  const auto = useApp((s) => s.prefs.activityAuto);
  const typing = useApp((s) => !!(agent && s.composer[agent.id]?.text?.trim()));
  const running = runningWork(agent)?.startedAt ?? null;
  const [seen, setSeen] = useState(running);
  if (running !== seen) {
    setSeen(running);
    if (enabled && autoOpens({ turn: running, seen, auto, typing, page })) {
      setPage('activity');
      setTurn(null);
    }
  }
  const select = useCallback(
    (next: ChatPage, passing = false) => {
      // `passing`: on the way to a card in the chat, not a choice of page.
      const after = passing ? null : autoAfter(next, page, running !== null);
      if (after !== null && after !== auto) setPref('activityAuto', after);
      setTurn(null);
      setPage(next);
    },
    [page, running, auto]
  );
  /** From the live row or "Worked …": Activity, on that turn. */
  const open = useCallback(
    (agentId: string, startedAt: number) => {
      if (startedAt === running && !auto) setPref('activityAuto', true);
      setTurn({ agentId, startedAt });
      setPage('activity');
    },
    [running, auto]
  );
  return { page: enabled ? page : ('chat' as ChatPage), turn, select, open };
}
