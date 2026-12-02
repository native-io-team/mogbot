/**
 * At my desk / Away on the phone (`agents::presence` on the Mac): read with
 * `agents.deskStatus`, set with `agents.setDeskStatus` (audited). Read again
 * when the app comes back to the front, and after every change.
 */
import type { DeskStatus, DeskStatusChange } from '@shipstudio/companion-protocol';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useLinkLive } from './linkLive';
import { call } from './session';
import { useServed } from './store';

export function useDeskStatus() {
  const canRead = useServed('agents.deskStatus');
  const canSet = useServed('agents.setDeskStatus');
  const connected = useLinkLive();
  // `undefined` until the Mac answers: nothing is shown that wasn't read.
  const [status, setStatus] = useState<DeskStatus | undefined>(undefined);
  const read = useCallback(() => {
    if (!canRead || !connected) return;
    call('agents.deskStatus', {}).then(setStatus, () => {});
  }, [canRead, connected]);
  useEffect(() => {
    read();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && read());
    return () => sub.remove();
  }, [read]);
  const change = useCallback(async (c: DeskStatusChange) => {
    setStatus(await call('agents.setDeskStatus', c));
  }, []);
  return { status: canRead ? status : undefined, canSet, change };
}

export const statusWord = (s: Pick<DeskStatus, 'status'>) =>
  s.status === 'away' ? 'Away' : 'At my desk';

export const autoLine = (idleMinutes: number) => `Away when locked or idle ${idleMinutes} min`;

export const IDLE_CHOICES = [5, 10, 15, 30, 60] as const;
