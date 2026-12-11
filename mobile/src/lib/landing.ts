/**
 * Where the app opens (the rules are `lib/catchUpTab.ts`'s): Catch up when
 * something waits on you, else Agents. Decided at launch (from the saved
 * copy, then put right once by the Mac's first answer if you haven't moved)
 * and only then: coming back to the app keeps the screen you left. A tapped notification or quick action wins: it moves
 * the app first, and nothing here moves it again.
 *
 * Also when you last caught up, for the tab's "Since you last caught up".
 */

import { usePathname, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import {
  landingOnLaunch,
  settleLaunch,
  SETTLE_MS,
  type ChiefChat,
  type Landing,
} from './catchUpTab';
import { topRequest } from './topRequest';
import { feedItems, waitingCount } from './needsYou';
import { readJson, writeJson } from './persist';
import { canCall } from './session';
import { getApp, useApp } from './store';

/** Catch up's rows now (its list and order). */
function feedNow() {
  const s = getApp();
  if (!s.overview) return [];
  return feedItems(
    s.overview.agents,
    s.chats,
    s.teamSetup,
    canCall('agents.import.review', s.welcome)
  );
}

/** The rows Catch up would show now, counted (its badge's number). */
export function waitingNow(): number {
  return waitingCount(feedNow());
}

/** The Chief's chat, when another agent's request is first in line (its live slot shows it). */
export function chiefChatNow(): ChiefChat | null {
  const s = getApp();
  const chief = s.overview?.agents.find((a) => a.isMain);
  if (!s.overview || !chief) return null;
  return topRequest(feedNow(), s.overview.agents, s.chats, chief.id) ? `/chat/${chief.id}` : null;
}

let launch: { landed: Landing; at: number } | null = null;

/** The first screen, from what's saved. Once per run. */
export function launchLanding(): Landing {
  launch ??= { landed: landingOnLaunch(waitingNow(), chiefChatNow()), at: Date.now() };
  return launch.landed;
}

/** How long after it settles before a move counts as yours, not the launch's. */
const RETURN_SETTLE_MS = 500;

/**
 * Mounted with the tabs: puts the launch right once the Mac answers. Coming
 * back to the app never moves you (`catchUpTab.ts`, "Where the app opens").
 */
export function useLanding() {
  const router = useRouter();
  const pathname = usePathname();
  const where = useRef(pathname);
  useEffect(() => {
    where.current = pathname;
  }, [pathname]);

  // The Mac's first answer, within SETTLE_MS of launch.
  const live = useApp((s) => s.link.kind === 'connected' && !!s.overview);
  const settled = useRef(false);
  useEffect(() => {
    if (settled.current || !launch) return;
    if (Date.now() - launch.at > SETTLE_MS) {
      settled.current = true;
      return;
    }
    if (!live) return;
    settled.current = true;
    // A beat for the chats the count needs, then decide once.
    const timer = setTimeout(() => {
      if (!launch) return;
      const go = settleLaunch({
        landed: launch.landed,
        pathname: where.current,
        sinceLaunchMs: Date.now() - launch.at,
        waiting: waitingNow(),
        chiefChat: chiefChatNow(),
      });
      if (go) router.navigate(go);
    }, RETURN_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [live, router]);
}

// ---- When you last caught up ---------------------------------------------------------

const SEEN_FILE = 'catch-up.json';
let seenAt: number | null | undefined;

/** When Catch up was last left; null if never. */
export async function loadSeen(): Promise<number | null> {
  if (seenAt !== undefined) return seenAt;
  const saved = await readJson<{ seenAt?: number }>(SEEN_FILE).catch(() => null);
  seenAt = typeof saved?.seenAt === 'number' ? saved.seenAt : null;
  return seenAt;
}

export function markSeen(at = Date.now()) {
  seenAt = at;
  void writeJson(SEEN_FILE, { seenAt: at }).catch(() => {});
}
