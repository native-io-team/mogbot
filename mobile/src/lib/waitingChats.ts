/**
 * Reads the newest page of every chat whose agent waits on you and whose saved
 * chat doesn't hold the request yet: the Agents list's row line ("Needs your OK ·
 * Wants to edit Hero.tsx") and the Chief's live slot both need the request
 * itself, which only the chat knows. A cold launch can open on the Chief's chat
 * without ever showing Agents, so both screens call this. One read since
 * connecting is enough: events keep a read chat current.
 */

import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { needsYou, pendingApproval } from './agents';
import { useLinkLive } from './linkLive';
import { AHEAD, loadLatest } from './session';
import { useApp } from './store';

export function useWaitingChats() {
  const live = useLinkLive();
  const unsaid = useApp(
    useShallow((s) =>
      live
        ? (s.overview?.agents ?? [])
            .filter(
              (a) =>
                needsYou(a) && !s.chats[a.id]?.loaded && !pendingApproval(s.chats[a.id]?.messages)
            )
            .map((a) => `${a.id}:${a.pendingApprovals}`)
        : []
    )
  );
  useEffect(() => {
    for (const key of unsaid) loadLatest(key.slice(0, key.lastIndexOf(':')), AHEAD).catch(() => {});
  }, [unsaid]);
}
