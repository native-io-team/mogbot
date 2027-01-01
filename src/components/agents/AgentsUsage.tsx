/**
 * The usage inventory, kept current (`useUsageInventory`). The list of ideas
 * for leftover usage and What's in flight's spare-capacity line were removed
 * (17 Dec 2026).
 *
 * Usage and accounts themselves have one rendering, the Usage view's
 * (`AgentsUsageView` `UsagePanel`), which Settings → Accounts & usage mounts too.
 *
 * @module components/agents/AgentsUsage
 */

import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useAsyncState } from '../../hooks/useAsyncState';
import { usePolling } from '../../hooks/usePolling';
import { AGENT_EVENTS } from '../../lib/agents';
import {
  getUsageInventory,
  glanceUsageInventory,
  onUsagePlanChanged,
  type UsageInventory,
} from '../../lib/agentsUsage';

/** Tauri's unlisten can reject (the event plugin gone, as under test mocks). */
const stop = (fn: () => void) => {
  void Promise.resolve()
    .then(fn)
    .catch(() => {});
};

/** The inventory, re-read when the plan or a reading changes, and every minute. */
/** `glance`: shown all the time (the sidebar's account row), so it never asks for a read. */
export function useUsageInventory({ glance = false }: { glance?: boolean } = {}) {
  // No `immediate`: the poll below reads on mount, and both made it two reads at once.
  const state = useAsyncState<UsageInventory>(glance ? glanceUsageInventory : getUsageInventory);
  const [now, setNow] = useState(() => Date.now());
  const { execute } = state;
  const reload = useCallback(() => {
    setNow(Date.now());
    void execute().catch(() => undefined);
  }, [execute]);
  usePolling(
    async () => {
      setNow(Date.now());
      return execute();
    },
    { intervalMs: 60_000, name: 'agents-usage' }
  );
  useEffect(() => {
    const offs: (() => void)[] = [];
    let gone = false;
    const keep = (fn: () => void) => (gone ? stop(fn) : offs.push(fn));
    void onUsagePlanChanged(reload)
      .then(keep)
      .catch(() => {});
    void listen(AGENT_EVENTS.quota, reload)
      .then(keep)
      .catch(() => {});
    return () => {
      gone = true;
      offs.forEach(stop);
    };
  }, [reload]);
  return { inventory: state.data ?? null, now, reload };
}
