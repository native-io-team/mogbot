/**
 * The desk status, read once and again whenever the Mac says it changed
 * (the lock, idle time, the phone, chat). A choice shows at once and the
 * Mac's answer replaces it.
 */
import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useInvoke } from './useInvoke';
import {
  DESK_EVENT,
  setDeskStatus,
  type DeskStatus,
  type DeskStatusChange,
} from '../lib/deskStatus';

export function useDeskStatus() {
  const { data, execute } = useInvoke<DeskStatus>('agents_desk_status', { immediate: true });
  const [chosen, setChosen] = useState<DeskStatus | null>(null);
  useEffect(() => {
    let off: (() => void) | undefined;
    void listen(DESK_EVENT, () => {
      setChosen(null);
      void execute().catch(() => {});
    })
      .then((u) => (off = u))
      .catch(() => {});
    return () => off?.();
  }, [execute]);
  const status = chosen ?? data ?? null;
  const change = useCallback(
    async (c: DeskStatusChange) => {
      if (status) {
        const mode = c.mode ?? status.mode;
        // Shown at once: a desk or away pick is what holds (a lock aside).
        setChosen({
          ...status,
          ...c,
          mode,
          status: mode === 'auto' ? status.status : mode,
          until: c.until === null ? undefined : (c.until ?? status.until),
        } as DeskStatus);
      }
      try {
        setChosen(await setDeskStatus(c));
      } catch (e) {
        setChosen(null);
        throw e;
      }
    },
    [status]
  );
  return { status, change };
}
